import type { ProjectConfig } from './config.ts';
import type { GitHub } from './github.ts';
import { LABELS, refuseWork, type IssueState } from './issue.ts';

/** The time limits of both jobs in `worker.yml`. After it, a run without a result is over. */
export const WORKER_MINUTES = 130;

export interface QueueState {
  readonly queued: readonly IssueState[];
  /** The issues with the running label, and the time in milliseconds when each one got it. */
  readonly running: readonly { readonly number: number; readonly since: number }[];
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
  const isOver = (since: number): boolean => now - since > WORKER_MINUTES * 60_000;
  const withoutRun = running.filter(({ number }) => !activeRuns.includes(number));
  const release = withoutRun.filter(({ since }) => isOver(since)).map(({ number }) => number);

  const failing = config.requiredChecks.filter((name) => failingChecks.includes(name));
  if (failing.length > 0) {
    const names = failing.map((name) => `"${name}"`).join(', ');
    const notes = [`No run starts, because ${names} fails on the default branch.`];
    return { release, start: [], notes };
  }

  // GitHub can show a new run late. Until then, only the label says that the run has a place.
  const taken = activeRuns.length + withoutRun.length - release.length;
  const free = Math.max(0, config.limits.workers - taken);
  const hasPlace = ({ number, labels }: IssueState): boolean =>
    activeRuns.includes(number) || (labels.includes(LABELS.running) && !release.includes(number));
  const start: IssueState[] = [];
  const notes: string[] = [];
  for (const issue of queued.toSorted((a, b) => a.number - b.number)) {
    if (start.length === free) break;
    if (hasPlace(issue)) continue;
    const reason = refuseWork(issue, config);
    if (reason === null) start.push(issue);
    else notes.push(`#${issue.number} stays in the queue, because it ${reason}.`);
  }
  return { release, start, notes };
}

/** The label that started the queue. Each value is empty when the schedule did it. */
export interface LabelEvent {
  readonly issue: string;
  readonly label: string;
  readonly sender: string;
  /** From 2 on, the event is old, and a new run of the issue can work now. */
  readonly attempt: string;
}

/**
 * The issue whose run ends now, or null. Only a label from the App shows it, because a person can
 * set the same label while a run works.
 */
export function finishedIssue(
  { issue, label, sender, attempt }: LabelEvent,
  { app }: ProjectConfig
): number | null {
  const results: readonly string[] = [LABELS.prOpen, LABELS.blocked, LABELS.failed];
  const isEnd = attempt === '1' && sender === app.login && results.includes(label);
  return isEnd ? Number(issue) : null;
}

export interface QueueServices {
  readonly github: Omit<
    GitHub,
    'readIssue' | 'readPull' | 'startersOf' | 'readLog' | 'comment' | 'openPull' | 'editPull'
  >;
  readonly note: (line: string) => void;
  readonly now: number;
  /** The issue whose run just gave it a result, or null. That run ends in a few seconds. */
  readonly finished: number | null;
}

/** Starts the worker on the next issues of the queue. `base` is the default branch. */
export function dispatch(
  base: string,
  config: ProjectConfig,
  { github, note, now, finished }: QueueServices
): void {
  const state: QueueState = {
    queued: github.listIssues(LABELS.queued),
    running: github
      .listIssues(LABELS.running)
      .filter(({ number }) => number !== finished)
      .map(({ number }) => ({ number, since: github.labeledAt(number, LABELS.running) })),
    activeRuns: github.activeRuns().filter((issue) => issue === null || issue !== finished),
    failingChecks: github.failingChecks(base),
  };
  const { release, start, notes } = planQueue(state, config, now);
  for (const line of notes) note(line);
  for (const number of release) {
    github.removeLabel(number, LABELS.running);
    note(`The run of #${number} ended without a result.`);
  }
  for (const issue of start) {
    // Without the running label, no run starts. Until the run starts, the queued label stays, so
    // the queue does not lose the issue when GitHub refuses a request.
    github.addLabel(issue.number, LABELS.running);
    try {
      github.startWorker(issue.number);
    } catch (error) {
      github.removeLabel(issue.number, LABELS.running);
      throw error;
    }
    github.setOutcome(issue, LABELS.running);
    note(`The worker starts on #${issue.number}.`);
  }
}
