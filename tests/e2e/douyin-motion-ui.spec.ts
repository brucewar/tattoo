import { expect, test } from '@playwright/test';
import type { Article, DouyinScript, DouyinVideoProject } from '@tattoo/contracts';

test.skip(process.env.TATTOO_E2E_TEST_MODE !== '1', '需要隔离的前端验证环境');

test('旧稿可补画面提示词，单镜轮询保留未保存的口播，整片明确使用动态模式', async ({ page }) => {
  const article: Article = {
    id: '00000000-0000-4000-8000-000000000011',
    revisionId: '00000000-0000-4000-8000-000000000012',
    title: '两镜分镜测试',
    author: '',
    digest: '',
    sourceUrl: '',
    coverId: null,
    version: 1,
    updatedAt: '2026-12-01T00:00:00Z',
    document: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '夜晚的月亮升起来了。' }] }],
    },
  };
  const project: DouyinVideoProject = {
    id: 'project',
    articleId: article.id,
    revisionId: article.revisionId,
    version: 1,
    title: '拍月亮',
    state: 'DRAFT',
    error: null,
    previewUrl: null,
    downloadUrl: null,
    updatedAt: article.updatedAt,
    mode: 'local',
    videoModel: { model: 'fixture-seedance', version: 1 },
    speechModel: { model: 'fixture-speech', voice: 'fixture-voice', version: 2 },
    clips: [null, null],
    scenes: [
      { narration: '夜色降临。', visual: '夜空' },
      { narration: '月亮升起来了。', visual: '月亮', motionPrompt: '月亮从楼后升起。' },
    ],
  };
  const base = `/articles/${article.id}/revisions/${article.revisionId}/douyin`;
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  let finishClip = false;
  let finishWithUpdatedModel = false;
  let clipSubmissions = 0;
  const taskId = 'cgt-20261203-fixture';
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length);
    let data: unknown;
    if (route.request().method() === 'GET') {
      if (path === '/auth/me')
        data = { id: 'test', email: 'fixture@example.com', remoteWritesEnabled: false };
      if (path === '/articles') data = { items: [article], total: 1, page: 1, pageSize: 20 };
      if (path === `/articles/${article.id}`) data = article;
      if (path === `/articles/${article.id}/revisions`)
        data = { items: [], total: 0, page: 1, pageSize: 20 };
      if (path === '/ai/models') data = { text: null, image: null, video: null };
      if (path === base) {
        if (finishWithUpdatedModel && project.state === 'RENDER_PENDING') {
          finishWithUpdatedModel = false;
          project.state = 'READY';
          project.previewUrl = '/fixture/old-final.mp4';
          project.downloadUrl = '/fixture/download.mp4';
          project.renderModelVersion = 1;
          project.videoModel = { model: 'new-seedance-endpoint', version: 2 };
          project.clips = project.scenes.map((_, i) => ({
            state: 'READY',
            model: 'new-seedance-endpoint',
            previewUrl: `/fixture/new-${i}.mp4`,
            error: null,
          }));
        }
        if (finishClip && project.clips?.[0]?.state === 'POLLING') {
          project.clips[0] = {
            state: 'READY',
            model: 'fixture-seedance',
            error: null,
            previewUrl: '/fixture/clip.mp4',
          };
        }
        data = project;
      }
    } else {
      const body = route.request().postDataJSON();
      writes.push({ path, body });
      if (path === base) {
        const script = body as DouyinScript;
        if (script.scenes[0]?.motionPrompt !== project.scenes[0]?.motionPrompt)
          project.clips![0] = null;
        project.title = script.title;
        project.scenes = script.scenes;
        project.version++;
        data = project;
      } else if (path === base + '/scenes/0/generate') {
        clipSubmissions++;
        const responses = [
          { state: 'POLLING', error: null },
          { state: 'UNCERTAIN', taskId, error: '方舟任务查询超时。' },
          { state: 'FAILED', taskId, error: '方舟报告任务失败。' },
          { state: 'UNCERTAIN', error: '服务商未返回任务编号。' },
          { state: 'POLLING', error: null },
        ] as const;
        project.clips![0] = {
          ...responses[clipSubmissions - 1]!,
          model: 'fixture-seedance',
          previewUrl: null,
        };
        data = project;
      } else if (path === base + '/render') {
        project.state = 'RENDER_PENDING';
        project.mode = 'ai';
        data = project;
      }
    }
    if (data === undefined)
      return route.fulfill({ status: 404, json: { error: { message: '未知验证请求' } } });
    return route.fulfill({ json: { data } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /两镜分镜测试/ }).click();
  await page.getByRole('button', { name: '制作抖音视频', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: '制作抖音视频' });
  await sheet.getByRole('radio', { name: 'AI 动态画面' }).check();
  await expect(sheet.getByText('配音模型 fixture-speech · 音色 fixture-voice')).toBeVisible();
  const first = sheet.getByRole('group', { name: '分镜 1', exact: true });
  const second = sheet.getByRole('group', { name: '分镜 2', exact: true });
  await expect(first.getByRole('button', { name: '生成此镜', exact: true })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: '生成 AI 动态视频' })).toBeDisabled();
  await first.getByLabel('画面描述（视频模型提示词）').fill('远景，摄像机缓缓抬升，露出月亮。');
  await first.getByRole('button', { name: '保存脚本并生成此镜', exact: true }).click();
  await expect(first.getByRole('status')).toContainText('正在等待模型生成');
  const revised = '这里是调整过的口播。';
  await second.getByLabel('口播稿').fill(revised);
  finishClip = true;
  await expect(first.locator('video')).toHaveAttribute('src', '/fixture/clip.mp4');
  await expect(second.getByLabel('口播稿')).toHaveValue(revised);
  await expect(sheet.getByRole('link', { name: '下载 MP4' })).toHaveCount(0);
  await first.getByRole('button', { name: '保存脚本并重新生成此镜' }).click();
  const taskNumber = first.getByRole('textbox', { name: '方舟任务编号' });
  await expect(taskNumber).toHaveValue(taskId);
  await taskNumber.focus();
  expect(
    await taskNumber.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart!, el.selectionEnd!),
    ),
  ).toBe(taskId);
  await expect(first.getByText(/再次提交可能重复计费/)).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: '生成 AI 动态视频' })).toBeDisabled();
  expect(clipSubmissions).toBe(2);
  await first.getByRole('button', { name: '继续查询此镜' }).click();
  await expect(first.getByRole('status')).toContainText('片段生成失败');
  await expect(taskNumber).toHaveValue(taskId);
  await expect(first.getByText(/重试会提交新任务/)).toBeVisible();
  await first.getByRole('button', { name: '重试此镜' }).click();
  await expect(first.getByText(/再次提交可能重复计费/)).toBeVisible();
  await expect(taskNumber).toHaveCount(0);
  await expect(first.getByRole('button', { name: '继续查询此镜' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: '生成 AI 动态视频' })).toBeDisabled();
  await first.getByRole('button', { name: '重试此镜' }).click();
  await expect(first.locator('video')).toHaveAttribute('src', '/fixture/clip.mp4');
  await first.getByLabel('画面描述（视频模型提示词）').fill('近景，镜头慢慢靠近月面。');
  await expect(first.locator('video')).toHaveCount(0);
  await sheet.getByRole('button', { name: '保存并生成 AI 动态视频' }).click();
  await expect(sheet.getByText('视频已加入制作队列…')).toBeVisible();
  expect(writes.map((value) => value.path)).toEqual([
    base,
    base + '/scenes/0/generate',
    base,
    base + '/scenes/0/generate',
    base + '/scenes/0/generate',
    base + '/scenes/0/generate',
    base + '/scenes/0/generate',
    base,
    base + '/render',
  ]);
  const shots = writes.filter((write) => write.path === base + '/scenes/0/generate');
  expect(shots[0]?.body).toMatchObject({
    version: 2,
    requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    regenerate: false,
  });
  for (const shot of shots.slice(1))
    expect(shot.body).toMatchObject({ version: 3, regenerate: true });
  expect(new Set(shots.map((write) => write.body.requestKey)).size).toBe(5);
  expect(writes.at(-1)?.body).toEqual({ version: 4, mode: 'ai' });
  finishWithUpdatedModel = true;
  await expect(sheet.getByLabel('抖音视频预览')).toHaveAttribute('src', '/fixture/old-final.mp4');
  await expect(sheet.getByText(/当前视频模型配置已更新/)).toBeVisible();
  await expect(sheet.getByText(/配音设置已更改/)).toBeVisible();
  await sheet.getByRole('button', { name: '生成 AI 动态视频', exact: true }).click();
  await expect(sheet.getByText('视频已加入制作队列…')).toBeVisible();
  expect(writes.at(-1)).toEqual({ path: base + '/render', body: { version: 4, mode: 'ai' } });
  project.state = 'DRAFT';
  project.videoModel = null;
  await sheet.getByRole('button', { name: '前往模型配置' }).click();
  await expect(page.getByRole('tab', { name: '视频模型', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('region', { name: '视频模型', exact: true })).toBeVisible();
});
