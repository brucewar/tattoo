import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { z } from 'zod';
import { AiProviderError, openModelMedia, responseBytes } from './provider';

export const videoTaskId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/);
const clipLimit = 128 * 1024 * 1024;
const taskResponse = z.object({
  id: videoTaskId,
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired']),
  content: z.object({ video_url: z.string().max(12000).nullish() }).nullish(),
});
export type VideoTaskResult =
  | { status: 'pending' }
  | { status: 'succeeded'; url: string }
  | { status: 'failed' | 'uncertain'; error: string };

function deadline(signal: AbortSignal | undefined, milliseconds: number) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export abstract class VideoProvider {
  protected abstract readonly serviceName: string;
  readonly #apiKey: string;
  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    readonly version: number,
    apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.#apiKey = apiKey;
  }

  /** Submitting is billable. Any lost/ambiguous response must not trigger an automatic resubmission. */
  abstract createTask(prompt: string, signal?: AbortSignal): Promise<string>;
  abstract getTask(id: string, signal?: AbortSignal): Promise<VideoTaskResult>;

  protected async request(
    path: string,
    body: object | undefined,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const creating = body !== undefined;
    let response: Response;
    try {
      response = await this.fetcher(this.baseUrl + path, {
        method: creating ? 'POST' : 'GET',
        redirect: 'error',
        signal: deadline(signal, 30000),
        headers: {
          Authorization: 'Bearer ' + this.#apiKey,
          Accept: 'application/json',
          ...(creating ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(creating ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new AiProviderError(
        creating
          ? `视频创建请求超时或中断，请先核对${this.serviceName}任务记录。`
          : `查询${this.serviceName}视频任务失败，请稍后重试。`,
        creating,
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const message =
        response.status === 401 || response.status === 403
          ? `${this.serviceName}拒绝访问，请检查视频模型的 API Key 与模型权限`
          : response.status === 429
            ? `${this.serviceName}视频服务限流或额度不足，请稍后重试`
            : response.status === 404 && !creating
              ? `${this.serviceName}视频任务不存在或已过期`
              : `${this.serviceName}视频服务返回 HTTP ${response.status}，请检查模型和请求配置`;
      throw new AiProviderError(
        message,
        creating && (response.status >= 500 || response.status === 408),
      );
    }
    try {
      return JSON.parse((await responseBytes(response, 256 * 1024)).toString('utf8'));
    } catch {
      throw new AiProviderError(
        creating
          ? `视频创建响应不完整，请核对${this.serviceName}任务记录。`
          : `无法读取${this.serviceName}视频任务状态，请稍后重试。`,
        creating,
      );
    }
  }

  /** Persist the full clip without exposing a signed URL or partial output to the browser. */
  async download(url: string, outputPath: string, signal?: AbortSignal): Promise<void> {
    const timeout = deadline(signal, 120000);
    const response = await openModelMedia(
      url,
      this.baseUrl,
      timeout,
      'video/mp4, video/quicktime, application/octet-stream',
    );
    const temporary = outputPath + '.part-' + randomUUID();
    let file;
    try {
      if (Number(response.headers['content-length']) > clipLimit)
        throw new AiProviderError('生成的视频片段超过 128 MiB');
      file = await open(temporary, 'wx', 0o600);
      let bytes = 0;
      const header = Buffer.alloc(12);
      for await (const chunk of response) {
        const data = Buffer.from(chunk);
        if (bytes < header.length)
          data.copy(header, bytes, 0, Math.min(data.length, header.length - bytes));
        bytes += data.length;
        if (bytes > clipLimit) throw new AiProviderError('生成的视频片段超过 128 MiB');
        if (bytes >= header.length && header.toString('ascii', 4, 8) !== 'ftyp')
          throw new AiProviderError('生成的片段不是可用的 MP4/MOV 视频');
        await file.writeFile(data);
      }
      if (bytes < header.length) throw new AiProviderError('视频服务返回的片段不完整');
      await file.close();
      timeout.throwIfAborted();
      await link(temporary, outputPath);
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError('下载或保存视频片段失败，请检查链接有效期和磁盘空间。');
    } finally {
      response.destroy();
      if (file) {
        await file.close().catch(() => undefined);
        await unlink(temporary).catch(() => undefined);
      }
    }
  }
}

const arkTasksPath = '/contents/generations/tasks';

export class ArkVideoProvider extends VideoProvider {
  protected readonly serviceName = '方舟';

  async createTask(prompt: string, signal?: AbortSignal): Promise<string> {
    if (!prompt.trim() || prompt.length > 6000)
      throw new AiProviderError('请填写 6000 字符以内的镜头提示词');
    const value = await this.request(
      arkTasksPath,
      {
        model: this.model,
        content: [{ type: 'text', text: prompt.trim() }],
        ratio: '9:16',
        duration: 5,
        resolution: '720p',
      },
      signal,
    );
    const parsed = z.object({ id: videoTaskId }).safeParse(value);
    if (!parsed.success)
      throw new AiProviderError('视频服务已响应，但未取回有效任务编号，请核对方舟任务记录', true);
    return parsed.data.id;
  }

  async getTask(id: string, signal?: AbortSignal): Promise<VideoTaskResult> {
    if (!videoTaskId.safeParse(id).success) throw new AiProviderError('视频服务任务编号无效');
    const result = taskResponse.safeParse(
      await this.request(arkTasksPath + '/' + id, undefined, signal),
    );
    if (!result.success || result.data.id !== id)
      throw new AiProviderError('视频服务返回的任务信息无效');
    const { status, content } = result.data;
    if (status === 'queued' || status === 'running') return { status: 'pending' };
    if (status === 'succeeded') {
      if (!content?.video_url) throw new AiProviderError('视频服务已完成，但未返回成片下载地址');
      return { status: 'succeeded', url: content.video_url };
    }
    const messages = {
      failed: '方舟视频生成失败，请在方舟控制台查看任务记录并检查分镜提示词。',
      cancelled: '方舟视频任务已取消。',
      expired: '方舟视频任务已过期。',
    };
    return { status: 'failed', error: messages[status] };
  }
}
