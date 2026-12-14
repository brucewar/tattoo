import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';

test.skip(!process.env.TATTOO_E2E_AI_BASE_URL, '需要隔离的 API、Worker、模型接口和媒体依赖');

test.describe.configure({ timeout: 420000 });

test('用保存的文章生成分镜，修改后预览并下载同一份有声竖屏成片', async ({
  page,
  baseURL,
}, info) => {
  const headers = { Origin: new URL(baseURL!).origin, 'X-Tattoo-Request': '1' };
  const login = await page.request.post('/api/v1/auth/login', {
    headers,
    data: { email: process.env.TATTOO_E2E_EMAIL, password: process.env.TATTOO_E2E_PASSWORD },
    timeout: 90000,
  });
  expect(login.ok(), login.ok() ? undefined : await login.text()).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
  const model = await page.request.put('/api/v1/ai/models/text', {
    headers,
    data: {
      protocol: 'chat-completions',
      baseUrl: process.env.TATTOO_E2E_AI_BASE_URL,
      model: 'storyboard-fixture',
    },
  });
  expect(model.ok(), await model.text()).toBe(true);
  const speechAuditOrigin =
    process.env.TATTOO_E2E_TEST_MODE === '1' ? process.env.TATTOO_E2E_AI_CONTROL_URL : undefined;
  const speechConfig = '/api/v1/ai/models/speech';
  if (speechAuditOrigin) {
    await page.getByRole('button', { name: '模型配置', exact: true }).click();
    await page.getByRole('tab', { name: '语音模型' }).click();
    const voice = page.getByRole('region', { name: '语音模型', exact: true });
    await voice.getByLabel('服务地址').fill(process.env.TATTOO_E2E_AI_BASE_URL!);
    await voice.getByLabel('模型名称').fill('test-narrator');
    await voice.getByLabel('音色 ID').fill('test-mandarin');
    await voice.getByRole('button', { name: '保存语音模型配置' }).click();
    const [sample] = await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === speechConfig + '/preview',
        { timeout: 130000 },
      ),
      voice.getByRole('button', { name: '生成试听' }).click(),
    ]);
    expect(sample.status(), sample.ok() ? undefined : await sample.text()).toBe(200);
    expect(sample.headers()['content-type']).toContain('audio/mpeg');
    const audio = voice.getByLabel('语音模型试听');
    await expect
      .poll(() => audio.evaluate((el: HTMLAudioElement) => el.duration))
      .toBeGreaterThan(0);
    await page.getByRole('button', { name: '内容', exact: true }).click();
  }

  await page.getByRole('button', { name: '新建文章', exact: true }).click();
  await page.getByLabel('标题', { exact: true }).fill('拍月亮时，先调暗一点');
  const body = page.getByRole('textbox', { name: '文章正文', exact: true });
  await body.fill(
    '同一部手机，拍出的月亮为什么有时像一盏白灯？夜空占了大部分画面，自动曝光会把月亮提得太亮。对焦月面，慢慢下拉曝光，直到明暗边界重新出现。保持手机稳定，再拍第二张做对比。',
  );
  // Make an illustration for this article. Using an uploaded asset exercises real file retrieval.
  const image = await sharp(
    Buffer.from(
      '<svg width="720" height="1280" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="moon" cx=".35" cy=".25"><stop stop-color="#fff3ce"/><stop offset=".8" stop-color="#dbbb89"/><stop offset="1" stop-color="#967f68"/></radialGradient><linearGradient id="sky" x2=".3" y2="1"><stop stop-color="#081527"/><stop offset="1" stop-color="#22364a"/></linearGradient></defs><rect width="720" height="1280" fill="url(#sky)"/><circle cx="410" cy="500" r="142" fill="url(#moon)"/><g fill="#8a7364" opacity=".3"><circle cx="380" cy="475" r="23"/><circle cx="451" cy="540" r="32"/><circle cx="350" cy="540" r="11"/></g><g fill="#dadfdf"><circle cx="88" cy="210" r="2"/><circle cx="560" cy="320" r="2"/><circle cx="140" cy="680" r="2"/><circle cx="630" cy="708" r="1.5"/></g></svg>',
    ),
  )
    .png()
    .toBuffer();
  await page
    .getByTestId('body-image-input')
    .setInputFiles({ name: '月面示意图.png', mimeType: 'image/png', buffer: image });
  await expect(body.getByRole('img')).toBeVisible();
  await page.getByRole('button', { name: '保存文章', exact: true }).click();
  await expect(page.getByText('已保存为修订 v1。', { exact: true })).toBeVisible();
  const open = page.getByRole('button', { name: '制作抖音视频', exact: true });
  const sheet = page.getByRole('dialog', { name: '制作抖音视频', exact: true });
  await open.click();
  await sheet.getByRole('button', { name: '生成口播稿和分镜' }).click();
  const first = sheet.getByRole('group', { name: '分镜 1', exact: true });
  const second = sheet.getByRole('group', { name: '分镜 2', exact: true });
  const narration = '拍出来的月亮，为什么只剩一团白光？先把对焦点放在月亮上。';
  const visual = '先对焦月面';
  await expect(first.getByLabel('口播稿')).toHaveValue(/.+/, { timeout: 30000 });
  await sheet.getByLabel('视频标题').fill('拍清月亮的两个动作');
  await first.getByLabel('口播稿').fill(narration);
  await first.getByLabel('画面文案').fill(visual);
  const secondNarration = '把曝光慢慢调低，看到月面的明暗变化，再稳稳按下快门。';
  await second.getByLabel('口播稿').fill(secondNarration);
  await second.getByLabel('画面文案').fill('调低曝光，再按快门');
  await sheet.getByRole('button', { name: '保存脚本', exact: true }).click();
  await expect(sheet.getByText('脚本已保存。')).toBeVisible();
  await page.keyboard.press('Escape');
  await open.click();
  await expect(first.getByLabel('口播稿')).toHaveValue(narration);
  await expect(first.getByLabel('画面文案')).toHaveValue(visual);
  await sheet.getByRole('button', { name: '生成视频', exact: true }).click();
  const video = sheet.locator('video');
  await expect(video).toBeVisible({ timeout: 180000 });
  const media = await video.evaluate(async (el) => {
    el.muted = true;
    await el.play();
    return { width: el.videoWidth, height: el.videoHeight, duration: el.duration };
  });
  expect(media.width / media.height).toBeCloseTo(9 / 16);
  expect(media.duration).toBeGreaterThan(3);
  await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(0.25);
  await video.evaluate((el) => el.pause());
  await video.screenshot({ path: info.outputPath('preview.png') });
  const url = (await video.getAttribute('src'))!;
  const preview = await page.request.get(url);
  expect(preview.headers()['content-type']).toContain('video/mp4');
  const range = await page.request.get(url, { headers: { Range: 'bytes=0-31' } });
  expect(range.status()).toBe(206);
  const downloaded = page.waitForEvent('download');
  await sheet.getByRole('link', { name: '下载 MP4' }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toContain('拍清月亮的两个动作');
  const file = info.outputPath('moon.mp4');
  await download.saveAs(file);
  expect((await readFile(file)).equals(await preview.body())).toBe(true);
  if (speechAuditOrigin) {
    const audit = await page.request.get(new URL('/__tattoo_speech_audit', speechAuditOrigin).href);
    expect(audit.ok()).toBe(true);
    const calls = (await audit.json()) as {
      input: string;
      model: string;
      voice: string;
      response_format: string;
    }[];
    expect(calls[0]?.input).toContain('试听');
    expect(
      calls
        .slice(1)
        .map((call) => call.input)
        .join(''),
    ).toBe(narration + secondNarration);
    for (const call of calls) {
      expect(call).toMatchObject({
        model: 'test-narrator',
        voice: 'test-mandarin',
        response_format: 'mp3',
      });
    }
    expect((await page.request.delete(speechConfig, { headers })).ok()).toBe(true);
  }
});
