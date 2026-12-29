import { createHash, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import type {
  DouyinVideoProject,
  AiGenerationInput,
  AiGenerationJob,
  AiModelConfig,
  AiModels,
  AiTextProtocol,
  Article,
  TopicCreationTask,
} from '@tattoo/contracts';
import { Client } from 'pg';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  advanceDouyinClip,
  clipPath,
  recoverDouyinClips,
} from '../../apps/server/src/douyin/clip-worker';
import { ArkVideoProvider } from '../../apps/server/src/ai/video-provider';
import { AiProviderError } from '../../apps/server/src/ai/provider';
import * as videoRenderer from '../../apps/server/src/douyin/render-video';
import { DouyinVideoService } from '../../apps/server/src/douyin/service';
import { AiService } from '../../apps/server/src/ai/service';
import { TopicCreationService } from '../../apps/server/src/ai/topics';
import { ContentService } from '../../apps/server/src/content/service';
import { AssetsService } from '../../apps/server/src/assets/service';
import { loadConfig, type Config } from '../../apps/server/src/config';
import type { Database } from '../../apps/server/src/database';
import { SecretBox } from '../../apps/server/src/security';
import { createAiMock, type AiMockMode } from '../helpers/ai-mock.mjs';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !/test/i.test(new URL(databaseUrl).pathname))
  throw new Error('AI 集成测试只允许专用测试库');
const schema = `tattoo_ai_${randomUUID().replaceAll('-', '')}`;
const scopedUrl = new URL(databaseUrl);
scopedUrl.searchParams.set('schema', schema);
const connection = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000 });
const email = 'ai-integration@example.com';
const password = 'ai-integration-test-password';
const textKey = 'ai-text-test-key-never-real';
const imageKey = 'ai-image-test-key-never-real';
const encryptionKey = Buffer.alloc(32, 21).toString('base64');
let database: PrismaClient;
let ai: AiService;
let topics: TopicCreationService;
let content: ContentService;
let config: Config;
let mock: Server | undefined;
let model: ReturnType<typeof createAiMock>;
let api: ChildProcess | undefined;
let apiLogs = '';
let origin = '';
let modelBaseUrl = '';
let cookie = '';
let createdSchema = false;
let storage = '';
let temporaryRoot = '';
const processing = new Set<Promise<boolean>>();

