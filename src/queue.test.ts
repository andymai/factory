import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { readWorkflow } from '../test/workflows.ts';
import type { OpenPull, WorkerRun } from './github.ts';
import {
  countToday,
  dispatch,
  failedRuns,
  finishedIssue,
  planQueue,
  reportRefusal,
  WORKER_MINUTES,
  type QueueServices,
  type QueueState,
  type RunningIssue,
} from './queue.ts';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const limits = aConfig().limits;
const config = aConfig({ holdLabels: ['needs-design'], requiredChecks: ['Test'] });

const queued = (...numbers: number[]) =>
  numbers.map((number) => anIssue({ number, labels: ['factory:queued'] }));
const labeled = (number: number, minutesAgo = 0) => ({ number, since: NOW - minutesAgo * 60_000 });

const withPriority = (number: number, level: string) =>
  anIssue({ number, labels: ['factory:queued', `priority:${level}`] });
const aRun = (issue: number | null, isActive = false, createdAt = NOW): WorkerRun => ({
  id: 50,
  url: 'https://github.com/o/r/actions/runs/50',
  issue,
  isActive,
  isFailed: false,
  createdAt,
});
const aFailedRun = (issue: number | null, minutesAgo: number, id = 50): WorkerRun => ({
  ...aRun(issue, false, NOW - minutesAgo * 60_000),
  id,
  isFailed: true,
});
const aPull = (minutesAgo: number, fields: Partial<OpenPull> = {}): OpenPull => ({
  ...anIssue({ number: 20, isPullRequest: true }),
  branch: 'factory/issue-4-1-1',
  isFork: false,
  openedAt: NOW - minutesAgo * 60_000,
  ...fields,
});

function plan(state: Partial<QueueState>, workers = 1, runsPerDay: number | null = null) {
  const empty = {
    queued: [],
    running: [],
    refused: [],
    activeRuns: [],
    runsToday: 0,
    openPulls: [],
    failingChecks: [],
  };
  const settings = { ...config, limits: { ...limits, workers, runsPerDay } };
  const { start, ...others } = planQueue({ ...empty, ...state }, settings, NOW);
  return { ...others, start: start.map(({ number }) => number) };
}

