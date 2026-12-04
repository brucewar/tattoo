import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restoredTasksSql } from '../../scripts/lib/backup.mjs';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/test/i.test(new URL(url).pathname)) throw new Error('集成测试只允许专用测试库');
const connection = new Client({ connectionString: url });
const schema = 'tattoo_douyin_restore_' + randomUUID().replaceAll('-', '');

async function copyTable(name: string) {
  // Use the migrated column types without foreign keys. All restore writes remain session-local.
  await connection.query(
    `CREATE TEMP TABLE "${name}" (LIKE "${schema}"."${name}" INCLUDING DEFAULTS)`,
  );
}

beforeAll(async () => {
  await connection.connect();
  await connection.query(`CREATE SCHEMA "${schema}"`);
  await connection.query(`SET search_path TO "${schema}"`);
  const migrations = 'apps/server/prisma/migrations';
  for (const name of (await readdir(migrations)).filter((name) => /^\d/.test(name)).sort()) {
    await connection.query(await readFile(join(migrations, name, 'migration.sql'), 'utf8'));
  }
  await connection.query('SET search_path TO pg_temp');
  for (const name of [
    'Session',
    'LoginChallenge',
    'RecoveryCode',
    'User',
    'Delivery',
    'DeliveryAttempt',
    'DeliveryEvent',
    'GenerationJob',
    'SourceJob',
    'TopicCreation',
  ])
    await copyTable(name);
});
afterAll(async () => {
  try {
    await connection.query('ROLLBACK');
    await connection.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await connection.end();
  }
});

describe('备份恢复后的抖音制作任务', () => {
  it('恢复脚本兼容没有抖音功能的备份，也能处理尚未迁移视频模型的备份', async () => {
    await connection.query(restoredTasksSql);
    await copyTable('DouyinVideo');
    await connection.query(
      'ALTER TABLE "DouyinVideo" DROP COLUMN "mode", DROP COLUMN "videoModelVersion", DROP COLUMN "renderCheckAt"',
    );
    try {
      await connection.query(`INSERT INTO "DouyinVideo" (id,"revisionId","scriptJobId",state,"renderId","updatedAt")
        VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'RENDER_PENDING',gen_random_uuid(),NOW())`);
      await connection.query(restoredTasksSql);
      expect(
        (await connection.query('SELECT state,"renderId",error FROM "DouyinVideo"')).rows,
      ).toEqual([
        { state: 'RENDER_FAILED', renderId: null, error: expect.stringContaining('恢复') },
      ]);
    } finally {
      await connection.query('DROP TABLE pg_temp."DouyinVideo"');
    }
  });

  it('旧计费镜头一律暂停，保留任务号、素材与已完成成片；待合成整片可由用户重新制作', async () => {
    await copyTable('DouyinVideo');
    await copyTable('DouyinClip');
    const videoId = randomUUID();
    const artifactId = randomUUID();
    const scriptJobId = randomUUID();
    await connection.query(
      `INSERT INTO "GenerationJob"
      (id,"requestKey",kind,capability,"modelId",model,"configVersion","inputHash",prompt,state,"updatedAt")
      VALUES ($1,gen_random_uuid(),'DOUYIN_SCRIPT','text',gen_random_uuid(),'fixture',1,'hash','draft','QUEUED',NOW())`,
      [scriptJobId],
    );
    for (const state of ['SCRIPT_PENDING', 'DRAFT', 'RENDER_PENDING', 'RENDERING', 'READY']) {
      await connection.query(
        `INSERT INTO "DouyinVideo"
        (id,"revisionId","scriptJobId",title,state,"renderId","artifactId","updatedAt")
        VALUES($1,gen_random_uuid(),$2,$3,$3::text::"${schema}"."DouyinVideoState",$4,$5,NOW())`,
        [
          state === 'READY' ? videoId : randomUUID(),
          state === 'SCRIPT_PENDING' ? scriptJobId : randomUUID(),
          state,
          state.startsWith('RENDER') ? randomUUID() : null,
          state === 'READY' ? artifactId : null,
        ],
      );
    }
    const states = [
      'QUEUED',
      'SUBMITTING',
      'POLLING',
      'DOWNLOADING',
      'READY',
      'FAILED',
      'UNCERTAIN',
    ];
    const attempts = states.map(() => randomUUID());
    for (const [index, state] of states.entries()) {
      await connection.query(
        `INSERT INTO "DouyinClip"
        (id,"videoId",key,prompt,model,"modelVersion",state,"taskId","attemptId","updatedAt")
        VALUES(gen_random_uuid(),$1,$2,'镜头提示','fixture',7,$2::text::"${schema}"."DouyinClipState",$3,$4,NOW())`,
        [videoId, state, index < 2 ? null : `cgt-${index}`, attempts[index]],
      );
    }
    await connection.query(restoredTasksSql);
    await connection.query(restoredTasksSql);
    const videos = (
      await connection.query('SELECT title,state,"renderId","artifactId" FROM "DouyinVideo"')
    ).rows;
    expect(videos).toContainEqual({ title: 'READY', state: 'READY', renderId: null, artifactId });
    expect(videos).toContainEqual({
      title: 'DRAFT',
      state: 'DRAFT',
      renderId: null,
      artifactId: null,
    });
    expect(videos).toContainEqual({
      title: 'SCRIPT_PENDING',
      state: 'SCRIPT_FAILED',
      renderId: null,
      artifactId: null,
    });
    for (const title of ['RENDER_PENDING', 'RENDERING']) {
      expect(videos).toContainEqual({
        title,
        state: 'RENDER_FAILED',
        renderId: null,
        artifactId: null,
      });
    }
    const clips = (
      await connection.query('SELECT key,state,error,"taskId","attemptId" FROM "DouyinClip"')
    ).rows;
    expect(clips).toHaveLength(states.length);
    for (const [index, key] of states.entries()) {
      expect(clips).toContainEqual({
        key,
        state: index < 4 ? 'UNCERTAIN' : key,
        error: index < 4 ? expect.stringContaining('恢复') : null,
        taskId: index < 2 ? null : `cgt-${index}`,
        attemptId: attempts[index],
      });
    }
  });
});
