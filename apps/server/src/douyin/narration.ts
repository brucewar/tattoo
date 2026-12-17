import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { Prisma, type DouyinNarration } from '@prisma/client';
import type { DouyinScene } from '@tattoo/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AiProviderError } from '../ai/provider';
import type { AiService } from '../ai/service';
import type { SpeechProvider } from '../ai/speech-provider';
import {
  DouyinRenderError,
  douyinRenderWorkPath,
  synthesizeDouyinNarration,
  type RenderedNarration,
} from './render-video';

type SavedScene = DouyinScene & { sceneId: string };
const storedCaptions = z
  .array(z.object({ text: z.string(), start: z.number(), end: z.number() }))
  .min(1);

export function narrationScenes(videoId: string, scenes: DouyinScene[]): SavedScene[] {
  return scenes.map((scene, index) => {
    if (scene.sceneId) return { ...scene, sceneId: scene.sceneId };
    // Existing scripts acquire a stable ID without changing their database version.
    const hash = createHash('sha256')
      .update(videoId + ':' + index)
      .digest('hex');
    const sceneId = [
      hash.slice(0, 8),
      hash.slice(8, 12),
      '4' + hash.slice(13, 16),
      'a' + hash.slice(17, 20),
      hash.slice(20, 32),
    ].join('-');
    return { ...scene, sceneId };
  });
}

export function identifyNarrationScenes(scenes: DouyinScene[], previous: SavedScene[]) {
  const supplied = scenes.flatMap((scene) => (scene.sceneId ? [scene.sceneId] : []));
  const used = new Set(supplied);
  if (used.size !== supplied.length) throw new BadRequestException('分镜标识重复，请刷新后再保存');
  // Older clients may omit IDs. Reserve all unchanged scenes before assigning IDs to edits.
  const matched = scenes.map((scene) => {
    if (scene.sceneId) return scene;
    const earlier = previous.find(
      (item) => item.narration === scene.narration && !used.has(item.sceneId),
    );
    if (!earlier) return scene;
    used.add(earlier.sceneId);
    return { ...scene, sceneId: earlier.sceneId };
  });
  return matched.map((scene, index) => {
    if (scene.sceneId) return scene;
    const positional = previous[index]?.sceneId;
    const sceneId = positional && !used.has(positional) ? positional : randomUUID();
    used.add(sceneId);
    return { ...scene, sceneId };
  });
}

export function configuredSpeechModel(db: Prisma.TransactionClient) {
  return db.aiModel.findFirst({
    where: { capability: 'speech', configured: true },
    select: { model: true, voice: true, version: true },
  });
}

