import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { DouyinVideo } from '@prisma/client';
import {
  douyinClipRequest,
  douyinEditRequest,
  douyinNarrationRequest,
  type DouyinNarration,
  douyinRenderRequest,
  douyinScript,
  douyinScriptRequest,
  type AiGenerationResult,
  type DocumentNode,
  type DouyinScene,
  type DouyinVideoProject,
  type DouyinClip,
} from '@tattoo/contracts';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AiProviderError, parseGeneratedStoryboard } from '../ai/provider';
import { AiService } from '../ai/service';
import { AssetsService } from '../assets/service';
import type { Config } from '../config';
import { inspectDocument } from '../content/document';
import { Database } from '../database';
import { advanceDouyinClip, clipPath, recoverDouyinClips } from './clip-worker';
import {
  configuredVideoModel,
  requireVideoModel,
  lockProject,
  clipsFor,
  ensureClip,
  promptFor,
  requestClip,
  clipProblem,
} from './clips';
import { DouyinRenderError, douyinRenderWorkPath, renderDouyinVideo } from './render-video';

import {
  advanceNarration,
  configuredSpeechModel,
  identifyNarrationScenes,
  lockSpeechModel,
  narrationPath,
  narrationScenes,
  narrationsFor,
  recoverNarrations,
  requestNarration,
  resolveNarration,
  retryFailedNarrations,
} from './narration';

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(result.error.issues[0]?.message);
  return result.data;
}

