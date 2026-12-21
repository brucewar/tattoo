import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const conventional =
  /^(feat|fix|docs|refactor|chore|ci|test|perf|build|revert)(\([^)\r\n]+\))?!?: \S/;

// New directories require an explicit decision before joining the automatic path.
function ordinary(path) {
  return /^(?:docs\/.*\.md|(?:README|CONTRIBUTING)\.md|tests\/|apps\/web\/src\/(?:demo\/|assets\/|.*\.css$|components\/ui\/)|apps\/server\/src\/content\/)/.test(
    path,
  );
}

export function deliveryPolicy(pr, files) {
  if (!conventional.test(pr.title)) throw new Error('Use a Conventional Commit title for the PR.');
  if (pr.changed_files !== files.length || files.length === 0)
    throw new Error('Incomplete PR file list');
  const paths = files.flatMap(({ filename, previous_filename }) =>
    [filename, previous_filename].filter(Boolean),
  );
  const auto =
    !pr.draft &&
    pr.base.ref === 'main' &&
    pr.head.repo?.full_name === pr.base.repo.full_name &&
    /^(feat|fix|docs|refactor|chore|ci|test|perf|hotfix)\//.test(pr.head.ref) &&
    !/^(?:\w+)(?:\([^)]*\))?!:|^chore(?:\([^)]*\))?: release\b/i.test(pr.title) &&
    paths.every(ordinary);
  return auto ? 'auto' : 'manual';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { repository } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const { PR_NUMBER, HEAD_SHA, BASE_SHA } = process.env;
  if (!/^[1-9]\d{0,9}$/.test(PR_NUMBER ?? '')) throw new Error('Invalid PR number');
  const pr = JSON.parse(
    execFileSync('gh', ['api', `repos/${repository.full_name}/pulls/${PR_NUMBER}`], {
      encoding: 'utf8',
    }),
  );
  if (
    pr.state !== 'open' ||
    pr.base.ref !== 'main' ||
    pr.head.sha !== HEAD_SHA ||
    pr.base.sha !== BASE_SHA ||
    pr.base.repo.full_name !== repository.full_name
  )
    throw new Error('Pull request changed after CI');
  const listing = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      `repos/${repository.full_name}/pulls/${pr.number}/files?per_page=100`,
      '--jq',
      '.[] | {filename,previous_filename} | @json',
    ],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  const mode = deliveryPolicy(
    pr,
    listing
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\n`);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    mode === 'manual'
      ? 'Manual merge required after all checks pass.\n'
      : 'Eligible for automatic squash after required checks.\n',
  );
}
