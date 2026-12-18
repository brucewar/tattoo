import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { DouyinClip, Prisma } from '@prisma/client';
import type { DouyinScene } from '@tattoo/contracts';
import { createHash, randomUUID } from 'node:crypto';

export type ClipDb = Prisma.TransactionClient;

export async function configuredVideoModel(db: ClipDb) {
  const row = await db.aiModel.findFirst({
    where: { capability: 'video', configured: true, apiKeyEncrypted: { not: '' } },
    select: { model: true, version: true },
  });
  return row;
}

export async function requireVideoModel(db: ClipDb) {
  // Pin a usable configuration until this transaction has reserved its clip jobs.
  await db.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(hashtextextended('tattoo-ai-model:video', 0))`;
  const model = await configuredVideoModel(db);
  if (!model) throw new BadRequestException('请先到「模型配置」保存视频模型和服务商 API Key');
  return model;
}

export async function lockProject(tx: ClipDb, articleId: string, revisionId: string) {
  // Serialize decisions about a saved script with edits and render claims.
  await tx.$queryRaw`SELECT id FROM "DouyinVideo" WHERE "revisionId" = ${revisionId}::uuid FOR UPDATE`;
  const row = await tx.douyinVideo.findFirst({ where: { revisionId, revision: { articleId } } });
  if (!row) throw new NotFoundException('此修订尚无视频分镜');
  return row;
}

export function promptFor(scene: DouyinScene, index: number) {
  const prompt = scene.motionPrompt?.trim();
  if (!prompt) throw new BadRequestException(`请先填写第 ${index + 1} 镜的画面描述，并保存分镜`);
  return prompt;
}

export function clipKey(version: number, prompt: string) {
  return createHash('sha256')
    .update(JSON.stringify([version, prompt.trim()]))
    .digest('hex');
}

export async function clipsFor(
  db: ClipDb,
  videoId: string,
  scenes: DouyinScene[],
  version: number,
) {
  const keys = scenes.map((s) =>
    s.motionPrompt?.trim() ? clipKey(version, s.motionPrompt) : null,
  );
  const rows = await db.douyinClip.findMany({
    where: { videoId, key: { in: keys.filter((key): key is string => key !== null) } },
  });
  const byKey = new Map(rows.map((c) => [c.key, c]));
  return keys.map((key) => (key ? (byKey.get(key) ?? null) : null));
}

export function ensureClip(
  tx: ClipDb,
  videoId: string,
  prompt: string,
  config: { model: string; version: number },
) {
  const key = clipKey(config.version, prompt);
  return tx.douyinClip.upsert({
    where: { videoId_key: { videoId, key } },
    create: { videoId, key, prompt, model: config.model, modelVersion: config.version },
    update: {},
  });
}

export async function requestClip(
  tx: ClipDb,
  videoId: string,
  prompt: string,
  config: { model: string; version: number },
  requestKey: string,
  regenerate: boolean,
) {
  const clip = await ensureClip(tx, videoId, prompt, config);
  const reserved = await tx.douyinClipRequest.createMany({
    data: [{ requestKey, clipId: clip.id }],
    skipDuplicates: true,
  });
  if (!reserved.count) {
    const previous = await tx.douyinClipRequest.findUniqueOrThrow({ where: { requestKey } });
    if (previous.clipId !== clip.id)
      throw new ConflictException('此请求已用于其他镜头，请刷新后重试');
    return { changed: false, obsolete: null };
  }
  if (!regenerate || !['READY', 'FAILED', 'UNCERTAIN'].includes(clip.state))
    return { changed: false, obsolete: null };
  const resume = clip.state === 'UNCERTAIN' && !!clip.taskId;
  await tx.douyinClip.update({
    where: { id: clip.id },
    data: {
      state: resume ? 'POLLING' : 'QUEUED',
      ...(resume ? {} : { attemptId: randomUUID(), taskId: null }),
      attemptStartedAt: new Date(),
      nextPollAt: new Date(),
      retryCount: 0,
      error: null,
    },
  });
  return { changed: true, obsolete: clip.state === 'READY' ? clip.attemptId : null };
}

export function clipProblem(clips: (DouyinClip | null)[]) {
  const i = clips.findIndex((c) => c?.state === 'FAILED' || c?.state === 'UNCERTAIN');
  return i < 0 ? null : `第 ${i + 1} 镜需要处理：${clips[i]?.error ?? '请检查该镜头后重试'}`;
}
