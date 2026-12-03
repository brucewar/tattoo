import { expect, test } from '@playwright/test';

test('演示使用本地账号预览知乎修订，凭证和实际发表仅在自托管实例可用', async ({ page }) => {
  const externalApiCalls: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || url.hostname.endsWith('zhihu.com'))
      externalApiCalls.push(url.href);
  });
  await page.goto('./');
  await page.getByRole('button', { name: /把一个主题，变成一篇有封面的文章/ }).click();
  await page.getByRole('button', { name: '发布到知乎', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: '发布到知乎' });
  await expect(sheet.getByRole('combobox', { name: '知乎账号' })).toHaveValue(/.+/);
  await expect(page.frameLocator('iframe[title="知乎正文预览"]').locator('body')).toContainText(
    '从灵感到可回看的内容',
  );
  await expect(sheet.getByRole('button', { name: '添加知乎账号' })).toHaveCount(0);
  await expect(sheet.getByRole('checkbox', { name: /我已核对预览/ })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: '确认发布到知乎' })).toBeDisabled();
  expect(externalApiCalls).toEqual([]);
});
