import { createHash, createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { z } from 'zod';
import type { PlatformExecutionGuard } from '../draft-adapter';
import { PlatformError } from '../platform-error';
import { verified, zhihuOrigin, type ZhihuCredentials, type ZhihuTransport } from './transport';

export type ZhihuImage = {
  mediaKey: string;
  url: string;
  originalUrl: string;
  width: number;
  height: number;
  watermark: 'original' | 'watermark';
  watermarkUrl: string;
};

const text = z.string().min(1);
const cdnUrl = text.refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname.endsWith('.zhimg.com') || url.hostname.endsWith('.zhihu.com'))
    );
  } catch {
    return false;
  }
});
const mediaUrl = z.object({ primary: cdnUrl });
const dimensions = z.object({
  width: z.coerce.number().int().nonnegative().optional(),
  height: z.coerce.number().int().nonnegative().optional(),
});
const uploaded = z.object({
  upload_results: z.literal('UPLOAD_SUCCESS'),
  media_url: mediaUrl,
  media_meta: dimensions.nullish(),
});
const instant = dimensions.extend({ url: mediaUrl });
const session = z.object({
  upload_state: text,
  session_key: text.refine((key) => key !== '.' && key !== '..'),
});
const transfer = z.object({
  upload_auth: z.object({ access_key_id: text, secret_access_key: text, security_token: text }),
  upload_config: z.object({
    vendor_code: z.literal('ali'),
    address: z.object({
      endpoint: text,
      bucket_name: text.regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
      object_name: text,
      is_cname: z.boolean().optional(),
    }),
  }),
  upload_media: z
    .object({ processes: z.string().nullish(), commit_address: z.string().nullish() })
    .optional(),
});

function invalidUpload(): never {
  throw new PlatformError('ZHIHU_IMAGE_UPLOAD', '知乎返回了无效的图片上传信息', false);
}

// Only the temporary OSS credentials may leave the OpenAPI origin. Sign the
// original object key; encode its segments separately for the HTTP URL.
function signedOssPut(data: z.infer<typeof transfer>, contentType: string) {
  const {
    endpoint,
    bucket_name: bucket,
    object_name: key,
    is_cname: cname,
  } = data.upload_config.address;
  let host: URL;
  try {
    host = new URL(endpoint.includes('://') ? endpoint : 'https://' + endpoint);
  } catch {
    return invalidUpload();
  }
  const officialCname =
    host.hostname.endsWith('.zhimg.com') || host.hostname.endsWith('.zhihu.com');
  const publicOss = /^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(host.hostname);
  if (
    !(publicOss || (cname && officialCname)) ||
    host.protocol !== 'https:' ||
    host.username ||
    host.password ||
    host.port ||
    host.pathname !== '/' ||
    host.search ||
    host.hash ||
    key.split('/').some((s) => !s || s === '.' || s === '..') ||
    /[\\\r\n]/.test(key)
  )
    invalidUpload();
  const { access_key_id: id, secret_access_key: secret, security_token: token } = data.upload_auth;
  const date = new Date().toUTCString();
  const canonical = [
    'PUT',
    '',
    contentType,
    date,
    'x-oss-security-token:' + token,
    '/' + bucket + '/' + key,
  ].join('\n');
  const signature = createHmac('sha1', secret).update(canonical).digest('base64');
  const hostname = cname ? host.hostname : bucket + '.' + host.hostname;
  return {
    url: 'https://' + hostname + '/' + key.split('/').map(encodeURIComponent).join('/'),
    headers: {
      Authorization: 'OSS ' + id + ':' + signature,
      Date: date,
      'Content-Type': contentType,
      'x-oss-security-token': token,
    },
  };
}

