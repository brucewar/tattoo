import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';

test.skip(!process.env.TATTOO_E2E_ZHIHU_ORIGIN, '需要本地知乎模拟服务');

test('核对修订和发布设置后发表知乎图文，回到已发布记录不会重发', async ({ page }) => {
  const id = randomUUID();
  const title = '一次图文发布的实践记录 ' + id.slice(0, 8);
  const text =
    '保存一份带图片的稿件可以让编辑检查证据与结论是否对应，也方便在发布之后找到当时核对的版本。';
  const publications = async () => {
    const r = await fetch(process.env.TATTOO_E2E_ZHIHU_ORIGIN + '/__zhihu_audit');
    return (
      (await r.json()) as {
        id: string;
        content: { title: string; html: string; comment_permission: string };
      }[]
    ).filter((article) => article.content.title === title);
  };
  await page.goto('/');
  await page.getByLabel('管理员邮箱', { exact: true }).fill(process.env.TATTOO_E2E_EMAIL!);
  await page.getByLabel('密码', { exact: true }).fill(process.env.TATTOO_E2E_PASSWORD!);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '新建文章', exact: true }).click();
  await page.getByLabel('标题', { exact: true }).fill(title);
  const body = page.getByRole('textbox', { name: '文章正文', exact: true });
  await body.fill(text);
  const image = await sharp({
    create: { width: 240, height: 160, channels: 3, background: '#895540' },
  })
    .png()
    .toBuffer();
  await page
    .getByTestId('body-image-input')
    .setInputFiles({ name: '示例.png', mimeType: 'image/png', buffer: image });
  await expect(body.getByRole('img', { name: '示例.png' })).toBeVisible();
  await page.getByRole('button', { name: '保存文章', exact: true }).click();
  await expect(page.getByText('已保存为修订 v1。', { exact: true })).toBeVisible();
  await page.getByLabel('标题', { exact: true }).fill('这份未保存的改动不会发布');

  const open = page.getByRole('button', { name: '发布到知乎', exact: true });
  await open.click();
  const sheet = page.getByRole('dialog', { name: '发布到知乎', exact: true });
  await sheet.getByRole('button', { name: '添加知乎账号', exact: true }).click();
  await sheet.getByLabel('知乎账号名称').fill('测试作者 ' + id.slice(0, 8));
  await sheet.getByLabel('App Key', { exact: true }).fill('e2e-' + id);
  await sheet.getByLabel('App Secret', { exact: true }).fill('fake-zhihu-' + id);
  await sheet.getByRole('button', { name: '保存知乎授权' }).click();
  await expect(sheet.getByRole('heading', { name: title })).toBeVisible();
  const preview = page.frameLocator('iframe[title="知乎正文预览"]');
  await expect(preview.locator('body')).toContainText(text);
  await expect(preview.locator('img')).toHaveCount(1);
  const confirm = sheet.getByRole('checkbox', { name: /我已核对预览/ });
  const submit = sheet.getByRole('button', { name: '确认发布到知乎' });
  await expect(submit).toBeDisabled();
  await confirm.check();
  await expect(submit).toBeEnabled();
  await sheet.getByLabel('评论设置').selectOption('nobody');
  await expect(confirm).not.toBeChecked();
  await expect(submit).toBeDisabled();
  expect(await publications()).toEqual([]);
  await confirm.check();
  await submit.click();
  const link = sheet.getByRole('link', { name: '查看知乎文章' });
  await expect(link).toBeVisible({ timeout: 45000 });
  const entries = await publications();
  expect(entries).toHaveLength(1);
  expect(entries[0]!.content.html).toContain(text);
  expect(entries[0]!.content.html).toContain('https://pic1.zhimg.com/v2-e2e.png');
  expect(entries[0]!.content.comment_permission).toBe('nobody');
  await expect(link).toHaveAttribute('href', 'https://zhuanlan.zhihu.com/p/' + entries[0]!.id);
  await page.keyboard.press('Escape');
  await open.click();
  await sheet
    .getByRole('combobox', { name: '知乎账号' })
    .selectOption({ label: '测试作者 ' + id.slice(0, 8) });
  await sheet.getByRole('button', { name: '查看已有知乎投递' }).click();
  await expect(link).toBeVisible();
  expect(await publications()).toHaveLength(1);
});
