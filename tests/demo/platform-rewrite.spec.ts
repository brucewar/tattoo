import { expect, test } from '@playwright/test';

test('platform rewrite preserves custom instructions and creates a candidate on explicit generation', async ({
  page,
}) => {
  await page.goto('./');
  await page.getByRole('button', { name: /把一个主题，变成一篇有封面的文章/ }).click();
  await page.getByRole('button', { name: 'AI 改写', exact: true }).click();

  const prompt = page.getByRole('textbox', { name: '改写要求', exact: true });
  const custom = '保留第三段的数字和日期。';
  await prompt.fill(custom);
  await page.getByRole('button', { name: '小红书笔记', exact: true }).click();
  await expect(prompt).toHaveValue(new RegExp(custom + '\n改写成小红书笔记'));
  await page.getByRole('button', { name: '知乎长文', exact: true }).click();
  await expect(prompt).toHaveValue(new RegExp(custom + '\n改写成知乎长文'));
  await expect(prompt).not.toHaveValue(/小红书笔记/);
  await expect(page.getByRole('button', { name: '采用生成结果' })).toHaveCount(0);

  const body = page.getByRole('textbox', { name: '文章正文' });
  const original = await body.innerText();
  await prompt.fill((await prompt.inputValue()) + '\n开头使用短句。');
  await page.getByRole('button', { name: '开始生成', exact: true }).click();
  await expect(page.getByRole('button', { name: '采用生成结果' })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: '生成的文字内容' })).not.toHaveValue('');
  expect(await body.innerText()).toBe(original);
});
