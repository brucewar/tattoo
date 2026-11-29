import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { getDefaultResultOrder, setDefaultResultOrder } from 'node:dns';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { request as apiRequest, type APIResponse } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Article, ArticleInput } from '@tattoo/contracts';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !/test/i.test(new URL(databaseUrl).pathname))
  throw new Error('多来源 HTTP 验收只允许显式配置的独立测试数据库');
const schema = `tattoo_origins_http_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(databaseUrl);
isolatedUrl.searchParams.set('schema', schema);
const email = 'origins-http@example.com';
const password = 'origins-http-test-password';
const masterKey = Buffer.alloc(32, 47).toString('base64');
const connection = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000 });
const previousDnsOrder = getDefaultResultOrder();
let database: PrismaClient | undefined;
let apiProcess: ChildProcess | undefined;
let primaryOrigin = '';
let additionalOrigin = '';
let apiPort = 0;
let temporaryRoot = '';
let storage = '';
let createdSchema = false;
let apiLogs = '';

function redacted(value: string) {
  for (const secret of [
    databaseUrl!,
    isolatedUrl.toString(),
    decodeURIComponent(new URL(databaseUrl!).password),
    password,
    masterKey,
  ])
    if (secret) value = value.replaceAll(secret, '[redacted]');
  return value;
}

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配隔离 API 端口');
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  return address.port;
}

async function startApi(port: number, configuredOrigin = primaryOrigin, additionalOrigins = '') {
  const processEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    TEST_BIND_LOOPBACK: 'true',
    DATABASE_URL: isolatedUrl.toString(),
    APP_ENCRYPTION_KEY: masterKey,
    APP_ORIGIN: configuredOrigin,
    APP_ADDITIONAL_ORIGINS: additionalOrigins,
    PORT: String(port),
    STORAGE_PATH: storage,
    ADMIN_EMAIL: email,
    ADMIN_PASSWORD: password,
    REMOTE_WRITES_ENABLED: 'false',
    ALLOW_MOCK_WECHAT: 'false',
    WECHAT_API_BASE: 'https://api.weixin.qq.com',
  };
  delete processEnv.SOURCES_TEST_ORIGIN;
  delete processEnv.COOKIE_SECURE;
  const child = spawn(process.execPath, [resolve('apps/server/dist/main.js')], {
    cwd: resolve('.'),
    env: processEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProcess = child;
  for (const output of [child.stdout, child.stderr])
    output?.on('data', (chunk: Buffer) => {
      apiLogs = (apiLogs + redacted(chunk.toString('utf8'))).slice(-65536);
    });
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`隔离多来源 API 提前退出：${apiLogs}`);
    try {
      const response = await fetch(primaryOrigin + '/api/v1/health/ready', {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {
      // Wait for this owned API process, not an external service.
    }
    await sleep(100);
  }
  throw new Error(`隔离多来源 API 启动超时：${apiLogs}`);
}

async function stopApi() {
  const child = apiProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill('SIGKILL');
  await Promise.race([
    exited,
    sleep(5000).then(() => {
      throw new Error('多来源测试的隔离 API 未退出');
    }),
  ]);
}

async function data<T>(response: APIResponse): Promise<T> {
  const body = (await response.json()) as { data?: T; error?: unknown };
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  return body.data as T;
}

function sessionCookie(response: APIResponse, secure = false) {
  const header = response
    .headersArray()
    .find(
      (item) =>
        item.name.toLowerCase() === 'set-cookie' && item.value.startsWith('tattoo_session='),
    )?.value;
  expect(header).toBeDefined();
  expect(header).toMatch(/^tattoo_session=[0-9a-f]{64};/);
  expect(header).toMatch(/;\s*HttpOnly(?:;|$)/i);
  expect(header).toMatch(/;\s*SameSite=Strict(?:;|$)/i);
  expect(header).toMatch(/;\s*Path=\/api\/v1(?:;|$)/i);
  expect(header).not.toMatch(/;\s*Domain=/i);
  if (secure) expect(header).toMatch(/;\s*Secure(?:;|$)/i);
  else expect(header).not.toMatch(/;\s*Secure(?:;|$)/i);
  return header!.split(';')[0]!;
}

function writeHeaders(origin: string) {
  return { Origin: origin, 'X-Tattoo-Request': '1' };
}

function rawLogin(origin: string, headers: Record<string, string>) {
  const body = JSON.stringify({ email, password });
  return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>(
    (done, reject) => {
      const outgoing = httpRequest(
        new URL(origin + '/api/v1/auth/login'),
        {
          method: 'POST',
          family: 4,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...headers,
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.once('error', reject);
          response.once('end', () =>
            done({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: response.headers,
            }),
          );
        },
      );
      outgoing.once('error', reject);
      outgoing.setTimeout(10000, () => outgoing.destroy(new Error('隔离来源拒绝测试超时')));
      outgoing.end(body);
    },
  );
}

beforeAll(async () => {
  // The isolated API binds only IPv4 loopback; localhost still remains a real,
  // separate HTTP hostname and Cookie host when the OS also lists ::1 first.
  setDefaultResultOrder('ipv4first');
  await connection.connect();
  await connection.query(`CREATE SCHEMA "${schema}"`);
  createdSchema = true;
  await connection.query(`SET search_path TO "${schema}"`);
  const migrations = resolve('apps/server/prisma/migrations');
  for (const entry of (await readdir(migrations, { withFileTypes: true }))
    .filter((item) => item.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name)))
    await connection.query(
      await readFile(resolve(migrations, entry.name, 'migration.sql'), 'utf8'),
    );
  database = new PrismaClient({ datasources: { db: { url: isolatedUrl.toString() } } });
  await database.$connect();
  temporaryRoot = await realpath(tmpdir());
  storage = await mkdtemp(join(temporaryRoot, 'tattoo-origins-http-'));
  const port = await unusedPort();
  apiPort = port;
  primaryOrigin = `http://127.0.0.1:${port}`;
  additionalOrigin = `http://localhost:${port}`;
  await startApi(port);
}, 90000);

