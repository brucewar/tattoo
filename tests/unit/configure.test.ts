import { spawnSync } from 'node:child_process';
import { lstat, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

async function fixture(work: (directory: string) => Promise<void>) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'tattoo-configure-origins-'));
  try {
    await work(directory);
  } finally {
    const target = await realpath(directory);
    const metadata = await lstat(directory);
    if (
      dirname(target) !== parent ||
      !basename(target).startsWith('tattoo-configure-origins-') ||
      !metadata.isDirectory() ||
      metadata.isSymbolicLink()
    )
      throw new Error('Unexpected configuration test directory');
    await rm(target, { recursive: true });
  }
}

describe('配置生成的入口 Cookie 默认值', () => {
  it('配置生成使用随机密钥且拒绝覆盖现有部署配置', async () => {
    await fixture(async (directory) => {
      const file = join(directory, '.env');
      const script = resolve('scripts/configure.mjs');
      const options = { encoding: 'utf8' as const, timeout: 20000, windowsHide: true };
      const first = spawnSync(process.execPath, [script, '--output', file], options);
      expect(first.status).toBe(0);
      const before = await readFile(file, 'utf8');
      const key = before.match(/^APP_ENCRYPTION_KEY=(.+)$/m)?.[1];
      expect(typeof key).toBe('string');
      expect(Buffer.from(key!, 'base64').length).toBe(32);
      expect(first.stdout.includes(key!)).toBe(false);
      const second = spawnSync(process.execPath, [script, '--output', file], options);
      expect(second.error).toBeUndefined();
      expect(second.status).toBe(1);
      expect((await readFile(file, 'utf8')) === before).toBe(true);
    });
  }, 60000);
  it.each(['http://localhost:8080', 'https://tattoo.example.com'])(
    '主来源 %s 不生成强制全局 Cookie 标志',
    async (origin) => {
      await fixture(async (directory) => {
        const output = join(directory, '.env');
        const result = spawnSync(
          process.execPath,
          [resolve('scripts/configure.mjs'), '--origin', origin, '--output', output],
          { encoding: 'utf8', windowsHide: true, timeout: 10000 },
        );
        expect(result.status).toBe(0);
        const fields = Object.fromEntries(
          (await readFile(output, 'utf8'))
            .split('\n')
            .filter((line) => line.includes('=') && !line.startsWith('#'))
            .map((line) => {
              const index = line.indexOf('=');
              return [line.slice(0, index), line.slice(index + 1)];
            }),
        );
        expect(fields.APP_ORIGIN).toBe(origin);
        expect(fields.APP_ADDITIONAL_ORIGINS).toBe('');
        expect(Object.hasOwn(fields, 'COOKIE_SECURE')).toBe(false);
      });
    },
    30000,
  );
  it('不为通配符主来源生成配置', async () => {
    await fixture(async (directory) => {
      const output = join(directory, '.env');
      const result = spawnSync(
        process.execPath,
        [resolve('scripts/configure.mjs'), '--origin', 'https://*.example.com', '--output', output],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 },
      );
      expect(result.status).not.toBe(0);
      expect(
        await stat(output)
          .then(() => true)
          .catch(() => false),
      ).toBe(false);
    });
  }, 30000);
});
