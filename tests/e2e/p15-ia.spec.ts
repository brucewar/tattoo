import { expect, test, type Locator, type Page } from '@playwright/test';
import type {
  AiGenerationJob,
  AiModels,
  Source,
  SourceFeed,
  SourceJob,
  SourceSearchConfig,
  SourceSummary,
} from '@tattoo/contracts';

test.skip(process.env.TATTOO_E2E_TEST_MODE !== '1', '需要隔离的前端验证环境');

const timestamp = '2026-11-28T02:00:00.000Z';
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
type Call = { method: string; path: string; page: number; body?: Record<string, unknown> };

// All API responses are local fixtures. No provider, database or NAS is contacted.
async function workspace(
  page: Page,
  options: { staleJob?: boolean; unresolvedRequest?: boolean } = {},
) {
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const material: Source = {
    id: id(400),
    url: 'https://sources.example.com/reference',
    resolvedUrl: 'https://sources.example.com/reference',
    title: '已保存参考资料',
    text: '这是已经保存的参考正文，历史任务和资料库都可以读取。',
    contentKind: 'article',
    origin: 'url',
    feedId: null,
    feedUrl: null,
    publishedAt: null,
    contentHash: 'p15-content-hash',
    fetchedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const materials: Source[] = [material];
  const feeds: SourceFeed[] = [
    {
      id: id(600),
      title: '参考订阅',
      url: 'https://sources.example.com/feed.xml',
      lastFetchedAt: null,
      lastError: null,
      createdAt: timestamp,
    },
  ];
  const aiJobs: AiGenerationJob[] = Array.from({ length: 21 }, (_, index) => ({
    id: id(200 + index),
    requestKey: id(800 + index),
    kind: index === 1 ? 'TEST_TEXT' : 'ARTICLE',
    capability: 'text',
    protocol: 'chat-completions',
    model: `测试文本模型 ${index + 1}`,
    configVersion: 1,
    state: 'SUCCEEDED',
    prompt: '历史写作要求',
    sourceText: '',
    sourceReferences: [],
    articleId: null,
    result:
      index === 1
        ? { type: 'text', text: '文本模型验证通过示例' }
        : {
            type: 'article',
            title: `AI 历史候选 ${index + 1}`,
            digest: '候选摘要',
            document: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: '历史候选正文可找回，未自动采用或发布。' }],
                },
              ],
            },
          },
    error: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: timestamp,
    completedAt: timestamp,
  }));
  const models: AiModels = {
    video: null,
    text: {
      capability: 'text',
      protocol: 'chat-completions',
      baseUrl: 'https://models.example.com/v1',
      model: '当前文本模型',
      hasApiKey: true,
      version: 1,
      imageSize: '',
      imageResponseFormat: 'auto',
      anthropicMaxTokens: 4096,
      updatedAt: timestamp,
      lastValidation: {
        jobId: aiJobs[1]!.id,
        state: 'SUCCEEDED',
        checkedAt: timestamp,
        error: null,
      },
    },
    image: null,
  };
  let searchConfig: SourceSearchConfig = {
    baseUrl: 'https://search.example.com',
    hasApiKey: true,
    version: 1,
    updatedAt: timestamp,
  };
  const sourceJobs: SourceJob[] = Array.from({ length: 21 }, (_, index) => ({
    id: id(300 + index),
    requestKey: id(900 + index),
    kind: index === 0 ? 'SEARCH' : 'URL',
    state: 'SUCCEEDED',
    url: index === 0 ? '' : `https://sources.example.com/history/${index + 1}`,
    feedId: null,
    query: index === 0 ? '历史搜索关键词' : '',
    origin: index === 0 ? 'search' : 'url',
    configVersion: index === 0 ? 1 : null,
    result:
      index === 0
        ? {
            sourceIds: [],
            items: [
              {
                title: '历史搜索候选',
                url: 'https://sources.example.com/candidate',
                snippet: '这份摘要尚未采集，需要明确选择。',
              },
            ],
            created: 0,
            updated: 0,
          }
        : { sourceIds: [material.id], items: [], created: 1, updated: 0 },
    error: null,
    startedAt: timestamp,
    completedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  const deliveries = Array.from({ length: 21 }, (_, index) => ({
    id: id(100 + index),
    state: index === 0 ? 'FAILED' : 'SUCCEEDED',
    stage: '草稿创建',
    remoteId: null,
    error: index === 0 ? '用于验证显式重试的失败记录' : null,
    resultSource: 'api',
    createdAt: timestamp,
    account: { id: id(700), name: '参考公众号' },
    revision: { id: id(750 + index), title: `微信文章 ${index + 1}`, version: 1 },
    events: [],
  }));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    unexpected.push(`外部请求 ${url.origin}`);
    await route.abort('blockedbyclient');
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    const method = request.method();
    const pageNumber = Number(url.searchParams.get('page') ?? 1);
    const pageSize = Number(url.searchParams.get('pageSize') ?? 20);
    const body = ['POST', 'PUT', 'PATCH'].includes(method)
      ? (request.postDataJSON() as Record<string, unknown>)
      : undefined;
    calls.push({ method, path, page: pageNumber, body });
    const paginated = <T>(items: T[]) => ({
      items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      total: items.length,
      page: pageNumber,
      pageSize,
    });
    let data: unknown;
    if (method === 'GET') {
      if (path === '/auth/me')
        data = { id: id(1), email: 'p15@example.com', remoteWritesEnabled: false };
      else if (path === '/articles' || path === '/accounts') data = paginated([]);
      else if (path === '/ai/models') data = models;
      else if (path === '/ai/jobs')
        data = paginated(
          aiJobs.map(
            ({ prompt: _prompt, sourceText: _sourceText, result: _result, ...summary }) => summary,
          ),
        );
      else if (path.startsWith('/ai/jobs/')) data = aiJobs.find((item) => path.endsWith(item.id));
      else if (path === '/deliveries') data = paginated(deliveries);
      else if (path.startsWith('/deliveries/'))
        data = deliveries.find((item) => path.endsWith(item.id));
      else if (path === '/sources/feeds') data = paginated(feeds);
      else if (path === '/sources/search-config') data = searchConfig;
      else if (path === '/sources/jobs') data = paginated(sourceJobs);
      else if (options.staleJob && path === `/sources/jobs/${id(9999)}`) {
        await route.fulfill({
          status: 404,
          json: { error: { code: 'NOT_FOUND', message: '历史任务不存在' } },
        });
        return;
      } else if (path.startsWith('/sources/jobs/'))
        data = sourceJobs.find((item) => path.endsWith(item.id));
      else if (path === '/sources')
        data = paginated(
          materials.map(({ text, ...summary }): SourceSummary => ({
            ...summary,
            textLength: text.length,
          })),
        );
      else if (path.startsWith('/sources/'))
        data = materials.find((item) => path.endsWith(item.id));
    } else if (method === 'PUT' && path === '/sources/search-config') {
      searchConfig = {
        ...searchConfig,
        baseUrl: String(body!.baseUrl),
        hasApiKey: body!.clearApiKey ? false : Boolean(body!.apiKey || searchConfig.hasApiKey),
        version: searchConfig.version + 1,
      };
      data = searchConfig;
    } else if (method === 'POST' && path === '/sources/jobs' && body?.kind === 'URL') {
      const existing = sourceJobs.find((item) => item.requestKey === body.requestKey);
      if (existing) data = existing;
      else {
        const saved: Source = {
          ...material,
          id: id(401),
          title: '明确采集的候选正文',
          url: String(body.url),
          resolvedUrl: String(body.url),
          origin: 'search',
        };
        materials.push(saved);
        const job: SourceJob = {
          ...sourceJobs[1]!,
          id: id(350),
          requestKey: String(body.requestKey),
          url: saved.url,
          origin: 'search',
          result: { created: 1, updated: 0, items: [], sourceIds: [saved.id] },
        };
        sourceJobs.unshift(job);
        data = job;
      }
    }
    if (data === undefined) {
      unexpected.push(`${method} ${path}`);
      await route.fulfill({ status: 404, json: { error: { message: '未配置的离线测试请求' } } });
    } else await route.fulfill({ json: { data } });
  });
  if (options.staleJob)
    await page.addInitScript(
      ({ jobId, unresolvedRequest, requestKey }) => {
        sessionStorage.setItem('tattoo:sources:last-job', jobId);
        if (unresolvedRequest)
          sessionStorage.setItem(
            'tattoo:sources:pending',
            JSON.stringify({ kind: 'SEARCH', query: '尚未确认的收费搜索', requestKey }),
          );
      },
      { jobId: id(9999), unresolvedRequest: options.unresolvedRequest, requestKey: id(9998) },
    );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '内容', exact: true })).toBeVisible();
  return { calls, unexpected, writes: () => calls.filter((call) => call.method !== 'GET') };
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

