import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function blockingAdvisories(report) {
  if (report.auditReportVersion !== 2 || report.error || !report.vulnerabilities) {
    throw new Error('npm audit did not return a complete report');
  }
  const result = new Set();
  for (const issue of Object.values(report.vulnerabilities)) {
    for (const advisory of issue.via) {
      if (typeof advisory === 'string' || !['high', 'critical'].includes(advisory.severity))
        continue;
      for (const path of issue.nodes) result.add(`${advisory.source} ${path}`);
    }
  }
  return result;
}

function audit(cwd) {
  const result = spawnSync(
    'npm',
    [
      'audit',
      '--package-lock-only',
      '--ignore-scripts',
      '--json',
      '--registry=https://registry.npmjs.org',
    ],
    {
      cwd,
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (![0, 1].includes(result.status)) throw new Error('npm audit could not complete');
  return blockingAdvisories(JSON.parse(result.stdout));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Expected a baseline directory');
  const baseline = audit(process.argv[2]);
  const introduced = [...audit(process.cwd())].filter((key) => !baseline.has(key));
  if (introduced.length)
    throw new Error(`New high/critical npm advisories: ${JSON.stringify(introduced)}`);
  console.log('No new high or critical npm advisories.');
}