async function selectWatermark(
  transport: ZhihuTransport,
  credentials: ZhihuCredentials,
  sessionKey: string,
  original: ZhihuImage,
  guard?: PlatformExecutionGuard,
): Promise<ZhihuImage> {
  const deadline = Math.min(Date.now() + 30_000, guard?.deadlineAt ?? Infinity);
  const schema = z.object({
    state: text,
    watermark_image_token: z.string().optional(),
    watermark_image_url: mediaUrl.nullish(),
  });
  while (Date.now() < deadline) {
    let result;
    try {
      result = verified(
        schema,
        await transport.json(
          credentials,
          '/openapi/media/images/' + encodeURIComponent(sessionKey) + '/watermark',
          'GET',
          undefined,
          guard,
          { 'X-Media-Scene-Name': 'article' },
        ),
      );
    } catch (error) {
      // As in Zhihu's uploader, the committed original remains usable when
      // additional watermark processing fails. Task guard failures must propagate.
      if (
        error instanceof PlatformError &&
        (error.code === 'ZHIHU_TRANSPORT_ERROR' ||
          error.code === 'ZHIHU_INVALID_RESPONSE' ||
          error.code === 'ZHIHU_PERMISSION_DENIED' ||
          error.code.startsWith('ZHIHU_HTTP_'))
      )
        return original;
      throw error;
    }
    if (
      result.state === 'success' &&
      result.watermark_image_token &&
      result.watermark_image_token !== original.mediaKey &&
      result.watermark_image_url
    ) {
      return {
        ...original,
        url: result.watermark_image_url.primary,
        watermark: 'watermark',
        watermarkUrl: result.watermark_image_url.primary,
      };
    }
    if (result.state !== 'processing') break;
    await delay(500);
  }
  return original;
}

export async function uploadArticleImage(
  transport: ZhihuTransport,
  credentials: ZhihuCredentials,
  buffer: Buffer,
  guard?: PlatformExecutionGuard,
): Promise<ZhihuImage> {
  const metadata = await sharp(buffer)
    .metadata()
    .catch(() => undefined);
  if (
    !metadata ||
    (metadata.format !== 'jpeg' && metadata.format !== 'png') ||
    !metadata.width ||
    !metadata.height ||
    Math.max(metadata.width, metadata.height) > 16_384 ||
    metadata.width * metadata.height > 200_000_000 ||
    buffer.length > 30 * 1024 * 1024
  )
    throw new PlatformError('ZHIHU_IMAGE_INVALID', '图片格式或尺寸超出知乎支持范围', false);
  const contentType = 'image/' + metadata.format;
  const ext = metadata.format === 'jpeg' ? '.jpg' : '.png';
  const hash = createHash('md5').update(buffer).digest('hex');
  const headers = { 'X-Media-Scene-Name': 'article', 'X-Media-Upload-Platform': 'web' };
  const applied = await transport.json(
    credentials,
    '/openapi/media/uploads',
    'POST',
    {
      media_type: 'image',
      template_name: 'image-upload-default',
      file_extension: ext,
      file_name: hash + ext,
      file_size: buffer.length,
    },
    guard,
    { ...headers, 'X-Upload-Content-Type': contentType, 'X-Upload-Content-Hash': hash },
  );
  const info = verified(session, applied);
  let image;
  if (info.upload_state === 'UPLOAD_SUCCESS') {
    image = verified(z.object({ extra_params: instant }), applied).extra_params;
  } else if (info.upload_state === 'UPLOADING') {
    const upload = verified(transfer, applied);
    const commitPath = '/openapi/media/uploads/' + encodeURIComponent(info.session_key);
    const commitAddress = upload.upload_media?.commit_address;
    if (commitAddress && commitAddress !== zhihuOrigin + commitPath) invalidUpload();
    const put = signedOssPut(upload, contentType);
    const commitHeaders = { ...headers, 'X-Security-Token': upload.upload_auth.security_token };
    const commit = (state: 'UPLOAD_SUCCESS' | 'UPLOAD_FAIL') =>
      transport.json(
        credentials,
        commitPath,
        'PATCH',
        {
          media_type: 'image',
          client_upload_state: state,
          processes: upload.upload_media?.processes || undefined,
        },
        guard,
        commitHeaders,
      );
    try {
      await transport.send(
        put.url,
        { method: 'PUT', headers: put.headers, body: new Uint8Array(buffer) },
        guard,
      );
    } catch (error) {
      if (error instanceof PlatformError && error.code !== 'ZHIHU_DEADLINE')
        await commit('UPLOAD_FAIL').catch(() => undefined);
      throw error;
    }
    const result = verified(uploaded, await commit('UPLOAD_SUCCESS'));
    image = { ...result.media_meta, url: result.media_url };
  } else {
    throw new PlatformError('ZHIHU_IMAGE_REJECTED', '知乎拒绝了本次图片上传', false);
  }
  const original: ZhihuImage = {
    mediaKey: 'v2-' + hash,
    originalUrl: image.url.primary,
    url: image.url.primary,
    width: image.width || metadata.width,
    height: image.height || metadata.height,
    watermark: 'original',
    watermarkUrl: '',
  };
  return selectWatermark(transport, credentials, info.session_key, original, guard);
}