beforeEach(async () => {
  await database!.session.deleteMany();
});

afterAll(async () => {
  const failures: unknown[] = [];
  async function cleanup(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (error) {
      failures.push(error);
    }
  }
  await cleanup(stopApi);
  await cleanup(async () => database?.$disconnect());
  if (createdSchema)
    await cleanup(async () => {
      if (!/^tattoo_origins_http_[0-9a-f]{32}$/.test(schema))
        throw new Error('多来源测试 schema 范围无效');
      await connection.query('SET statement_timeout = 15000');
      await connection.query(`DROP SCHEMA "${schema}" CASCADE`);
    });
  await cleanup(() => connection.end());
  if (storage)
    await cleanup(async () => {
      if (
        dirname(storage) !== temporaryRoot ||
        !basename(storage).startsWith('tattoo-origins-http-')
      )
        throw new Error('多来源测试临时素材目录范围无效');
      await rm(storage, { recursive: true });
    });
  setDefaultResultOrder(previousDnsOrder);
  if (failures.length) throw new AggregateError(failures, '多来源 HTTP 验收清理失败');
}, 25000);

describe('显式多来源的真实 API、Cookie 与 PostgreSQL', () => {
  it('无需额外来源配置即可从两个 HTTP 主机登录，host-only 会话独立并共享文章修订', async () => {
    const client = await apiRequest.newContext({ timeout: 10000 });
    try {
      for (const origin of [primaryOrigin, additionalOrigin])
        expect((await client.get(origin + '/api/v1/auth/me')).status()).toBe(401);
      const first = await client.post(primaryOrigin + '/api/v1/auth/login', {
        headers: writeHeaders(primaryOrigin),
        data: { email, password },
      });
      const firstUser = await data<{ id: string; email: string; remoteWritesEnabled: boolean }>(
        first,
      );
      expect(firstUser).toMatchObject({ email, remoteWritesEnabled: false });
      const firstCookie = sessionCookie(first);
      expect(
        (await client.storageState()).cookies.filter((cookie) => cookie.name === 'tattoo_session'),
      ).toEqual([
        expect.objectContaining({ domain: '127.0.0.1', httpOnly: true, sameSite: 'Strict' }),
      ]);
      // One genuine CookieJar must not send the 127.0.0.1 session to localhost.
      expect((await client.get(additionalOrigin + '/api/v1/auth/me')).status()).toBe(401);
      const second = await client.post(additionalOrigin + '/api/v1/auth/login', {
        headers: writeHeaders(additionalOrigin),
        data: { email, password },
      });
      const secondUser = await data<{ id: string; email: string; remoteWritesEnabled: boolean }>(
        second,
      );
      expect(secondUser).toEqual(firstUser);
      expect(sessionCookie(second)).not.toBe(firstCookie);
      const cookies = (await client.storageState()).cookies.filter(
        (cookie) => cookie.name === 'tattoo_session',
      );
      expect(cookies.map((cookie) => cookie.domain).sort()).toEqual(['127.0.0.1', 'localhost']);
      expect(await database!.session.count()).toBe(2);

      const original: ArticleInput = {
        title: '两个入口的同一篇文章',
        author: '隔离验收',
        digest: '明确配置的来源共享同一后端内容',
        sourceUrl: '',
        coverId: null,
        document: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '原始正文' }] }],
        },
      };
      const created = await data<Article>(
        await client.post(primaryOrigin + '/api/v1/articles', {
          headers: writeHeaders(primaryOrigin),
          data: original,
        }),
      );
      expect(created.version).toBe(1);
      expect(
        await data<Article>(await client.get(additionalOrigin + '/api/v1/articles/' + created.id)),
      ).toEqual(created);
      const replacement: ArticleInput = {
        ...original,
        title: '从另一个明确入口保存的修订',
        document: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '仅明确保存这一个后续修订' }] },
          ],
        },
      };
      const saved = await data<Article>(
        await client.patch(additionalOrigin + '/api/v1/articles/' + created.id, {
          headers: writeHeaders(additionalOrigin),
          data: { ...replacement, expectedVersion: created.version },
        }),
      );
      expect(saved.version).toBe(2);
      expect(saved.revisionId).not.toBe(created.revisionId);
      expect(
        await data<Article>(await client.get(primaryOrigin + '/api/v1/articles/' + created.id)),
      ).toEqual(saved);
      const lists = await Promise.all(
        [primaryOrigin, additionalOrigin].map(async (origin) =>
          data(await client.get(origin + '/api/v1/articles')),
        ),
      );
      expect(lists[1]).toEqual(lists[0]);
      expect(await database!.article.count()).toBe(1);
      expect(await database!.revision.count({ where: { articleId: created.id } })).toBe(2);

      await data(
        await client.post(primaryOrigin + '/api/v1/auth/logout', {
          headers: writeHeaders(primaryOrigin),
          data: {},
        }),
      );
      expect((await client.get(primaryOrigin + '/api/v1/auth/me')).status()).toBe(401);
      expect((await client.get(additionalOrigin + '/api/v1/auth/me')).status()).toBe(200);
      expect(await database!.session.count()).toBe(1);
      expect(
        (await client.storageState()).cookies
          .filter((cookie) => cookie.name === 'tattoo_session')
          .map((cookie) => cookie.domain),
      ).toEqual(['localhost']);
      await data(
        await client.post(additionalOrigin + '/api/v1/auth/logout', {
          headers: writeHeaders(additionalOrigin),
          data: {},
        }),
      );
      expect((await client.get(additionalOrigin + '/api/v1/auth/me')).status()).toBe(401);
      expect(await database!.session.count()).toBe(0);
      expect(
        (await client.storageState()).cookies.filter((cookie) => cookie.name === 'tattoo_session'),
      ).toHaveLength(0);
      expect(await database!.delivery.count()).toBe(0);
      expect(await database!.generationJob.count()).toBe(0);
      expect(await database!.sourceJob.count()).toBe(0);
      expect(await database!.topicCreation.count()).toBe(0);
      expect(apiLogs).not.toContain(password);
      expect(apiLogs).not.toContain(masterKey);
    } finally {
      await client.dispose();
    }
  }, 30000);

  const rejected: { label: string; headers: (target: string) => Record<string, string> }[] = [
    {
      label: '外来来源',
      headers: () => ({ Origin: 'http://untrusted.invalid', 'X-Tattoo-Request': '1' }),
    },
    { label: '缺失来源', headers: () => ({ 'X-Tattoo-Request': '1' }) },
    { label: 'null 来源', headers: () => ({ Origin: 'null', 'X-Tattoo-Request': '1' }) },
    { label: '缺失自定义请求头', headers: (target) => ({ Origin: target }) },
    {
      label: '错误自定义请求头',
      headers: (target) => ({ Origin: target, 'X-Tattoo-Request': '0' }),
    },
    {
      label: '来源协议不匹配',
      headers: (target) => ({ Origin: target.replace('http:', 'https:'), 'X-Tattoo-Request': '1' }),
    },
    {
      label: '来源端口不匹配',
      headers: (target) => ({
        Origin: new URL(target).origin.replace(/:\d+$/, ':1'),
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: '外来来源与伪造 Host 匹配',
      headers: () => ({
        Origin: 'http://forged.invalid',
        Host: 'forged.invalid',
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: 'Forwarded 与 X-Forwarded-Host 伪装可信来源',
      headers: (target) => ({
        Origin: 'http://untrusted.invalid',
        'X-Tattoo-Request': '1',
        Forwarded: `for=203.0.113.20;host="${new URL(target).host}";proto=http`,
        'X-Forwarded-Host': new URL(target).host,
        'X-Forwarded-Proto': 'http',
      }),
    },
    {
      label: '没有 Origin 但 Host 与 Forwarded 声称可信',
      headers: (target) => ({
        Host: new URL(target).host,
        Forwarded: `host="${new URL(target).host}";proto=http`,
        'X-Forwarded-Host': new URL(target).host,
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: '私网 Origin 与实际 Host 不匹配',
      headers: (target) => ({
        Origin: `http://192.168.50.250:${new URL(target).port}`,
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: 'Forwarded 不能补造不匹配的私网 Host',
      headers: (target) => ({
        Origin: `http://192.168.50.250:${new URL(target).port}`,
        Forwarded: `for=203.0.113.20;host="192.168.50.250:${new URL(target).port}";proto=http`,
        'X-Forwarded-Host': `192.168.50.250:${new URL(target).port}`,
        'X-Forwarded-Proto': 'http',
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: 'X-Forwarded-Proto 不能把实际 HTTP 变成 HTTPS',
      headers: (target) => ({
        Origin: target.replace('http:', 'https:'),
        Forwarded: `host="${new URL(target).host}";proto=https`,
        'X-Forwarded-Host': new URL(target).host,
        'X-Forwarded-Proto': 'https',
        'X-Tattoo-Request': '1',
      }),
    },
    {
      label: '来源不能夹带路径',
      headers: (target) => ({ Origin: target + '/untrusted-path', 'X-Tattoo-Request': '1' }),
    },
  ];
  it.each(rejected)('$label 在两个真实地址都被 403 拒绝，不创建会话', async ({ headers }) => {
    for (const origin of [primaryOrigin, additionalOrigin]) {
      const response = await rawLogin(origin, headers(origin));
      expect(response.status, response.body).toBe(403);
      expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'CSRF_REJECTED' } });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await database!.session.count()).toBe(0);
    }
  });

  it('显式额外域名来源可通过配置授权，无需把实际反代 Host 当成白名单', async () => {
    await stopApi();
    const trusted = 'http://configured-extra.invalid';
    await startApi(apiPort, primaryOrigin, trusted);
    const client = await apiRequest.newContext({ timeout: 10000 });
    try {
      // The target remains the real loopback API. Only the trusted Origin header
      // represents an explicitly configured external frontend/reverse proxy.
      const response = await client.post(primaryOrigin + '/api/v1/auth/login', {
        headers: writeHeaders(trusted),
        data: { email, password },
      });
      expect(await data(response)).toMatchObject({ email, remoteWritesEnabled: false });
      sessionCookie(response);
      expect((await client.get(primaryOrigin + '/api/v1/auth/me')).status()).toBe(200);
      const foreign = await rawLogin(primaryOrigin, {
        Origin: 'http://still-untrusted.invalid',
        Host: 'still-untrusted.invalid',
        'X-Tattoo-Request': '1',
      });
      expect(foreign.status).toBe(403);
      expect(await database!.session.count()).toBe(1);
      await data(
        await client.post(primaryOrigin + '/api/v1/auth/logout', {
          headers: writeHeaders(trusted),
          data: {},
        }),
      );
      expect((await client.get(primaryOrigin + '/api/v1/auth/me')).status()).toBe(401);
    } finally {
      await client.dispose();
    }
  }, 60000);

  it('主地址 HTTPS 与 HTTP 局域网混用时 Cookie 分别正确签发，HTTP 两个主机仍可认证并读取同一文章', async () => {
    await stopApi();
    const canonical = 'https://external.example';
    await startApi(apiPort, canonical, 'http://configured-extra.invalid');
    const secureClient = await apiRequest.newContext({ timeout: 10000 });
    try {
      // This checks the actual server's HTTPS-origin Set-Cookie policy using a
      // trusted proxy-style Origin header; it does not claim a real TLS endpoint.
      const response = await secureClient.post(primaryOrigin + '/api/v1/auth/login', {
        headers: writeHeaders(canonical),
        data: { email, password },
      });
      expect(await data(response)).toMatchObject({ email, remoteWritesEnabled: false });
      sessionCookie(response, true);
    } finally {
      await secureClient.dispose();
    }

    const client = await apiRequest.newContext({ timeout: 10000 });
    try {
      for (const origin of [primaryOrigin, additionalOrigin]) {
        const response = await client.post(origin + '/api/v1/auth/login', {
          headers: writeHeaders(origin),
          data: { email, password },
        });
        expect(await data(response)).toMatchObject({ email, remoteWritesEnabled: false });
        sessionCookie(response, false);
        expect((await client.get(origin + '/api/v1/auth/me')).status()).toBe(200);
      }
      expect(
        (await client.storageState()).cookies
          .filter((cookie) => cookie.name === 'tattoo_session')
          .map((cookie) => ({ domain: cookie.domain, secure: cookie.secure }))
          .sort((a, b) => a.domain.localeCompare(b.domain)),
      ).toEqual([
        { domain: '127.0.0.1', secure: false },
        { domain: 'localhost', secure: false },
      ]);
      const draft: ArticleInput = {
        title: '主域名为 HTTPS 时局域网仍可写作',
        author: '',
        digest: '',
        sourceUrl: '',
        coverId: null,
        document: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '混合协议仍读取同一数据库' }] },
          ],
        },
      };
      const article = await data<Article>(
        await client.post(primaryOrigin + '/api/v1/articles', {
          headers: writeHeaders(primaryOrigin),
          data: draft,
        }),
      );
      expect(
        await data<Article>(await client.get(additionalOrigin + '/api/v1/articles/' + article.id)),
      ).toEqual(article);
      for (const origin of [primaryOrigin, additionalOrigin]) {
        await data(
          await client.post(origin + '/api/v1/auth/logout', {
            headers: writeHeaders(origin),
            data: {},
          }),
        );
        expect((await client.get(origin + '/api/v1/auth/me')).status()).toBe(401);
      }
      expect(await database!.delivery.count()).toBe(0);
      expect(await database!.generationJob.count()).toBe(0);
      expect(await database!.sourceJob.count()).toBe(0);
      expect(await database!.topicCreation.count()).toBe(0);
    } finally {
      await client.dispose();
    }
  }, 60000);
});
