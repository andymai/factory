import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readProject } from '../src/config.ts';
import { readWorkflow, readWorkflowAt, ROOT, type Job } from './workflows.ts';

const template = readWorkflow('template/.github/workflows/factory.yml');
const caller: Job = template.jobs.worker ?? {};
const [path = '', commit = ''] = (caller.uses ?? '').replace('andymai/factory/', '').split('@');
/** The worker that a project really runs. The one in this checkout can be newer. */
const called = readWorkflowAt(commit, path);

const LEVELS = ['none', 'read', 'write'];
const highest = (levels: readonly string[]): string =>
  levels.reduce((a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a), 'none');

/** Each name with the expression that passes on its value. */
const passed = (kind: string, names: object) =>
  Object.fromEntries(Object.keys(names).map((name) => [name, `\${{ ${kind}.${name} }}`]));

describe('the files that a project copies', () => {
  it('have a config and notes that the factory can read', () => {
    const { config, notes } = readProject(join(ROOT, 'template'));
    expect(config.limits).toEqual({ addedLines: 400, turns: 400 });
    expect(notes).not.toBe('');
  });

  it('keep the factory off until a maintainer turns it on', () => {
    expect(caller.if).toBe("vars.FACTORY_ENABLED == 'true'");
  });

  it('pin the factory to a full commit SHA', () => {
    expect(caller.uses).toMatch(
      /^andymai\/factory\/\.github\/workflows\/worker\.yml@[0-9a-f]{40}$/
    );
  });

  it('give the worker each right that its jobs ask for, and no other one', () => {
    const asked = Object.values(called.jobs).flatMap((job) =>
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
    expect(template.permissions).toEqual({});
    expect(caller['cache-mode']).toBe('read');
  });

  it('pass each input and each secret by its name', () => {
    const call = called.on?.workflow_call;
    expect(caller.with).toEqual(passed('inputs', call?.inputs ?? {}));
    expect(caller.secrets).toEqual(passed('secrets', call?.secrets ?? {}));
  });

  it('call a worker that takes the number of a manual start, which GitHub gives as text', () => {
    expect(template.on?.workflow_dispatch?.inputs.issue?.type).toBe('number');
    expect(called.on?.workflow_call?.inputs.issue?.type).toBe('string');
  });

  it('run one worker at a time for an issue', () => {
    expect(template.concurrency).toEqual({
      group: 'factory-worker-${{ inputs.issue }}',
      'cancel-in-progress': false,
    });
  });
});
