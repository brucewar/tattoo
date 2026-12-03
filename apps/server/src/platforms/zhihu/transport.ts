import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PlatformExecutionGuard } from '../draft-adapter';
import { PlatformError } from '../platform-error';

export type ZhihuCredentials = { appKey: string; appSecret: string };
export const zhihuOrigin = 'https://openapi.zhihu.com';

export function verified<T>(schema: z.ZodType<T>, value: unknown, publishing = false): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new PlatformError('ZHIHU_INVALID_RESPONSE', '知乎接口返回的数据格式无法确认', publishing);
  return result.data;
}

export class ZhihuTransport {
  constructor(private readonly fetcher: typeof fetch) {}

  async json(
    credentials: ZhihuCredentials,
    path: string,
    method: 'GET' | 'POST' | 'PATCH',
    body: object | undefined,
    guard?: PlatformExecutionGuard,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const logId = randomUUID();
    const signature = createHmac('sha256', credentials.appSecret)
      .update(`app_key:${credentials.appKey}|ts:${timestamp}|logid:${logId}|extra_info:`)
      .digest('base64');
    return this.send(
      zhihuOrigin + path,
      {
        method,
        headers: {
          ...extraHeaders,
          'Content-Type': 'application/json',
          'X-App-Key': credentials.appKey,
          'X-Timestamp': timestamp,
          'X-Log-Id': logId,
          'X-Extra-Info': '',
          'X-Sign': signature,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      guard,
    );
  }

  async send(url: string, options: RequestInit, guard?: PlatformExecutionGuard): Promise<unknown> {
    guard?.assertActive();
    await guard?.beforeRequest?.();
    guard?.assertActive();
    const remaining = Math.min(30_000, (guard?.deadlineAt ?? Infinity) - Date.now());
    if (remaining <= 0) throw new PlatformError('ZHIHU_DEADLINE', '任务已超过执行时限', false);
    const publishing = url === zhihuOrigin + '/openapi/publish';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const response = await this.fetcher(url, {
        ...options,
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        const denied = response.status === 401 || response.status === 403;
        const uncertain = publishing && (response.status >= 500 || response.status === 408);
        throw new PlatformError(
          denied ? 'ZHIHU_PERMISSION_DENIED' : `ZHIHU_HTTP_${response.status}`,
          denied
            ? '知乎拒绝请求，请检查应用凭证与发布权限'
            : `知乎请求失败（HTTP ${response.status}）`,
          uncertain,
        );
      }
      if (options.method === 'PUT') {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      const limit = 256 * 1024;
      const reader = response.body?.getReader();
      if (!reader || Number(response.headers.get('content-length')) > limit)
        throw new PlatformError(
          'ZHIHU_INVALID_RESPONSE',
          '知乎接口响应为空或超出长度上限',
          publishing,
        );
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > limit)
          throw new PlatformError('ZHIHU_INVALID_RESPONSE', '知乎接口响应超出长度上限', publishing);
        chunks.push(item.value);
      }
      try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        throw new PlatformError('ZHIHU_INVALID_RESPONSE', '知乎接口响应无法解析', publishing);
      }
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      // A response can contain signed URLs or credentials. Only report a local error code.
      throw new PlatformError('ZHIHU_TRANSPORT_ERROR', '知乎请求中断或超时', publishing);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
}
