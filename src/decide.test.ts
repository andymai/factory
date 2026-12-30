import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { act, decide, lastRuns, scoreOf } from './decide.ts';
import type { CheckRun, OpenPull, WorkerRun } from './github.ts';
import type { Comment, Issue } from './issue.ts';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const minutesAgo = (minutes: number) => NOW - minutes * 60_000;
const limits = { ...aConfig().limits, reviewScore: 4 };
const config = aConfig({ reviewers: ['checker[bot]'], requiredChecks: ['Test'], limits });

const aCheck = (id: number, conclusion: string | null, suite = 1, isJob = true): CheckRun => {
  return { id, name: 'Test', suite, conclusion, isJob };
};
const aReview = (body: string, author = 'checker[bot]', commit = 'abc') => {
  return { author, body, createdAt: '2026-01-02', commit };
};
const announced = (minutes: number, author = 'builder[bot]'): Comment => ({
  author,
  body: 'Fix round 1 of 2 starts. The check "Test" fails.',
  createdAt: new Date(minutesAgo(minutes)).toISOString(),
});
const aRun = (isActive: boolean): WorkerRun => ({
  id: 50,
  url: 'https://github.com/o/r/actions/runs/50',
  issue: 20,
  createdAt: minutesAgo(5),
  isActive,
  isFailed: false,
});

interface Scene {
  readonly pull?: Partial<OpenPull>;
  readonly issue?: Partial<Issue>;
  readonly comments?: readonly Comment[];
  readonly score?: number;
  readonly checks?: readonly CheckRun[];
  readonly runs?: readonly WorkerRun[];
}

/** Decides for #20 after an error on #19. Its check passes, and its review is below the limit. */
function decideFor({ pull, issue, comments = [], score = 3, checks, runs = [] }: Scene) {
  const branch = 'factory/issue-4-1-1';
  const state = anIssue({ number: 20, author: 'builder[bot]', isPullRequest: true });
  const open = { ...state, branch, isFork: false, openedAt: NOW };
  const details = { branch, head: 'abc', isFork: false, reviewComments: [], failedChecks: [] };
  const broken = { ...open, number: 19 };
  const github = {
    openPulls: () => [broken, { ...open, ...pull }],
    readIssue: (number: number) => {
      if (number === 19) throw new Error('GitHub refused.');
      return anIssue({ number, ...(number === 20 ? { comments } : issue) });
    },
    readPull: () => ({ ...details, reviews: [aReview(`Score: ${score}`)] }),
    checkRuns: () => checks ?? [aCheck(1, 'success')],
    failingChecks: () => [],
    workerRuns: () => runs,
  };
  return decide('main', config, github, () => {}, NOW);
}
const fix = (round: number, reason = 'The review gives 3, and the limit is 4.') => [
  { pull: 20, next: { step: 'fix', reasons: [reason] }, round, again: [] },
];

describe('lastRuns', () => {
  it('takes the newest run of a check, and counts the runs of its suite', () => {
    const runs = [aCheck(3, 'cancelled', 2), aCheck(1, 'failure'), aCheck(2, 'failure', 2)];
    expect(lastRuns(runs)).toEqual([{ id: 3, name: 'Test', result: 'failed', runs: 2 }]);
    expect(lastRuns([...runs, aCheck(4, 'skipped', 3)])).toMatchObject([{ result: 'passed' }]);
    expect(lastRuns([...runs, aCheck(4, null, 3)])).toMatchObject([{ result: 'running' }]);
    // The factory cannot run the check of another service again.
    expect(lastRuns([aCheck(1, 'failure', 1, false)])).toMatchObject([{ runs: Infinity }]);
  });
});

describe('scoreOf', () => {
  it.each([
    ['## Confidence Score: 3/5', 3],
    ['Good.\n**Score:** 4', 4],
    ['The score is good.\n\n5 files changed', null],
  ])('reads %j as %j', (body, score) => {
    expect(scoreOf([aReview(body)], 'abc', config)).toBe(score);
  });

  it('takes the last review of the newest commit, and none of a stranger', () => {
    const others = [aReview('Score: 5', 'stranger'), aReview('Score: 1', 'checker[bot]', 'old')];
    expect(scoreOf([aReview('Score: 2'), aReview('Score: 3'), ...others], 'abc', config)).toBe(3);
    expect(scoreOf(others, 'abc', config)).toBeNull();
  });
});

describe('decide', () => {
  it('starts a fix round after a review below the limit, and nothing after a good one', () => {
    expect(decideFor({})).toEqual(fix(1));
    expect(decideFor({ score: 4 })).toEqual([]);
  });

  it('runs a check again after its first fault, and starts a fix round after the second one', () => {
    const once = decideFor({ checks: [aCheck(1, 'failure')] });
    expect(once).toMatchObject([{ pull: 20, next: { step: 'rerun' }, again: [1] }]);
    const twice = decideFor({ score: 4, checks: [aCheck(1, 'failure'), aCheck(2, 'failure')] });
    expect(twice).toEqual(fix(1, 'The check "Test" fails.'));
  });

  it.each<[string, Scene]>([
    ['GitHub does not show its run yet', { comments: [announced(0)] }],
    ['a run works, also one of a person', { runs: [aRun(true)] }],
  ])('starts no second fix round while %s', (_name, scene) => {
    expect(decideFor(scene)).toEqual([]);
  });

  it('counts the rounds that the App announced, up to the limit', () => {
    expect(decideFor({ comments: [announced(5)], runs: [aRun(false)] })).toEqual(fix(2));
    expect(decideFor({ comments: [announced(131)] })).toEqual(fix(2));
    const last = decideFor({ comments: [announced(400), announced(200)] });
    expect(last).toMatchObject([{ next: { step: 'person' } }]);
    expect(decideFor({ comments: [announced(1, 'stranger')] })).toEqual(fix(1));
  });

  it.each<[string, Scene]>([
    ['a person has', { pull: { labels: ['factory:handoff'] } }],
    ['is assigned', { pull: { assignees: ['ann'] } }],
    ['a stranger wrote', { pull: { author: 'stranger' } }],
    ['comes from a fork', { pull: { isFork: true } }],
    ['has a closed issue', { issue: { isOpen: false } }],
  ])('leaves a pull request alone that %s', (_name, scene) => {
    expect(decideFor(scene)).toEqual([]);
  });
});

describe('act', () => {
  it('does each action, also after an error, and then fails', () => {
    const calls: string[] = [];
    const log = (line: string) => void calls.push(line);
    const github = {
      rerun: (checks: readonly number[]) => {
        throw new Error(`No new run of ${checks.join()}.`);
      },
      startWorker: (pull: number) => log(`start #${pull}`),
      comment: (pull: number, body: string) => log(`#${pull}: ${body}`),
      addLabel: (pull: number, label: string) => log(`#${pull} gets ${label}`),
    };
    const reasons = ['The check "Test" fails.'];
    const actions = [
      { pull: 22, next: { step: 'rerun', checks: ['Test'] }, round: 1, again: [1, 2] },
      { pull: 20, next: { step: 'fix', reasons }, round: 1, again: [] },
      { pull: 21, next: { step: 'person', reasons }, round: 3, again: [] },
    ] as const;
    expect(() => act(actions, config, github, log)).toThrow('The gate could not act on #22.');
    expect(calls).toEqual([
      '#22: No new run of 1,2.',
      // `decide` counts the comments in this form.
      `#20: ${announced(0).body}`,
      'start #20',
      expect.stringMatching(/^#21: @ann .*The check "Test" fails\./),
      '#21 gets factory:handoff',
    ]);
  });
});
