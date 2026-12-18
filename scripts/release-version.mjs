import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from './lib/publication.mjs';

const manifest = '.release-please-manifest.json';
const read = (path) => readFileSync(path, 'utf8');
export function candidate(current, channel) {
  const match = /^(\d+\.\d+\.\d+)-rc\.(\d+)$/.exec(current);
  if (!match || !releaseVersion(current) || !['rc', 'stable'].includes(channel))
    throw new Error('Expected a candidate and rc or stable');
  return channel === 'stable' ? match[1] : `${match[1]}-rc.${BigInt(match[2]) + 1n}`;
}

export function syncVersion(version, write = false) {
  if (!releaseVersion(version)) throw new Error('Invalid release version');
  const updates = new Map();
  const lock = JSON.parse(read('package-lock.json'));
  lock.version = version;
  for (const dir of ['', 'apps/server', 'apps/web', 'packages/contracts']) {
    const path = dir ? `${dir}/package.json` : 'package.json';
    const pkg = JSON.parse(read(path));
    for (const item of [pkg, lock.packages[dir]]) {
      item.version = version;
      if (item.dependencies?.['@tattoo/contracts'])
        item.dependencies['@tattoo/contracts'] = version;
    }
    if (JSON.stringify(pkg) !== JSON.stringify(JSON.parse(read(path))))
      updates.set(path, JSON.stringify(pkg, null, 2) + '\n');
  }
  if (JSON.stringify(lock) !== JSON.stringify(JSON.parse(read('package-lock.json'))))
    updates.set('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
  for (const [path, pattern, count] of [
    ['compose.yaml', /(?<=TATTOO_VERSION:-)[^}]+/g, 2],
    ['.env.example', /(?<=^TATTOO_VERSION=)[^\r\n]+/gm, 1],
    ['scripts/configure.mjs', /(?<=TATTOO_VERSION=)[^']+/g, 1],
    ['scripts/verify-published.mjs', /(?<=first\.TATTOO_VERSION, ')[^']+/g, 1],
  ]) {
    const original = read(path);
    if (original.match(pattern)?.length !== count)
      throw new Error(`Unexpected version markers in ${path}`);
    const next = original.replace(pattern, version);
    if (next !== original) updates.set(path, next);
  }
  if (!write && updates.size) throw new Error(`Version drift: ${[...updates.keys()].join(', ')}`);
  if (write) {
    for (const [path, value] of updates) writeFileSync(path, value);
    writeFileSync(manifest, `{ ".": "${version}" }\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const current = JSON.parse(read(manifest))['.'];
  const mode = process.argv[2] ?? 'check';
  if (!['check', 'sync', 'rc', 'stable'].includes(mode)) throw new Error('Unknown release command');
  const version = ['rc', 'stable'].includes(mode) ? candidate(current, mode) : current;
  if (
    process.env.GITHUB_REF?.startsWith('refs/tags/') &&
    process.env.GITHUB_REF !== `refs/tags/v${version}`
  )
    throw new Error('Git tag does not match release manifest');
  syncVersion(version, mode !== 'check');
  if (version !== current) {
    const file = 'CHANGELOG.md';
    const previous = read(file);
    const changes = `https://github.com/brucewar/tattoo/compare/v${current}...v${version}`;
    writeFileSync(
      file,
      previous.replace(
        '# Changelog\n',
        `# Changelog\n\n## ${version}\n\n[自 ${current} 以来的变更](${changes})\n`,
      ),
    );
  }
  console.log(version);
}
