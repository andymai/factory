import { describe, expect, it } from 'vitest';
import { LABELS } from '../src/issue.ts';
import { canWrite, readWorkflow, workflowFiles } from './workflows.ts';

/** The only calls that follow a branch. docs/reusable-workflows.md gives the reason. */
const OWN_CALL = /^andymai\/factory\/\.github\/workflows\/(?:worker|gate)\.yml@main$/;

/** The App cannot start a workflow, so the queue and the gate do it with their own token. */
const QUEUE = '.github/workflows/queue.yml';
const QUEUE_RIGHTS = {
  dispatch: { actions: 'write', checks: 'read', contents: 'read', issues: 'write' },
};
const RIGHTS: Readonly<Record<string, object>> = {
  [QUEUE]: QUEUE_RIGHTS,
  '.github/workflows/gate.yml': { act: { actions: 'write', contents: 'read' } },
  '.github/workflows/factory-gate.yml': {
    gate: { actions: 'write', checks: 'read', contents: 'read', issues: 'read' },
  },
};

describe('the queue', () => {
  const { on, jobs } = readWorkflow(QUEUE);

  it('starts when an issue gets the first label, and when a run gave its issue a result', () => {
    const found = jobs.dispatch?.if?.match(/(?<=label\.name == ')factory:[\w-]+/g) ?? [];
    const expected = Object.values(LABELS).filter((label) => label !== LABELS.running);
    expect(found.toSorted()).toEqual(expected.toSorted());
  });

  it('starts when a merge closes an issue, because an old pull request stops new work', () => {
    expect(on?.issues?.types.toSorted()).toEqual(['closed', 'labeled']);
    expect(jobs.dispatch?.if).toContain(
      `(github.event.action == 'closed' && contains(github.event.issue.labels.*.name, '${LABELS.prOpen}'))`
    );
  });
});

describe.each(workflowFiles)('%s', (path) => {
  const { permissions, jobs } = readWorkflow(path);
  const ownJobs = Object.entries(jobs).filter(([, job]) => job.uses === undefined);

  it('starts with a token that can only read', () => {
    expect(permissions).toEqual({ contents: 'read' });
  });

  it('has no job that gives itself a token that can write, except the queue and the gate', () => {
    const writers = Object.entries(jobs).filter(([, job]) => canWrite(job.permissions));
    const rights = Object.fromEntries(writers.map(([name, job]) => [name, job.permissions]));
    expect(rights).toEqual(RIGHTS[path] ?? {});
  });

  it('pins each action to a full commit SHA', () => {
    const actions = Object.values(jobs).flatMap((job) => [
      ...(job.uses === undefined ? [] : [job.uses]),
      ...(job.steps ?? []).flatMap((step) => step.uses ?? []),
    ]);
    const others = actions.filter((uses) => !OWN_CALL.test(uses));
    expect(others.filter((uses) => !/^[\w./-]+@[0-9a-f]{40}$/.test(uses))).toEqual([]);
  });

  it('gives each job a time limit', () => {
    expect(ownJobs.filter(([, job]) => job['timeout-minutes'] === undefined)).toEqual([]);
  });
});

describe('canWrite', () => {
  it.each(['write-all', { contents: 'write' }, { contents: 'read', issues: 'write' }])(
    'finds the write access in %j',
    (permissions) => {
      expect(canWrite(permissions)).toBe(true);
    }
  );

  it.each([undefined, 'read-all', {}, { contents: 'read', issues: 'none' }])(
    'accepts %j',
    (permissions) => {
      expect(canWrite(permissions)).toBe(false);
    }
  );
});