function present(
  row: DouyinVideo,
  articleId: string,
  videoModel: DouyinVideoProject['videoModel'],
  speechModel: DouyinVideoProject['speechModel'],
  clips: (DouyinClip | null)[],
  narrations: (DouyinNarration | null)[],
): DouyinVideoProject {
  const url =
    row.state === 'READY' && row.artifactId
      ? `/api/v1/articles/${articleId}/revisions/${row.revisionId}/douyin/files/${row.artifactId}`
      : null;
  return {
    id: row.id,
    articleId,
    revisionId: row.revisionId,
    version: row.version,
    state: row.state,
    title: row.title,
    scenes: narrationScenes(row.id, row.scenes as DouyinScene[]),
    error: row.error,
    mode: row.mode === 'ai' ? 'ai' : 'local',
    renderModelVersion: row.videoModelVersion,
    videoModel,
    renderSpeechModelVersion: row.speechModelVersion,
    speechModel,
    clips,
    narrations,
    previewUrl: url,
    downloadUrl: url ? url + '?download=1' : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class DouyinVideoService {
  private readonly directory: string;
  private readonly storagePath: string;
  constructor(
    private readonly db: Database,
    private readonly ai: AiService,
    private readonly assets: AssetsService,
    @Inject('APP_CONFIG') config: Config,
  ) {
    this.storagePath = config.STORAGE_PATH;
    this.directory = join(config.STORAGE_PATH, 'douyin-videos');
  }

  private async present(row: DouyinVideo, articleId: string) {
    const [model, speechModel] = await Promise.all([
      configuredVideoModel(this.db),
      configuredSpeechModel(this.db),
    ]);
    const scenes = narrationScenes(row.id, row.scenes as DouyinScene[]);
    const [clips, narrations] = await Promise.all([
      model ? clipsFor(this.db, row.id, scenes, model.version) : scenes.map(() => null),
      narrationsFor(this.db, row.id, scenes, speechModel?.version ?? null),
    ]);
    const base = `/api/v1/articles/${articleId}/revisions/${row.revisionId}/douyin`;
    return present(
      row,
      articleId,
      model,
      speechModel,
      clips.map(
        (clip) =>
          clip && {
            state: clip.state,
            model: clip.model,
            taskId: clip.taskId,
            error: clip.error,
            previewUrl: clip.state === 'READY' ? `${base}/clips/${clip.attemptId}` : null,
          },
      ),
      narrations.map(
        (audio) =>
          audio && {
            state: audio.state,
            error: audio.error,
            previewUrl: audio.state === 'READY' ? `${base}/narration/${audio.attemptId}` : null,
          },
      ),
    );
  }

  async get(articleId: string, revisionId: string) {
    const revision = await this.db.revision.findFirst({
      where: { id: revisionId, articleId },
      select: { douyinVideo: true },
    });
    if (!revision) throw new NotFoundException('文章修订不存在');
    return revision.douyinVideo ? this.present(revision.douyinVideo, articleId) : null;
  }

  async generate(articleId: string, revisionId: string, value: unknown) {
    const { requestKey } = parse(douyinScriptRequest, value);
    const row = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'douyin-script:' + revisionId}, 0))`;
      const revision = await tx.revision.findFirst({
        where: { id: revisionId, articleId },
        include: { douyinVideo: { include: { scriptJob: { select: { requestKey: true } } } } },
      });
      if (!revision) throw new NotFoundException('文章修订不存在');
      const existing = revision.douyinVideo;
      if (existing?.scriptJob.requestKey === requestKey) return existing;
      if (existing && existing.state !== 'SCRIPT_FAILED')
        throw new ConflictException('此修订已有口播任务或分镜草稿，请刷新后继续编辑');
      // Old retries must not replace a newer script with an earlier request.
      if (await tx.generationJob.findUnique({ where: { requestKey }, select: { id: true } }))
        throw new ConflictException('此生成请求已使用，请刷新后重试');
      const document = revision.document as DocumentNode;
      const body = (document.content ?? [])
        .map((block) => inspectDocument({ type: 'doc', content: [block] }).text)
        .join('\n');
      const sourceText = [revision.title, revision.digest, body].filter(Boolean).join('\n\n');
      const job = await this.ai.createJob(
        {
          requestKey,
          kind: 'DOUYIN_SCRIPT',
          articleId,
          prompt: '请把以下文章改编成可直接配音和上屏的短视频。',
          sourceText: sourceText.slice(0, 80000).replace(/[\uD800-\uDBFF]$/, ''),
        },
        tx,
      );
      const fields = { scriptJobId: job.id, error: null, state: 'SCRIPT_PENDING' as const };
      return existing
        ? tx.douyinVideo.update({ where: { id: existing.id }, data: fields })
        : tx.douyinVideo.create({ data: { revisionId, ...fields } });
    });
    return this.present(row, articleId);
  }

  async save(articleId: string, revisionId: string, value: unknown) {
    const { version, title, scenes } = parse(douyinEditRequest, value);
    const saved = await this.db.$transaction(async (tx) => {
      const row = await lockProject(tx, articleId, revisionId);
      if (row.version !== version || !['DRAFT', 'READY', 'RENDER_FAILED'].includes(row.state))
        throw new ConflictException('分镜版本或任务状态已改变，请刷新后再保存');
      const identified = identifyNarrationScenes(
        scenes,
        narrationScenes(row.id, row.scenes as DouyinScene[]),
      );
      return tx.douyinVideo.update({
        where: { id: row.id },
        data: { title, scenes: identified, state: 'DRAFT', error: null, version: { increment: 1 } },
      });
    });
    return this.present(saved, articleId);
  }

  async generateClip(articleId: string, revisionId: string, index: number, value: unknown) {
    const { version, requestKey, regenerate } = parse(douyinClipRequest, value);
    const result = await this.db.$transaction(async (tx) => {
      const row = await lockProject(tx, articleId, revisionId);
      if (row.version !== version || !['DRAFT', 'READY', 'RENDER_FAILED'].includes(row.state))
        throw new ConflictException('分镜版本或任务状态已改变，请刷新后再生成镜头');
      const scenes = row.scenes as DouyinScene[];
      if (!Number.isInteger(index) || index < 0 || index >= scenes.length)
        throw new BadRequestException('分镜序号无效');
      const model = await requireVideoModel(tx);
      const attempt = await requestClip(
        tx,
        row.id,
        promptFor(scenes[index]!, index),
        model,
        requestKey,
        !!regenerate,
      );
      if (
        attempt.changed &&
        row.mode === 'ai' &&
        row.state === 'READY' &&
        row.videoModelVersion === model.version
      ) {
        await tx.douyinVideo.update({
          where: { id: row.id },
          data: { state: 'DRAFT', error: null },
        });
      }
      return attempt;
    });
    if (result.obsolete)
      await rm(clipPath(result.obsolete, this.storagePath), { force: true }).catch(() => undefined);
    return this.get(articleId, revisionId);
  }

  async generateNarration(articleId: string, revisionId: string, index: number, value: unknown) {
    const { version, requestKey, regenerate } = parse(douyinNarrationRequest, value);
    const result = await this.db.$transaction(async (tx) => {
      const row = await lockProject(tx, articleId, revisionId);
      if (row.version !== version || !['DRAFT', 'READY', 'RENDER_FAILED'].includes(row.state))
        throw new ConflictException('分镜版本或任务状态已改变，请刷新后再生成配音');
      const scene = narrationScenes(row.id, row.scenes as DouyinScene[])[index];
      if (!scene) throw new BadRequestException('分镜序号无效');
      await lockSpeechModel(tx);
      const model = await configuredSpeechModel(tx);
      const result = await requestNarration(
        tx,
        row.id,
        scene,
        model?.version ?? null,
        requestKey,
        !!regenerate,
      );
      if (result.changed && row.state === 'READY') {
        await tx.douyinVideo.update({
          where: { id: row.id },
          data: { state: 'DRAFT', error: null },
        });
      }
      return result;
    });
    if (result.obsolete)
      await rm(narrationPath(this.storagePath, result.obsolete), { force: true }).catch(
        () => undefined,
      );
    return this.get(articleId, revisionId);
  }

  async narrationFile(articleId: string, revisionId: string, attemptId: string) {
    const narration = await this.db.douyinNarration.findFirst({
      where: { attemptId, state: 'READY', video: { revisionId, revision: { articleId } } },
      select: { id: true },
    });
    if (!narration) throw new NotFoundException('此分镜的配音尚未就绪');
    return narrationPath(this.storagePath, attemptId);
  }

  async render(articleId: string, revisionId: string, value: unknown) {
    const { version, mode = 'local' } = parse(douyinRenderRequest, value);
    const row = await this.db.$transaction(async (tx) => {
      const row = await lockProject(tx, articleId, revisionId);
      if (row.version !== version)
        throw new ConflictException('分镜版本已改变，请刷新后再生成视频');
      if (['RENDER_PENDING', 'RENDERING'].includes(row.state)) {
        if (row.mode === mode) return row;
        throw new ConflictException('本次成片正在生成，请完成后再切换模式');
      }
      if (!['DRAFT', 'RENDER_FAILED', 'READY'].includes(row.state))
        throw new ConflictException('请先生成并保存口播分镜');
      const model = mode === 'ai' ? await requireVideoModel(tx) : null;
      await lockSpeechModel(tx);
      const speechModel = await configuredSpeechModel(tx);
      const speechModelVersion = speechModel?.version ?? null;
      if (
        row.state === 'READY' &&
        row.mode === mode &&
        row.videoModelVersion === (model?.version ?? null) &&
        row.speechModelVersion === speechModelVersion
      )
        return row;
      if (model) {
        const prompts = (row.scenes as DouyinScene[]).map(promptFor);
        const clips = [];
        for (const prompt of prompts) clips.push(await ensureClip(tx, row.id, prompt, model));
        const problem = clipProblem(clips);
        if (problem) throw new ConflictException(problem);
      }
      await retryFailedNarrations(
        tx,
        row.id,
        narrationScenes(row.id, row.scenes as DouyinScene[]),
        speechModelVersion,
      );
      return tx.douyinVideo.update({
        where: { id: row.id },
        data: {
          state: 'RENDER_PENDING',
          mode,
          videoModelVersion: model?.version ?? null,
          speechModelVersion,
          renderId: randomUUID(),
          renderCheckAt: new Date(),
          error: null,
        },
      });
    });
    return this.present(row, articleId);
  }

  async clipFile(articleId: string, revisionId: string, attemptId: string) {
    const clip = await this.db.douyinClip.findFirst({
      where: {
        attemptId,
        state: 'READY',
        video: { revisionId, revision: { articleId } },
      },
      select: { id: true },
    });
    if (!clip) throw new NotFoundException('镜头尚未生成或已更新');
    return clipPath(attemptId, this.storagePath);
  }

  async videoFile(articleId: string, revisionId: string, artifactId: string) {
    const row = await this.db.douyinVideo.findFirst({
      where: { revisionId, revision: { articleId }, artifactId, state: 'READY' },
      select: { title: true },
    });
    if (!row) throw new NotFoundException('视频尚未生成或已更新');
    return { path: this.filePath(artifactId), title: row.title };
  }

  private filePath(artifactId: string) {
    return join(this.directory, artifactId + '.mp4');
  }

  async recover() {
    await recoverDouyinClips(this.db, this.storagePath);
    await recoverNarrations(this.db, this.storagePath);
    // Each attempt owns a distinct file. An interrupted process can never publish a stale render.
    const interrupted = await this.db.douyinVideo.findMany({ where: { state: 'RENDERING' } });
    for (const row of interrupted) {
      const changed = await this.db.douyinVideo.updateMany({
        where: { id: row.id, renderId: row.renderId, state: 'RENDERING' },
        data: {
          state: 'RENDER_FAILED',
          error: '上次视频生成中断，分镜已保留，可重新生成。',
          renderId: null,
        },
      });
      if (changed.count && row.renderId) {
        const file = this.filePath(row.renderId);
        await Promise.all([
          rm(file, { force: true }),
          rm(douyinRenderWorkPath(file), { recursive: true, force: true }),
        ]).catch(() => undefined);
      }
    }
  }

  private async finishScript() {
    const row = await this.db.douyinVideo.findFirst({
      where: {
        state: 'SCRIPT_PENDING',
        scriptJob: { state: { in: ['SUCCEEDED', 'FAILED', 'UNCERTAIN'] } },
      },
      include: { scriptJob: { select: { state: true, result: true, error: true } } },
      orderBy: { updatedAt: 'asc' },
    });
    if (!row) return false;
    const job = row.scriptJob;
    let script;
    if (job.state === 'SUCCEEDED') {
      try {
        const result = job.result as AiGenerationResult | null;
        if (result?.type === 'text') script = parseGeneratedStoryboard(result.text);
      } catch {
        /* Report malformed model output without replacing user edits. */
      }
    }
    await this.db.douyinVideo.updateMany({
      where: { id: row.id, state: 'SCRIPT_PENDING', scriptJobId: row.scriptJobId },
      data: script
        ? { ...script, state: 'DRAFT', version: { increment: 1 }, error: null }
        : {
            state: 'SCRIPT_FAILED',
            error: job.error ?? '模型返回的口播或分镜格式不完整，请重新生成。',
          },
    });
    return true;
  }

  async processNext(assertActive: () => Promise<void>) {
    await assertActive();
    const scriptFinished = await this.finishScript();
    const clipAdvanced = await advanceDouyinClip(this.db, this.ai, assertActive, this.storagePath);
    const narrationAdvanced = await advanceNarration(
      this.db,
      this.ai,
      this.storagePath,
      assertActive,
    );
    const didWork = scriptFinished || clipAdvanced || narrationAdvanced;
    const row = await this.db.douyinVideo.findFirst({
      where: { state: 'RENDER_PENDING', renderCheckAt: { lte: new Date() } },
      include: { revision: { select: { document: true, coverId: true } } },
      orderBy: { updatedAt: 'asc' },
    });
    if (!row || !row.renderId) return didWork;
    const scenes = row.scenes as DouyinScene[];
    let videoPaths: string[] = [];
    if (row.mode === 'ai') {
      const clips = await clipsFor(this.db, row.id, scenes, row.videoModelVersion!);
      const problem =
        clipProblem(clips) ?? (clips.some((c) => !c) ? '镜头任务缺失，请重新生成视频。' : null);
      if (problem || clips.some((c) => c?.state !== 'READY')) {
        await this.db.douyinVideo.updateMany({
          where: { id: row.id, state: 'RENDER_PENDING', renderId: row.renderId },
          data: problem
            ? { state: 'RENDER_FAILED', renderId: null, error: problem }
            : { renderCheckAt: new Date(Date.now() + 3000) },
        });
        return didWork || !!problem;
      }
      videoPaths = clips.map((c) => clipPath(c!.attemptId, this.storagePath));
    }
    const claim = await this.db.douyinVideo.updateMany({
      where: { id: row.id, state: 'RENDER_PENDING', renderId: row.renderId },
      data: { state: 'RENDERING' },
    });
    if (!claim.count) return didWork;
    const owned = { id: row.id, state: 'RENDERING' as const, renderId: row.renderId };
    const output = this.filePath(row.renderId);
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
    let discardOutput = true;
    try {
      const parsed = douyinScript.parse({ title: row.title, scenes: row.scenes });
      const savedScenes = narrationScenes(row.id, parsed.scenes);
      const script = {
        ...parsed,
        scenes: parsed.scenes.map(({ sceneId: _id, ...scene }) => scene),
      };
      let renderScenes;
      if (row.mode === 'ai') {
        renderScenes = script.scenes.map((scene, i) => ({ ...scene, videoPath: videoPaths[i] }));
      } else {
        const ids = inspectDocument(row.revision.document as DocumentNode).assetIds;
        const images = [
          ...new Set(row.revision.coverId ? [row.revision.coverId, ...ids] : ids),
        ].slice(0, script.scenes.length);
        const paths = await Promise.all(
          images.map(async (id) => (await this.assets.getFile(id)).path),
        );
        renderScenes = script.scenes.map((scene, i) => ({
          ...scene,
          ...(paths.length ? { imagePath: paths[i % paths.length] } : {}),
        }));
      }
      await mkdir(this.directory, { recursive: true });
      await assertActive();
      const speechProvider =
        row.speechModelVersion === null
          ? null
          : await this.ai.speechProvider(row.speechModelVersion);
      if (row.speechModelVersion !== null && !speechProvider)
        throw new DouyinRenderError('语音模型配置已移除，请确认配音设置后重新生成。');
      await renderDouyinVideo(
        {
          title: script.title,
          scenes: renderScenes,
          visualMode: row.mode === 'ai' ? 'motion' : 'still',
        },
        output,
        {
          signal: controller.signal,
          speechProvider,
          narrationFor: (index) =>
            resolveNarration(
              this.db,
              this.storagePath,
              row.id,
              savedScenes[index]!,
              row.speechModelVersion,
              speechProvider,
              assertActive,
              controller.signal,
            ),
        },
      );
      await assertActive();
      // A database connection can drop after commit. Keep the file unless ownership is known.
      discardOutput = false;
      const committed =
        (
          await this.db.douyinVideo.updateMany({
            where: owned,
            data: { state: 'READY', artifactId: row.renderId, renderId: null, error: null },
          })
        ).count === 1;
      discardOutput = !committed;
      if (committed && row.artifactId)
        await rm(this.filePath(row.artifactId), { force: true }).catch(() => undefined);
    } catch (error) {
      const message =
        error instanceof DouyinRenderError ||
        error instanceof AiProviderError ||
        error instanceof HttpException
          ? error.message
          : '生成视频失败。请检查源稿配图、可用磁盘空间和 Worker 的语音与 FFmpeg 依赖后重试。';
      const failed = await this.db.douyinVideo.updateMany({
        where: owned,
        data: { state: 'RENDER_FAILED', renderId: null, error: message },
      });
      if (failed.count) discardOutput = true;
    } finally {
      clearInterval(heartbeat);
      controller.abort();
      if (discardOutput) await rm(output, { force: true }).catch(() => undefined);
    }
    return true;
  }
}
