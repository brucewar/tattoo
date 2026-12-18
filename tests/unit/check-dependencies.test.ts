import { expect, it } from 'vitest';
import { blockingAdvisories } from '../../scripts/check-dependencies.mjs';

it('compares npm alerts by source and affected installation, ignoring indirect duplicates', () => {
  const report = {
    auditReportVersion: 2,
    vulnerabilities: {
      library: {
        nodes: ['node_modules/library'],
        via: [
          'transitive',
          { source: 1, severity: 'moderate' },
          { source: 2, severity: 'high' },
          { source: 3, severity: 'critical' },
        ],
      },
    },
  };
  expect([...blockingAdvisories(report)]).toEqual([
    '2 node_modules/library',
    '3 node_modules/library',
  ]);
  expect(() => blockingAdvisories({ error: 'incomplete' })).toThrow(/complete report/);
});
