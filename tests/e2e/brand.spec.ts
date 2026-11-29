import { expect, test } from '@playwright/test';

test.skip(process.env.TATTOO_E2E_TEST_MODE !== '1', '需要隔离的前端验证环境');

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`品牌图形在 ${width}px ${theme} 工作台与导航中可见`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.addInitScript(
        (preference) => localStorage.setItem('tattoo:theme', preference),
        theme,
      );
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/api/v1/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        await route.fulfill({
          json: {
            data: path.endsWith('/auth/me')
              ? { id: 'brand-test-user', email: 'brand@example.com', remoteWritesEnabled: false }
              : { items: [], total: 0, page: 1, pageSize: 20 },
          },
        });
      });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
      if (width === 390) await page.getByRole('button', { name: '打开导航', exact: true }).click();
      const mark = page.locator('.brand-symbol').filter({ visible: true });
      await expect(mark).toHaveCount(1);
      await expect(mark).toHaveJSProperty('complete', true);
      expect(await mark.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(
        0,
      );
      await expect(mark).toHaveAttribute('alt', '');
      await expect(mark).toHaveAttribute('aria-hidden', 'true');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await mark.evaluate((image) => getComputedStyle(image).filter)).toBe(
        theme === 'dark' ? 'brightness(0) invert(0.95)' : 'none',
      );
      await page.screenshot({
        path: testInfo.outputPath(`brand-${width}-${theme}.png`),
        fullPage: true,
      });
      expect(errors).toEqual([]);
    });
  }
}

test('登录页接入图形，favicon 与 touch icon 可加载且尺寸正确', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: '请登录' } } }),
  );
  await page.goto('/');
  await expect(page.getByLabel('管理员邮箱', { exact: true })).toBeVisible();
  await expect(page.locator('.brand-symbol').filter({ visible: true })).toHaveCount(1);
  const icons = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) =>
      links.map((link) => ({
        href: (link as HTMLLinkElement).href,
        type: link.getAttribute('type'),
        sizes: link.getAttribute('sizes'),
      })),
    );
  expect(icons).toHaveLength(4);
  for (const icon of icons) {
    const response = await page.request.get(icon.href);
    expect(response.ok()).toBe(true);
    if (icon.type === 'image/svg+xml') {
      expect(await response.text()).toContain('#263D31');
    } else {
      const bytes = await response.body();
      const size = Number(icon.sizes!.split('x')[0]);
      expect(bytes.subarray(1, 4).toString()).toBe('PNG');
      expect(bytes.readUInt32BE(16)).toBe(size);
      expect(bytes.readUInt32BE(20)).toBe(size);
    }
  }
});
