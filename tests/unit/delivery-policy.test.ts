import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { deliveryPolicy } from '../../scripts/delivery-policy.mjs';

const repo = { full_name: 'brucewar/tattoo' };
const pr = {
  title: 'fix(ui): improve navigation',
  head: { ref: 'fix/menu', repo },
  base: { ref: 'main', repo },
  changed_files: 1,
};
const stylesheet = { filename: 'apps/web/src/style.css' };

describe('PR delivery policy', () => {
  it('allows a small same-repo change and checks the title and complete file list', () => {
    expect(deliveryPolicy(pr, [stylesheet])).toBe('auto');
    expect(() => deliveryPolicy({ ...pr, title: 'invalid' }, [stylesheet])).toThrow(/Conventional/);
    expect(() => deliveryPolicy(pr, [])).toThrow(/Incomplete/);
  });
  it.each([
    '.github/workflows/ci.yml',
    'scripts/setup.mjs',
    'package.json',
    'apps/server/prisma/schema.prisma',
    'apps/server/src/security.ts',
    'apps/server/src/identity/login.ts',
    'apps/server/src/platforms/wechat/service.ts',
    'apps/server/src/ai/topics.ts',
    'apps/server/src/publishing/service.ts',
    'unknown/module.ts',
  ])('requires manual merge even for a rename from %s', (filename) => {
    expect(deliveryPolicy(pr, [{ filename }])).toBe('manual');
    expect(deliveryPolicy(pr, [{ ...stylesheet, previous_filename: filename }])).toBe('manual');
  });
  it('keeps draft, external, breaking and release changes manual', () => {
    for (const change of [
      { draft: true },
      { head: { ...pr.head, repo: { full_name: 'fork/tattoo' } } },
      { title: 'feat!: break compatibility' },
      { title: 'chore(main): release 0.1.0' },
      { head: { repo, ref: 'release/v0.1.0' } },
    ]) {
      expect(deliveryPolicy({ ...pr, ...change }, [stylesheet])).toBe('manual');
    }
  });
  it('separates privileged review and untrusted builds, and protects both checks', () => {
    const workflow = (file: string) => parse(readFileSync(`.github/workflows/${file}.yml`, 'utf8'));
    const ci = workflow('ci');
    expect(ci.jobs['merge-gate'].needs).toEqual(['quality', 'security', 'demo', 'verify']);
    expect(ci.jobs.publish.needs).toEqual(['verify', 'quality']);
    expect(ci.jobs.publish.if).toContain("github.event_name == 'push'");
    const review = workflow('review');
    expect(review.on.pull_request_target).toBeUndefined();
    expect(review.on.workflow_run).toEqual({ workflows: [ci.name], types: ['completed'] });
    expect(review.on.workflow_dispatch.inputs).toEqual({
      pr_number: expect.objectContaining({ required: true, type: 'string' }),
      head_sha: expect.objectContaining({ required: true, type: 'string' }),
      base_sha: expect.objectContaining({ required: true, type: 'string' }),
    });
    expect(review.jobs.review.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(review.jobs.review.if).toContain("github.ref == 'refs/heads/main'");
    expect(
      review.jobs.review.steps.find((step: { name?: string }) => step.name?.includes('Match')).run,
    ).toContain('pulls/$INPUT_PR_NUMBER');
    expect(
      review.jobs.review.steps.find((step: { name?: string }) => step.name?.includes('Match')).run,
    ).toContain('ci_ok');
    expect(review.on.workflow_dispatch.inputs).toEqual({
      pr_number: expect.objectContaining({ required: true, type: 'string' }),
      head_sha: expect.objectContaining({ required: true, type: 'string' }),
      base_sha: expect.objectContaining({ required: true, type: 'string' }),
    });
    expect(review.jobs.review.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(review.jobs.review.if).toContain("github.ref == 'refs/heads/main'");
    expect(review.jobs.review.if).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(review.jobs.review.if).toContain("github.event.workflow_run.event == 'pull_request'");
    expect(review.jobs.review.if).toContain(
      "github.event.workflow_run.path == '.github/workflows/ci.yml'",
    );
    expect(review.env.HEAD_SHA).toContain('github.event.workflow_run.head_sha');
    expect(review.env.HEAD_SHA).toContain('inputs.head_sha');
    expect(review.env.BASE_SHA).toContain('inputs.base_sha');
    expect(
      review.jobs.review.steps.find((step: { uses?: string }) =>
        step.uses?.startsWith('actions/checkout'),
      ).with.ref,
    ).toBe('${{ github.sha }}');
    expect(JSON.stringify(review.jobs.review)).not.toContain('DELIVERY_TOKEN');
    expect(JSON.stringify(review.jobs.merge)).toContain("github.event_name != 'workflow_dispatch'");
    expect(JSON.stringify(review.jobs.merge)).toContain('--match-head-commit');
    expect(workflow('auto-pr').on.workflow_run.workflows).toContain(workflow('branch-push').name);
    const ruleset = JSON.parse(readFileSync('.github/main-ruleset.json', 'utf8'));
    expect(
      ruleset.rules
        .find((rule: { type: string }) => rule.type === 'required_status_checks')
        .parameters.required_status_checks.map((check: { context: string }) => check.context),
    ).toEqual(['merge-gate', 'delivery-review']);
  });
});
