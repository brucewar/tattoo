import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArkVideoProvider } from '../../apps/server/src/ai/video-provider';

const sample = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom\0\0\0\0isomiso2')]);
const key = 'mock-video-key-only';
const close: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(close.splice(0).map((fn) => fn()));
});

describe('火山方舟视频任务', () => {
  it('用视频模型创建和查询竖屏任务，签名下载不携带 API Key，完整文件才可见', async () => {
    const requests: Array<{ path: string; method?: string; auth?: string; body: unknown }> = [];
    const folder = await mkdtemp(join(tmpdir(), 'tattoo-ark-unit-'));
    close.push(() => rm(folder, { recursive: true, force: true }));
    const json = async (request: IncomingMessage) => {
      const parts = [];
      for await (const chunk of request) parts.push(Buffer.from(chunk));
      return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : null;
    };
    let origin = '';
    let queried = false;
    const server = createServer(async (request, response) => {
      requests.push({
        path: request.url!,
        method: request.method,
        auth: request.headers.authorization,
        body: await json(request),
      });
      if (request.url?.startsWith('/clip.mp4?')) response.end(sample);
      else if (request.method === 'POST') response.end('{"id":"cgt-test-id"}');
      else {
        response.end(
          JSON.stringify({
            id: 'cgt-test-id',
            status: queried ? 'succeeded' : 'running',
            content: { video_url: queried ? origin + '/clip.mp4?signature=private' : null },
          }),
        );
        queried = true;
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    close.push(
      () =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No address');
    origin = 'http://127.0.0.1:' + address.port;
    const provider = new ArkVideoProvider(origin + '/api/v3', 'my-model', 4, key);
    const id = await provider.createTask('风吹过草地，镜头慢慢向前。');
    expect(await provider.getTask(id)).toEqual({ status: 'pending' });
    const ready = await provider.getTask(id);
    expect(ready.status).toBe('succeeded');
    if (ready.status !== 'succeeded') throw Error('No clip');
    const output = join(folder, 'clip.mp4');
    await provider.download(ready.url, output);
    expect(await readFile(output)).toEqual(sample);
    await writeFile(output, '保留已有成片');
    await expect(provider.download(ready.url, output)).rejects.toThrow();
    expect(await readFile(output, 'utf8')).toBe('保留已有成片');
    expect(await readdir(folder)).toEqual(['clip.mp4']);
    expect(requests[0]).toEqual({
      path: '/api/v3/contents/generations/tasks',
      method: 'POST',
      auth: 'Bearer ' + key,
      body: {
        model: 'my-model',
        ratio: '9:16',
        duration: 5,
        resolution: '720p',
        content: [{ type: 'text', text: '风吹过草地，镜头慢慢向前。' }],
      },
    });
    expect(requests[1]).toMatchObject({
      path: '/api/v3/contents/generations/tasks/cgt-test-id',
      method: 'GET',
      auth: 'Bearer ' + key,
    });
    expect(requests.at(-1)?.auth).toBeUndefined();
    expect(JSON.stringify(provider)).not.toContain(key);
  });

  it('网络中断或取不到任务编号时标记创建结果待核对，并且不自动提交第二次', async () => {
    const call = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(key))
      .mockResolvedValueOnce(Response.json({ id: '../wrong' }))
      .mockResolvedValueOnce(new Response('', { status: 401 }));
    const provider = new ArkVideoProvider('https://ark.example/api/v3', 'm', 1, key, call);
    await expect(provider.createTask('镜头')).rejects.toMatchObject({ uncertain: true });
    expect(call).toHaveBeenCalledTimes(1);
    await expect(provider.createTask('镜头')).rejects.toMatchObject({ uncertain: true });
    await expect(provider.createTask('镜头')).rejects.toMatchObject({ uncertain: false });
    expect(call).toHaveBeenCalledTimes(3);
  });

  it.each(['failed', 'cancelled', 'expired'])(
    '返回终态 %s 而不暴露供应商消息或密钥',
    async (status) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ id: 'id1', status, error: { message: key } }));
      const result = await new ArkVideoProvider(
        'https://ark.example/api/v3',
        'm',
        1,
        key,
        fetcher,
      ).getTask('id1');
      expect(result.status).toBe('failed');
      expect(JSON.stringify(result)).not.toContain(key);
    },
  );

  it('拒绝不匹配的任务编号和第三方内网视频地址', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: 'unexpected', status: 'running' }));
    const provider = new ArkVideoProvider('https://ark.example/api/v3', 'm', 1, key, fetcher);
    await expect(provider.getTask('../untrusted')).rejects.toThrow('编号无效');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(provider.getTask('id1')).rejects.toThrow('任务信息无效');
    await expect(provider.download('https://127.0.0.1/private', 'ignored.mp4')).rejects.toThrow(
      '本地或私有网络',
    );
  });

  it('错误格式和超限长度丢弃临时文件', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tattoo-ark-invalid-'));
    close.push(() => rm(folder, { recursive: true, force: true }));
    const server = createServer((req, res) => {
      if (req.url === '/big') res.setHeader('content-length', String(129 * 1024 * 1024));
      res.end('<html>invalid video</html>');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    close.push(
      () =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No address');
    const origin = 'http://127.0.0.1:' + address.port;
    const provider = new ArkVideoProvider(origin + '/api/v3', 'm', 1, key);
    await expect(provider.download(origin + '/invalid', join(folder, 'bad.mp4'))).rejects.toThrow(
      '不是可用',
    );
    await expect(provider.download(origin + '/big', join(folder, 'big.mp4'))).rejects.toThrow(
      '128 MiB',
    );
    expect(await readdir(folder)).toEqual([]);
  });
});