describe('planQueue', () => {
  it('starts the oldest issues first, up to the limit', () => {
    expect(plan({ queued: queued(10, 9, 30) }).start).toEqual([9]);
    expect(plan({ queued: queued(10, 9, 30) }, 2).start).toEqual([9, 10]);
  });

  it('starts the issue with the highest priority first, and then the oldest one', () => {
    const issues = [
      withPriority(1, 'low'),
      ...queued(2),
      withPriority(4, 'high'),
      withPriority(3, 'high'),
    ];
    expect(plan({ queued: issues }, 9).start).toEqual([3, 4, 2, 1]);
  });

  it('stops at the daily limit, and says so', () => {
    expect(plan({ queued: queued(1, 2, 3), runsToday: 3 }, 9, 5).start).toEqual([1, 2]);
    expect(plan({ queued: queued(1), runsToday: 6 }, 9, 5)).toMatchObject({
      start: [],
      notes: ['No run starts, because this UTC day has 6 runs, and the limit is 5.'],
    });
    expect(plan({ queued: queued(1), runsToday: 99 }).start).toEqual([1]);
  });

  it('keeps one worker free for a pull request that is open for more than 1 hour', () => {
    const state = { queued: queued(1, 2, 3), openPulls: [aPull(61)] };
    expect(plan(state, 1).start).toEqual([]);
    expect(plan(state, 3)).toMatchObject({
      start: [1, 2],
      notes: ['One worker stays free for a fix round. Open for more than 1 hour: #20.'],
    });
    expect(plan({ ...state, openPulls: [aPull(60)] }, 3)).toMatchObject({
      start: [1, 2, 3],
      notes: [],
    });
    // The fix round has its worker now.
    expect(plan({ ...state, activeRuns: [20] }, 3).start).toEqual([1, 2]);
  });

  it('starts nothing when a pull request is open for more than 2 hours', () => {
    const openPulls = [aPull(121), aPull(500, { number: 21 }), aPull(90, { number: 22 })];
    expect(plan({ queued: queued(1), openPulls }, 9)).toMatchObject({
      start: [],
      notes: ['No new issue starts. Open for more than 2 hours: #20, #21.'],
    });
    expect(plan({ queued: queued(1), openPulls: [aPull(120)] }, 9).start).toEqual([1]);
  });

  it.each<[string, Partial<OpenPull>]>([
    ['a person has now', { assignees: ['ann'] }],
    ['has a hold label', { labels: ['needs-design'] }],
    ['the gate gave to a person', { labels: ['factory:handoff'] }],
    ['a stranger opened from a fork', { isFork: true }],
    ['is not by a trusted author', { author: 'stranger' }],
    ['is not of the factory', { branch: 'mine' }],
  ])('does not count a pull request that %s', (_name, fields) => {
    const openPulls = [aPull(999, fields)];
    expect(plan({ queued: queued(1), openPulls })).toMatchObject({ start: [1], notes: [] });
  });

  it.each<[string, number, Partial<QueueState>, number[]]>([
    ['a run is active', 1, { activeRuns: [3] }, []],
    ['the title of an active run names no issue', 1, { activeRuns: [null] }, []],
    ['GitHub does not show a new run yet', 1, { running: [labeled(3)] }, []],
    ['a run has its label', 2, { activeRuns: [3], running: [labeled(3)] }, [5]],
    ['only one of two runs is shown', 2, { activeRuns: [3], running: [labeled(4)] }, []],
    ['a person started more runs', 1, { activeRuns: [3, 4] }, []],
  ])('counts each run one time when %s', (_name, workers, state, start) => {
    expect(plan({ queued: queued(5, 6), ...state }, workers).start).toEqual(start);
  });

  it('goes on to the next issue when the worker must not start on one', () => {
    const stranger = anIssue({ number: 1, author: 'stranger' });
    const held = anIssue({ number: 2, labels: ['needs-design'] });
    expect(plan({ queued: [stranger, held, ...queued(3)] })).toMatchObject({
      start: [3],
      notes: [
        '#1 stays in the queue, because it is not by a trusted author.',
        '#2 stays in the queue, because it has the needs-design label.',
      ],
    });
  });

  it('does not start a second run on an issue', () => {
    const both = anIssue({ number: 1, labels: ['factory:queued', 'factory:running'] });
    expect(plan({ queued: [both, ...queued(2, 3)], activeRuns: [2] }, 2).start).toEqual([3]);
  });

  it('starts nothing when a required check fails on the default branch', () => {
    const { start, notes } = plan({ queued: queued(1), failingChecks: ['Test'] });
    expect(start).toEqual([]);
    expect(notes).toEqual(['No run starts, because "Test" fails on the default branch.']);
    expect(plan({ queued: queued(1), failingChecks: ['Preview'] }).start).toEqual([1]);
  });

  it('releases an issue without a run after the time limit, and uses its place', () => {
    const running = [labeled(3, WORKER_MINUTES + 1)];
    expect(plan({ queued: queued(5), running })).toMatchObject({ release: [3], start: [5] });
    expect(plan({ running, failingChecks: ['Test'] }).release).toEqual([3]);
  });

  it('gives an issue its turn again when a person queues it after a run without a result', () => {
    const again = anIssue({ number: 3, labels: ['factory:queued', 'factory:running'] });
    const running = [labeled(3, WORKER_MINUTES + 1)];
    expect(plan({ queued: [again, ...queued(5)], running })).toMatchObject({
      release: [3],
      start: [3],
    });
  });

  it('keeps the label before the time limit, and while the run is active', () => {
    expect(plan({ running: [labeled(3, WORKER_MINUTES - 1)] }).release).toEqual([]);
    expect(plan({ running: [labeled(3, 999)], activeRuns: [3] }).release).toEqual([]);
  });

  it('releases an issue at once when GitHub refused its run, and uses its place', () => {
    const state = { queued: queued(5), running: [labeled(3, 1)], refused: [3] };
    expect(plan(state)).toMatchObject({ release: [3], start: [5] });
    // A person started a run by hand, and it works now.
    expect(plan({ ...state, activeRuns: [3] })).toMatchObject({ release: [], start: [] });
  });

  it('knows the time limit of the two jobs of the worker', () => {
    const jobs = Object.values(readWorkflow('.github/workflows/worker.yml').jobs);
    const minutes = jobs.map((job) => job['timeout-minutes'] ?? 0);
    expect(minutes.reduce((a, b) => a + b, 0)).toBe(WORKER_MINUTES);
  });
});

describe('countToday', () => {
  const midnight = Date.parse('2026-01-02T00:00:00Z');

  it('counts the runs since midnight UTC', () => {
    const runs = [aRun(1), aRun(null, false, midnight), aRun(2, false, midnight - 1)];
    expect(countToday([], runs, NOW)).toBe(2);
  });

  it('counts a run that GitHub does not show yet', () => {
    const old = aRun(3, false, midnight + 1);
    expect(countToday([labeled(3), labeled(4)], [old, aRun(4)], NOW)).toBe(3);
    expect(countToday([{ number: 3, since: midnight - 1 }], [], NOW)).toBe(0);
    // The title of a run can miss the number, and the run still counts one time.
    expect(countToday([labeled(3)], [aRun(null)], NOW)).toBe(1);
    // It is the run of one issue only, and never of an issue that got its label later.
    expect(countToday([labeled(3), labeled(4)], [aRun(null)], NOW)).toBe(2);
    const runs = [aRun(null, false, labeled(0, 4).since), aRun(null, false, labeled(0, 3).since)];
    expect(countToday([labeled(3, 5), labeled(4, 2)], runs, NOW)).toBe(3);
  });
});

