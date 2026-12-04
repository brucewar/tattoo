import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Article, DouyinVideoProject } from '@tattoo/contracts';
import { startArkMotionFixture } from '../helpers/ark-motion-fixture';

test.skip(
  process.env.TATTOO_E2E_TEST_MODE !== '1' || !process.env.TATTOO_E2E_AI_BASE_URL,
  '需要隔离的测试 API、Worker 和本地模型服务',
);

test('真实 API 和 Worker 使用模拟方舟完成逐镜生成、复用、替换、预览和下载', async ({
  request,
  baseURL,
}, info) => {
  test.setTimeout(600000);
  const directory = await mkdtemp(join(tmpdir(), 'tattoo-ark-fixture-'));
  const ark = await startArkMotionFixture(directory);
  const headers = { Origin: new URL(baseURL!).origin, 'X-Tattoo-Request': '1' };
  async function api<T>(method: string, path: string, data?: unknown): Promise<T> {
    const response = await request.fetch(path, { method, headers, data });
    if (!response.ok())
      throw new Error(
        method + ' ' + path + ' ' + response.status() + ' ' + (await response.text()),
      );
    return (await response.json()).data as T;
  }
  try {
    await api('POST', '/api/v1/auth/login', {
      email: process.env.TATTOO_E2E_EMAIL,
      password: process.env.TATTOO_E2E_PASSWORD,
    });
    await api('PUT', '/api/v1/ai/models/text', {
      protocol: 'chat-completions',
      baseUrl: process.env.TATTOO_E2E_AI_BASE_URL,
      model: 'storyboard-fixture',
    });
    await api('PUT', '/api/v1/ai/models/video', {
      protocol: 'ark-video',
      baseUrl: ark.baseUrl,
      model: 'fixture-ark-motion',
      apiKey: ark.secret,
    });
    const article = await api<Article>('POST', '/api/v1/articles', {
      title: '月升时，试试这两个景别',
      author: 'Tattoo 验收',
      digest: '用月面近景交代纹理，再用山脊远景交代位置。',
      sourceUrl: '',
      coverId: null,
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: '一段月升短片可以从两个景别讲起。近景拍月面的纹理，控制亮度以留下阴影。远景把山脊和云层收入画面，让观众看到月亮在哪里升起。',
              },
            ],
          },
        ],
      },
    });
    const route = `/api/v1/articles/${article.id}/revisions/${article.revisionId}/douyin`;
    const current = () => api<DouyinVideoProject>('GET', route);
    async function until(label: string, predicate: (p: DouyinVideoProject) => boolean) {
      let value: DouyinVideoProject;
      await expect
        .poll(
          async () => {
            value = await current();
            if (value.state === 'SCRIPT_FAILED' || value.state === 'RENDER_FAILED')
              throw new Error(label + '：' + value.state + ' ' + value.error);
            return predicate(value);
          },
          { message: label, timeout: 210000, intervals: [300, 800, 1500] },
        )
        .toBe(true);
      return value!;
    }
    const edit = (p: DouyinVideoProject) =>
      api<DouyinVideoProject>('PATCH', route, {
        version: p.version,
        title: p.title,
        scenes: p.scenes,
      });
    const generate = (p: DouyinVideoProject, index: number, key = randomUUID()) =>
      api<DouyinVideoProject>('POST', route + '/scenes/' + index + '/generate', {
        version: p.version,
        requestKey: key,
        regenerate: false,
      });
    const ready = (i: number) => (p: DouyinVideoProject) => p.clips?.[i]?.state === 'READY';
    await api('POST', route + '/script', { requestKey: randomUUID() });
    let project = await until('文本模型从文章修订生成脚本', (p) => p.state === 'DRAFT');
    expect(project.scenes.length).toBeGreaterThanOrEqual(2);
    expect(project.scenes.every((scene) => !!scene.motionPrompt?.trim())).toBe(true);
    project.title = '月升时的两个景别（模拟片源）';
    const cool = '夜蓝色天空，月亮沿着山脊向右上方移动，薄云轻轻掠过。';
    const wide = '远景，深蓝色夜空下的山脊剪影，月亮从山后慢慢升起。';
    const warm = '暖金月面特写，保持月面纹理清晰，云层从左向右滑过。';
    project.scenes = [
      { narration: '先看看月亮。', visual: '近景 · 月面的纹理', motionPrompt: cool },
      {
        narration: '把镜头拉远，让山脊交代月亮的位置。',
        visual: '远景 · 月升的方向',
        motionPrompt: wide,
      },
    ];
    project = await edit(project);
    const key = randomUUID();
    await Promise.all([generate(project, 0, key), generate(project, 0, key)]);
    project = await until('一次提交只生成一个付费镜头', ready(0));
    const before = project.clips![0]!.previewUrl!;
    const firstMovie = await request.get(before);
    expect(firstMovie.ok()).toBe(true);
    expect(ark.requests).toHaveLength(1);
    expect(ark.requests[0]?.prompt).toContain(cool);
    expect(ark.requests[0]?.polls).toBeGreaterThanOrEqual(2);
    expect((await fetch(new URL(before, baseURL))).status).toBe(401);
    project.scenes[0]!.narration = '调暗一点，月面就有了明暗和纹理。';
    project = await edit(project);
    expect(project.clips?.[0]?.previewUrl).toBe(before);
    expect(ark.requests).toHaveLength(1);
    await generate(project, 1);
    project = await until('第二个镜头生成完成', ready(1));
    const unaffected = project.clips![1]!.previewUrl;
    expect(ark.requests).toHaveLength(2);
    project.scenes[0]!.motionPrompt = warm;
    project = await edit(project);
    expect(project.clips?.[0]?.previewUrl ?? null).toBeNull();
    expect(project.clips?.[1]?.previewUrl).toBe(unaffected);
    const compose = { version: project.version, mode: 'ai' };
    await Promise.all([
      api('POST', route + '/render', compose),
      api('POST', route + '/render', compose),
    ]);
    project = await until('补齐更改的镜头并生成整片', (p) => p.state === 'READY');
    expect(ark.requests).toHaveLength(3);
    expect(ark.requests.filter((task) => task.prompt.includes(warm))).toHaveLength(1);
    expect(ark.requests.filter((task) => task.prompt.includes(wide))).toHaveLength(1);
    expect(project.clips?.[1]?.previewUrl).toBe(unaffected);
    const selected = project.clips![0]!.previewUrl!;
    expect(selected).not.toBe(before);
    expect((await (await request.get(selected)).body()).equals(await firstMovie.body())).toBe(
      false,
    );
    await test.step('下载与登录后的视频预览为相同的有声动态 MP4', async () => {
      const preview = await request.get(project.previewUrl!);
      expect(preview.ok()).toBe(true);
      expect(preview.headers()['content-type']).toContain('video/mp4');
      const range = await request.get(project.previewUrl!, { headers: { Range: 'bytes=0-31' } });
      expect(range.status()).toBe(206);
      expect((await range.body()).length).toBe(32);
      const download = await request.get(project.downloadUrl!);
      expect(download.headers()['content-disposition']).toMatch(/attachment/);
      const file = await download.body();
      expect(file.equals(await preview.body())).toBe(true);
      const saved = info.outputPath('tattoo-douyin-motion-mock.mp4');
      await writeFile(saved, file);
      const streams = JSON.parse(
        execFileSync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_name,width,height,duration',
            '-of',
            'json',
            saved,
          ],
          { encoding: 'utf8', windowsHide: true },
        ),
      ).streams;
      expect(streams[0]).toMatchObject({ codec_name: 'h264', width: 1080, height: 1920 });
      expect(streams[1]?.codec_name).toBe('aac');
      expect(Number(streams[1]?.duration)).toBeGreaterThan(2);
      const frames = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          saved,
          '-an',
          '-vf',
          'fps=4,crop=iw:ih/3:0:ih/3,scale=120:72',
          '-f',
          'framemd5',
          'pipe:1',
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      const digests = frames
        .split('\n')
        .filter((s) => /^\s*0,/.test(s))
        .map((s) => s.split(',').at(-1)!.trim());
      expect(new Set(digests).size).toBeGreaterThan(5);
      await info.attach('方舟模拟片源验收', { path: saved, contentType: 'video/mp4' });
      await info.attach('成片校验', {
        body: JSON.stringify(
          {
            source: '本地模拟方舟，动态绘制片源',
            streams,
            distinctFrames: new Set(digests).size,
            sha256: createHash('sha256').update(file).digest('hex'),
          },
          null,
          2,
        ),
        contentType: 'application/json',
      });
    });
    project.scenes[0]!.motionPrompt = '模拟失败，验证服务返回终态错误。';
    project = await edit(project);
    await generate(project, 0);
    project = await until('失败镜头保留草稿并显示错误', (p) => p.clips?.[0]?.state === 'FAILED');
    expect(project.clips?.[0]?.error).toBeTruthy();
    expect(project.clips?.[0]?.previewUrl ?? null).toBeNull();
    expect(ark.requests.filter((t) => t.prompt.includes('模拟失败'))).toHaveLength(1);
  } finally {
    await ark.close();
    await rm(directory, { recursive: true, force: true });
    await request.delete('/api/v1/ai/models/video', { headers });
  }
});
