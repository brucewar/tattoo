import { afterEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildPlatformExportZip } from '../../apps/web/src/components/article/platform-export-archive';
import type { PlatformExportPlan } from '../../apps/web/src/components/article/platform-export';

const imageId = 'c28497b7-fa46-45ba-93a1-9a916da4a14d';
const plan: PlatformExportPlan = {
  platform: 'zhihu',
  title: '测试稿',
  textFileName: 'article.md',
  assets: [{ assetId: imageId, basename: 'images/01-image', role: 'body' }],
  renderText: (paths) => `![示意图](${paths?.get(imageId)})`,
};

afterEach(() => vi.unstubAllGlobals());

describe('正式实例的导出素材请求', () => {
  it('用同源会话取出保存的图片，文中路径可以直接打开包内对应文件', async () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    const fetchImage = vi
      .fn()
      .mockResolvedValue(new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } }));
    vi.stubGlobal('fetch', fetchImage);
    const zip = await buildPlatformExportZip(plan);
    expect(fetchImage).toHaveBeenCalledWith(
      `/api/v1/assets/${imageId}`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(entries['images/01-image.jpg']).toEqual(jpeg);
    expect(strFromU8(entries['article.md']!)).toBe('![示意图](images/01-image.jpg)');
  });

  it('登录过期会通知工作台，服务器返回的 HTML 不能当作图片下载', async () => {
    const callback = vi.fn();
    const target = new EventTarget();
    target.addEventListener('tattoo:unauthorized', callback);
    vi.stubGlobal('window', target);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response('<html>登录</html>', { headers: { 'Content-Type': 'text/html' } }),
        ),
    );
    await expect(buildPlatformExportZip(plan)).rejects.toThrow('请重新登录');
    expect(callback).toHaveBeenCalledOnce();
    await expect(buildPlatformExportZip(plan)).rejects.toThrow('不是可用的 JPG 或 PNG');
  });
});
