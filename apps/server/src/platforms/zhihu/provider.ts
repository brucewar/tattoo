import type { ZhihuArticleOptions } from '@tattoo/contracts';
import { z } from 'zod';
import type { PlatformExecutionGuard } from '../draft-adapter';
import { PlatformError } from '../platform-error';
import { uploadArticleImage } from './media';
import { verified, ZhihuTransport, type ZhihuCredentials } from './transport';

export type { ZhihuImage } from './media';
export type { ZhihuCredentials } from './transport';

export type ZhihuArticle = ZhihuArticleOptions & {
  title: string;
  html: string;
};

const receipt = z.object({
  type: z.literal('article'),
  content_token: z.string().regex(/^\d+$/),
  url: z.string(),
});

export class ZhihuProvider {
  private readonly transport: ZhihuTransport;

  constructor(fetcher: typeof fetch = globalThis.fetch) {
    this.transport = new ZhihuTransport(fetcher);
  }

  uploadImage(credentials: ZhihuCredentials, buffer: Buffer, guard?: PlatformExecutionGuard) {
    return uploadArticleImage(this.transport, credentials, buffer, guard);
  }

  async publishArticle(
    credentials: ZhihuCredentials,
    article: ZhihuArticle,
    guard?: PlatformExecutionGuard,
  ) {
    const result = await this.transport.json(
      credentials,
      '/openapi/publish',
      'POST',
      {
        type: 'article',
        confirmed: true,
        confirm_note: 'confirmed by user after local preview',
        content: {
          title: article.title,
          html: article.html,
          comment_permission: article.commentPermission,
          table_of_contents_enabled: article.tableOfContentsEnabled,
          creation_statement: article.creationStatement ?? undefined,
        },
      },
      guard,
    );
    const envelope = verified(z.object({ status: z.number(), data: z.unknown() }), result, true);
    if (envelope.status !== 0)
      throw new PlatformError(
        'ZHIHU_PUBLISH_REJECTED',
        `知乎拒绝发布（状态码 ${envelope.status}）`,
        false,
      );
    const published = verified(receipt, envelope.data, true);
    if (published.url !== `https://zhuanlan.zhihu.com/p/${published.content_token}`)
      throw new PlatformError('ZHIHU_INVALID_RECEIPT', '知乎返回的文章地址与发布凭据不匹配', true);
    return { remoteId: published.content_token, url: published.url };
  }
}
