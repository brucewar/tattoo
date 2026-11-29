import { strToU8, Zip, ZipPassThrough } from 'fflate';
import type { Revision } from '@tattoo/contracts';
import type { ExportAsset, ExportPlatform, PlatformExportPlan } from './platform-export';
import { isDemo } from '../../demo/mode';
import { demoAssetUrl } from '../../demo/assets';

export const exportZipFilename = (revision: Pick<Revision, 'version'>, platform: ExportPlatform) =>
  `tattoo-${platform}-v${revision.version}.zip`;

async function readImage(asset: ExportAsset, signal?: AbortSignal) {
  const kind = asset.role === 'cover' ? '封面' : '正文图片';
  const label = `${kind}（${asset.basename}）`;
  const url = isDemo
    ? demoAssetUrl(asset.assetId)
    : `/api/v1/assets/${encodeURIComponent(asset.assetId)}`;
  if (!url) throw new Error(`${label}缺失，请检查所选修订的图片。`);
  const timeout = AbortSignal.timeout(30000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetch(url, {
      signal: requestSignal,
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (response.status === 401 && !isDemo) {
      window.dispatchEvent(new Event('tattoo:unauthorized'));
      throw new Error('请重新登录后下载图片。');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(
      `${label}读取失败，请检查图片后重试。${error instanceof Error ? error.message : ''}`,
    );
  }
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return { path: `${asset.basename}.jpg`, bytes };
  if (
    mime === 'image/png' &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
  )
    return { path: `${asset.basename}.png`, bytes };
  throw new Error(`${label}不是可用的 JPG 或 PNG 图片，请检查素材。`);
}

export async function buildPlatformExportZip(plan: PlatformExportPlan, signal?: AbortSignal) {
  // Store JPEG/PNG without recompression. Read one asset at a time so that larger
  // articles do not require a second full archive-sized JS buffer during packing.
  const parts: Blob[] = [];
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    parts.push(new Blob([new Uint8Array(bytes)]));
  });
  function append(name: string, bytes: Uint8Array) {
    const file = new ZipPassThrough(name);
    zip.add(file);
    file.push(bytes, true);
  }
  const paths = new Map<string, string>();
  try {
    for (const asset of plan.assets) {
      signal?.throwIfAborted();
      const { path, bytes } = await readImage(asset, signal);
      paths.set(asset.assetId, path);
      append(path, bytes);
    }
    signal?.throwIfAborted();
    append(plan.textFileName, strToU8(plan.renderText(paths)));
    zip.end();
    return new Blob(parts, { type: 'application/zip' });
  } catch (error) {
    zip.terminate();
    throw error;
  }
}