async function closeSheet(page: Page, name: string) {
  const sheet = page.getByRole('dialog', { name, exact: true });
  await sheet.getByRole('button', { name: '关闭面板', exact: true }).click();
  await expect(sheet).toHaveCount(0);
}

async function openSourceTool(page: Page, name: '链接采集' | 'RSS 订阅' | '网络搜索') {
  await page.getByRole('button', { name: '获取资料', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  return page.getByRole('dialog', { name, exact: true });
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

async function sheetPosition(sheet: Locator, page: Page) {
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = (await sheet.boundingBox())!;
      return Math.abs(box.x + box.width - viewport.width);
    })
    .toBeLessThanOrEqual(1);
  const box = (await sheet.boundingBox())!;
  expect(box.y).toBe(0);
  if (viewport.width === 390) expect(box.width).toBeCloseTo(390, 2);
  else expect(box.x).toBeGreaterThan(100);
  await noOverflow(page);
}

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
]) {
  test.describe(`P15 页面职责 ${viewport.width}px`, () => {
    test.use({ viewport });

    test('模型页只显示配置与简短状态，验证详情定位到任务记录且不重新调用模型', async ({
      page,
    }, testInfo) => {
      const fixture = await workspace(page);
      await navigate(page, '模型配置');
      await expect(page.getByRole('region', { name: '文本模型', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: '最近生成任务', exact: true })).toHaveCount(0);
      expect(fixture.calls.filter((call) => call.path === '/ai/jobs')).toEqual([]);
      expect(fixture.calls.filter((call) => call.path.startsWith('/ai/jobs/'))).toEqual([]);
      await expect(
        page.getByRole('region', { name: '文本模型验证状态', exact: true }),
      ).toContainText('验证通过');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('models-settings.png'), fullPage: true });
      await page.getByRole('button', { name: '查看验证详情', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '任务记录', exact: true, includeHidden: true }),
      ).toBeVisible();
      const detail = page.getByRole('dialog', { name: '生成任务详情', exact: true });
      await expect(detail.getByLabel('生成的文字内容', { exact: true })).toHaveValue(
        '文本模型验证通过示例',
      );
      await sheetPosition(detail, page);
      await detail.getByRole('button', { name: '刷新生成任务', exact: true }).click();
      await closeSheet(page, '生成任务详情');
      await expect(page.getByRole('tab', { name: 'AI 生成与验证', exact: true })).toHaveAttribute(
        'data-state',
        'active',
      );
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('资料页以资料库为主，获取与配置按需展开，不加载全量任务历史', async ({
      page,
    }, testInfo) => {
      const fixture = await workspace(page);
      await navigate(page, '资料');
      await expect(page.getByRole('region', { name: '已保存资料', exact: true })).toContainText(
        '已保存参考资料',
      );
      await expect(page.getByRole('region', { name: '获取资料', exact: true })).toBeHidden();
      await expect(page.getByRole('region', { name: 'Tavily 搜索配置', exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByRole('region', { name: '最近资料任务', exact: true })).toHaveCount(0);
      expect(fixture.calls.filter((call) => call.path === '/sources/jobs')).toEqual([]);
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('sources-library.png'), fullPage: true });
      await openSourceTool(page, '链接采集');
      await expect(page.getByLabel('原文链接', { exact: true })).toBeFocused();
      await closeSheet(page, '链接采集');
      await openSourceTool(page, '网络搜索');
      await page.getByLabel('搜索词', { exact: true }).fill('只输入不提交');
      await closeSheet(page, '网络搜索');
      await openSourceTool(page, '网络搜索');
      await expect(page.getByLabel('搜索词', { exact: true })).toHaveValue('只输入不提交');
      await sheetPosition(page.getByRole('dialog', { name: '网络搜索', exact: true }), page);
      await closeSheet(page, '网络搜索');
      await openSourceTool(page, 'RSS 订阅');
      const rss = page.getByRole('dialog', { name: 'RSS 订阅', exact: true });
      await expect(rss.getByText('参考订阅', { exact: true })).toBeVisible();
      await sheetPosition(rss, page);
      await closeSheet(page, 'RSS 订阅');
      await openSourceTool(page, '网络搜索');
      await page.getByRole('button', { name: '搜索设置', exact: true }).first().click();
      const settings = page.getByRole('dialog', { name: '搜索设置', exact: true });
      await expect(settings.getByLabel('Tavily API Key', { exact: true })).toHaveValue('');
      await sheetPosition(settings, page);
      await closeSheet(page, '搜索设置');
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('三类任务分别分页并保留页码，详情可找回结果且不自动重投', async ({ page }) => {
      const fixture = await workspace(page);
      await navigate(page, '任务记录');
      const next = page.getByRole('button', { name: '下一页', exact: true });
      await next.click();
      await expect(page.locator('.records-list')).toContainText('微信文章 21');
      await page.getByRole('tab', { name: 'AI 生成与验证', exact: true }).click();
      await expect(page.locator('.records-list')).toContainText('测试文本模型 1');
      await next.click();
      await expect(page.locator('.records-list')).toContainText('测试文本模型 21');
      await page.getByRole('tab', { name: '资料采集与搜索', exact: true }).click();
      await expect(page.locator('.records-list')).toContainText('历史搜索关键词');
      await next.click();
      await expect(page.locator('.records-list')).toContainText('history/21');
      for (const [name, text] of [
        ['平台投递', '微信文章 21'],
        ['AI 生成与验证', '测试文本模型 21'],
        ['资料采集与搜索', 'history/21'],
      ]) {
        await page.getByRole('tab', { name, exact: true }).click();
        await expect(page.locator('.records-list')).toContainText(text!);
        await expect(page.getByRole('navigation', { name: '分页', exact: true })).toContainText(
          '第 2 / 2 页',
        );
      }
      await page.getByRole('tab', { name: '平台投递', exact: true }).click();
      await page.getByRole('button', { name: '上一页', exact: true }).click();
      const delivery = page.locator('.record-row').filter({ hasText: '微信文章 1 ·' }).first();
      await delivery.click();
      const detail = page.getByRole('dialog', { name: '投递详情', exact: true });
      await expect(detail.getByRole('button', { name: '重试该投递', exact: true })).toBeDisabled();
      await detail.getByRole('checkbox', { name: '我确认要重试这条投递记录', exact: true }).check();
      await expect(detail.getByRole('button', { name: '重试该投递', exact: true })).toBeDisabled();
      await sheetPosition(detail, page);
      await closeSheet(page, '投递详情');
      await expect(delivery).toBeFocused();
      await page.getByRole('tab', { name: 'AI 生成与验证', exact: true }).click();
      await page.getByRole('button', { name: '上一页', exact: true }).click();
      await page.locator('.record-row').first().click();
      const ai = page.getByRole('dialog', { name: '生成任务详情', exact: true });
      await expect(ai.getByRole('region', { name: '生成的文章候选', exact: true })).toContainText(
        'AI 历史候选 1',
      );
      await closeSheet(page, '生成任务详情');
      await page.getByRole('tab', { name: '资料采集与搜索', exact: true }).click();
      await page.getByRole('button', { name: '上一页', exact: true }).click();
      await page.locator('.record-row').nth(1).click();
      const source = page.getByRole('dialog', { name: '资料任务详情', exact: true });
      await source.getByRole('button', { name: '查看资料 1', exact: true }).click();
      await expect(
        page
          .getByRole('dialog', { name: '资料详情', exact: true })
          .getByLabel('已保存资料内容', { exact: true }),
      ).toContainText('历史任务和资料库都可以读取');
      await page
        .getByRole('dialog', { name: '资料详情', exact: true })
        .getByRole('button', { name: '返回任务详情', exact: true })
        .click();
      await expect(source.getByRole('button', { name: '查看资料 1', exact: true })).toBeFocused();
      await closeSheet(page, '资料任务详情');
      expect(fixture.writes()).toEqual([]);
      for (const path of ['/deliveries', '/ai/jobs', '/sources/jobs'])
        expect(fixture.calls.some((call) => call.path === path && call.page === 2)).toBe(true);
      expect(fixture.unexpected).toEqual([]);
    });

    test('任务与已保存资料在单抽屉内切换，返回恢复原条目焦点', async ({ page }) => {
      const fixture = await workspace(page);
      await navigate(page, '任务记录');
      await page.getByRole('tab', { name: '资料采集与搜索', exact: true }).click();
      const row = page.locator('.record-row').filter({ hasText: 'history/2' }).first();
      await row.click();
      const task = page.getByRole('dialog', { name: '资料任务详情', exact: true });
      const entry = task.getByRole('button', { name: '查看资料 1', exact: true });
      await entry.click();
      const material = page.getByRole('dialog', { name: '资料详情', exact: true });
      await expect(material.getByLabel('已保存资料内容', { exact: true })).toContainText(
        '这是已经保存的参考正文',
      );
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(page.locator('.workspace-sheet')).toHaveCount(1);
      await expect(page.locator('.sheet-overlay')).toHaveCount(1);
      const back = material.getByRole('button', { name: '返回任务详情', exact: true });
      await expect(back).toBeFocused();
      await back.click();
      await expect(entry).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await closeSheet(page, '资料任务详情');
      await expect(row).toBeFocused();
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('恢复任务404可安全收起并显式采集，未知提交nonce仍受保护', async ({ page }) => {
      const fixture = await workspace(page, { staleJob: true });
      await navigate(page, '资料');
      const task = page.getByRole('region', { name: '资料获取状态', exact: true });
      await expect(task).toContainText('获取状态暂时无法读取');
      await expect(task.getByRole('button', { name: '收起状态', exact: true })).toBeEnabled();
      expect(fixture.writes()).toEqual([]);
      await task.getByRole('button', { name: '收起状态', exact: true }).click();
      await expect(task).toHaveCount(0);
      expect(
        await page.evaluate(() => sessionStorage.getItem('tattoo:sources:last-job')),
      ).toBeNull();
      await openSourceTool(page, '链接采集');
      await page
        .getByLabel('原文链接', { exact: true })
        .fill('https://sources.example.com/after-missing');
      await page.getByRole('button', { name: '采集链接', exact: true }).click();
      await expect(task).toContainText('已完成');
      await expect(task.getByRole('button', { name: '查看资料 1', exact: true })).toHaveCount(0);
      await task.getByRole('button', { name: '查看任务详情', exact: true }).click();
      const detail = page.getByRole('dialog', { name: '资料任务详情', exact: true });
      await expect(detail.getByRole('button', { name: '查看资料 1', exact: true })).toBeVisible();
      await closeSheet(page, '资料任务详情');
      expect(fixture.writes()).toHaveLength(1);
      expect(fixture.writes()[0]).toMatchObject({
        path: '/sources/jobs',
        method: 'POST',
        body: { kind: 'URL', url: 'https://sources.example.com/after-missing', origin: 'url' },
      });
      expect(fixture.unexpected).toEqual([]);

      const unresolved = await workspace(page, { staleJob: true, unresolvedRequest: true });
      await navigate(page, '资料');
      await expect(task).toContainText('获取状态暂时无法读取');
      await expect(task.getByRole('button', { name: '收起状态', exact: true })).toBeDisabled();
      await expect(
        page.getByRole('button', { name: '获取本次资料任务', exact: true }),
      ).toBeEnabled();
      const pending = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('tattoo:sources:pending')!),
      );
      expect(pending).toEqual({
        kind: 'SEARCH',
        query: '尚未确认的收费搜索',
        requestKey: id(9998),
      });
      expect(unresolved.writes()).toEqual([]);
      expect(unresolved.unexpected).toEqual([]);
    });

    test('历史搜索候选仍可在任务记录找回，预填采集表单后明确提交才采集', async ({ page }) => {
      const fixture = await workspace(page);
      await navigate(page, '任务记录');
      await page.getByRole('tab', { name: '资料采集与搜索', exact: true }).click();
      await page.locator('.record-row').filter({ hasText: '历史搜索关键词' }).click();
      const detail = page.getByRole('dialog', { name: '资料任务详情', exact: true });
      await expect(
        detail.getByRole('link', { name: 'https://sources.example.com/candidate', exact: true }),
      ).toBeVisible();
      await detail.getByRole('button', { name: '刷新任务', exact: true }).click();
      await detail.getByRole('button', { name: '采集搜索结果：历史搜索候选', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '资料', exact: true, includeHidden: true }),
      ).toBeVisible();
      const acquisition = page.getByRole('dialog', { name: '链接采集', exact: true });
      await expect(acquisition.getByLabel('原文链接', { exact: true })).toHaveValue(
        'https://sources.example.com/candidate',
      );
      await expect(page.getByRole('region', { name: '本次资料任务', exact: true })).toHaveCount(0);
      expect(fixture.writes()).toEqual([]);
      await acquisition.getByRole('button', { name: '采集链接', exact: true }).click();
      await expect(acquisition).toHaveCount(0);
      const current = page.getByRole('region', { name: '资料获取状态', exact: true });
      await expect(current).toContainText('已完成');
      await expect(page.getByRole('region', { name: '已保存资料', exact: true })).toContainText(
        '明确采集的候选正文',
      );
      await current.getByRole('button', { name: '查看任务详情', exact: true }).click();
      await expect(detail.getByRole('button', { name: '查看资料 1', exact: true })).toBeVisible();
      expect(fixture.writes()).toHaveLength(1);
      expect(fixture.writes()[0]).toMatchObject({
        method: 'POST',
        path: '/sources/jobs',
        body: { kind: 'URL', url: 'https://sources.example.com/candidate', origin: 'search' },
      });
      expect(fixture.unexpected).toEqual([]);
    });

    test('搜索配置关闭先确认，继续编辑保留密钥；模型配置离开可取消且不会覆盖', async ({ page }) => {
      const fixture = await workspace(page);
      await navigate(page, '资料');
      await openSourceTool(page, '网络搜索');
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '搜索设置', exact: true });
      await settings
        .getByLabel('Tavily 服务地址', { exact: true })
        .fill('https://new-search.example.com');
      await settings.getByLabel('Tavily API Key', { exact: true }).fill('p15-local-fake-key');
      await settings.getByRole('button', { name: '关闭面板', exact: true }).click();
      const confirmation = page.getByRole('dialog', {
        name: '放弃未保存的搜索配置？',
        exact: true,
      });
      await confirmation.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(settings.getByLabel('Tavily API Key', { exact: true })).toHaveValue(
        'p15-local-fake-key',
      );
      await settings.getByRole('button', { name: '关闭面板', exact: true }).click();
      await confirmation.getByRole('button', { name: '放弃修改', exact: true }).click();
      await expect(settings).toHaveCount(0);
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      await expect(settings.getByLabel('Tavily 服务地址', { exact: true })).toHaveValue(
        'https://search.example.com',
      );
      await expect(settings.getByLabel('Tavily API Key', { exact: true })).toHaveValue('');
      await closeSheet(page, '搜索设置');
      await closeSheet(page, '网络搜索');
      await navigate(page, '模型配置');
      const text = page.getByRole('region', { name: '文本模型', exact: true });
      await text.getByLabel('模型名称', { exact: true }).fill('尚未保存的名称');
      await text.getByLabel('API Key', { exact: true }).fill('p15-local-fake-model-key');
      await expect(page.getByRole('button', { name: '刷新模型配置', exact: true })).toBeDisabled();
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('button', { name: '查看生成与验证记录', exact: true }).click();
      await expect(page.getByRole('heading', { name: '模型配置', exact: true })).toBeVisible();
      await expect(text.getByLabel('模型名称', { exact: true })).toHaveValue('尚未保存的名称');
      await expect(text.getByLabel('API Key', { exact: true })).toHaveValue(
        'p15-local-fake-model-key',
      );
      expect(fixture.writes()).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });
  });
}
