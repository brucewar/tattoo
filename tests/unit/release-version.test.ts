import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { candidate } from '../../scripts/release-version.mjs';

it('only advances an RC by explicit choice', () => {
  expect(candidate('0.1.0-rc.6', 'rc')).toBe('0.1.0-rc.7');
  expect(candidate('0.1.0-rc.7', 'stable')).toBe('0.1.0');
  expect(() => candidate('0.1.0', 'rc')).toThrow();
  expect(() => candidate('0.1.0-rc.07', 'stable')).toThrow();
});

it('detects version drift and synchronizes candidate files outside the working tree', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'tattoo-versions-'));
  const run = (mode: string, ref = 'refs/heads/main') =>
    execFileSync(process.execPath, [resolve('scripts/release-version.mjs'), mode], {
      cwd,
      env: { ...process.env, GITHUB_REF: ref },
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  try {
    for (const path of [
      '.release-please-manifest.json',
      'CHANGELOG.md',
      'package.json',
      'package-lock.json',
      'apps/server/package.json',
      'apps/web/package.json',
      'packages/contracts/package.json',
      'compose.yaml',
      '.env.example',
      'scripts/configure.mjs',
      'scripts/verify-published.mjs',
    ]) {
      mkdirSync(join(cwd, dirname(path)), { recursive: true });
      copyFileSync(path, join(cwd, path));
    }
    run('check');
    writeFileSync(join(cwd, '.release-please-manifest.json'), '{".":"0.1.0-rc.6"}');
    run('sync');
    expect(run('rc')).toBe('0.1.0-rc.7');
    expect(run('check', 'refs/tags/v0.1.0-rc.7')).toBe('0.1.0-rc.7');
    expect(() => run('check', 'refs/tags/v0.1.0')).toThrow(/tag does not match/);
    expect(readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8')).toContain('## 0.1.0-rc.7');
    expect(run('stable')).toBe('0.1.0');
    expect(run('check')).toBe('0.1.0');
    writeFileSync(join(cwd, '.env.example'), 'TATTOO_VERSION=0.1.0-rc.6\n');
    expect(() => run('check')).toThrow(/Version drift/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
