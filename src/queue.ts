import type { ProjectConfig } from './config.ts';
import type { GitHub } from './github.ts';
import { LABELS, refuseWork, type IssueState } from './issue.ts';

/** The time limits of both jobs in `worker.yml`. After it, a run without a result is over. */
export const WORKER_MINUTES = 130;

export interface QueueState {
  readonly queued: readonly IssueState[];
  /** The issues with the running label, and the time in milliseconds when each one got it, if known. */
  readonly running: readonly { readonly number: number; readonly since: number | null }[];
  /** The issue of each run that did not end, or null when its title names none. */
  readonly activeRuns: readonly (number | null)[];
  /** Names of the checks that fail on the default branch. */
  readonly failingChecks: readonly string[];
}

export interface Plan {
  /** Issues that lose the running label, because their run is over. */
  readonly release: readonly number[];
  /** Issues that the worker starts on, in this order. */
  readonly start: readonly IssueState[];
  readonly notes: readonly string[];
}

/** What the dispatcher does now. An issue with a lower number is older. */
export function planQueue(state: QueueState, config: ProjectConfig, now: number): Plan {
  const { queued, running, activeRuns, failingChecks } = state;
  const isOver = (since: number | null): boolean =>
    since !== null && now - since > WORKER_MINUTES * 60_000;
  const withoutRun = running.filter(({ number }) => !activeRuns.includes(number));
  const release = withoutRun.filter(({ since }) => isOver(since)).map(({ number }) => number);
  const notes = withoutRun
    .filter(({ since }) => since === null)
    .map(
      ({ number }) =>
        `#${number} keeps its place, because GitHub does not say when it got the ${LABELS.running} label.`
    );

  const failing = config.requiredChecks.filter((name) => failingChecks.includes(name));
  if (failing.length > 0) {
    const names = failing.map((name) => `"${name}"`).join(', ');
    notes.push(`No run starts, because ${names} fails on the default branch.`);
    return { release, start: [], notes };
  }

  // GitHub can show a new run late. Until then, only the label says that the run has a place.
  const taken = activeRuns.length + withoutRun.length - release.length;
  const free = Math.max(0, config.limits.workers - taken);
  const hasPlace = ({ number, labels }: IssueState): boolean =>
    activeRuns.includes(number) || (labels.includes(LABELS.running) && !release.includes(number));
  const start: IssueState[] = [];
  for (const issue of queued.toSorted((a, b) => a.number - b.number)) {
    if (start.length === free) break;
    if (hasPlace(issue)) continue;
    const reason = refuseWork(issue, config);
    if (reason === null) start.push(issue);
    else notes.push(`#${issue.number} stays in the queue, because it ${reason}.`);
  }
  return { release, start, notes };
}

export interface QueueServices {
  readonly github: Omit<GitHub, 'readIssue' | 'readPull' | 'comment' | 'openPull'>;
  readonly note: (line: string) => void;
  readonly now: number;
}

/** Starts the worker on the next issues of the queue. `base` is the default branch. */
export function dispatch(
  base: string,
  config: ProjectConfig,
  { github, note, now }: QueueServices
): void {
  const state: QueueState = {
    queued: github.listIssues(LABELS.queued),
    running: github
      .listIssues(LABELS.running)
      .map(({ number }) => ({ number, since: github.labeledAt(number, LABELS.running) })),
    activeRuns: github.activeRuns(),
    failingChecks: github.failingChecks(base),
  };
  const { release, start, notes } = planQueue(state, config, now);
  for (const line of notes) note(line);
  for (const number of release) {
    github.removeLabel(number, LABELS.running);
    note(`The run of #${number} ended without a result.`);
  }
  for (const issue of start) {
    // The label comes first. An issue that stays in the queue could start again after each run.
    github.setOutcome(issue, LABELS.running);
    try {
      github.startWorker(issue.number);
    } catch (error) {
      github.setOutcome({ number: issue.number, labels: [LABELS.running] }, LABELS.queued);
      throw error;
    }
    note(`The worker starts on #${issue.number}.`);
  }
}
