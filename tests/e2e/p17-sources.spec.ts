import { expect, test, type Page } from '@playwright/test';
import type { Source, SourceFeed, SourceJob, SourceSearchConfig } from '@tattoo/contracts';

test.skip(process.env.TATTOO_E2E_TEST_MODE !== '1', '需要隔离的前端验证环境');

const timestamp = '2026-11-29T05:00:00.000Z';
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
type Call = { method: string; path: string; body?: Record<string, unknown> };

// Browser interaction only. Every API request and external URL is intercepted.
async function workspace(
  page: Page,
  options: {
    failConfig?: boolean;
    failFeeds?: boolean;
    runningJob?: boolean;
    rejectSearch?: boolean;
    disconnectedSearchRecovery401?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const material: Source = {
    id: id(1),
    title: '已保存参考资料',
    url: 'https://reference.example.com/article',
    resolvedUrl: 'https://reference.example.com/article',
    text: '已经保存的参考正文可随时阅读。',
    contentKind: 'article',
    origin: 'url',
    feedId: null,
    feedUrl: null,
    publishedAt: null,
    contentHash: 'fixture-original',
    fetchedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const materials = [material];
  const feeds: SourceFeed[] = [
    {
      id: id(2),
      title: '日常参考订阅',
      url: 'https://reference.example.com/feed.xml',
      lastFetchedAt: null,
      lastError: null,
      createdAt: timestamp,
    },
  ];
  let config: SourceSearchConfig = {
    baseUrl: 'https://search.example.com',
    hasApiKey: true,
    version: 1,
    updatedAt: timestamp,
  };
  const jobs: SourceJob[] = [];
  function makeJob(body: Record<string, unknown>): SourceJob {
    const kind = body.kind === 'SEARCH' ? 'SEARCH' : 'URL';
    return {
      id: id(100 + jobs.length),
      requestKey: String(body.requestKey),
      kind,
      state: 'SUCCEEDED',
      url: kind === 'URL' ? String(body.url) : '',
      feedId: null,
      query: kind === 'SEARCH' ? String(body.query) : '',
      origin: body.origin === 'search' || kind === 'SEARCH' ? 'search' : 'url',
      configVersion: kind === 'SEARCH' ? config.version : null,
      result:
        kind === 'SEARCH'
          ? {
              sourceIds: [],
              created: 0,
              updated: 0,
              items: [
                {
                  title: '第一份搜索候选',
                  url: 'https://reference.example.com/first',
                  snippet: '第一份摘要，尚未保存为资料。',
                },
                {
                  title: '第二份搜索候选',
                  url: 'https://reference.example.com/second',
                  snippet: '第二份摘要，只有明确选择后才采集。',
                },
              ],
            }
          : { sourceIds: [], created: 1, updated: 0, items: [] },
      error: null,
      startedAt: timestamp,
      completedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  }
  if (options.runningJob) {
    jobs.push({
      ...makeJob({ kind: 'URL', url: material.url, requestKey: id(900) }),
      state: 'RUNNING',
      result: null,
      completedAt: null,
    });
    await page.addInitScript(
      (jobId) => sessionStorage.setItem('tattoo:sources:last-job', jobId),
      jobs[0]!.id,
    );
  }
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    unexpected.push('external:' + url.origin);
    await route.abort();
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    const method = request.method();
    const body = ['POST', 'PUT', 'PATCH'].includes(method)
      ? (request.postDataJSON() as Record<string, unknown>)
      : undefined;
    calls.push({ method, path, body });
    const pageNumber = Number(url.searchParams.get('page') ?? 1);
    const pageSize = Number(url.searchParams.get('pageSize') ?? 20);
    const paginated = <T>(items: T[]) => ({
      items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      total: items.length,
      page: pageNumber,
      pageSize,
    });
    let data: unknown;
    if (method === 'GET') {
      if (path === '/auth/me')
        data = { id: id(50), email: 'sources-fixture@example.com', remoteWritesEnabled: false };
      else if (path === '/articles' || path === '/accounts') data = paginated([]);
      else if (path === '/sources/feeds') {
        if (options.failFeeds) {
          await route.fulfill({
            status: 503,
            json: { error: { code: 'FEED_UNAVAILABLE', message: '订阅列表暂时不可用' } },
          });
          return;
        }
        data = paginated(feeds);
      } else if (path === '/sources/search-config') {
        if (options.failConfig) {
          await route.fulfill({
            status: 503,
            json: { error: { code: 'CONFIG_UNAVAILABLE', message: '搜索配置暂时不可用' } },
          });
          return;
        }
        data = config;
      } else if (path === '/sources/jobs') data = paginated(jobs);
      else if (path.startsWith('/sources/jobs/')) data = jobs.find((job) => path.endsWith(job.id));
      else if (path === '/sources') {
        const query = url.searchParams.get('search') ?? '';
        data = paginated(
          materials
            .filter((item) => (item.title + item.text).includes(query))
            .map(({ text, ...item }) => ({ ...item, textLength: text.length })),
        );
      } else if (path.startsWith('/sources/'))
        data = materials.find((item) => path.endsWith(item.id));
    } else if (method === 'POST' && path === '/sources/jobs' && body) {
      const existing = jobs.find((job) => job.requestKey === body.requestKey);
      if (body.kind === 'SEARCH' && options.rejectSearch) {
        await route.fulfill({
          status: 400,
          json: { error: { code: 'SEARCH_REJECTED', message: '搜索请求被拒绝，请检查参数' } },
        });
        return;
      }
      if (body.kind === 'SEARCH' && options.disconnectedSearchRecovery401) {
        if (!existing) {
          jobs.unshift(makeJob(body));
          await route.abort('connectionreset');
        } else {
          await route.fulfill({
            status: 401,
            json: { error: { code: 'AUTH_REQUIRED', message: '请重新登录后取回原任务' } },
          });
        }
        return;
      }
      if (existing) data = existing;
      else {
        const job = makeJob(body);
        if (body.kind === 'URL') {
          const saved: Source = {
            ...material,
            id: id(10 + materials.length),
            url: String(body.url),
            resolvedUrl: String(body.url),
            title: '明确采集后的正文',
            origin: body.origin === 'search' ? 'search' : 'url',
            contentHash: 'fixture-collected',
          };
          materials.push(saved);
          job.result!.sourceIds.push(saved.id);
        }
        jobs.unshift(job);
        data = job;
      }
    } else if (method === 'PUT' && path === '/sources/search-config' && body) {
      config = {
        ...config,
        baseUrl: String(body.baseUrl),
        hasApiKey: body.clearApiKey ? false : Boolean(body.apiKey || config.hasApiKey),
        version: config.version + 1,
      };
      data = config;
    }
    if (data === undefined) {
      unexpected.push(method + ' ' + path);
      await route.fulfill({
        status: 404,
        json: { error: { code: 'UNEXPECTED', message: '未配置的离线请求' } },
      });
    } else await route.fulfill({ json: { data } });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
  await navigate(page, '资料');
  await expect(page.getByRole('region', { name: '已保存资料', exact: true })).toContainText(
    material.title,
  );
  return {
    calls,
    unexpected,
    writes: () => calls.filter((call) => call.method !== 'GET'),
    failConfig: () => {
      options.failConfig = true;
    },
  };
}

async function navigate(page: Page, name: string) {
  const menu = page.getByRole('button', { name: '打开导航', exact: true });
  if (page.viewportSize()?.width === 390) {
    await expect(menu).toBeVisible();
    await menu.click();
  }
  await page
    .getByRole('navigation', { name: '工作台导航', exact: true })
    .filter({ visible: true })
    .getByRole('button', { name, exact: true })
    .click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

async function openTool(page: Page, name: '链接采集' | 'RSS 订阅' | '网络搜索') {
  await page.getByRole('button', { name: '获取资料', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  const sheet = page.getByRole('dialog', { name, exact: true });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  return sheet;
}

async function closeSheet(page: Page, name: string) {
  const sheet = page.getByRole('dialog', { name, exact: true });
  await sheet.getByRole('button', { name: '关闭面板', exact: true }).click();
  await expect(sheet).toHaveCount(0);
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

for (const width of [1440, 390]) {
  test.describe(`P17 资料工作流 ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 390 ? 844 : 1000 },
      colorScheme: width === 390 ? 'dark' : 'light',
    });

    test('主屏只展示资料库，三个获取方式按需打开独立抽屉', async ({ page }, testInfo) => {
      const fixture = await workspace(page);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '获取资料', exact: true })).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'RSS 订阅', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '搜索设置', exact: true })).toHaveCount(0);
      expect(fixture.calls.some((call) => call.path === '/sources/jobs')).toBe(false);
      if (width === 390) await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('sources-library.png'), fullPage: true });
      const link = await openTool(page, '链接采集');
      await expect(link.getByLabel('原文链接', { exact: true })).toBeFocused();
      await expect(link.getByRole('tab')).toHaveCount(0);
      await noOverflow(page);
      await closeSheet(page, '链接采集');
      const rss = await openTool(page, 'RSS 订阅');
      await expect(rss.getByText('日常参考订阅', { exact: true })).toBeVisible();
      await expect(rss.getByLabel('RSS 地址', { exact: true })).toBeHidden();
      await rss.getByRole('button', { name: '添加 RSS 订阅', exact: true }).click();
      await expect(rss.getByLabel('RSS 地址', { exact: true })).toBeVisible();
      await noOverflow(page);
      await closeSheet(page, 'RSS 订阅');
      const search = await openTool(page, '网络搜索');
      await expect(search.getByLabel('搜索词', { exact: true })).toBeVisible();
      await noOverflow(page);
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('搜索候选就地明确采集且保留候选，重新打开不重复搜索', async ({ page }, testInfo) => {
      const fixture = await workspace(page);
      const search = await openTool(page, '网络搜索');
      await search.getByLabel('搜索词', { exact: true }).fill('用于写作的参考内容');
      await search.getByRole('button', { name: '搜索 Tavily', exact: true }).click();
      await expect(
        search.getByRole('heading', { name: '第一份搜索候选', exact: true }),
      ).toBeVisible();
      await expect(
        search.getByRole('heading', { name: '第二份搜索候选', exact: true }),
      ).toBeVisible();
      expect(fixture.writes()).toHaveLength(1);
      expect(fixture.writes()[0]?.body).toMatchObject({
        kind: 'SEARCH',
        query: '用于写作的参考内容',
      });
      await search
        .getByRole('button', { name: '采集搜索结果：第一份搜索候选', exact: true })
        .click();
      await expect.poll(() => fixture.writes().length).toBe(2);
      expect(fixture.writes()[1]?.body).toMatchObject({
        kind: 'URL',
        url: 'https://reference.example.com/first',
        origin: 'search',
      });
      await expect(
        search.getByRole('heading', { name: '第一份搜索候选', exact: true }),
      ).toBeVisible();
      await expect(
        search.getByRole('heading', { name: '第二份搜索候选', exact: true }),
      ).toBeVisible();
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath('sources-search-results.png'),
        fullPage: true,
      });
      await closeSheet(page, '网络搜索');
      await expect(page.getByRole('region', { name: '已保存资料', exact: true })).toContainText(
        '明确采集后的正文',
      );
      await openTool(page, '网络搜索');
      await expect(search.getByLabel('搜索词', { exact: true })).toHaveValue('用于写作的参考内容');
      await expect(
        search.getByRole('heading', { name: '第二份搜索候选', exact: true }),
      ).toBeVisible();
      expect(fixture.writes().filter((call) => call.body?.kind === 'SEARCH')).toHaveLength(1);
      expect(fixture.unexpected).toEqual([]);
    });

    test('收起保留链接和订阅输入，搜索设置返回查询且未保存密钥须明确放弃', async ({ page }) => {
      const fixture = await workspace(page);
      const link = await openTool(page, '链接采集');
      await link
        .getByLabel('原文链接', { exact: true })
        .fill('https://reference.example.com/unsaved');
      await closeSheet(page, '链接采集');
      await openTool(page, '链接采集');
      await expect(link.getByLabel('原文链接', { exact: true })).toHaveValue(
        'https://reference.example.com/unsaved',
      );
      await closeSheet(page, '链接采集');
      const rss = await openTool(page, 'RSS 订阅');
      await rss.getByRole('button', { name: '添加 RSS 订阅', exact: true }).click();
      await rss
        .getByLabel('RSS 地址', { exact: true })
        .fill('https://reference.example.com/draft-feed.xml');
      await rss.getByLabel('订阅名称（可选）', { exact: true }).fill('尚未添加的订阅');
      await closeSheet(page, 'RSS 订阅');
      await openTool(page, 'RSS 订阅');
      if (!(await rss.getByLabel('RSS 地址', { exact: true }).isVisible()))
        await rss.getByRole('button', { name: '添加 RSS 订阅', exact: true }).click();
      await expect(rss.getByLabel('RSS 地址', { exact: true })).toHaveValue(
        'https://reference.example.com/draft-feed.xml',
      );
      await expect(rss.getByLabel('订阅名称（可选）', { exact: true })).toHaveValue(
        '尚未添加的订阅',
      );
      await closeSheet(page, 'RSS 订阅');
      const search = await openTool(page, '网络搜索');
      await search.getByLabel('搜索词', { exact: true }).fill('尚未提交的查询');
      await search.getByRole('button', { name: '搜索设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '搜索设置', exact: true });
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await settings.getByLabel('Tavily API Key', { exact: true }).fill('p16-fake-unsaved-key');
      await settings.getByRole('button', { name: '关闭面板', exact: true }).click();
      const discard = page.getByRole('dialog', { name: '放弃未保存的搜索配置？', exact: true });
      await discard.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(settings.getByLabel('Tavily API Key', { exact: true })).toHaveValue(
        'p16-fake-unsaved-key',
      );
      await settings.getByRole('button', { name: '关闭面板', exact: true }).click();
      await discard.getByRole('button', { name: '放弃修改', exact: true }).click();
      await expect(search).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(search.getByLabel('搜索词', { exact: true })).toHaveValue('尚未提交的查询');
      await closeSheet(page, '网络搜索');
      expect(
        await page.evaluate(() => {
          const event = new Event('beforeunload', { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ).toBe(true);
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });
  });
}

test('搜索配置和订阅读取失败不阻断已保存资料的查找和阅读', async ({ page }) => {
  const fixture = await workspace(page, { failConfig: true, failFeeds: true });
  const library = page.getByRole('region', { name: '已保存资料', exact: true });
  await library.getByRole('button').filter({ hasText: '已保存参考资料' }).click();
  await expect(
    page
      .getByRole('dialog', { name: '资料详情', exact: true })
      .getByLabel('已保存资料内容', { exact: true }),
  ).toContainText('已经保存的参考正文');
  await closeSheet(page, '资料详情');
  const rss = await openTool(page, 'RSS 订阅');
  await expect(rss.getByRole('alert')).toContainText('订阅列表暂时不可用');
  await closeSheet(page, 'RSS 订阅');
  const search = await openTool(page, '网络搜索');
  await expect(search.getByRole('alert')).toContainText('搜索配置暂时不可用');
  await search.getByLabel('搜索词', { exact: true }).fill('不会提交');
  await expect(search.getByRole('button', { name: '搜索 Tavily', exact: true })).toBeDisabled();
  await closeSheet(page, '网络搜索');
  await page.getByRole('textbox', { name: '搜索已保存资料', exact: true }).fill('参考');
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await expect(library).toContainText('已保存参考资料');
  await expect(library.getByRole('alert')).toHaveCount(0);
  expect(fixture.writes()).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});

test('后台获取运行时仍可浏览和查找资料', async ({ page }) => {
  const fixture = await workspace(page, { runningJob: true });
  await expect(page.getByRole('region', { name: '资料获取状态', exact: true })).toContainText(
    '获取中',
  );
  const library = page.getByRole('region', { name: '已保存资料', exact: true });
  await library.getByRole('button').filter({ hasText: '已保存参考资料' }).click();
  await expect(page.getByRole('dialog', { name: '资料详情', exact: true })).toBeVisible();
  await closeSheet(page, '资料详情');
  await page.getByRole('textbox', { name: '搜索已保存资料', exact: true }).fill('参考');
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await expect(library).toContainText('已保存参考资料');
  expect(fixture.writes()).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});

test('真正离开资料页先确认未提交输入，取消后保留原链接', async ({ page }) => {
  const fixture = await workspace(page);
  const link = await openTool(page, '链接采集');
  await link
    .getByLabel('原文链接', { exact: true })
    .fill('https://reference.example.com/leave-draft');
  await closeSheet(page, '链接采集');
  let confirmations = 0;
  page.once('dialog', async (dialog) => {
    confirmations++;
    await dialog.dismiss();
  });
  await page
    .getByRole('navigation', { name: '工作台导航', exact: true })
    .getByRole('button', { name: '内容', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '资料', exact: true })).toBeVisible();
  expect(confirmations).toBe(1);
  await openTool(page, '链接采集');
  await expect(link.getByLabel('原文链接', { exact: true })).toHaveValue(
    'https://reference.example.com/leave-draft',
  );
  await closeSheet(page, '链接采集');
  page.once('dialog', (dialog) => dialog.accept());
  await navigate(page, '内容');
  expect(fixture.writes()).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});

test('旧配置重新读取失败时禁止保存，避免把陈旧配置写回服务', async ({ page }) => {
  const fixture = await workspace(page);
  const search = await openTool(page, '网络搜索');
  await search.getByLabel('搜索词', { exact: true }).fill('仅用于确认配置已加载');
  await expect(search.getByRole('button', { name: '搜索 Tavily', exact: true })).toBeEnabled();
  fixture.failConfig();
  await search.getByRole('button', { name: '搜索设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '搜索设置', exact: true });
  await expect(settings.getByText('搜索配置暂时不可用', { exact: true })).toBeVisible();
  await expect(
    settings.getByRole('button', { name: '保存 Tavily 搜索配置', exact: true }),
  ).toBeDisabled();
  expect(fixture.writes()).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});

test('搜索提交被明确拒绝后仍保护未提交查询，不误标为已保存', async ({ page }) => {
  const fixture = await workspace(page, { rejectSearch: true });
  const search = await openTool(page, '网络搜索');
  await search.getByLabel('搜索词', { exact: true }).fill('服务拒绝后仍应保留的查询');
  await search.getByRole('button', { name: '搜索 Tavily', exact: true }).click();
  await expect(search.getByRole('alert')).toContainText('搜索请求被拒绝，请检查参数');
  await expect(search.getByLabel('搜索词', { exact: true })).toHaveValue(
    '服务拒绝后仍应保留的查询',
  );
  await closeSheet(page, '网络搜索');
  expect(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem('tattoo:sources:pending'))).toBeNull();
  expect(fixture.writes()).toHaveLength(1);
  expect(fixture.unexpected).toEqual([]);
});

test('响应丢失的搜索取回遇到会话过期仍保留原nonce', async ({ page }) => {
  const fixture = await workspace(page, { disconnectedSearchRecovery401: true });
  const search = await openTool(page, '网络搜索');
  await search.getByLabel('搜索词', { exact: true }).fill('只允许同一个任务的收费搜索');
  await search.getByRole('button', { name: '搜索 Tavily', exact: true }).click();
  await expect.poll(() => fixture.writes().length).toBe(1);
  const originalKey = fixture.writes()[0]!.body!.requestKey;
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = sessionStorage.getItem('tattoo:sources:pending');
        return saved ? JSON.parse(saved).requestKey : null;
      }),
    )
    .toBe(originalKey);
  await expect(
    page
      .getByRole('button', {
        name: '获取本次资料任务',
        exact: true,
        includeHidden: true,
      })
      .first(),
  ).toBeEnabled();
  await closeSheet(page, '网络搜索');
  await page.getByRole('button', { name: '获取本次资料任务', exact: true }).click();
  await expect.poll(() => fixture.writes().length).toBe(2);
  expect(fixture.writes()[1]!.body!.requestKey).toBe(originalKey);
  await expect(
    page.getByRole('dialog', { name: '会话已过期，请重新登录', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => {
      const saved = sessionStorage.getItem('tattoo:sources:pending');
      return saved ? JSON.parse(saved).requestKey : null;
    }),
  ).toBe(originalKey);
  expect(fixture.unexpected).toEqual([]);
});
