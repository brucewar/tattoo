import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('静态演示可播放、下载同一份动态样片，并展示定稿分镜', async ({ page }, info) => {
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/api\//.test(new URL(request.url()).pathname)) apiRequests.push(request.url());
  });
  await page.goto('./');
  await page.getByRole('button', { name: /把一个主题，变成一篇有封面的文章/ }).click();
  const open = page.getByRole('button', { name: '制作抖音视频' });
  await open.click();
  const panel = page.getByRole('dialog', { name: '制作抖音视频' });
  await expect(panel.getByRole('heading', { name: '月升时的两个景别' })).toBeVisible();
  await expect(panel.getByText(/模拟方舟片段/)).toBeVisible();
  const storyboard = panel.getByRole('region', { name: '样片定稿分镜' });
  await expect(storyboard.getByRole('listitem')).toHaveCount(2);
  await expect(storyboard.getByText('“调暗一点，月面就有了明暗和纹理。”')).toBeVisible();
  const video = panel.locator('video');
  const src = await video.evaluate(async (element) => {
    element.muted = true;
    await element.play();
    return element.currentSrc;
  });
  await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.2);
  const dimensions = await video.evaluate((element) => {
    element.pause();
    return { width: element.videoWidth, height: element.videoHeight, duration: element.duration };
  });
  expect(dimensions).toMatchObject({ width: 1080, height: 1920 });
  expect(dimensions.duration).toBeCloseTo(9, 0);
  expect(new URL(src).origin).toBe(new URL(page.url()).origin);
  const response = await page.request.get(src);
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('video/mp4');
  const downloading = page.waitForEvent('download');
  await panel.getByRole('link', { name: '下载样片 MP4' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('月升时的两个景别-演示样片.mp4');
  const saved = info.outputPath('sample.mp4');
  await download.saveAs(saved);
  expect((await readFile(saved)).equals(await response.body())).toBe(true);
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  expect(apiRequests).toEqual([]);
});

test('直达链接自动打开样片，关闭后保留工作台和其他参数', async ({ page }) => {
  await page.goto('./?demo=douyin&from=preview');
  const dialog = page.getByRole('dialog', { name: '制作抖音视频' });
  await expect(dialog.getByRole('heading', { name: '月升时的两个景别' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
  expect(new URL(page.url()).search).toBe('?from=preview');
  await page.reload();
  await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test('演示可直达模型配置，视频和语音设置保护凭证', async ({ page }) => {
  await page.goto('./?demo=models');
  await expect(page.getByRole('heading', { name: '模型配置', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '视频模型', exact: true }).click();
  const form = page.getByRole('region', { name: '视频模型', exact: true });
  await expect(form.getByLabel('服务地址')).toHaveValue('https://ark.cn-beijing.volces.com/api/v3');
  await expect(form.getByLabel('接口协议')).toHaveValue(/Seedance/);
  await expect(form.getByLabel('API Key')).toBeDisabled();
  await expect(form.getByLabel('模型 ID 或推理接入点 ID')).toBeDisabled();
  await expect(form.getByRole('button', { name: '保存视频模型配置' })).toBeDisabled();
  await expect(form.getByRole('button', { name: /验证/ })).toHaveCount(0);
  await page.getByRole('tab', { name: '语音模型', exact: true }).click();
  const speech = page.getByRole('region', { name: '语音模型', exact: true });
  await expect(speech.getByLabel('音色 ID')).toBeDisabled();
  await expect(speech.getByLabel('API Key')).toBeDisabled();
  await expect(speech.getByRole('button', { name: '生成试听' })).toBeDisabled();
});
