import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ZhihuProvider, type ZhihuArticle } from '../../apps/server/src/platforms/zhihu/provider';

const credentials = { appKey: 'example-author', appSecret: 'test-zhihu-secret' };
const article: ZhihuArticle = {
  title: '我的文章',
  html: '<p>正文</p>',
  commentPermission: 'followee',
  tableOfContentsEnabled: true,
  creationStatement: 'ai_creation',
};
const articleUrl = 'https://zhuanlan.zhihu.com/p/1234567891234567890';
const receipt = {
  status: 0,
  data: { type: 'article', content_token: '1234567891234567890', url: articleUrl },
};
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAD0lEQVR4AQEEAPv/AGmGYwKuAVOPhCGqAAAAAElFTkSuQmCC',
  'base64',
);
const raw = 'https://pic-private.zhihu.com/v2-original.png?key=test';
const original = { primary: raw };
const metadata = { width: 1, height: 1 };
const instant = {
  upload_state: 'UPLOAD_SUCCESS',
  session_key: '123',
  extra_params: { ...metadata, url: original },
};
const transfer = {
  upload_state: 'UPLOADING',
  session_key: '123',
  upload_media: { processes: 'image-process' },
  upload_auth: {
    access_key_id: 'test-id',
    secret_access_key: 'test-oss-secret',
    security_token: 'test-session',
  },
  upload_config: {
    vendor_code: 'ali',
    address: {
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      bucket_name: 'my-images',
      object_name: 'images/test image.png',
    },
  },
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('知乎文章 OpenAPI', () => {
  it('签名与官方协议一致，发布所确认的设置并保留长文章编号', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(receipt));
    const guard = { assertActive: vi.fn(), beforeRequest: vi.fn(async () => {}) };
    const published = await new ZhihuProvider(fetcher).publishArticle(credentials, article, guard);
    expect(guard.beforeRequest).toHaveBeenCalledOnce();
    expect(published).toEqual({ remoteId: receipt.data.content_token, url: articleUrl });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://openapi.zhihu.com/openapi/publish');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    const h = new Headers(init!.headers);
    expect(h.get('x-extra-info')).toBe('');
    expect(h.get('x-app-key')).toBe(credentials.appKey);
    expect(h.get('x-sign')).toBe(
      createHmac('sha256', credentials.appSecret)
        .update(
          'app_key:example-author|ts:' +
            h.get('x-timestamp') +
            '|logid:' +
            h.get('x-log-id') +
            '|extra_info:',
        )
        .digest('base64'),
    );
    expect(JSON.stringify([Array.from(h.entries()), init!.body])).not.toContain(
      credentials.appSecret,
    );
    expect(JSON.parse(String(init!.body))).toEqual({
      type: 'article',
      confirmed: true,
      confirm_note: 'confirmed by user after local preview',
      content: {
        title: article.title,
        html: article.html,
        comment_permission: 'followee',
        table_of_contents_enabled: true,
        creation_statement: 'ai_creation',
      },
    });
  });

  it('没有创作声明时省略对应字段，任务失去执行权后不发请求', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(receipt));
    const provider = new ZhihuProvider(fetcher);
    await provider.publishArticle(credentials, {
      ...article,
      creationStatement: null,
    });
    const content = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)).content;
    expect(content).not.toHaveProperty('creation_statement');
    await expect(
      provider.publishArticle(credentials, article, {
        assertActive() {
          throw new Error('lease lost');
        },
      }),
    ).rejects.toThrow('lease lost');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [response({ status: 1, msg: 'test-zhihu-secret inaccessible' }), false],
    [response({}, 403), false],
    [response({}, 429), false],
    [response({}, 502), true],
    [new Response('<html>'), true],
    [response({ status: 0, data: { ...receipt.data, url: 'https://evil.test/articles/1' } }), true],
    [new Response('x'.repeat(300_000)), true],
  ])('区分平台拒绝与发文结果不确定，错误不泄露凭证', async (reply, uncertain) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply as Response);
    const action = new ZhihuProvider(fetcher).publishArticle(credentials, article);
    await expect(action).rejects.toMatchObject({ uncertain });
    await expect(action).rejects.not.toThrow(credentials.appSecret);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('连接中断不重试发表', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error(credentials.appSecret));
    await expect(
      new ZhihuProvider(fetcher).publishArticle(credentials, article),
    ).rejects.toMatchObject({ code: 'ZHIHU_TRANSPORT_ERROR', uncertain: true });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('知乎文章图片上传', () => {
  it('平台省略图片尺寸时使用原文件尺寸，并将会话标识作为单个 URL 路径段', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({ ...instant, session_key: 'upload:id/2', extra_params: { url: original } }),
      )
      .mockResolvedValueOnce(response({ state: 'failed' }));
    const result = await new ZhihuProvider(fetcher).uploadImage(credentials, png);
    expect(result).toMatchObject(metadata);
    expect(fetcher.mock.calls[1]?.[0]).toBe(
      'https://openapi.zhihu.com/openapi/media/images/upload%3Aid%2F2/watermark',
    );
  });
  it('命中已有图片后读取水印 URL，保留签名查询参数与原图', async () => {
    const wm = 'https://pic1.zhimg.com/v2-watermark.png?token=xyz';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(instant))
      .mockResolvedValueOnce(
        response({
          state: 'success',
          watermark_image_token: 'v2-alternate',
          watermark_image_url: { primary: wm },
        }),
      );
    const image = await new ZhihuProvider(fetcher).uploadImage(credentials, png);
    const hash = createHash('md5').update(png).digest('hex');
    expect(image).toMatchObject({
      mediaKey: 'v2-' + hash,
      url: wm,
      originalUrl: raw,
      watermark: 'watermark',
      watermarkUrl: wm,
      ...metadata,
    });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://openapi.zhihu.com/openapi/media/uploads',
      'https://openapi.zhihu.com/openapi/media/images/123/watermark',
    ]);
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('x-upload-content-hash')).toBe(hash);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toMatchObject({
      template_name: 'image-upload-default',
      media_type: 'image',
      file_extension: '.png',
      file_size: png.length,
    });
  });
  it('用单次临时授权上传实际文件，向知乎提交上传记录后才使用图片', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(transfer))
      .mockResolvedValueOnce(new Response(null))
      .mockResolvedValueOnce(
        response({ upload_results: 'UPLOAD_SUCCESS', media_meta: metadata, media_url: original }),
      )
      .mockResolvedValueOnce(response({ state: 'failed' }));
    const result = await new ZhihuProvider(fetcher).uploadImage(credentials, png);
    expect(result).toMatchObject({
      originalUrl: raw,
      url: raw,
      watermark: 'original',
      watermarkUrl: '',
    });
    const [url, put] = fetcher.mock.calls[1]!;
    expect(url).toBe('https://my-images.oss-cn-hangzhou.aliyuncs.com/images/test%20image.png');
    expect(Buffer.from(put!.body as Uint8Array)).toEqual(png);
    const h = new Headers(put!.headers);
    expect(h.has('x-app-key')).toBe(false);
    expect(h.has('x-sign')).toBe(false);
    const expectedSig = createHmac('sha1', 'test-oss-secret')
      .update(
        [
          'PUT',
          '',
          'image/png',
          h.get('date'),
          'x-oss-security-token:test-session',
          '/my-images/images/test image.png',
        ].join('\n'),
      )
      .digest('base64');
    expect(h.get('authorization')).toBe('OSS test-id:' + expectedSig);
    const [commitUrl, patch] = fetcher.mock.calls[2]!;
    expect(commitUrl).toBe('https://openapi.zhihu.com/openapi/media/uploads/123');
    expect(patch!.method).toBe('PATCH');
    expect(JSON.parse(String(patch!.body))).toEqual({
      media_type: 'image',
      client_upload_state: 'UPLOAD_SUCCESS',
      processes: 'image-process',
    });
  });
  it('忽略跨域地址前停止，不向其他站点发送素材、签名或临时密钥', async () => {
    for (const body of [
      {
        ...transfer,
        upload_config: {
          ...transfer.upload_config,
          address: { ...transfer.upload_config.address, endpoint: 'https://arbitrary.test' },
        },
      },
      { ...transfer, upload_media: { commit_address: 'https://arbitrary.test/callback' } },
      {
        ...instant,
        extra_params: { ...metadata, url: { primary: 'https://arbitrary.test/private' } },
      },
    ]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(body));
      await expect(new ZhihuProvider(fetcher).uploadImage(credentials, png)).rejects.toMatchObject({
        uncertain: false,
      });
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });
  it('上传失败向知乎报告素材失败，不发送文章', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(transfer))
      .mockResolvedValueOnce(response({}, 403))
      .mockResolvedValueOnce(response({}));
    await expect(new ZhihuProvider(fetcher).uploadImage(credentials, png)).rejects.toMatchObject({
      uncertain: false,
    });
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]!.body)).client_upload_state).toBe(
      'UPLOAD_FAIL',
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