const found = (running: RunningIssue[], runs: WorkerRun[]) =>
  [...failedRuns(running, runs, NOW)].map(([issue, { id }]) => [issue, id]);

describe('failedRuns', () => {
  it('finds the failed run that began after the issue got its label', () => {
    expect(found([labeled(3, 2)], [aFailedRun(3, 1)])).toEqual([[3, 50]]);
    expect(found([labeled(3, 9)], [aFailedRun(3, 10), aFailedRun(4, 8)])).toEqual([]);
    expect(found([labeled(3, 9)], [aRun(3)])).toEqual([]);
  });

  it('finds a run whose title names no issue, for one issue only', () => {
    const runs = [aFailedRun(null, 6, 52), aFailedRun(null, 8, 51)];
    expect(found([labeled(4, 7), labeled(3, 9)], runs)).toEqual([
      [4, 52],
      [3, 51],
    ]);
    expect(found([labeled(3, 9), labeled(4, 9)], [aFailedRun(null, 8)])).toEqual([[3, 50]]);
  });

  it('gives a run without a number to the issue that got its label last before it', () => {
    expect(found([labeled(3, 9), labeled(4, 8)], [aFailedRun(null, 7)])).toEqual([[4, 50]]);
    // The queue starts a run seconds after the label, so this one is of a person.
    expect(found([labeled(3, 20)], [aFailedRun(null, 14)])).toEqual([]);
  });

  it('does not take a run without a number when the issue has its own run', () => {
    expect(found([labeled(3, 9)], [aFailedRun(null, 8), aRun(3)])).toEqual([]);
    // The first run without a number is the one of the issue, and a later one is not.
    const own = aRun(null, true, labeled(3, 8).since);
    expect(found([labeled(3, 9)], [aFailedRun(null, 6), own])).toEqual([]);
  });

  it('waits 5 minutes before it takes a run without a number, because GitHub can be late', () => {
    expect(found([labeled(3, 5)], [aFailedRun(null, 4)])).toEqual([]);
    expect(found([labeled(3, 6)], [aFailedRun(null, 4)])).toEqual([[3, 50]]);
  });
});

describe('reportRefusal', () => {
  const url = 'https://github.com/o/r/actions/runs/50';

  it('gives the reason and the link, and says how to try again', () => {
    const { label, comment } = reportRefusal(['factory:running'], url, config);
    expect(label).toBe('factory:failed');
    expect(comment).toMatch(/^@ann .*GitHub refused the workflow file/);
    expect(comment).toContain(`Run log: ${url}`);
    expect(comment).toContain('To try again');
  });

  it('leaves an issue in the queue that a person put back', () => {
    const labels = ['factory:queued', 'factory:running'];
    const { label, comment } = reportRefusal(labels, url, config);
    expect(label).toBe('factory:queued');
    expect(comment).toMatch(/^@ann GitHub refused the workflow file.*stays in the queue/);
    expect(comment).toContain(`Run log: ${url}`);
    expect(comment).not.toContain('try again');
  });
});

/** Dispatches with one issue that lost its run, and logs each call that changes something. */
function dispatchWith(
  github: Partial<QueueServices['github']> = {},
  finished: number | null = null,
  settings = config
) {
  const lost = anIssue({ number: 3, labels: ['factory:running'] });
  const calls: string[] = [];
  const run = () =>
    dispatch('main', settings, {
      github: {
        listIssues: (label) => (label === 'factory:queued' ? queued(5) : [lost]),
        labeledAt: () => labeled(3, WORKER_MINUTES + 1).since,
        workerRuns: () => [],
        hasJob: () => true,
        comment: (issue, body) => void calls.push(`comment on #${issue}: ${body}`),
        openPulls: () => [],
        failingChecks: () => [],
        startWorker: (issue) => void calls.push(`start #${issue}`),
        addLabel: (issue, label) => void calls.push(`#${issue} gets ${label}`),
        setOutcome: ({ number, labels }, label) =>
          void calls.push(`#${number} has only ${label}, not ${labels.join()}`),
        removeLabel: (issue, label) => void calls.push(`#${issue} loses ${label}`),
        ...github,
      },
      note: () => {},
      now: NOW,
      finished,
    });
  return { run, calls };
}
const refuse = () => {
  throw new Error('GitHub refused.');
};

