import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { followMain } from '../scripts/files.ts';
import { readProject } from '../src/config.ts';
import { readWorkflow, readWorkflowAt, ROOT, type Job, type Workflow } from './workflows.ts';

const WORKER = '.github/workflows/worker.yml';

const toCaller = (workflow: Workflow) => {
  const caller: Job = workflow.jobs.worker ?? {};
  const [called = '', ref = ''] = (caller.uses ?? '').split('@');
  return { workflow, caller, called, ref };
};

const TEMPLATE = 'template/.github/workflows/factory.yml';
const template = toCaller(readWorkflow(TEMPLATE));
const following = toCaller(parse(followMain(readFileSync(join(ROOT, TEMPLATE), 'utf8'))));
const own = toCaller(readWorkflow('.github/workflows/factory.yml'));

const LEVELS = ['none', 'read', 'write'];
const highest = (levels: readonly string[]): string =>
  levels.reduce((a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a), 'none');

/** Each name with the expression that passes on its value. */
const passed = (kind: string, names: object) =>
  Object.fromEntries(Object.keys(names).map((name) => [name, `\${{ ${kind}.${name} }}`]));

describe('the files that a project copies', () => {
  it('have a config and notes that the factory can read', () => {
    const { config, notes } = readProject(join(ROOT, 'template'));
    expect(config.limits).toEqual({
      addedLines: 400,
      turns: 400,
      workers: 1,
      runsPerDay: null,
      fixRounds: 2,
      reviewScore: null,
    });
    expect(notes).not.toBe('');
  });

  it('pin the factory to a full commit SHA', () => {
    expect(template.ref).toMatch(/^[0-9a-f]{40}$/);
    expect(template.workflow.permissions).toEqual({});
  });
});

describe('the files of this repo as a project', () => {
  it('have a config and notes that the factory can read', () => {
    const { config, notes } = readProject(ROOT);
    expect(config.refusedPaths).toEqual(
      expect.arrayContaining(['agents/', 'prompts/worker.md', 'src/patterns.ts', 'src/refusal.ts'])
    );
    expect(notes).not.toBe('');
  });

  it('name the checks that CI really has, and the one of the review', () => {
    const jobs = Object.values(readWorkflow('.github/workflows/ci.yml').jobs);
    const checks = [...jobs.map((job) => job.name), 'Greptile Review'];
    expect(readProject(ROOT).config.requiredChecks).toEqual(checks);
  });

  it('follow the main branch of the factory, as a project with --follow-main does', () => {
    expect([own.ref, following.ref]).toEqual(['main', 'main']);
  });
});

/**
 * A project that copied the template runs the worker of that commit. A project
 * that follows `main` runs the worker of this checkout after the merge.
 */
describe.each([
  { name: 'the template', ...template, worker: readWorkflowAt(template.ref, WORKER) },
  { name: 'the template with --follow-main', ...following, worker: readWorkflow(WORKER) },
  { name: 'this repo', ...own, worker: readWorkflow(WORKER) },
])('the call of the worker in $name', ({ workflow, caller, called, worker }) => {
  it('goes to the worker of the factory', () => {
    expect(called).toBe(`andymai/factory/${WORKER}`);
  });

  it('keeps the factory off until a maintainer turns it on', () => {
    expect(caller.if).toBe("vars.FACTORY_ENABLED == 'true'");
  });

  it('gives the worker each right that its jobs ask for, and no other one', () => {
    const asked = Object.values(worker.jobs).flatMap((job) =>
      Object.entries(job.permissions ?? {})
    );
    const scopes = new Set(asked.map(([scope]) => scope));
    expect(caller.permissions).toEqual(
      Object.fromEntries(
        [...scopes].map((scope) => [
          scope,
          highest(asked.filter(([name]) => name === scope).map(([, level]) => level)),
        ])
      )
    );
    expect(caller['cache-mode']).toBe('read');
  });

  it('passes each input and each secret by its name', () => {
    const call = worker.on?.workflow_call;
    expect(caller.with).toEqual(passed('inputs', call?.inputs ?? {}));
    expect(caller.secrets).toEqual(passed('secrets', call?.secrets ?? {}));
  });

  it('calls a worker that takes the number of a manual start, which GitHub gives as text', () => {
    expect(workflow.on?.workflow_dispatch?.inputs.issue?.type).toBe('number');
    expect(worker.on?.workflow_call?.inputs.issue?.type).toBe('string');
  });

  it('runs one worker at a time for an issue', () => {
    expect(workflow.concurrency).toEqual({
      group: 'factory-worker-${{ inputs.issue }}',
      'cancel-in-progress': false,
    });
  });
});