function request(path: string, method = 'GET', body?: unknown, session = cookie) {
  return fetch(origin + '/api/v1' + path, {
    method,
    headers: {
      ...(session ? { Cookie: session } : {}),
      ...(method !== 'GET'
        ? { Origin: origin, 'X-Tattoo-Request': '1', 'Content-Type': 'application/json' }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
}

async function data<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { data: T; error?: unknown };
  expect(response.ok, JSON.stringify(body)).toBe(true);
  return body.data;
}

async function configure(capability: 'text' | 'image', overrides: Record<string, unknown> = {}) {
  return data<AiModelConfig>(
    await request('/ai/models/' + capability, 'PUT', {
      baseUrl: modelBaseUrl,
      model: `test-${capability}-model`,
      apiKey: capability === 'text' ? textKey : imageKey,
      imageSize: capability === 'image' ? '1536x1024' : '',
      imageResponseFormat: 'auto',
      ...overrides,
    }),
  );
}

async function enqueue(kind: AiGenerationInput['kind'], overrides: Record<string, unknown> = {}) {
  return data<AiGenerationJob>(
    await request('/ai/jobs', 'POST', {
      requestKey: randomUUID(),
      kind,
      prompt: kind.startsWith('TEST_') ? '' : '请生成一份可编辑的本地测试内容',
      ...(kind === 'REWRITE' ? { sourceText: '等待改写的原文。' } : {}),
      ...overrides,
    }),
  );
}

async function getJob(id: string) {
  return data<AiGenerationJob>(await request('/ai/jobs/' + id));
}

function processNext() {
  const running = ai.processNext(async () => undefined);
  processing.add(running);
  void running.finally(() => processing.delete(running)).catch(() => undefined);
  return running;
}

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配 AI 测试端口');
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}

beforeAll(async () => {
  await connection.connect();
  await connection.query(`CREATE SCHEMA "${schema}"`);
  createdSchema = true;
  await connection.query(`SET search_path TO "${schema}"`);
  const migrations = resolve('apps/server/prisma/migrations');
  for (const item of (await readdir(migrations, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name)))
    await connection.query(await readFile(join(migrations, item.name, 'migration.sql'), 'utf8'));
  database = new PrismaClient({ datasources: { db: { url: scopedUrl.toString() } } });
  await database.$connect();
  temporaryRoot = await realpath(tmpdir());
  storage = await mkdtemp(join(temporaryRoot, 'tattoo-ai-integration-'));
  model = createAiMock(
    await sharp({ create: { width: 240, height: 140, channels: 3, background: '#476b5a' } })
      .png()
      .toBuffer(),
  );
  mock = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const pathname = new URL(incoming.url ?? '/', 'http://mock.local').pathname;
    outgoing.setHeader('Content-Type', 'application/json');
    if (!(await model.handle(incoming, outgoing, pathname, Buffer.concat(chunks)))) {
      outgoing.statusCode = 404;
      outgoing.end(JSON.stringify({ error: 'unexpected model path' }));
    }
  });
  await new Promise<void>((done) => mock!.listen(0, '127.0.0.1', done));
  const address = mock.address();
  if (!address || typeof address === 'string') throw new Error('模型接口未监听');
  modelBaseUrl = `http://127.0.0.1:${address.port}/v1`;
  const apiPort = await unusedPort();
  origin = `http://127.0.0.1:${apiPort}`;
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: scopedUrl.toString(),
    APP_ENCRYPTION_KEY: encryptionKey,
    APP_ORIGIN: origin,
    PORT: String(apiPort),
    STORAGE_PATH: storage,
    ADMIN_EMAIL: email,
    ADMIN_PASSWORD: password,
    COOKIE_SECURE: 'false',
    REMOTE_WRITES_ENABLED: 'false',
  };
  config = loadConfig(env);
  ai = new AiService(database as Database, config, new AssetsService(database as Database, config));
  content = new ContentService(database as Database);
  topics = new TopicCreationService(database as Database, content);
  api = spawn(process.execPath, [resolve('apps/server/dist/main.js')], {
    cwd: resolve('.'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const output of [api.stdout, api.stderr])
    output?.on('data', (chunk: Buffer) => {
      apiLogs = (apiLogs + chunk.toString('utf8')).slice(-32768);
    });
  const deadline = Date.now() + 60000;
  let ready = false;
  while (Date.now() < deadline) {
    if (api.exitCode !== null) throw new Error('AI API 提前退出：' + apiLogs);
    try {
      ready = (await fetch(origin + '/api/v1/health/ready', { signal: AbortSignal.timeout(1000) }))
        .ok;
    } catch {}
    if (ready) break;
    await sleep(100);
  }
  if (!ready) throw new Error('AI API 就绪超时：' + apiLogs);
  const login = await request('/auth/login', 'POST', { email, password }, '');
  await data(login);
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
}, 90000);

afterEach(async () => {
  model?.releaseAll();
  await Promise.allSettled([...processing]);
  model?.setNext({ nextText: 'success', nextImage: 'success' });
  await database?.generationJob.updateMany({
    where: { state: { in: ['QUEUED', 'RUNNING'] } },
    data: { state: 'FAILED', executionId: null },
  });
  await database?.topicCreation.updateMany({
    where: { state: { in: ['QUEUED', 'RUNNING'] } },
    data: { state: 'FAILED' },
  });
}, 35000);

afterAll(async () => {
  if (api && api.exitCode === null && api.signalCode === null) {
    const exited = new Promise<void>((done) => api!.once('exit', () => done()));
    api.kill('SIGKILL');
    await Promise.race([
      exited,
      sleep(5000).then(() => {
        throw new Error('AI API 未及时退出');
      }),
    ]);
  }
  model?.releaseAll();
  if (mock) {
    mock.closeAllConnections();
    await new Promise<void>((done) => mock!.close(() => done()));
  }
  await database?.$disconnect();
  if (createdSchema) {
    if (!/^tattoo_ai_[0-9a-f]{32}$/.test(schema)) throw new Error('AI schema 清理范围无效');
    await connection.query(`DROP SCHEMA "${schema}" CASCADE`);
  }
  await connection.end();
  if (storage) {
    if (
      dirname(storage) !== temporaryRoot ||
      !basename(storage).startsWith('tattoo-ai-integration-')
    )
      throw new Error('AI 素材清理范围无效');
    await rm(storage, { recursive: true });
  }
}, 15000);

describe('AI 配置与生成 / 真实 API、PostgreSQL 和隔离模型接口', () => {
  it('保存、更新和移除配音配置时保留版本，密钥仅在同来源下复用', async () => {
    const url = '/ai/models/speech';
    const speechKey = 'test-only-speech-secret';
    const input = { baseUrl: modelBaseUrl, model: 'tts-model', voice: 'voice-one' };
    expect((await request(url, 'PUT', { ...input, voice: ' ' })).status).toBe(400);
    const saved = await data<AiModelConfig>(
      await request(url, 'PUT', { ...input, apiKey: speechKey }),
    );
    expect(saved).toMatchObject({
      capability: 'speech',
      protocol: 'audio-speech',
      voice: input.voice,
      hasApiKey: true,
    });
    const listed = await data<AiModels>(await request('/ai/models'));
    expect(listed.speech).toEqual(saved);
    expect(JSON.stringify(listed)).not.toContain(speechKey);
    expect(
      (await request(url, 'PUT', { ...input, baseUrl: 'https://other.example/v1' })).status,
    ).toBe(400);
    const updated = await data<AiModelConfig>(
      await request(url, 'PUT', { ...input, voice: 'voice-two' }),
    );
    expect(updated.version).toBe(saved.version + 1);
    const row = await database.aiModel.findUniqueOrThrow({ where: { capability: 'speech' } });
    expect(new SecretBox(encryptionKey).decrypt(row.apiKeyEncrypted)).toBe(speechKey);
    await expect(ai.speechProvider(saved.version)).rejects.toThrow('语音模型配置已更改');
    await data(await request(url, 'DELETE'));
    expect((await data<AiModels>(await request('/ai/models'))).speech).toBeNull();
    expect(await ai.speechProvider()).toBeNull();
    await expect(ai.speechProvider(updated.version)).rejects.toThrow('语音模型配置已更改');
    const removed = await database.aiModel.findUniqueOrThrow({ where: { capability: 'speech' } });
    expect(removed).toMatchObject({ configured: false, voice: '', apiKeyEncrypted: '' });
    expect((await request(url + '/preview', 'POST')).status).toBe(400);
  });

  it('配置、生成与记录必须登录，跨站写被拒绝，未配置时不创建任务', async () => {
    expect((await request('/ai/models', 'GET', undefined, '')).status).toBe(401);
    expect((await request('/ai/jobs', 'GET', undefined, '')).status).toBe(401);
    expect((await request('/ai/models/text', 'PUT', {}, '')).status).toBe(401);
    const crossSite = await fetch(origin + '/api/v1/ai/models/text', {
      method: 'PUT',
      headers: {
        Cookie: cookie,
        Origin: 'https://foreign.example',
        'X-Tattoo-Request': '1',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(crossSite.status).toBe(403);
    expect(
      (
        await request('/ai/models/text', 'PUT', {
          baseUrl: 'file:///secret',
          model: 'test',
          apiKey: textKey,
        })
      ).status,
    ).toBe(400);
    const missing = await request('/ai/jobs', 'POST', {
      requestKey: randomUUID(),
      kind: 'ARTICLE',
      prompt: '测试文章',
    });
    expect(missing.status).toBe(400);
    expect(await database.generationJob.count()).toBe(0);
    expect(model.calls).toEqual({ text: 0, image: 0 });
    expect((await request('/ai/topics', 'GET', undefined, '')).status).toBe(401);
    await configure('text');
    expect(
      (
        await request('/ai/topics', 'POST', {
          requestKey: randomUUID(),
          topic: '仅一个主题也需要两类模型',
        })
      ).status,
    ).toBe(400);
    expect(await database.topicCreation.count()).toBe(0);
    expect(await database.generationJob.count()).toBe(0);
    expect(model.calls).toEqual({ text: 0, image: 0 });
  });

  it('文本和图片配置分别加密、脱敏与持久保存，空密钥保留原值', async () => {
    const text = await configure('text');
    const image = await configure('image');
    expect(text.protocol).toBe('chat-completions');
    expect(text.anthropicMaxTokens).toBe(4096);
    expect(image.protocol).toBe('images-generations');
    expect(text.hasApiKey).toBe(true);
    const publicResponse = await request('/ai/models');
    const body = await publicResponse.text();
    expect(body).not.toContain(textKey);
    expect(body).not.toContain(imageKey);
    expect(body).not.toContain('apiKeyEncrypted');
    const stored = await database.aiModel.findUniqueOrThrow({ where: { capability: 'text' } });
    expect(stored.apiKeyEncrypted).not.toBe(textKey);
    expect(new SecretBox(encryptionKey).decrypt(stored.apiKeyEncrypted)).toBe(textKey);
    const updated = await configure('text', { apiKey: '', model: 'test-text-model-updated' });
    expect(updated.version).toBe(text.version + 1);
    expect(
      new SecretBox(encryptionKey).decrypt(
        (await database.aiModel.findUniqueOrThrow({ where: { capability: 'text' } }))
          .apiKeyEncrypted,
      ),
    ).toBe(textKey);
    const list = await data<AiModels>(await request('/ai/models'));
    expect(list.text?.model).toBe('test-text-model-updated');
    expect(list.image?.model).toBe('test-image-model');
  });

  it.each(['QUEUED', 'SUCCEEDED', 'FAILED', 'UNCERTAIN', 'FAILED_WITH_IMAGE'])(
    '旧库重复封面升级后保留任务与调用记录，按父任务指定的 %s 封面决定能否重试',
    async (currentState) => {
      const legacy = `tattoo_cover_upgrade_${randomUUID().replaceAll('-', '')}`;
      const migrations = resolve('apps/server/prisma/migrations');
      const upgrade = '20261225120000_reuse_legacy_cover';
      const modelId = randomUUID();
      const topicId = randomUUID();
      const currentId = randomUUID();
      const currentKey = randomUUID();
      await connection.query(`CREATE SCHEMA "${legacy}"`);
      try {
        await connection.query(`SET search_path TO "${legacy}"`);
        const dirs = (await readdir(migrations, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort();
        for (const dir of dirs.filter((name) => name < '20261217100000_topic_illustrations')) {
          await connection.query(await readFile(join(migrations, dir, 'migration.sql'), 'utf8'));
        }
        await connection.query(
          `INSERT INTO "AiModel" ("id","capability","baseUrl","model","apiKeyEncrypted","updatedAt")
         VALUES ($1,'image',$2,'legacy','fixture',NOW())`,
          [modelId, modelBaseUrl],
        );
        await connection.query(
          `INSERT INTO "TopicCreation" ("id","requestKey","topic","textModelId","textConfigVersion",
          "imageModelId","imageConfigVersion","coverJobId","coverRequestKey","updatedAt")
         VALUES ($1,$2,'legacy', $3,1,$3,1,$4,$5,NOW())`,
          [topicId, randomUUID(), modelId, currentId, currentKey],
        );
        const insertCover = (state: string, id = randomUUID(), key = randomUUID()) =>
          connection.query(
            `INSERT INTO "GenerationJob" ("id","requestKey","topicId","kind","capability","modelId","model",
           "configVersion","inputHash","prompt","state","executionId","result","error","updatedAt")
           VALUES ($1,$2,$3,'COVER','image',$4,'legacy',1,'hash','legacy cover',$5,$6,$7,$8,NOW())`,
            [
              id,
              key,
              topicId,
              modelId,
              state,
              randomUUID(),
              JSON.stringify({ reference: key }),
              state === 'FAILED' ? 'refused' : null,
            ],
          );
        const reusable = currentState === 'FAILED_WITH_IMAGE';
        await insertCover(reusable ? 'FAILED' : currentState, currentId, currentKey);
        const previousId = randomUUID();
        const previousKey = randomUUID();
        if (reusable) {
          const assetId = randomUUID();
          await connection.query(
            `INSERT INTO "Asset" ("id","name","mime","size","width","height","sha256","path")
             VALUES ($1,'cover.png','image/png',42,1200,630,'fixture','legacy/cover.png')`,
            [assetId],
          );
          await insertCover('SUCCEEDED', previousId, previousKey);
          await connection.query('UPDATE "GenerationJob" SET "result"=$1 WHERE id=$2', [
            JSON.stringify({ type: 'image', asset: { id: assetId } }),
            previousId,
          ]);
          await connection.query(`UPDATE "TopicCreation" SET "state"='FAILED', "stage"='COVER'`);
        }
        for (const state of [
          'SUCCEEDED',
          'SUCCEEDED',
          'QUEUED',
          'RUNNING',
          'FAILED',
          'UNCERTAIN',
        ]) {
          await insertCover(state);
        }
        const snapshot = async () =>
          (
            await connection.query(
              `SELECT to_jsonb(j) - 'supersededCover' - 'topicBlockIndex' AS job
        FROM "GenerationJob" j ORDER BY id`,
            )
          ).rows;
        const before = await snapshot();
        expect(before).toHaveLength(reusable ? 8 : 7);
        for (const dir of dirs.filter(
          (name) => name >= '20261217100000_topic_illustrations' && name <= upgrade,
        )) {
          await connection.query(await readFile(join(migrations, dir, 'migration.sql'), 'utf8'));
        }
        expect(await snapshot()).toEqual(before);
        expect(
          (await connection.query('SELECT "coverJobId","coverRequestKey" FROM "TopicCreation"'))
            .rows,
        ).toEqual([
          {
            coverJobId: reusable ? previousId : currentId,
            coverRequestKey: reusable ? previousKey : currentKey,
          },
        ]);
        const active = await connection.query(
          `SELECT id FROM "GenerationJob" WHERE NOT "supersededCover" AND "state" IN ('QUEUED','RUNNING','SUCCEEDED')`,
        );
        const canRetry = ['FAILED', 'UNCERTAIN'].includes(currentState);
        expect(active.rows).toEqual(canRetry ? [] : [{ id: reusable ? previousId : currentId }]);
        if (canRetry) expect((await insertCover('QUEUED')).rowCount).toBe(1);
        await expect(insertCover('QUEUED')).rejects.toMatchObject({
          code: '23505',
          constraint: 'GenerationJob_topic_cover_key',
        });
      } finally {
        await connection.query('ROLLBACK');
        await connection.query(`SET search_path TO "${schema}"`);
        await connection.query(`DROP SCHEMA "${legacy}" CASCADE`);
      }
    },
    30000,
  );

  it('升级旧数据库保留密钥与任务，回填协议并为历史任务初始化空资料快照', async () => {
    const migrationSchema = `tattoo_ai_migration_${randomUUID().replaceAll('-', '')}`;
    const migrations = resolve('apps/server/prisma/migrations');
    const textId = randomUUID();
    const imageId = randomUUID();
    const preservedKey = new SecretBox(encryptionKey).encrypt(textKey);
    await connection.query('BEGIN');
    try {
      await connection.query(`CREATE SCHEMA "${migrationSchema}"`);
      await connection.query(`SET LOCAL search_path TO "${migrationSchema}"`);
      for (const directory of ['20261120000000_initial', '20261123000000_ai_generation'])
        await connection.query(
          await readFile(join(migrations, directory, 'migration.sql'), 'utf8'),
        );
      for (const [id, capability] of [
        [textId, 'text'],
        [imageId, 'image'],
      ]) {
        await connection.query(
          'INSERT INTO "AiModel" ("id", "capability", "baseUrl", "model", "apiKeyEncrypted", "version", "updatedAt") VALUES ($1, $2, $3, $4, $5, 7, NOW())',
          [id, capability, modelBaseUrl, `legacy-${capability}`, preservedKey],
        );
        await connection.query(
          'INSERT INTO "GenerationJob" ("id", "requestKey", "kind", "capability", "modelId", "model", "configVersion", "inputHash", "prompt", "state", "result", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 7, $7, $8, $9, $10, NOW())',
          [
            randomUUID(),
            randomUUID(),
            capability === 'text' ? 'REWRITE' : 'COVER',
            capability,
            id,
            `legacy-${capability}`,
            'legacy-input-hash',
            'legacy prompt',
            'SUCCEEDED',
            JSON.stringify({ type: 'text', text: 'preserved legacy result' }),
          ],
        );
      }
      await connection.query(
        await readFile(join(migrations, '20261124000000_ai_protocols', 'migration.sql'), 'utf8'),
      );
      await connection.query(
        await readFile(join(migrations, '20261124010000_sources', 'migration.sql'), 'utf8'),
      );
      await connection.query(
        await readFile(join(migrations, '20261124120000_topic_creation', 'migration.sql'), 'utf8'),
      );
      expect((await connection.query('SELECT "topicId" FROM "GenerationJob"')).rows).toEqual([
        { topicId: null },
        { topicId: null },
      ]);
      expect(
        Number(
          (await connection.query('SELECT COUNT(*) AS count FROM "TopicCreation"')).rows[0].count,
        ),
      ).toBe(0);
      const references = await connection.query('SELECT "sourceReferences" FROM "GenerationJob"');
      expect(references.rows).toEqual([{ sourceReferences: [] }, { sourceReferences: [] }]);
      for (const table of ['Source', 'SourceFeed', 'SourceSearchConfig', 'SourceJob']) {
        const rows = await connection.query(`SELECT COUNT(*) AS count FROM "${table}"`);
        expect(Number(rows.rows[0].count)).toBe(0);
      }
      await connection.query(
        await readFile(join(migrations, '20261203090000_ai_video_model', 'migration.sql'), 'utf8'),
      );
      expect((await connection.query('SELECT "configured" FROM "AiModel"')).rows).toEqual([
        { configured: true },
        { configured: true },
      ]);
      const configurations = await connection.query(
        'SELECT "capability", "protocol", "anthropicMaxTokens", "version", "apiKeyEncrypted" FROM "AiModel" ORDER BY "capability"::text',
      );
      expect(configurations.rows).toEqual([
        {
          capability: 'image',
          protocol: 'images-generations',
          anthropicMaxTokens: 4096,
          version: 7,
          apiKeyEncrypted: preservedKey,
        },
        {
          capability: 'text',
          protocol: 'chat-completions',
          anthropicMaxTokens: 4096,
          version: 7,
          apiKeyEncrypted: preservedKey,
        },
      ]);
      const jobs = await connection.query(
        'SELECT "capability", "protocol", "configVersion", "state", "result" FROM "GenerationJob" ORDER BY "capability"::text',
      );
      expect(jobs.rows).toEqual([
        {
          capability: 'image',
          protocol: 'images-generations',
          configVersion: 7,
          state: 'SUCCEEDED',
          result: { type: 'text', text: 'preserved legacy result' },
        },
        {
          capability: 'text',
          protocol: 'chat-completions',
          configVersion: 7,
          state: 'SUCCEEDED',
          result: { type: 'text', text: 'preserved legacy result' },
        },
      ]);
    } finally {
      // Roll back the complete isolated schema, including fixtures and migrated tables.
      await connection.query('ROLLBACK');
    }
  });

  it.each(['chat-completions', 'responses', 'anthropic-messages'] as const)(
    '%s 配置持久保存，并通过真实 HTTP 生成可编辑文章与改写结果',
    async (protocol: AiTextProtocol) => {
      const configured = await configure('text', { protocol, anthropicMaxTokens: 6144 });
      const reloaded = (await data<AiModels>(await request('/ai/models'))).text!;
      expect(reloaded.protocol).toBe(protocol);
      expect(reloaded.version).toBe(configured.version);
      expect(reloaded.anthropicMaxTokens).toBe(protocol === 'anthropic-messages' ? 6144 : 4096);
      const before = model.calls.text;
      const article = await enqueue('ARTICLE');
      expect(article.protocol).toBe(protocol);
      await processNext();
      const completed = await getJob(article.id);
      expect(completed.state).toBe('SUCCEEDED');
      expect(completed.protocol).toBe(protocol);
      expect(completed.result).toMatchObject({ type: 'article', title: 'AI 生成测试文章' });
      expect(JSON.stringify(completed.result)).not.toContain('private reasoning');
      const rewrite = await enqueue('REWRITE');
      await processNext();
      expect((await getJob(rewrite.id)).result).toEqual({
        type: 'text',
        text: '这是模型改写后的段落。',
      });
      expect(model.calls.text).toBe(before + 2);
      const last = model.requests.at(-1)!;
      const hash = (value: string) => createHash('sha256').update(value).digest('hex');
      expect(last.protocol).toBe(protocol);
      expect(last.task).toBe('REWRITE');
      expect(last.stream).toBe(false);
      expect(last.authorizationHash).toBe(
        hash(protocol === 'anthropic-messages' ? '' : 'Bearer ' + textKey),
      );
      expect(last.xApiKeyHash).toBe(hash(protocol === 'anthropic-messages' ? textKey : ''));
      expect(last.anthropicVersion).toBe(protocol === 'anthropic-messages' ? '2023-06-01' : null);
      expect(last.maxTokens).toBe(protocol === 'anthropic-messages' ? 6144 : null);
      expect(last.store).toBe(protocol === 'responses' ? false : null);
      const history = await data<{ items: AiGenerationJob[] }>(await request('/ai/jobs'));
      expect(history.items.find((entry) => entry.id === article.id)?.protocol).toBe(protocol);
    },
  );

  it('切换协议使排队任务失效并保留历史协议，输出上限变更也产生新配置版本', async () => {
    const original = await configure('text', { protocol: 'responses' });
    const queued = await enqueue('ARTICLE');
    const before = model.calls.text;
    const changed = await configure('text', {
      apiKey: '',
      protocol: 'anthropic-messages',
      anthropicMaxTokens: 8192,
    });
    expect(changed.version).toBe(original.version + 1);
    expect(changed.hasApiKey).toBe(true);
    expect(changed.lastValidation).toBeNull();
    await processNext();
    const rejected = await getJob(queued.id);
    expect(rejected.state).toBe('FAILED');
    expect(rejected.protocol).toBe('responses');
    expect(model.calls.text).toBe(before);
    const same = await configure('text', {
      apiKey: '',
      protocol: 'anthropic-messages',
      anthropicMaxTokens: 8192,
    });
    expect(same.version).toBe(changed.version);
    const next = await configure('text', {
      apiKey: '',
      protocol: 'anthropic-messages',
      anthropicMaxTokens: 12288,
    });
    expect(next.version).toBe(changed.version + 1);
  });

  it('拒绝能力与协议不匹配和非法 Anthropic 输出上限，保留原配置', async () => {
    const original = await configure('text');
    for (const [capability, overrides] of [
      ['text', { protocol: 'images-generations' }],
      ['image', { protocol: 'responses' }],
      ['text', { protocol: 'unsupported' }],
      ['text', { protocol: 'anthropic-messages', anthropicMaxTokens: 0 }],
      ['text', { protocol: 'anthropic-messages', anthropicMaxTokens: 1.5 }],
      ['text', { protocol: 'anthropic-messages', anthropicMaxTokens: 128001 }],
    ] as const) {
      const response = await request('/ai/models/' + capability, 'PUT', {
        baseUrl: modelBaseUrl,
        model: 'invalid-change',
        ...overrides,
      });
      expect(response.status).toBe(400);
    }
    expect((await data<AiModels>(await request('/ai/models'))).text?.version).toBe(
      original.version,
    );
  });

  it.each(['responses', 'anthropic-messages'] as const)(
    '%s 可明确清除凭据连接无密钥服务，不附带其他协议的鉴权头',
    async (protocol) => {
      await configure('text');
      const cleared = await configure('text', { protocol, apiKey: '', clearApiKey: true });
      expect(cleared.hasApiKey).toBe(false);
      const job = await enqueue('TEST_TEXT');
      await processNext();
      expect((await getJob(job.id)).state).toBe('SUCCEEDED');
      const last = model.requests.at(-1)!;
      const emptyHash = createHash('sha256').update('').digest('hex');
      expect(last.authorizationHash).toBe(emptyHash);
      expect(last.xApiKeyHash).toBe(emptyHash);
    },
  );

  it.each([
    ['responses', 'truncated'],
    ['responses', 'content-refused'],
    ['responses', 'tool-output'],
    ['anthropic-messages', 'truncated'],
    ['anthropic-messages', 'content-refused'],
    ['anthropic-messages', 'tool-output'],
  ] as const)('%s %s 不产生可采用候选，也不自动重发', async (protocol, mode) => {
    await configure('text', { protocol });
    model.setNext({ nextText: mode });
    const job = await enqueue('REWRITE');
    const before = model.calls.text;
    await processNext();
    const completed = await getJob(job.id);
    expect(completed.state).toBe('FAILED');
    expect(completed.result).toBeNull();
    expect(completed.error).toBeTruthy();
    expect(await processNext()).toBe(false);
    expect(model.calls.text).toBe(before + 1);
  });

  it('分别实际验证文本和图片能力，关闭微信写入也能生成，生成结果不自动改文章或投递', async () => {
    await configure('text');
    await configure('image');
    const counts = {
      articles: await database.article.count(),
      revisions: await database.revision.count(),
      deliveries: await database.delivery.count(),
    };
    const text = await enqueue('TEST_TEXT');
    expect(text.state).toBe('QUEUED');
    expect(await processNext()).toBe(true);
    expect((await getJob(text.id)).result).toEqual({ type: 'text', text: '模型文字验证成功' });
    let list = await data<AiModels>(await request('/ai/models'));
    expect(list.text?.lastValidation?.state).toBe('SUCCEEDED');
    expect(list.image?.lastValidation).toBeNull();
    const image = await enqueue('TEST_IMAGE', { sourceText: '图片验证不应携带这段文章参考' });
    await processNext();
    const completed = await getJob(image.id);
    expect(completed.state).toBe('SUCCEEDED');
    expect(completed.result?.type).toBe('image');
    if (completed.result?.type !== 'image') throw new Error('图片结果缺失');
    const asset = await request('/assets/' + completed.result.asset.id);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('image/png');
    expect(await sharp(Buffer.from(await asset.arrayBuffer())).metadata()).toMatchObject({
      width: 240,
      height: 140,
    });
    list = await data<AiModels>(await request('/ai/models'));
    expect(list.image?.lastValidation?.state).toBe('SUCCEEDED');
    const imageRequest = model.requests.at(-1)!;
    expect(imageRequest.authorizationHash).toBe(
      createHash('sha256')
        .update('Bearer ' + imageKey)
        .digest('hex'),
    );
    expect(imageRequest.responseFormat).toBeNull();
    expect(imageRequest.size).toBe('1536x1024');
    expect(imageRequest.prompt).not.toContain('图片验证不应携带这段文章参考');
    expect({
      articles: await database.article.count(),
      revisions: await database.revision.count(),
      deliveries: await database.delivery.count(),
    }).toEqual(counts);
  });

  it('切换模型服务来源不能静默转发旧密钥，明确清除后才可保存无密钥服务', async () => {
    const original = await configure('text');
    const otherOrigin = 'https://different-model-provider.invalid/v1';
    const changed = { baseUrl: otherOrigin, model: 'other-text-model', apiKey: '' };
    expect((await request('/ai/models/text', 'PUT', changed)).status).toBe(400);
    let current = (await data<AiModels>(await request('/ai/models'))).text!;
    expect(current.baseUrl).toBe(original.baseUrl);
    expect(current.version).toBe(original.version);
    expect(current.hasApiKey).toBe(true);
    expect(
      (await request('/ai/models/text', 'PUT', { ...changed, apiKey: textKey, clearApiKey: true }))
        .status,
    ).toBe(400);
    const cleared = await data<AiModelConfig>(
      await request('/ai/models/text', 'PUT', { ...changed, clearApiKey: true }),
    );
    expect(cleared.baseUrl).toBe(otherOrigin);
    expect(cleared.hasApiKey).toBe(false);
    expect(
      (await database.aiModel.findUniqueOrThrow({ where: { capability: 'text' } })).apiKeyEncrypted,
    ).toBe('');
    current = await configure('text');
    expect(current.baseUrl).toBe(original.baseUrl);
    expect(current.hasApiKey).toBe(true);
  });

  it('重复请求只执行一次，冲突请求被拒绝，候选需要明确保存才进入文章修订', async () => {
    await configure('text');
    const input = { requestKey: randomUUID(), kind: 'ARTICLE', prompt: '写一篇关于内容创作的文章' };
    const responses = await Promise.all([
      request('/ai/jobs', 'POST', input),
      request('/ai/jobs', 'POST', input),
    ]);
    const jobs = await Promise.all(responses.map((response) => data<AiGenerationJob>(response)));
    expect(jobs[0]!.id).toBe(jobs[1]!.id);
    expect(await database.generationJob.count({ where: { requestKey: input.requestKey } })).toBe(1);
    expect(
      (await request('/ai/jobs', 'POST', { ...input, prompt: '不能偷偷替换同一请求的要求' }))
        .status,
    ).toBe(409);
    const count = await database.article.count();
    const before = model.calls.text;
    await processNext();
    const job = await getJob(jobs[0]!.id);
    expect(job.state).toBe('SUCCEEDED');
    expect(job.result?.type).toBe('article');
    expect(await database.article.count()).toBe(count);
    expect(await processNext()).toBe(false);
    expect(model.calls.text).toBe(before + 1);
    if (job.result?.type !== 'article') throw new Error('文章候选缺失');
    const article = await data<Article>(
      await request('/articles', 'POST', {
        title: job.result.title,
        digest: job.result.digest,
        document: job.result.document,
        author: 'AI 测试作者',
        sourceUrl: '',
        coverId: null,
      }),
    );
    expect(article.title).toBe('AI 生成测试文章');
    expect(article.version).toBe(1);
    expect(JSON.stringify(article.document)).toContain('人工审阅后保存');
    expect(await database.delivery.count()).toBe(0);
  });

  it.each([
    ['text', 'malformed', 'ARTICLE', 'FAILED'],
    ['text', 'refused', 'TEST_TEXT', 'FAILED'],
    ['text', 'disconnect', 'TEST_TEXT', 'UNCERTAIN'],
    ['image', 'invalid-image', 'COVER', 'FAILED'],
  ] as const)(
    '%s %s 失败可见，未显式重新生成不会再次调用',
    async (capability, mode, kind, expected) => {
      await configure(capability);
      model.setNext(
        capability === 'text'
          ? { nextText: mode as AiMockMode }
          : { nextImage: mode as AiMockMode },
      );
      const job = await enqueue(kind);
      const before = model.calls[capability];
      await processNext();
      const completed = await getJob(job.id);
      expect(completed.state).toBe(expected);
      expect(completed.error).toBeTruthy();
      expect(JSON.stringify(completed)).not.toContain(textKey);
      expect(JSON.stringify(completed)).not.toContain(imageKey);
      expect(await processNext()).toBe(false);
      expect(model.calls[capability]).toBe(before + 1);
    },
  );

  it('排队后配置发生变化时明确失败，不静默切换模型或凭据', async () => {
    await configure('text');
    const job = await enqueue('ARTICLE');
    const before = model.calls.text;
    await configure('text', { model: 'a-different-model' });
    await processNext();
    const completed = await getJob(job.id);
    expect(completed.state).toBe('FAILED');
    expect(completed.error).toMatch(/配置|变化|更改/);
    expect(model.calls.text).toBe(before);
  });

  it('显式重新生成使用新意图，保留失败结果，图片 URL 结果也保存为本地受保护素材', async () => {
    await configure('image', { imageResponseFormat: 'url' });
    model.setNext({ nextImage: 'refused' });
    const failed = await enqueue('ILLUSTRATION');
    const before = model.calls.image;
    await processNext();
    expect((await getJob(failed.id)).state).toBe('FAILED');
    model.setNext({ nextImage: 'url' });
    const retry = await enqueue('ILLUSTRATION', { sourceText: '插图应参考这段已编辑的正文内容' });
    expect(retry.id).not.toBe(failed.id);
    await processNext();
    const completed = await getJob(retry.id);
    expect(completed.state).toBe('SUCCEEDED');
    expect(completed.result?.type).toBe('image');
    expect((await getJob(failed.id)).state).toBe('FAILED');
    expect(model.calls.image).toBe(before + 2);
    expect(model.requests.at(-1)?.responseFormat).toBe('url');
    expect(model.requests.at(-1)?.prompt).toContain('插图应参考这段已编辑的正文内容');
    if (completed.result?.type !== 'image') throw new Error('插图结果缺失');
    expect(completed.result.asset.url).toBe('/api/v1/assets/' + completed.result.asset.id);
    expect(
      (await request('/assets/' + completed.result.asset.id, 'GET', undefined, '')).status,
    ).toBe(401);
  });

  it('生成执行时拒绝修改同一模型配置，完成后才能轮换', async () => {
    await configure('text');
    model.setNext({ nextText: 'hold' });
    const job = await enqueue('TEST_TEXT');
    const before = model.calls.text;
    const running = processNext();
    await expect.poll(() => model.calls.text).toBe(before + 1);
    expect((await getJob(job.id)).state).toBe('RUNNING');
    const changed = await request('/ai/models/text', 'PUT', {
      baseUrl: modelBaseUrl,
      model: 'changed-while-running',
      apiKey: textKey,
    });
    expect(changed.status).toBe(409);
    model.releaseAll();
    await running;
    expect((await getJob(job.id)).state).toBe('SUCCEEDED');
    await configure('text', { model: 'changed-after-running' });
  }, 25000);

  it('恢复把执行中生成标记待核对，迟到执行者不能再提交结果，排队任务仍可显式运行', async () => {
    await configure('text');
    model.setNext({ nextText: 'hold' });
    const first = await enqueue('TEST_TEXT');
    const before = model.calls.text;
    const running = processNext();
    await expect.poll(() => model.calls.text).toBe(before + 1);
    const queued = await enqueue('TEST_TEXT');
    await ai.recover();
    expect((await getJob(first.id)).state).toBe('UNCERTAIN');
    expect((await getJob(queued.id)).state).toBe('QUEUED');
    model.releaseAll();
    await running;
    expect((await getJob(first.id)).state).toBe('UNCERTAIN');
    expect((await getJob(first.id)).result).toBeNull();
    await processNext();
    expect((await getJob(queued.id)).state).toBe('SUCCEEDED');
    expect(model.calls.text).toBe(before + 2);
  }, 25000);
  it('选择的资料正文和来源固化到生成任务，刷新资料后同一请求仍返回原始快照', async () => {
    await configure('text');
    const url = `https://example.com/reference/${randomUUID()}`;
    const original = '已保存资料中的原始可靠正文。';
    const source = await database.source.create({
      data: {
        url,
        urlHash: createHash('sha256').update(url).digest('hex'),
        resolvedUrl: url,
        title: '原始参考资料',
        text: original,
        contentHash: createHash('sha256').update(original).digest('hex'),
        contentKind: 'article',
        origin: 'url',
      },
    });
    const input = {
      requestKey: randomUUID(),
      kind: 'ARTICLE',
      prompt: '基于选定资料写文章',
      sourceText: '另外提供的手填参考。',
      sourceIds: [source.id],
    };
    const first = await data<AiGenerationJob>(await request('/ai/jobs', 'POST', input));
    expect(first.sourceText).toContain(original);
    expect(first.sourceText).toContain(input.sourceText);
    expect(first.sourceText).toContain(url);
    expect(first.sourceReferences).toEqual([
      {
        id: source.id,
        title: source.title,
        url,
        contentHash: source.contentHash,
        fetchedAt: source.fetchedAt.toISOString(),
      },
    ]);
    await database.source.update({
      where: { id: source.id },
      data: {
        title: '后来更新的参考资料',
        text: '后来的内容不能改写原始请求。',
        contentHash: 'updated-content-hash',
        fetchedAt: new Date(),
      },
    });
    const repeated = await data<AiGenerationJob>(await request('/ai/jobs', 'POST', input));
    expect(repeated.id).toBe(first.id);
    expect(repeated.sourceText).toBe(first.sourceText);
    expect(repeated.sourceReferences).toEqual(first.sourceReferences);
    await processNext();
    expect((await getJob(first.id)).state).toBe('SUCCEEDED');
    expect(model.requests.at(-1)?.prompt).toContain(original);
    expect(model.requests.at(-1)?.prompt).toContain(url);
    expect(model.requests.at(-1)?.prompt).not.toContain('后来的内容');
    const next = await data<AiGenerationJob>(
      await request('/ai/jobs', 'POST', { ...input, requestKey: randomUUID() }),
    );
    expect(next.sourceText).toContain('后来的内容');
    expect(next.sourceReferences[0]?.title).toBe('后来更新的参考资料');
    expect((await request('/ai/jobs', 'POST', { ...input, sourceIds: [] })).status).toBe(409);
  });

  it('资料缺失、空文字、重复选择、不支持的用途或总参考超限均在模型调用前拒绝', async () => {
    await configure('text');
    const beforeCalls = model.calls.text;
    const beforeJobs = await database.generationJob.count();
    const sources = [];
    for (const [index, text] of ['', '甲'.repeat(42000), '乙'.repeat(42000)].entries()) {
      const url = `https://example.com/reference-limits/${randomUUID()}`;
      sources.push(
        await database.source.create({
          data: {
            url,
            urlHash: createHash('sha256').update(url).digest('hex'),
            resolvedUrl: url,
            title: `参考资料 ${index}`,
            text,
            contentHash: createHash('sha256').update(text).digest('hex'),
            contentKind: index ? 'article' : 'feed',
            origin: index ? 'url' : 'rss',
          },
        }),
      );
    }
    const input = { kind: 'ARTICLE', prompt: '引用资料生成' };
    expect(
      (
        await request('/ai/jobs', 'POST', {
          ...input,
          requestKey: randomUUID(),
          sourceIds: [randomUUID()],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request('/ai/jobs', 'POST', {
          ...input,
          requestKey: randomUUID(),
          sourceIds: [sources[0]!.id],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request('/ai/jobs', 'POST', {
          ...input,
          requestKey: randomUUID(),
          sourceIds: [sources[1]!.id, sources[1]!.id],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request('/ai/jobs', 'POST', {
          ...input,
          requestKey: randomUUID(),
          sourceIds: [sources[1]!.id, sources[2]!.id],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request('/ai/jobs', 'POST', {
          ...input,
          requestKey: randomUUID(),
          kind: 'REWRITE',
          sourceText: '仅改写这段原文',
          sourceIds: [sources[1]!.id],
        })
      ).status,
    ).toBe(400);
    expect(model.calls.text).toBe(beforeCalls);
    expect(await database.generationJob.count()).toBe(beforeJobs);
  });
});

async function createTopic(topic = '城市里的一平方米小花园') {
  await configure('text');
  await configure('image');
  return data<TopicCreationTask>(
    await request('/ai/topics', 'POST', { requestKey: randomUUID(), topic }),
  );
}

async function getTopic(id: string) {
  return data<TopicCreationTask>(await request('/ai/topics/' + id));
}

async function finishTopic(id: string) {
  for (let index = 0; index < 8; index++) {
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const task = await getTopic(id);
    if (!['QUEUED', 'RUNNING'].includes(task.state)) return task;
  }
  throw new Error('主题创作没有结束');
}

describe('主题自动创作 / 真实 API、PostgreSQL 和隔离模型接口', () => {
  it('文章失败时停止后续封面，空主题和不支持的单独封面重试被拒绝', async () => {
    const task = await createTopic();
    const before = { ...model.calls };
    model.setNext({ nextText: 'refused' });
    const failed = await finishTopic(task.id);
    expect(failed.state).toBe('FAILED');
    expect(failed.stage).toBe('ARTICLE');
    expect(failed.articleResult).toBeNull();
    expect(failed.coverJobId).toBeNull();
    expect(failed.canRetryCover).toBe(false);
    expect(model.calls).toEqual({ text: before.text + 1, image: before.image });
    expect(
      (await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }))
        .status,
    ).toBe(409);
    expect(
      (await request('/ai/topics', 'POST', { requestKey: randomUUID(), topic: '   ' })).status,
    ).toBe(400);
  });
  it('一个主题生成文章、封面及正文配图，原子保存新稿并进入微信预览', async () => {
    const before = { ...model.calls };
    const beforeArticles = await database.article.count();
    const beforeDeliveries = await database.delivery.count();
    const task = await createTopic();
    expect(task.state).toBe('QUEUED');
    expect(task.articleId).toBeNull();
    const same = await data<TopicCreationTask>(
      await request('/ai/topics', 'POST', { requestKey: task.requestKey, topic: task.topic }),
    );
    expect(same.id).toBe(task.id);
    expect(
      (await request('/ai/topics', 'POST', { requestKey: task.requestKey, topic: '不同的主题' }))
        .status,
    ).toBe(409);
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(ready.stage).toBe('DONE');
    expect(ready.articleId).toBeTruthy();
    expect(ready.warning).toBeNull();
    expect(model.calls).toEqual({ text: before.text + 1, image: before.image + 2 });
    const [cover, illustration] = model.requests
      .filter((item) => item.capability === 'image')
      .slice(-2);
    const coverPrompt = cover!.prompt;
    expect(coverPrompt).toContain(task.topic);
    expect(coverPrompt).toContain('AI 生成测试文章');
    expect(coverPrompt).toContain('从灵感到文章');
    expect(illustration!.prompt).toContain('这是一篇由隔离模型接口返回的测试文章');
    expect(illustration!.prompt).not.toContain('人工审阅后保存');
    const article = await data<Article>(await request('/articles/' + ready.articleId));
    expect(article.title).toBe('AI 生成测试文章');
    expect(article.coverId).toBeTruthy();
    expect(article.document.content?.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'image',
      'paragraph',
    ]);
    expect(article.document.content?.[2]?.attrs?.assetId).not.toBe(article.coverId);
    expect(article.version).toBe(1);
    expect(await database.article.count()).toBe(beforeArticles + 1);
    expect(await database.revision.count({ where: { articleId: article.id } })).toBe(1);
    const preview = await data<{ html: string; warnings: string[] }>(
      await request(`/articles/${article.id}/preview`, 'POST', { revisionId: article.revisionId }),
    );
    expect(preview.html).toContain('从灵感到文章');
    expect(preview.html).toContain('alt="正文配图"');
    expect(preview.warnings).not.toContain('尚未设置封面；投递前需要补齐');
    expect(await database.delivery.count()).toBe(beforeDeliveries);
    await topics.processNext(async () => undefined);
    expect(await database.article.count()).toBe(beforeArticles + 1);
    const listing = await data<{ items: TopicCreationTask[] }>(await request('/ai/topics'));
    expect(listing.items.some((item) => item.id === task.id && item.articleId === article.id)).toBe(
      true,
    );
  });

  it('配图分散在不同段落，一张失败时仍保存成功的配图和稿件', async () => {
    const task = await createTopic();
    const before = { ...model.calls };
    await topics.processNext(async () => undefined);
    await processNext();
    const row = await database.generationJob.findUniqueOrThrow({
      where: { id: task.articleJobId! },
    });
    await database.generationJob.update({
      where: { id: row.id },
      data: {
        result: {
          ...(row.result as object),
          document: {
            type: 'doc',
            content: ['开篇场景', '第一部分', '第二部分', '收束全文'].map((text) => ({
              type: 'paragraph',
              content: [{ type: 'text', text }],
            })),
          },
        },
      },
    });
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    expect((await getTopic(task.id)).stage).toBe('ILLUSTRATION');
    model.setNext({ nextImage: 'refused' });
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(ready.warning).toContain('1/2 张');
    expect(model.calls).toEqual({ text: before.text + 1, image: before.image + 3 });
    const jobs = await database.generationJob.findMany({
      where: { topicId: task.id, kind: 'ILLUSTRATION' },
      orderBy: { topicBlockIndex: 'asc' },
    });
    expect(jobs.map((job) => [job.topicBlockIndex, job.sourceText])).toEqual([
      [0, '开篇场景'],
      [2, '第二部分'],
    ]);
    const article = await data<Article>(await request('/articles/' + ready.articleId));
    const savedImage = article.document.content?.findIndex((block) => block.type === 'image');
    expect(savedImage).toBe(jobs.find((job) => job.state === 'SUCCEEDED')!.topicBlockIndex! + 1);
  });

  it('两个独立连接并发推进同一封面时只提交一组正文配图', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    const before = { ...model.calls };
    const other = new PrismaClient({ datasources: { db: { url: scopedUrl.toString() } } });
    try {
      const worker = new TopicCreationService(
        other as Database,
        new ContentService(other as Database),
      );
      const advance = (service: TopicCreationService) => service.processNext(async () => undefined);
      await connection.query('BEGIN');
      await connection.query('SELECT id FROM "TopicCreation" WHERE id=$1 FOR UPDATE', [task.id]);
      const scans = Promise.all([advance(topics), advance(worker)]);
      try {
        await expect
          .poll(
            async () => {
              await connection.query('SELECT pg_stat_clear_snapshot()');
              return (
                await connection.query(
                  `SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query LIKE '%"TopicCreation"%FOR UPDATE%' AND pid <> pg_backend_pid()`,
                )
              ).rows[0].waiting;
            },
            { timeout: 3000 },
          )
          .toBeGreaterThanOrEqual(2);
      } finally {
        await connection.query('COMMIT');
        await scans;
      }
      expect(await getTopic(task.id)).toMatchObject({
        state: 'RUNNING',
        stage: 'ILLUSTRATION',
        error: null,
      });
      expect(
        await database.generationJob.count({ where: { topicId: task.id, kind: 'ILLUSTRATION' } }),
      ).toBe(1);
      expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
      expect(model.calls).toEqual({ ...before, image: before.image + 1 });
    } finally {
      await connection.query('ROLLBACK');
      await other.$disconnect();
    }
  }, 25000);

  it('失败封面升级时只复用同输入且素材仍存在的成功封面，恢复保存不重复调用', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    const current = await getTopic(task.id);
    const cover = await coverInput(current.coverJobId!);
    const calls = { ...model.calls };
    await database.generationJob.update({
      where: { id: current.coverJobId! },
      data: { supersededCover: true },
    });
    const failed = await database.generationJob.create({
      data: {
        ...cover,
        kind: 'COVER',
        state: 'FAILED',
        requestKey: randomUUID(),
        error: 'refused',
      },
    });
    await database.topicCreation.update({
      where: { id: task.id },
      data: {
        state: 'FAILED',
        stage: 'COVER',
        coverJobId: failed.id,
        coverRequestKey: failed.requestKey,
      },
    });
    const upgrade = await readFile(
      resolve('apps/server/prisma/migrations/20261225120000_reuse_legacy_cover/migration.sql'),
      'utf8',
    );
    await database.generationJob.update({
      where: { id: failed.id },
      data: { inputHash: 'different' },
    });
    await connection.query(upgrade);
    expect((await getTopic(task.id)).coverJobId).toBe(failed.id);
    await database.generationJob.update({
      where: { id: failed.id },
      data: { inputHash: cover.inputHash },
    });
    await connection.query(upgrade);
    expect(await getTopic(task.id)).toMatchObject({
      coverJobId: current.coverJobId,
      canResumeSave: true,
      canRetryCover: false,
    });
    expect((await topics.resumeSave(task.id, { requestKey: randomUUID() })).state).toBe(
      'SUCCEEDED',
    );
    expect((await getJob(failed.id)).state).toBe('FAILED');
    expect(model.calls).toEqual(calls);
  }, 25000);

  it('正文无配图位置时封面完成后直接保存，不调用额外图片模型', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    const row = await database.generationJob.findUniqueOrThrow({
      where: { id: task.articleJobId! },
    });
    await database.generationJob.update({
      where: { id: row.id },
      data: {
        result: {
          ...(row.result as object),
          document: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '单段正文没有配图位置' }] },
            ],
          },
        },
      },
    });
    const before = { ...model.calls };
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    expect(await getTopic(task.id)).toMatchObject({
      state: 'SUCCEEDED',
      stage: 'DONE',
      warning: null,
    });
    expect(
      await database.generationJob.count({ where: { topicId: task.id, kind: 'ILLUSTRATION' } }),
    ).toBe(0);
    expect(model.calls).toEqual({ ...before, image: before.image + 1 });
  });

  async function revisitCoverWithIllustration() {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const jobs = await database.generationJob.findMany({
      where: { topicId: task.id, kind: 'ILLUSTRATION' },
    });
    expect(jobs).toHaveLength(1);
    // Replay the cover transition with an already persisted illustration.
    await database.topicCreation.update({ where: { id: task.id }, data: { stage: 'COVER' } });
    return { task, job: jobs[0]! };
  }

  it('重复扫描封面阶段复用排队中的配图，拒绝重复创建成功的封面', async () => {
    const { task, job } = await revisitCoverWithIllustration();
    const before = { ...model.calls };
    const cover = await coverInput((await getTopic(task.id)).coverJobId!);
    await expect(
      database.generationJob.create({
        data: { ...cover, kind: 'COVER', requestKey: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await topics.processNext(async () => undefined);
    expect(await getTopic(task.id)).toMatchObject({ stage: 'ILLUSTRATION', state: 'RUNNING' });
    expect((await getJob(job.id)).state).toBe('QUEUED');
    expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
    expect(model.calls).toEqual({ ...before, image: before.image + 1 });
  });

  it('重复扫描封面阶段会等待已在执行的配图，完成后只保存一次', async () => {
    const { task, job } = await revisitCoverWithIllustration();
    const before = { ...model.calls };
    const articles = await database.article.count();
    model.setNext({ nextImage: 'hold' });
    const running = processNext();
    try {
      await expect.poll(() => model.calls.image).toBe(before.image + 1);
      expect((await getJob(job.id)).state).toBe('RUNNING');
      await topics.processNext(async () => undefined);
      expect(await getTopic(task.id)).toMatchObject({
        state: 'RUNNING',
        stage: 'ILLUSTRATION',
        articleId: null,
        error: null,
      });
      expect(await topics.processNext(async () => undefined)).toBe(false);
      expect(await database.article.count()).toBe(articles);
    } finally {
      model.releaseAll();
      await running;
    }
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(await database.article.count()).toBe(articles + 1);
    expect(model.calls).toEqual({ ...before, image: before.image + 1 });
  }, 25000);

  it.each([
    ['refused', 'FAILED', 'SUCCEEDED'],
    ['disconnect', 'UNCERTAIN', 'UNCERTAIN'],
  ] as const)('重复扫描不重新提交已有的 %s 配图', async (mode, jobState, taskState) => {
    const { task, job } = await revisitCoverWithIllustration();
    model.setNext({ nextImage: mode });
    await processNext();
    expect((await getJob(job.id)).state).toBe(jobState);
    const before = { ...model.calls };
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe(taskState);
    expect(ready.canResumeSave).toBe(false);
    expect(
      await database.generationJob.count({ where: { topicId: task.id, kind: 'ILLUSTRATION' } }),
    ).toBe(1);
    expect(model.calls).toEqual(before);
  });

  it('正文配图结果不确定时暂停任务且拒绝恢复保存', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    const row = await database.generationJob.findUniqueOrThrow({
      where: { id: task.articleJobId! },
    });
    await database.generationJob.update({
      where: { id: row.id },
      data: {
        result: {
          ...(row.result as object),
          document: {
            type: 'doc',
            content: ['甲', '乙', '丙', '丁'].map((text) => ({
              type: 'paragraph',
              content: [{ type: 'text', text }],
            })),
          },
        },
      },
    });
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const jobs = await database.generationJob.findMany({
      where: { topicId: task.id, kind: 'ILLUSTRATION' },
      orderBy: { topicBlockIndex: 'asc' },
    });
    expect(jobs).toHaveLength(2);
    for (let index = 0; index < 4 && (await processNext()); index++);
    expect(
      await database.generationJob.findMany({
        where: { topicId: task.id, kind: 'ILLUSTRATION' },
        select: { state: true },
      }),
    ).toEqual([{ state: 'SUCCEEDED' }, { state: 'SUCCEEDED' }]);
    await database.generationJob.update({
      where: { id: jobs[0]!.id },
      data: { state: 'UNCERTAIN' },
    });
    expect(await topics.processNext(async () => undefined)).toBe(true);
    const paused = await getTopic(task.id);
    expect(paused.state).toBe('UNCERTAIN');
    expect(paused.canResumeSave).toBe(false);
    expect(
      (await request(`/ai/topics/${task.id}/resume-save`, 'POST', { requestKey: randomUUID() }))
        .status,
    ).toBe(409);
  });

  async function coverInput(id: string) {
    return database.generationJob.findUniqueOrThrow({
      where: { id },
      select: {
        topicId: true,
        topicBlockIndex: true,
        capability: true,
        modelId: true,
        model: true,
        protocol: true,
        configVersion: true,
        inputHash: true,
        prompt: true,
      },
    });
  }

  it('同一主题的封面即使区块索引为空也只能有一个待执行任务', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const queued = await getTopic(task.id);
    const cover = await coverInput(queued.coverJobId!);
    expect(cover.topicBlockIndex).toBeNull();
    await expect(
      database.generationJob.create({
        data: { ...cover, kind: 'COVER', requestKey: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
  });

  it('空区块索引的重复封面命中 GenerationJob_topic_cover_key 部分唯一索引', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const queued = await getTopic(task.id);
    const cover = await coverInput(queued.coverJobId!);
    expect(cover).toMatchObject({ topicId: task.id, topicBlockIndex: null });
    const insertAttempt = (state: string) =>
      connection.query(
        `INSERT INTO "GenerationJob"
          ("id", "requestKey", "kind", "capability", "modelId", "model", "configVersion",
           "inputHash", "prompt", "topicId", "topicBlockIndex", "state", "updatedAt")
        SELECT $1, $2, "kind", "capability", "modelId", "model", "configVersion",
               "inputHash", "prompt", "topicId", NULL, $3, NOW()
        FROM "GenerationJob" WHERE "id" = $4`,
        [randomUUID(), randomUUID(), state, queued.coverJobId],
      );
    for (const state of ['FAILED', 'UNCERTAIN']) {
      expect((await insertAttempt(state)).rowCount).toBe(1);
    }
    for (const state of ['QUEUED', 'RUNNING', 'SUCCEEDED']) {
      await expect(insertAttempt(state)).rejects.toMatchObject({
        code: '23505',
        constraint: 'GenerationJob_topic_cover_key',
        table: 'GenerationJob',
      });
    }
    expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
  });

  it('历史封面任务保留执行状态，Worker 不领回旧任务也不重发图片请求', async () => {
    const task = await createTopic();
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    const cover = await coverInput(ready.coverJobId!);
    const before = { ...model.calls };
    const history = (['QUEUED', 'RUNNING'] as const).map((state) => ({
      ...cover,
      kind: 'COVER' as const,
      requestKey: randomUUID(),
      executionId: randomUUID(),
      supersededCover: true,
      state,
    }));
    await database.generationJob.createMany({ data: history });
    await ai.recover();
    expect(await processNext()).toBe(false);
    for (const job of history) {
      const record = await database.generationJob.findUniqueOrThrow({
        where: { requestKey: job.requestKey },
      });
      expect(record).toMatchObject(job);
      expect((await getJob(record.id)).state).toBe(job.state);
    }
    expect(model.calls).toEqual(before);
  });

  it.each(['自动保存', '恢复保存'])('封面重试后%s复用原正文配图，不再请求配图', async (mode) => {
    const task = await createTopic();
    model.setNext({ nextImage: 'refused' });
    const failed = await finishTopic(task.id);
    expect(failed.stage).toBe('COVER');
    const cover = await coverInput(failed.coverJobId!);
    const illustration = await database.generationJob.create({
      data: {
        ...cover,
        requestKey: randomUUID(),
        kind: 'ILLUSTRATION',
        topicBlockIndex: 1,
        prompt: '为文章的正文生成一张横向插图',
      },
    });
    await processNext();
    const original = await getJob(illustration.id);
    if (original.result?.type !== 'image') throw new Error('缺少已生成的正文配图');
    const before = { ...model.calls };
    const retried = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }),
    );
    await processNext();
    const replacement = await getJob(retried.coverJobId!);
    if (replacement.result?.type !== 'image') throw new Error('新封面未成功');
    expect(replacement.result.asset.id).not.toBe(original.result.asset.id);
    if (mode === '恢复保存') {
      await topics.recover();
      expect((await getTopic(task.id)).canResumeSave).toBe(true);
      await topics.resumeSave(task.id, { requestKey: randomUUID() });
    } else {
      await topics.processNext(async () => undefined);
    }
    const ready = await getTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    const article = await data<Article>(await request('/articles/' + ready.articleId));
    expect(article.coverId).toBe(replacement.result.asset.id);
    expect(article.document.content?.[2]).toMatchObject({
      type: 'image',
      attrs: { assetId: original.result.asset.id },
    });
    expect(model.calls).toEqual({ ...before, image: before.image + 1 });
  });

  it.each(['自动保存', '恢复保存'])('仅重试封面时遗留配图不触发调用也不阻塞%s', async (mode) => {
    const task = await createTopic();
    model.setNext({ nextImage: 'refused' });
    const failed = await finishTopic(task.id);
    const cover = await coverInput(failed.coverJobId!);
    const before = { ...model.calls };
    await database.generationJob.createMany({
      data: (['QUEUED', 'UNCERTAIN', 'RUNNING'] as const).map((state, topicBlockIndex) => ({
        ...cover,
        requestKey: randomUUID(),
        kind: 'ILLUSTRATION' as const,
        topicBlockIndex,
        state,
      })),
    });
    const retried = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }),
    );
    await processNext();
    await processNext();
    expect((await getJob(retried.coverJobId!)).state).toBe('SUCCEEDED');
    expect(model.calls).toEqual({ text: before.text, image: before.image + 1 });
    if (mode === '恢复保存') {
      await topics.recover();
      expect((await getTopic(task.id)).canResumeSave).toBe(true);
      await data<TopicCreationTask>(
        await request(`/ai/topics/${task.id}/resume-save`, 'POST', { requestKey: randomUUID() }),
      );
    } else {
      await topics.processNext(async () => undefined);
    }
    const ready = await getTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(ready.warning).toBeNull();
    expect(model.calls).toEqual({ text: before.text, image: before.image + 1 });
  });

  it('封面失败后重试只生成封面，不追加正文配图', async () => {
    const task = await createTopic('关于专注的文章');
    const before = { ...model.calls };
    model.setNext({ nextImage: 'refused' });
    const failed = await finishTopic(task.id);
    expect(failed.state).toBe('FAILED');
    expect(failed.stage).toBe('COVER');
    expect(failed.articleResult?.title).toBe('AI 生成测试文章');
    expect(failed.articleId).toBeNull();
    expect(failed.canRetryCover).toBe(true);
    const retry = { requestKey: randomUUID() };
    const responses = await Promise.all([
      request(`/ai/topics/${task.id}/retry-cover`, 'POST', retry),
      request(`/ai/topics/${task.id}/retry-cover`, 'POST', retry),
    ]);
    const retried = await Promise.all(
      responses.map((response) => data<TopicCreationTask>(response)),
    );
    expect(retried[0]!.coverJobId).toBe(retried[1]!.coverJobId);
    expect(retried[0]!.articleJobId).toBe(task.articleJobId);
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(model.calls).toEqual({ text: before.text + 1, image: before.image + 2 });
    expect(
      await database.generationJob.count({ where: { topicId: task.id, kind: 'ILLUSTRATION' } }),
    ).toBe(0);
  });

  it('阶段间图片配置变更会暂停，明确重试后才用新配置生成封面', async () => {
    const task = await createTopic();
    const before = { ...model.calls };
    await topics.processNext(async () => undefined);
    await processNext();
    await configure('image', { model: 'explicitly-changed-image-model' });
    await topics.processNext(async () => undefined);
    const paused = await getTopic(task.id);
    expect(paused.state).toBe('FAILED');
    expect(paused.canRetryCover).toBe(true);
    expect(model.calls.image).toBe(before.image);
    expect(paused.error).toContain('配置已更改');
    await data(
      await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }),
    );
    expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
    expect(model.calls).toEqual({ text: before.text + 1, image: before.image + 1 });
  });

  it('重启恢复冻结父任务及待执行封面，不盲目发起收费请求', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    const before = { ...model.calls };
    await topics.recover();
    const paused = await getTopic(task.id);
    expect(paused.state).toBe('UNCERTAIN');
    expect(paused.articleResult).toBeTruthy();
    expect(paused.canRetryCover).toBe(true);
    expect((await getJob(paused.coverJobId!)).state).toBe('UNCERTAIN');
    expect(await processNext()).toBe(false);
    expect(await topics.processNext(async () => undefined)).toBe(false);
    expect(model.calls).toEqual(before);
    await data(
      await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }),
    );
    expect((await finishTopic(task.id)).state).toBe('SUCCEEDED');
    expect(model.calls).toEqual({ text: before.text, image: before.image + 1 });
  });

  it('主题成稿后用新请求键重试封面返回 409，保留原封面且不新增调用', async () => {
    const task = await createTopic();
    const ready = await finishTopic(task.id);
    expect(ready.state).toBe('SUCCEEDED');
    expect(ready.canRetryCover).toBe(false);
    const before = { ...model.calls };
    const response = await request('/ai/topics/' + task.id + '/retry-cover', 'POST', {
      requestKey: randomUUID(),
    });
    expect(response.status).toBe(409);
    expect(await getTopic(task.id)).toMatchObject({
      state: 'SUCCEEDED',
      articleId: ready.articleId,
      coverJobId: ready.coverJobId,
    });
    expect(await database.generationJob.count({ where: { topicId: task.id, kind: 'COVER' } })).toBe(
      1,
    );
    expect(await processNext()).toBe(false);
    expect(model.calls).toEqual(before);
  });

  it('两项成功后保存中断，可明确恢复保存并幂等取回稿件，不再调用模型', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    const before = { ...model.calls };
    const beforeArticles = await database.article.count();
    await topics.recover();
    const paused = await getTopic(task.id);
    expect(paused.canResumeSave).toBe(true);
    expect(paused.canRetryCover).toBe(false);
    expect(
      (await request(`/ai/topics/${task.id}/retry-cover`, 'POST', { requestKey: randomUUID() }))
        .status,
    ).toBe(409);
    const input = { requestKey: randomUUID() };
    const first = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/resume-save`, 'POST', input),
    );
    const second = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/resume-save`, 'POST', input),
    );
    expect(first.state).toBe('SUCCEEDED');
    expect(second.articleId).toBe(first.articleId);
    expect(await database.article.count()).toBe(beforeArticles + 1);
    expect(model.calls).toEqual(before);
  });

  it('保存校验失败不会打断Worker，保留图文供修复后无收费恢复', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    const before = { ...model.calls };
    const row = await database.generationJob.findUniqueOrThrow({
      where: { id: task.articleJobId! },
    });
    const original = row.result!;
    await database.generationJob.update({
      where: { id: row.id },
      data: {
        result: {
          ...(original as object),
          document: { type: 'doc', content: [{ type: 'invalid-node' }] },
        },
      },
    });
    expect(await topics.processNext(async () => undefined)).toBe(true);
    const failed = await getTopic(task.id);
    expect(failed.state).toBe('FAILED');
    expect(failed.stage).toBe('SAVE');
    expect(failed.canResumeSave).toBe(true);
    await database.generationJob.update({ where: { id: row.id }, data: { result: original } });
    const saved = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/resume-save`, 'POST', { requestKey: randomUUID() }),
    );
    expect(saved.state).toBe('SUCCEEDED');
    expect(model.calls).toEqual(before);
  });

  it('最终保存期间失去Worker执行权回滚新稿和完成状态，恢复保存也不重复收费', async () => {
    const task = await createTopic();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    await topics.processNext(async () => undefined);
    await processNext();
    const before = { ...model.calls };
    const beforeArticles = await database.article.count();
    let active = true;
    const originalSave = content.createInTransaction.bind(content);
    const save = vi.spyOn(content, 'createInTransaction').mockImplementation(async (tx, input) => {
      const saved = await originalSave(tx, input);
      active = false;
      return saved;
    });
    try {
      await expect(
        topics.processNext(async () => {
          if (!active) throw new Error('worker lock lost');
        }),
      ).rejects.toThrow('worker lock lost');
    } finally {
      save.mockRestore();
    }
    expect(await database.article.count()).toBe(beforeArticles);
    expect((await getTopic(task.id)).state).toBe('RUNNING');
    await topics.recover();
    expect((await getTopic(task.id)).canResumeSave).toBe(true);
    const ready = await data<TopicCreationTask>(
      await request(`/ai/topics/${task.id}/resume-save`, 'POST', { requestKey: randomUUID() }),
    );
    expect(ready.state).toBe('SUCCEEDED');
    expect(await database.article.count()).toBe(beforeArticles + 1);
    expect(model.calls).toEqual(before);
  });
});

describe('文章修订生成抖音视频', () => {
  it('生成一次脚本、保存编辑和锁定成片版本，授权媒体支持预览及下载', async () => {
    await configure('text', { protocol: 'responses' });
    const assets = new AssetsService(database as Database, config);
    const videos = new DouyinVideoService(database as Database, ai, assets, config);
    const image = await assets.upload(
      await sharp({ create: { width: 100, height: 100, channels: 3, background: '#789456' } })
        .png()
        .toBuffer(),
      '原稿配图.png',
    );
    const article = await content.create({
      title: '选定的文章修订',
      document: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '本篇只介绍种植绿萝的经验。' }] },
        ],
      },
      coverId: image.id,
    });
    const base = `/articles/${article.id}/revisions/${article.revisionId}/douyin`;
    const get = () => request(base).then(data<DouyinVideoProject>);
    expect(await request(base, 'GET', undefined, '').then((r) => r.status)).toBe(401);
    expect(await request(base).then(data)).toBeNull();
    expect(await request(base.replace(article.id, randomUUID())).then((r) => r.status)).toBe(404);
    const payload = { requestKey: randomUUID() };
    const repeated = await Promise.all(
      [1, 2].map(() => request(base + '/script', 'POST', payload).then(data<DouyinVideoProject>)),
    );
    expect(repeated[0]!.id).toBe(repeated[1]!.id);
    expect(
      await database.generationJob.count({
        where: { articleId: article.id, kind: 'DOUYIN_SCRIPT' },
      }),
    ).toBe(1);
    await processNext();
    await videos.processNext(async () => {});
    expect(model.requests.at(-1)).toMatchObject({
      task: 'DOUYIN_SCRIPT',
      prompt: expect.stringContaining('种植绿萝'),
    });
    const draft = await get();
    expect(draft.state).toBe('DRAFT');
    const edited = {
      title: '定稿后的标题',
      scenes: [{ narration: '我修改了口播稿。', visual: '修改后的分镜' }],
    };
    expect(
      await request(base, 'PATCH', { version: draft.version, ...edited, scenes: [] }).then(
        (r) => r.status,
      ),
    ).toBe(400);
    const saved = await request(base, 'PATCH', { version: draft.version, ...edited }).then(
      data<DouyinVideoProject>,
    );
    expect(
      await request(base + '/render', 'POST', { version: draft.version }).then((r) => r.status),
    ).toBe(409);
    await data(await request(base + '/render', 'POST', { version: saved.version }));
    expect(
      await request(base, 'PATCH', { version: saved.version, ...edited }).then((r) => r.status),
    ).toBe(409);
    const bytes = Buffer.from('fixture media data');
    const speechEndpoint = '/ai/models/speech';
    const renderer = vi
      .spyOn(videoRenderer, 'renderDouyinVideo')
      .mockImplementation(async (script, output, options) => {
        expect(script).toEqual({
          title: edited.title,
          visualMode: 'still',
          scenes: [{ ...edited.scenes[0], imagePath: (await assets.getFile(image.id)).path }],
        });
        if (options?.speechProvider)
          expect((await request(speechEndpoint, 'DELETE')).status).toBe(409);
        await writeFile(output, bytes);
      });
    try {
      await videos.processNext(async () => {});
      expect(renderer).toHaveBeenCalledTimes(1);
      const ready = await get();
      expect(ready.state).toBe('READY');
      expect((await fetch(origin + ready.previewUrl)).status).toBe(401);
      const preview = await fetch(origin + ready.previewUrl, {
        headers: { Cookie: cookie, Range: 'bytes=0-3' },
      });
      expect(preview.status).toBe(206);
      expect(Buffer.from(await preview.arrayBuffer())).toEqual(bytes.subarray(0, 4));
      const download = await fetch(origin + ready.downloadUrl, { headers: { Cookie: cookie } });
      expect(download.headers.get('content-disposition')).toContain('attachment');
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
      const renderAgain = () =>
        request(base + '/render', 'POST', { version: saved.version }).then(
          data<DouyinVideoProject>,
        );
      expect(await renderAgain()).toMatchObject({
        state: 'READY',
        renderSpeechModelVersion: null,
        previewUrl: ready.previewUrl,
      });
      const setVoice = (voice: string) =>
        request(speechEndpoint, 'PUT', { baseUrl: modelBaseUrl, model: 'tts-test', voice });
      let previousPreview = ready.previewUrl;
      for (const voice of ['voice-one', 'voice-two']) {
        const speech = await setVoice(voice).then(data<AiModelConfig>);
        expect(await renderAgain()).toMatchObject({
          state: 'RENDER_PENDING',
          renderSpeechModelVersion: speech.version,
          version: saved.version,
        });
        expect((await setVoice('other-voice')).status).toBe(409);
        await videos.processNext(async () => {});
        expect(renderer.mock.lastCall?.[2]?.speechProvider).toMatchObject({ voice });
        const rerendered = await get();
        expect(rerendered.state).toBe('READY');
        expect(rerendered.previewUrl).not.toBe(previousPreview);
        expect(await renderAgain()).toMatchObject({
          state: 'READY',
          previewUrl: rerendered.previewUrl,
          renderSpeechModelVersion: speech.version,
        });
        previousPreview = rerendered.previewUrl;
      }
      expect(renderer).toHaveBeenCalledTimes(3);
      await request(speechEndpoint, 'DELETE').then(data);
      await request(base, 'PATCH', { version: saved.version, ...edited, title: '另一版标题' }).then(
        data,
      );
      expect((await fetch(origin + previousPreview, { headers: { Cookie: cookie } })).status).toBe(
        404,
      );
    } finally {
      renderer.mockRestore();
    }
  }, 30000);
});

describe('独立的视频模型配置', () => {
  it('视频协议和密钥独立，清空与重新配置不能复用已排队镜头的版本', async () => {
    const path = '/ai/models/video';
    const get = () => request('/ai/models').then(data<AiModels>);
    const before = await get();
    expect(before.video).toBeNull();
    const body = {
      baseUrl: modelBaseUrl,
      model: 'ep-seedance-video',
      protocol: 'ark-video',
      apiKey: 'mock-ark-key',
    };
    expect((await request(path, 'PUT', body, '')).status).toBe(401);
    expect((await request('/ai/models/text', 'PUT', body)).status).toBe(400);
    expect((await request(path, 'PUT', { ...body, protocol: 'images-generations' })).status).toBe(
      400,
    );
    const saved = await request(path, 'PUT', body).then(data<AiModelConfig>);
    expect(saved).toMatchObject({ protocol: 'ark-video', hasApiKey: true, lastValidation: null });
    expect(await request('/ai/models').then((res) => res.text())).not.toContain('mock-ark-key');
    const row = await database.aiModel.findUniqueOrThrow({ where: { capability: 'video' } });
    expect(row.apiKeyEncrypted).not.toBe(body.apiKey);
    expect(new SecretBox(encryptionKey).decrypt(row.apiKeyEncrypted)).toBe(body.apiKey);
    expect((await ai.videoProvider(saved.version)).model).toBe(body.model);
    expect(
      (await request(path, 'PUT', { ...body, baseUrl: 'https://other.example/api/v3', apiKey: '' }))
        .status,
    ).toBe(400);
    expect((await get()).text).toEqual(before.text);
    expect((await get()).image).toEqual(before.image);
    await request(path, 'DELETE').then(data);
    expect((await get()).video).toBeNull();
    await expect(ai.videoProvider(saved.version)).rejects.toThrow('保存视频模型');
    const restored = await request(path, 'PUT', { ...body, apiKey: '' }).then(data<AiModelConfig>);
    expect(restored.version).toBeGreaterThan(saved.version);
    expect(restored.hasApiKey).toBe(false);
    await expect(ai.videoProvider(saved.version)).rejects.toThrow('已更改');
    await expect(ai.videoProvider(restored.version)).rejects.toThrow('API Key');
  });
});

describe('逐镜头视频任务和重启恢复', () => {
  const active = async () => {};
  async function makeClip() {
    await configure('text');
    const article = await content.create({
      title: '镜头素材',
      document: { type: 'doc', content: [{ type: 'paragraph' }] },
    });
    const job = await ai.createJob({
      kind: 'DOUYIN_SCRIPT',
      requestKey: randomUUID(),
      articleId: article.id,
      prompt: '脚本',
    });
    const video = await database.douyinVideo.create({
      data: { revisionId: article.revisionId, scriptJobId: job.id, state: 'DRAFT' },
    });
    return database.douyinClip.create({
      data: {
        videoId: video.id,
        key: randomUUID(),
        model: 'clip-model',
        modelVersion: 7,
        prompt: '拍摄叶片上滚动的露珠',
        attemptId: randomUUID(),
      },
    });
  }

  it('镜头制作期间保留其视频模型和密钥，结束后允许切换', async () => {
    const endpoint = '/ai/models/video';
    const settings = {
      protocol: 'ark-video',
      baseUrl: modelBaseUrl,
      model: 'fixture-original',
      apiKey: 'mock-ark-key',
    };
    const saved = await request(endpoint, 'PUT', settings).then(data<AiModelConfig>);
    const clip = await makeClip();
    await database.douyinClip.update({
      where: { id: clip.id },
      data: { state: 'POLLING', modelVersion: saved.version, taskId: 'fixture-task' },
    });
    const replacement = { ...settings, model: 'fixture-new', apiKey: '' };
    expect((await request(endpoint, 'PUT', replacement)).status).toBe(409);
    expect((await request(endpoint, 'DELETE')).status).toBe(409);
    expect((await ai.videoProvider(saved.version)).model).toBe(saved.model);
    await database.douyinClip.update({ where: { id: clip.id }, data: { state: 'READY' } });
    expect(
      (await request(endpoint, 'PUT', replacement).then(data<AiModelConfig>)).version,
    ).toBeGreaterThan(saved.version);
  });

  it('每镜只提交一次，临时查询失败后按原编号下载到固定的镜头文件', async () => {
    const row = await makeClip();
    const provider = new ArkVideoProvider(
      'https://ark.example/api/v3',
      row.model,
      row.modelVersion,
      'fixture',
    );
    const api = vi.spyOn(ai, 'videoProvider').mockResolvedValue(provider);
    const create = vi.spyOn(provider, 'createTask').mockResolvedValue('cgt-clip-fixture');
    const query = vi
      .spyOn(provider, 'getTask')
      .mockRejectedValueOnce(new AiProviderError('服务暂时不可用'))
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'succeeded', url: 'https://cdn.example/test' });
    const bytes = Buffer.from('bounded test clip output');
    const download = vi.spyOn(provider, 'download').mockImplementation(async (_url, file) => {
      await writeFile(file, bytes);
    });
    const step = () => advanceDouyinClip(database as Database, ai, active, storage);
    const current = () => database.douyinClip.findUniqueOrThrow({ where: { id: row.id } });
    const due = () =>
      database.douyinClip.update({ where: { id: row.id }, data: { nextPollAt: new Date(0) } });
    try {
      await step();
      expect(await current()).toMatchObject({
        state: 'POLLING',
        taskId: 'cgt-clip-fixture',
        attemptId: row.attemptId,
      });
      await database.douyinClip.update({ where: { id: row.id }, data: { state: 'QUEUED' } });
      await step();
      expect(create).toHaveBeenCalledTimes(1);
      expect((await current()).state).toBe('POLLING');
      await step();
      expect(await current()).toMatchObject({ state: 'POLLING', retryCount: 1 });
      expect(await step()).toBe(false);
      await due();
      await step();
      expect(await current()).toMatchObject({ state: 'POLLING', retryCount: 0, error: null });
      await due();
      await step();
      expect(await current()).toMatchObject({ state: 'READY', taskId: 'cgt-clip-fixture' });
      expect(await readFile(clipPath(row.attemptId, storage))).toEqual(bytes);
      expect(create).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledTimes(3);
      expect(download).toHaveBeenCalledTimes(1);
      expect(api.mock.calls.every(([v]) => v === row.modelVersion)).toBe(true);
    } finally {
      api.mockRestore();
    }
  });

  it('回执丢失暂停付费提交，已登记的远端任务和已落盘镜头可安全恢复', async () => {
    const row = await makeClip();
    const provider = new ArkVideoProvider(
      'https://ark.example/api/v3',
      row.model,
      row.modelVersion,
      'fixture',
    );
    const api = vi.spyOn(ai, 'videoProvider').mockResolvedValue(provider);
    const create = vi
      .spyOn(provider, 'createTask')
      .mockRejectedValue(new AiProviderError('回执未取回', true));
    const db = database as Database;
    const current = () => database.douyinClip.findUniqueOrThrow({ where: { id: row.id } });
    try {
      await advanceDouyinClip(db, ai, active, storage);
      expect(await current()).toMatchObject({ state: 'UNCERTAIN', taskId: null });
      expect(await advanceDouyinClip(db, ai, active, storage)).toBe(false);
      expect(create).toHaveBeenCalledTimes(1);
      const where = { id: row.id };
      await database.douyinClip.update({
        where,
        data: { state: 'POLLING', taskId: 'cgt-existing', retryCount: 5, nextPollAt: new Date(0) },
      });
      vi.spyOn(provider, 'getTask').mockRejectedValueOnce(new AiProviderError('临时网络错误'));
      await advanceDouyinClip(db, ai, active, storage);
      expect(await current()).toMatchObject({
        state: 'UNCERTAIN',
        taskId: 'cgt-existing',
        retryCount: 6,
      });
      await database.douyinClip.update({ where, data: { state: 'SUBMITTING', taskId: null } });
      await recoverDouyinClips(db, storage);
      expect((await current()).state).toBe('UNCERTAIN');
      await database.douyinClip.update({
        where,
        data: { state: 'DOWNLOADING', taskId: 'cgt-existing' },
      });
      const dest = clipPath(row.attemptId, storage);
      await mkdir(dirname(dest), { recursive: true });
      const partial = dest + '.part-' + randomUUID();
      await writeFile(partial, 'interrupted');
      await recoverDouyinClips(db, storage);
      expect(await current()).toMatchObject({ state: 'POLLING', taskId: 'cgt-existing' });
      await expect(readFile(partial)).rejects.toMatchObject({ code: 'ENOENT' });
      await database.douyinClip.update({ where, data: { state: 'DOWNLOADING' } });
      await writeFile(dest, 'atomically installed clip');
      await recoverDouyinClips(db, storage);
      expect((await current()).state).toBe('READY');
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      api.mockRestore();
    }
  });
});