describe('finishedIssue', () => {
  const event = { issue: '4', label: 'factory:pr-open', sender: 'builder[bot]', attempt: '1' };

  it('is the issue that got its result from the App', () => {
    expect(finishedIssue(event, config)).toBe(4);
  });

  it.each([
    ['a person sets the label by hand', { sender: 'ann' }],
    ['a person runs the queue again with an old label', { attempt: '2' }],
    ['the issue only waits', { label: 'factory:queued' }],
    ['the run starts', { label: 'factory:running' }],
    ['the schedule starts the queue', { issue: '', label: '' }],
  ])('is nothing when %s', (_name, change) => {
    expect(finishedIssue({ ...event, ...change }, config)).toBeNull();
  });
});

/** GitHub shows the run of issue 4 and its label for some seconds after the result. */
const ENDING: Partial<QueueServices['github']> = {
  workerRuns: () => [aRun(4, true)],
  listIssues: (label) =>
    label === 'factory:queued' ? queued(5) : [anIssue({ number: 4, labels: [label] })],
  labeledAt: () => NOW,
};

describe('dispatch', () => {
  it('releases the issue that lost its run, and starts the worker on the next one', () => {
    const { run, calls } = dispatchWith();
    run();
    expect(calls).toEqual([
      '#3 loses factory:running',
      '#5 gets factory:running',
      'start #5',
      '#5 has only factory:running, not factory:queued',
    ]);
  });

  it('does not count the run that just gave its issue a result', () => {
    const during = dispatchWith(ENDING);
    during.run();
    expect(during.calls).not.toContain('start #5');
    const after = dispatchWith(ENDING, 4);
    after.run();
    expect(after.calls).toContain('start #5');
    const runs = [4, null].map((issue) => aRun(issue, true));
    const other = dispatchWith({ ...ENDING, workerRuns: () => runs }, 4);
    other.run();
    expect(other.calls).not.toContain('start #5');
  });

  it('starts nothing at the daily limit, or while an old pull request is open', () => {
    const limited = { ...config, limits: { ...limits, runsPerDay: 1 } };
    const full = dispatchWith({ workerRuns: () => [aRun(8)] }, null, limited);
    full.run();
    expect(full.calls).toEqual(['#3 loses factory:running']);
    const waiting = dispatchWith({ openPulls: () => [aPull(121)] });
    waiting.run();
    expect(waiting.calls).toEqual(['#3 loses factory:running']);
  });

  const REFUSED: Partial<QueueServices['github']> = {
    labeledAt: () => labeled(3, 5).since,
    workerRuns: () => [aFailedRun(3, 4)],
    hasJob: () => false,
  };

  it('writes a comment with the link when GitHub refused the workflow file', () => {
    const { run, calls } = dispatchWith(REFUSED);
    run();
    expect(calls[0]).toMatch(/^comment on #3: @ann .*GitHub refused the workflow file/);
    expect(calls[0]).toContain('Run log: https://github.com/o/r/actions/runs/50');
    expect(calls[1]).toBe('#3 has only factory:failed, not factory:running');
    expect(calls).toContain('start #5');
  });

  it('keeps the label when GitHub does not take the comment, so the next look tries again', () => {
    const { run, calls } = dispatchWith({ ...REFUSED, comment: refuse });
    expect(run).toThrow('GitHub refused.');
    expect(calls).toEqual([]);
  });

  it('writes no comment when the failed run has a job', () => {
    const { run, calls } = dispatchWith({ ...REFUSED, hasJob: () => true });
    run();
    expect(calls).toEqual([]);
  });

  it('starts the next issue also when GitHub does not say if a run has a job', () => {
    const { run, calls } = dispatchWith({ ...REFUSED, hasJob: refuse }, null, {
      ...config,
      limits: { ...limits, workers: 2 },
    });
    run();
    expect(calls).toContain('start #5');
    expect(calls.join()).not.toContain('comment on');
  });

  it('starts a refused issue again when a person put it back in the queue', () => {
    const again = anIssue({ number: 3, labels: ['factory:queued', 'factory:running'] });
    const { run, calls } = dispatchWith({ ...REFUSED, listIssues: () => [again] });
    run();
    expect(calls).toEqual([
      expect.stringContaining('comment on #3'),
      expect.stringContaining('#3 has only factory:queued'),
      '#3 gets factory:running',
      'start #3',
      expect.stringContaining('#3 has only factory:running'),
    ]);
  });

  it('keeps an issue in the queue when its run does not start', () => {
    const { run, calls } = dispatchWith({ startWorker: refuse });
    expect(run).toThrow('GitHub refused.');
    expect(calls).toEqual([
      '#3 loses factory:running',
      '#5 gets factory:running',
      '#5 loses factory:running',
    ]);
  });

  it('starts no run for an issue that does not get the label', () => {
    const { run, calls } = dispatchWith({ addLabel: refuse });
    expect(run).toThrow('GitHub refused.');
    expect(calls).not.toContain('start #5');
  });
});
