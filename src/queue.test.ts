import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { readWorkflow } from '../test/workflows.ts';
import {
  dispatch,
  finishedIssue,
  planQueue,
  WORKER_MINUTES,
  type QueueServices,
  type QueueState,
} from './queue.ts';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const limits = aConfig().limits;
const config = aConfig({ holdLabels: ['needs-design'], requiredChecks: ['Test'] });

const queued = (...numbers: number[]) =>
  numbers.map((number) => anIssue({ number, labels: ['factory:queued'] }));
const labeled = (number: number, minutesAgo = 0) => ({ number, since: NOW - minutesAgo * 60_000 });

function plan(state: Partial<QueueState>, workers = 1) {
  const empty = { queued: [], running: [], activeRuns: [], failingChecks: [] };
  const settings = { ...config, limits: { ...limits, workers } };
  const { start, ...others } = planQueue({ ...empty, ...state }, settings, NOW);
  return { ...others, start: start.map(({ number }) => number) };
}

describe('planQueue', () => {
  it('starts the oldest issues first, up to the limit', () => {
    expect(plan({ queued: queued(10, 9, 30) }).start).toEqual([9]);
    expect(plan({ queued: queued(10, 9, 30) }, 2).start).toEqual([9, 10]);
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

  it('knows the time limit of the two jobs of the worker', () => {
    const jobs = Object.values(readWorkflow('.github/workflows/worker.yml').jobs);
    const minutes = jobs.map((job) => job['timeout-minutes'] ?? 0);
    expect(minutes.reduce((a, b) => a + b, 0)).toBe(WORKER_MINUTES);
  });
});

/** Dispatches with one issue that lost its run, and logs each call that changes something. */
function dispatchWith(
  github: Partial<QueueServices['github']> = {},
  finished: number | null = null
) {
  const lost = anIssue({ number: 3, labels: ['factory:running'] });
  const calls: string[] = [];
  const run = () =>
    dispatch('main', config, {
      github: {
        listIssues: (label) => (label === 'factory:queued' ? queued(5) : [lost]),
        labeledAt: () => labeled(3, WORKER_MINUTES + 1).since,
        activeRuns: () => [],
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
  activeRuns: () => [4],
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
    const other = dispatchWith({ ...ENDING, activeRuns: () => [4, null] }, 4);
    other.run();
    expect(other.calls).not.toContain('start #5');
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
