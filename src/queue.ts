import type { ProjectConfig } from './config.ts';
import { refuseFix } from './fix.ts';
import type { GitHub, OpenPull, WorkerRun } from './github.ts';
import { HANDOFF, LABELS, priorityOf, refuseWork, type IssueState } from './issue.ts';
import { reportOutcome, type Report } from './outcome.ts';

/** The time limits of both jobs in `worker.yml`. After it, a run without a result is over. */
export const WORKER_MINUTES = 130;

const HOUR = 60 * 60_000;

/** After this time, GitHub shows a new run. */
const LATE_RUN = 5 * 60_000;

const REFUSED =
  'GitHub refused the workflow file, so the run ended without a job. The page of the run shows the error.';

/** An issue with the running label, and the time in milliseconds when it got it. */
export interface RunningIssue {
  readonly number: number;
  readonly since: number;
}

export interface QueueState {
  readonly queued: readonly IssueState[];
  readonly running: readonly RunningIssue[];
  /** Issues with the running label whose run ended without a job. */
  readonly refused: readonly number[];
  /** The issue of each run that did not end, or null when its title names none. */
  readonly activeRuns: readonly (number | null)[];
  /** The number of runs in this UTC day. */
  readonly runsToday: number;
  readonly openPulls: readonly OpenPull[];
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

/** Counts each run that began in the UTC day of `now`, also one that GitHub does not show yet. */
export function countToday(
  running: readonly RunningIssue[],
  runs: readonly WorkerRun[],
  now: number
): number {
  const midnight = new Date(now).setUTCHours(0, 0, 0, 0);
  // Each run without a number can be the run of one issue. The latest label has the fewest of them.
  const unnamed = runs.filter(({ issue }) => issue === null);
  const isShown = ({ number, since }: RunningIssue): boolean => {
    if (runs.some(({ issue, createdAt }) => issue === number && createdAt >= since)) return true;
    const index = unnamed.findIndex(({ createdAt }) => createdAt >= since);
    if (index !== -1) unnamed.splice(index, 1);
    return index !== -1;
  };
  const hidden = running
    .filter(({ since }) => since >= midnight)
    .toSorted((a, b) => b.since - a.since)
    .filter((issue) => !isShown(issue));
  return runs.filter(({ createdAt }) => createdAt >= midnight).length + hidden.length;
}

/**
 * The failed run of each issue that has one. The run of an issue is the first one after its label.
 * GitHub can refuse a workflow file before it makes the title, so a run without a number counts too.
 * It can also be the run of a person, so it counts only when the own run of the issue is not late.
 */
export function failedRuns(
  running: readonly RunningIssue[],
  runs: readonly WorkerRun[],
  now: number
): ReadonlyMap<number, WorkerRun> {
  // The latest label comes first, so an older issue without a run does not take the run of another.
  const left = runs.toSorted((a, b) => a.createdAt - b.createdAt);
  const failed = new Map<number, WorkerRun>();
  for (const { number, since } of running.toSorted((a, b) => b.since - a.since)) {
    const firstOf = (issue: number | null, until: number): WorkerRun | undefined =>
      left.find((run) => run.issue === issue && run.createdAt >= since && run.createdAt <= until);
    const isLate = now - since > LATE_RUN;
    const own = firstOf(number, Infinity) ?? (isLate ? firstOf(null, since + LATE_RUN) : undefined);
    if (own === undefined) continue;
    left.splice(left.indexOf(own), 1);
    if (own.isFailed) failed.set(number, own);
  }
  return failed;
}

/** What the queue says about a refused run. An issue that a person put back stays in the queue. */
export function reportRefusal(
  labels: readonly string[],
  runUrl: string,
  { maintainers }: Pick<ProjectConfig, 'maintainers'>
): Report {
  const maintainer = maintainers[0] ?? '';
  if (labels.includes(LABELS.queued)) {
    const comment = `@${maintainer} ${REFUSED} This issue stays in the queue.\n\nRun log: ${runUrl}`;
    return { label: LABELS.queued, comment };
  }
  const reason = `${REFUSED} Correct it before you try again.`;
  return reportOutcome({ status: 'failed', reason }, maintainer, runUrl);
}

/** The pull requests of the factory that wait for longer than this, without the ones that a person has. */
const waitingPulls = (
  pulls: readonly OpenPull[],
  hours: number,
  config: ProjectConfig,
  now: number
): readonly number[] =>
  pulls
    .filter(({ labels }) => !labels.includes(HANDOFF))
    .filter((pull) => now - pull.openedAt > hours * HOUR && refuseFix(pull, pull, config) === null)
    .map(({ number }) => number);

const listNumbers = (numbers: readonly number[]): string =>
  numbers.map((number) => `#${number}`).join(', ');

/** An issue with a lower number is older. */
const byPriority = (a: IssueState, b: IssueState): number =>
  priorityOf(b.labels) - priorityOf(a.labels) || a.number - b.number;

/** What the dispatcher does now. */
export function planQueue(state: QueueState, config: ProjectConfig, now: number): Plan {
  const { queued, running, refused, activeRuns, runsToday, openPulls, failingChecks } = state;
  const { workers, runsPerDay } = config.limits;
  const isOver = ({ number, since }: RunningIssue): boolean =>
    refused.includes(number) || now - since > WORKER_MINUTES * 60_000;
  const withoutRun = running.filter(({ number }) => !activeRuns.includes(number));
  const release = withoutRun.filter(isOver).map(({ number }) => number);

  const failing = config.requiredChecks.filter((name) => failingChecks.includes(name));
  if (failing.length > 0) {
    const names = failing.map((name) => `"${name}"`).join(', ');
    const notes = [`No run starts, because ${names} fails on the default branch.`];
    return { release, start: [], notes };
  }
  const old = waitingPulls(openPulls, 2, config, now);
  if (old.length > 0) {
    const notes = [`No new issue starts. Open for more than 2 hours: ${listNumbers(old)}.`];
    return { release, start: [], notes };
  }
  if (runsPerDay !== null && runsToday >= runsPerDay) {
    const notes = [
      `No run starts, because this UTC day has ${runsToday} runs, and the limit is ${runsPerDay}.`,
    ];
    return { release, start: [], notes };
  }

  const notes: string[] = [];
  // A fix round that works now has its worker already.
  const waiting = waitingPulls(openPulls, 1, config, now).filter(
    (number) => !activeRuns.includes(number)
  );
  if (waiting.length > 0) {
    notes.push(
      `One worker stays free for a fix round. Open for more than 1 hour: ${listNumbers(waiting)}.`
    );
  }
  const reserved = waiting.length > 0 ? 1 : 0;

  // GitHub can show a new run late. Until then, only the label says that the run has a place.
  const taken = activeRuns.length + withoutRun.length - release.length;
  const leftToday = runsPerDay === null ? Infinity : runsPerDay - runsToday;
  const free = Math.max(0, Math.min(workers - taken - reserved, leftToday));
  const hasPlace = ({ number, labels }: IssueState): boolean =>
    activeRuns.includes(number) || (labels.includes(LABELS.running) && !release.includes(number));
  const start: IssueState[] = [];
  for (const issue of queued.toSorted(byPriority)) {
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
    'readIssue' | 'readPull' | 'startersOf' | 'readLog' | 'openPull' | 'editPull'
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
  const queued = github.listIssues(LABELS.queued);
  const labeled = github.listIssues(LABELS.running).filter(({ number }) => number !== finished);
  const running = labeled.map(({ number }) => ({
    number,
    since: github.labeledAt(number, LABELS.running),
  }));
  const runs = github.workerRuns();
  const isRefused = ({ id }: WorkerRun): boolean => {
    try {
      return !github.hasJob(id);
    } catch (error) {
      note(`GitHub did not say if the run ${id} has a job: ${(error as Error).message}`);
      return false;
    }
  };
  const refused = new Map(
    [...failedRuns(running, runs, now)].filter(([, failedRun]) => isRefused(failedRun))
  );
  const state: QueueState = {
    queued,
    running,
    refused: [...refused.keys()],
    activeRuns: runs
      .filter(({ issue, isActive }) => isActive && (issue === null || issue !== finished))
      .map(({ issue }) => issue),
    runsToday: countToday(running, runs, now),
    openPulls: github.openPulls(),
    failingChecks: github.failingChecks(base),
  };
  const { release, start, notes } = planQueue(state, config, now);
  for (const line of notes) note(line);
  for (const issue of labeled.filter(({ number }) => release.includes(number))) {
    const { number, labels } = issue;
    const refusedRun = refused.get(number);
    if (refusedRun === undefined) {
      github.removeLabel(number, LABELS.running);
      note(`The run of #${number} ended without a result.`);
      continue;
    }
    const { label, comment } = reportRefusal(labels, refusedRun.url, config);
    // The label goes last. Until then, the next look at the queue finds the run again.
    if (comment !== null) github.comment(number, comment);
    github.setOutcome(issue, label);
    note(`GitHub refused the workflow file for the run of #${number}: ${refusedRun.url}`);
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