export function lockSpeechModel(tx: Prisma.TransactionClient) {
  return tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(hashtextextended('tattoo-ai-model:speech', 0))`;
}

function narrationKey(scene: SavedScene, modelVersion: number | null) {
  return createHash('sha256')
    .update(JSON.stringify([scene.sceneId, scene.narration.trim(), modelVersion]))
    .digest('hex');
}

export function narrationPath(storage: string, attempt: string) {
  return join(storage, 'douyin-videos', 'narration', attempt + '.wav');
}

export async function narrationsFor(
  db: Prisma.TransactionClient,
  videoId: string,
  scenes: SavedScene[],
  version: number | null,
) {
  const keys = scenes.map((scene) => narrationKey(scene, version));
  const rows = await db.douyinNarration.findMany({ where: { videoId, key: { in: keys } } });
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return keys.map((key) => byKey.get(key) ?? null);
}

function ensureNarration(
  db: Prisma.TransactionClient,
  videoId: string,
  scene: SavedScene,
  modelVersion: number | null,
) {
  const key = narrationKey(scene, modelVersion);
  return db.douyinNarration.upsert({
    where: { videoId_key: { videoId, key } },
    create: { videoId, key, text: scene.narration.trim(), modelVersion },
    update: {},
  });
}

function resetNarration(db: Prisma.TransactionClient, row: DouyinNarration) {
  return db.douyinNarration.update({
    where: { id: row.id, attemptId: row.attemptId, state: row.state },
    data: { state: 'QUEUED', error: null, captions: Prisma.DbNull, attemptId: randomUUID() },
  });
}

export async function requestNarration(
  tx: Prisma.TransactionClient,
  videoId: string,
  scene: SavedScene,
  modelVersion: number | null,
  requestKey: string,
  regenerate: boolean,
) {
  const row = await ensureNarration(tx, videoId, scene, modelVersion);
  const reserved = await tx.douyinNarrationRequest.createMany({
    data: { requestKey, narrationId: row.id },
    skipDuplicates: true,
  });
  if (!reserved.count) {
    const existing = await tx.douyinNarrationRequest.findUniqueOrThrow({ where: { requestKey } });
    if (existing.narrationId !== row.id)
      throw new ConflictException('此配音请求已用于其他分镜，请刷新后重试');
    return { changed: false };
  }
  if (row.state === 'FAILED' || (row.state === 'READY' && regenerate)) {
    await resetNarration(tx, row);
    return { changed: true, obsolete: row.state === 'READY' ? row.attemptId : undefined };
  }
  return { changed: row.state !== 'READY' };
}

export async function retryFailedNarrations(
  tx: Prisma.TransactionClient,
  videoId: string,
  scenes: SavedScene[],
  version: number | null,
) {
  const rows = await narrationsFor(tx, videoId, scenes, version);
  for (const row of rows) if (row?.state === 'FAILED') await resetNarration(tx, row);
}

async function executeNarration(
  db: Prisma.TransactionClient,
  row: DouyinNarration,
  storage: string,
  assertActive: () => Promise<void>,
  getProvider: () => Promise<SpeechProvider | null>,
  signal: AbortSignal,
): Promise<RenderedNarration> {
  const owned = { id: row.id, attemptId: row.attemptId };
  await assertActive();
  const claim = await db.douyinNarration.updateMany({
    where: { ...owned, state: 'QUEUED' },
    data: { state: 'RUNNING' },
  });
  if (!claim.count) throw new DouyinRenderError('分镜配音任务已改变，请重新读取进度。');
  const path = narrationPath(storage, row.attemptId);
  let discard = true;
  try {
    const speechProvider = await getProvider();
    if (row.modelVersion !== null && !speechProvider)
      throw new DouyinRenderError('语音模型配置已更改，请确认音色后重新生成。');
    const rendered = await synthesizeDouyinNarration(row.text, path, { signal, speechProvider });
    await assertActive();
    // Keep the file if the database connection drops during publication.
    discard = false;
    const saved = await db.douyinNarration.updateMany({
      where: { ...owned, state: 'RUNNING' },
      data: {
        state: 'READY',
        captions: rendered.captions.map((caption) => ({ ...caption })),
        error: null,
      },
    });
    discard = !saved.count;
    if (discard) throw new DouyinRenderError('分镜配音任务已改变，请重新读取进度。');
    return rendered;
  } catch (error) {
    const message =
      error instanceof AiProviderError ||
      error instanceof DouyinRenderError ||
      error instanceof HttpException
        ? error.message
        : '分镜配音中断，请检查语音服务和 Worker 后重试。';
    const failed = await db.douyinNarration.updateMany({
      where: { ...owned, state: 'RUNNING' },
      data: { state: 'FAILED', error: message },
    });
    if (failed.count) discard = true;
    throw new DouyinRenderError(message, { cause: error });
  } finally {
    if (discard) await rm(path, { force: true }).catch(() => undefined);
  }
}

export async function resolveNarration(
  db: Prisma.TransactionClient,
  storage: string,
  videoId: string,
  scene: SavedScene,
  modelVersion: number | null,
  speechProvider: SpeechProvider | null,
  assertActive: () => Promise<void>,
  signal: AbortSignal,
): Promise<RenderedNarration> {
  let row = await ensureNarration(db, videoId, scene, modelVersion);
  if (row.state === 'READY') {
    const path = narrationPath(storage, row.attemptId);
    const captions = storedCaptions.safeParse(row.captions);
    if (captions.success && (await stat(path).catch(() => null))?.isFile())
      return { path, captions: captions.data };
    row = await resetNarration(db, row);
  }
  if (row.state === 'FAILED') throw new DouyinRenderError(row.error ?? '分镜配音失败，请重试。');
  return executeNarration(db, row, storage, assertActive, async () => speechProvider, signal);
}

export async function advanceNarration(
  db: Prisma.TransactionClient,
  ai: AiService,
  storage: string,
  assertActive: () => Promise<void>,
) {
  const row = await db.douyinNarration.findFirst({
    where: { state: 'QUEUED' },
    orderBy: { updatedAt: 'asc' },
    include: { video: { select: { scenes: true } } },
  });
  if (!row) return false;
  await assertActive();
  const scenes = narrationScenes(row.videoId, row.video.scenes as DouyinScene[]);
  if (!scenes.some((scene) => narrationKey(scene, row.modelVersion) === row.key)) {
    await db.douyinNarration.updateMany({
      where: { id: row.id, attemptId: row.attemptId, state: 'QUEUED' },
      data: { state: 'FAILED', error: '此分镜的口播稿已修改，请生成新版配音。' },
    });
    return true;
  }
  const controller = new AbortController();
  let checking = false;
  const heartbeat = setInterval(() => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    void assertActive()
      .catch(() => controller.abort())
      .finally(() => {
        checking = false;
      });
  }, 5000);
  try {
    await executeNarration(
      db,
      row,
      storage,
      assertActive,
      () =>
        row.modelVersion === null ? Promise.resolve(null) : ai.speechProvider(row.modelVersion),
      controller.signal,
    );
  } catch (error) {
    if (!(error instanceof DouyinRenderError)) throw error;
  } finally {
    clearInterval(heartbeat);
    controller.abort();
  }
  return true;
}

export async function recoverNarrations(db: Prisma.TransactionClient, storage: string) {
  const interrupted = await db.douyinNarration.findMany({ where: { state: 'RUNNING' } });
  for (const row of interrupted) {
    const stopped = await db.douyinNarration.updateMany({
      where: { id: row.id, attemptId: row.attemptId, state: 'RUNNING' },
      data: { state: 'FAILED', error: '上次配音中断，可能已调用模型。请确认后重试。' },
    });
    if (stopped.count) {
      const path = narrationPath(storage, row.attemptId);
      await Promise.all([
        rm(path, { force: true }),
        rm(douyinRenderWorkPath(path), { force: true, recursive: true }),
      ]).catch(() => undefined);
    }
  }
}
