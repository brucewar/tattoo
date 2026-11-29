import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';

const originalTitle = '把一个主题，变成一篇有封面的文章';
const savedTitle = '周末采风手记';
const draftTitle = '还在修改的草稿';
const sampleCode = 'const greeting: string = "Tattoo";';
const bodyImage = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAD0lEQVR4AQEEAPv/AGmGYwKuAVOPhCGqAAAAAElFTkSuQmCC',
  'base64',
);

async function openArticle(page: Page) {
  await page.goto('./');
  await page.getByRole('button', { name: new RegExp(originalTitle) }).click();
  await expect(page.getByRole('textbox', { name: '标题', exact: true })).toHaveValue(originalTitle);
}

async function saveIllustratedRevision(page: Page) {
  await page.getByRole('textbox', { name: '标题', exact: true }).fill(savedTitle);
  await page.getByLabel('上传正文图片', { exact: true }).setInputFiles({
    name: '正文插图.png',
    mimeType: 'image/png',
    buffer: bodyImage,
  });
  await expect(page.getByText('图片已插入正文，请保存文章。')).toBeVisible();
  await page.getByRole('button', { name: '保存文章', exact: true }).click();
  await expect(page.getByText('已保存为修订 v2。')).toBeVisible();
}

async function downloadArchive(page: Page, panel: Locator, filename: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '下载 ZIP', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(filename);
  const path = await download.path();
  if (!path) throw new Error('未取得导出文件');
  return unzipSync(await readFile(path));
}

test('小红书、知乎与掘金的下载和复制使用选中的修订，保留未保存的编辑', async ({
  page,
  context,
}) => {
  await openArticle(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  });
  const body = page.getByRole('textbox', { name: '文章正文' });
  await body.press('Control+End');
  await body.press('Enter');
  await body.pressSequentially('```typescript ');
  await page.keyboard.insertText(sampleCode);
  await expect(body.locator('pre code.language-typescript')).toHaveText(sampleCode);
  await body.press('Control+Enter');
  await saveIllustratedRevision(page);
  const title = page.getByRole('textbox', { name: '标题', exact: true });
  await title.fill(draftTitle);
  await page.getByRole('button', { name: '平台导出', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '平台导出' });
  await expect(panel).toContainText('未保存');
  const coverImage = await readFile('apps/web/src/demo/cover.png');
  for (const [label, platform] of [
    ['掘金', 'juejin'],
    ['知乎', 'zhihu'],
  ]) {
    await test.step(label, async () => {
      await panel.getByRole('radio', { name: label, exact: true }).check();
      const preview = await panel.getByRole('textbox', { name: 'Markdown 预览' }).inputValue();
      expect(preview).toContain('〔配图 2');
      await panel.getByRole('button', { name: '复制文案', exact: true }).click();
      await expect
        .poll(async () =>
          (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'),
        )
        .toBe(preview);
      const entries = await downloadArchive(page, panel, `tattoo-${platform}-v2.zip`);
      const markdown = new TextDecoder().decode(entries['article.md']);
      expect(markdown).toContain(`# ${savedTitle}\n`);
      expect(markdown).not.toContain(draftTitle);
      expect(markdown).toContain('## 从灵感到可回看的内容');
      expect(markdown).toContain(['```typescript', sampleCode, '```'].join('\n'));
      expect(markdown).toContain('![正文插图.png](images/02-image.png)');
      expect(markdown).not.toContain('/api/v1/assets');
      expect(Buffer.from(entries['images/01-cover.png']!)).toEqual(coverImage);
      expect(Buffer.from(entries['images/02-image.png']!)).toEqual(bodyImage);
    });
  }

  await panel.getByRole('radio', { name: '小红书', exact: true }).check();
  await panel.getByRole('button', { name: '复制文案', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain(savedTitle);
  const xiaohongshu = await downloadArchive(page, panel, 'tattoo-xiaohongshu-v2.zip');
  const note = new TextDecoder().decode(xiaohongshu['note.txt']);
  expect(note).toContain(savedTitle);
  expect(note).not.toContain(draftTitle);
  expect(note).toContain('从灵感到可回看的内容');
  expect(note).not.toContain('images/02-image.png');
  expect(Buffer.from(xiaohongshu['images/01-cover.png']!)).toEqual(coverImage);
  expect(Buffer.from(xiaohongshu['images/02-image.png']!)).toEqual(bodyImage);

  const revision = panel.getByRole('combobox', { name: '导出修订' });
  await revision.selectOption({ label: `v1 · ${originalTitle}` });
  const first = await downloadArchive(page, panel, 'tattoo-xiaohongshu-v1.zip');
  const firstNote = new TextDecoder().decode(first['note.txt']);
  expect(firstNote).toContain(originalTitle);
  expect(firstNote).not.toContain(savedTitle);
  expect(Object.keys(first).filter((path) => /\.(png|jpe?g)$/i.test(path))).toEqual([
    'images/01-cover.png',
  ]);
  await page.keyboard.press('Escape');
  await expect(title).toHaveValue(draftTitle);
});

test('修订中的图片丢失时说明原因并允许重新下载完整包', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openArticle(page);
  await saveIllustratedRevision(page);
  const id = await page.getByRole('img', { name: '正文插图.png' }).getAttribute('data-asset-id');
  expect(id).toBeTruthy();
  const assetKey = `tattoo:demo:asset:${id}`;
  const image = await page.evaluate((key) => {
    const value = localStorage.getItem(key);
    localStorage.removeItem(key);
    return value;
  }, assetKey);
  if (!image) throw new Error('演示正文图片未保存到本地');

  await page.getByRole('button', { name: '平台导出', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '平台导出' });
  await panel.getByRole('radio', { name: '掘金', exact: true }).check();
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await panel.getByRole('button', { name: '下载 ZIP', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText(/图片|插图/);
  expect(downloads).toEqual([]);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
    assetKey,
    image,
  ] as const);
  const recovered = await downloadArchive(page, panel, 'tattoo-juejin-v2.zip');
  expect(Buffer.from(recovered['images/02-image.png']!)).toEqual(bodyImage);
  expect(downloads).toHaveLength(1);
});
