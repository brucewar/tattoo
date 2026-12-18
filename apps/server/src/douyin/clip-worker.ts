import { HttpException } from '@nestjs/common';
import type { DouyinClip } from '@prisma/client';
import { mkdir, readdir, lstat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { AiProviderError } from '../ai/provider';
import type { AiService } from '../ai/service';
import { loadConfig } from '../config';
import type { Database } from '../database';

const pollIntervalMs = 10_000;
const maxReadFailures = 6;
const maxAttemptMs = 48 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function clipPath(attemptId: string, storagePath = loadConfig().STORAGE_PATH) {
  if (!uuid.test(attemptId)) throw new Error('镜头素材编号无效');
  return join(storagePath, 'douyin-videos', 'clips', attemptId + '.mp4');
}

const identity = (row: DouyinClip) => ({ id: row.id, attemptId: row.attemptId });
const message = (error: unknown, fallback: string) =>
  error instanceof AiProviderError || error instanceof HttpException ? error.message : fallback;

async function filePublished(path: string) {
  try {
    const file = await lstat(path);
    return file.isFile() && file.size >= 12;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Called only by the worker that holds the advisory lock. A recorded task is always resumed by ID. */
export async function recoverDouyinClips(db: Database, storagePath = loadConfig().STORAGE_PATH) {
  const interrupted = await db.douyinClip.findMany({
    where: { state: { in: ['SUBMITTING', 'DOWNLOADING'] } },
  });
  for (const row of interrupted) {
    const where = { ...identity(row), state: row.state };
    if (!row.taskId) {
      await db.douyinClip.updateMany({
        where,
        data: {
          state: 'UNCERTAIN',
          error: '上次提交已中断，任务编号未取回。请先到原视频服务核对，再决定是否重新生成。',
        },
      });
      continue;
    }
    if (row.state === 'DOWNLOADING') {
      const dest = clipPath(row.attemptId, storagePath);
      const dir = dirname(dest);
      const prefix = basename(dest) + '.part-';
      const files = await readdir(dir).catch(() => []);
      // Only our own attempt's abandoned partials can be removed. Complete files are atomically linked.
      await Promise.all(
        files
          .filter((name) => name.startsWith(prefix) && uuid.test(name.slice(prefix.length)))
          .map((name) => unlink(join(dir, name)).catch(() => undefined)),
      );
      if (await filePublished(dest).catch(() => false)) {
        await db.douyinClip.updateMany({
          where,
          data: { state: 'READY', error: null, retryCount: 0 },
        });
        continue;
      }
    }
    await db.douyinClip.updateMany({
      where,
      data: { state: 'POLLING', nextPollAt: new Date(), error: null },
    });
  }
}

async function submit(
  db: Database,
  ai: AiService,
  row: DouyinClip,
  assertActive: () => Promise<void>,
  signal: AbortSignal,
) {
  // A queued row carrying an existing provider ID must resume reads, even if requeued after restore.
  if (row.taskId) {
    const resumed = await db.douyinClip.updateMany({
      where: { ...identity(row), state: 'QUEUED', taskId: row.taskId },
      data: { state: 'POLLING', nextPollAt: new Date(), error: null },
    });
    return resumed.count > 0;
  }
  const owned = { ...identity(row), state: 'SUBMITTING' as const };
  const changed = await db.douyinClip.updateMany({
    where: { ...identity(row), state: 'QUEUED', taskId: null },
    data: { state: 'SUBMITTING', attemptStartedAt: new Date(), retryCount: 0, error: null },
  });
  if (!changed.count) return false;
  let taskId: string;
  let dispatched = false;
  try {
    const provider = await ai.videoProvider(row.modelVersion);
    await assertActive();
    dispatched = true;
    taskId = await provider.createTask(row.prompt, signal);
  } catch (error) {
    const uncertain = dispatched && (error instanceof AiProviderError ? error.uncertain : true);
    await db.douyinClip.updateMany({
      where: owned,
      data: {
        state: uncertain ? 'UNCERTAIN' : 'FAILED',
        error: message(
          error,
          uncertain
            ? '视频任务结果未取回，请先核对后再生成。'
            : '提交镜头生成失败，请检查视频模型配置。',
        ),
      },
    });
    return true;
  }
  // Even on shutdown retain the returned ID. This cannot supersede a newer attempt.
  await db.douyinClip.updateMany({
    where: { ...identity(row), taskId: null, state: { in: ['SUBMITTING', 'UNCERTAIN'] } },
    data: { taskId, state: 'POLLING', nextPollAt: new Date(), error: null },
  });
  return true;
}

async function poll(
  db: Database,
  ai: AiService,
  row: DouyinClip,
  storagePath: string,
  assertActive: () => Promise<void>,
  signal: AbortSignal,
) {
  const owned = { ...identity(row), state: 'POLLING' as const, taskId: row.taskId };
  // Lease just this read; no other worker tick should query the same running task concurrently.
  const lease = new Date(Date.now() + 60_000);
  const claimed = await db.douyinClip.updateMany({
    where: { ...owned, nextPollAt: row.nextPollAt },
    data: { nextPollAt: lease },
  });
  if (!claimed.count) return false;
  const claim = { ...owned, nextPollAt: lease };
  // If the worker previously wrote a complete file but missed the DB commit, no download is needed.
  const file = clipPath(row.attemptId, storagePath);
  if (await filePublished(file).catch(() => false)) {
    await db.douyinClip.updateMany({
      where: claim,
      data: { state: 'READY', error: null, retryCount: 0 },
    });
    return true;
  }
  if (!row.taskId || Date.now() - row.attemptStartedAt.getTime() > maxAttemptMs) {
    await db.douyinClip.updateMany({
      where: claim,
      data: {
        state: 'UNCERTAIN',
        error: '镜头生成超出等待时间或缺少任务编号，请到原视频服务核对。',
      },
    });
    return true;
  }
  let provider;
  try {
    provider = await ai.videoProvider(row.modelVersion);
  } catch (error) {
    await db.douyinClip.updateMany({
      where: claim,
      data: {
        state: 'UNCERTAIN',
        error: message(error, '无法使用提交任务时的视频模型配置，请到原视频服务核对。'),
      },
    });
    return true;
  }
  let downloading = false;
  try {
    await assertActive();
    const result = await provider.getTask(row.taskId, signal);
    await assertActive();
    if (result.status === 'pending') {
      await db.douyinClip.updateMany({
        where: claim,
        data: { nextPollAt: new Date(Date.now() + pollIntervalMs), retryCount: 0, error: null },
      });
      return true;
    }
    if (result.status !== 'succeeded') {
      await db.douyinClip.updateMany({
        where: claim,
        data: {
          state: result.status === 'failed' ? 'FAILED' : 'UNCERTAIN',
          error: result.error,
          retryCount: 0,
        },
      });
      return true;
    }
    const transition = await db.douyinClip.updateMany({
      where: claim,
      data: { state: 'DOWNLOADING', error: null },
    });
    if (!transition.count) return true;
    downloading = true;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await provider.download(result.url, file, signal);
    await assertActive();
    await db.douyinClip.updateMany({
      where: { ...claim, state: 'DOWNLOADING' },
      data: { state: 'READY', error: null, retryCount: 0 },
    });
  } catch (error) {
    if (signal.aborted) return true; // Startup recovery recognizes an already-published file.
    await assertActive();
    const failures = row.retryCount + 1;
    const exhausted = failures >= maxReadFailures;
    const reason = message(error, '查询或下载镜头暂时失败。');
    await db.douyinClip.updateMany({
      where: { ...claim, state: downloading ? 'DOWNLOADING' : 'POLLING' },
      data: {
        state: exhausted ? 'UNCERTAIN' : 'POLLING',
        retryCount: failures,
        nextPollAt: new Date(Date.now() + Math.min(300_000, pollIntervalMs * 2 ** failures)),
        error: exhausted ? reason + ' 已暂停查询，请到原视频服务核对任务。' : reason,
      },
    });
  }
  return true;
}

export async function advanceDouyinClip(
  db: Database,
  ai: AiService,
  assertActive: () => Promise<void>,
  storagePath = loadConfig().STORAGE_PATH,
): Promise<boolean> {
  await assertActive();
  const row = await db.douyinClip.findFirst({
    where: { OR: [{ state: 'QUEUED' }, { state: 'POLLING', nextPollAt: { lte: new Date() } }] },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
  });
  if (!row) return false;
  const controller = new AbortController();
  let checking = false;
  const timer = setInterval(() => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    void assertActive()
      .catch(() => controller.abort())
      .finally(() => {
        checking = false;
      });
  }, 5000);
  try {
    return row.state === 'QUEUED'
      ? await submit(db, ai, row, assertActive, controller.signal)
      : await poll(db, ai, row, storagePath, assertActive, controller.signal);
  } finally {
    clearInterval(timer);
    controller.abort();
  }
}
