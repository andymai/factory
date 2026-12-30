import { describe, expect, it } from 'vitest';
import { readWorkflow, workflowFiles } from './workflows.ts';

describe.each(workflowFiles)('%s', (path) => {
  const { permissions, jobs } = readWorkflow(path);
  const ownJobs = Object.entries(jobs).filter(([, job]) => job.uses === undefined);

  it('starts with a token that can only read', () => {
    expect(permissions).toEqual({ contents: 'read' });
  });

  it('pins each action to a full commit SHA', () => {
    const actions = Object.values(jobs).flatMap((job) => [
      ...(job.uses === undefined ? [] : [job.uses]),
      ...(job.steps ?? []).flatMap((step) => step.uses ?? []),
    ]);
    expect(actions.filter((uses) => !/^[\w./-]+@[0-9a-f]{40}$/.test(uses))).toEqual([]);
  });

  it('gives each job a time limit', () => {
    expect(ownJobs.filter(([, job]) => job['timeout-minutes'] === undefined)).toEqual([]);
  });
});
