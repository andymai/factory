import type { ProjectConfig } from './config.ts';
import { isReadable, refuseFix, type PullDetails } from './fix.ts';
import { MAX_RUNS, nextStep, type Check, type Step } from './gate.ts';
import type { CheckRun, GateGitHub, OpenPull, WorkerRun } from './github.ts';
import { HANDOFF, issueOfBranch, refuseTask, type Comment } from './issue.ts';
import { WORKER_MINUTES } from './queue.ts';

/** What the second job does on one pull request. */
export interface Action {
  readonly pull: number;
  readonly next: Step;
  /** The number of the fix round that comes next. */
  readonly round: number;
  /** The ids of the required checks that failed on their first run. */
  readonly again: readonly number[];
}

type Reads = 'openPulls' | 'readIssue' | 'readPull' | 'checkRuns' | 'failingChecks' | 'workerRuns';
type Note = (line: string) => void;

const PASSED = new Set(['success', 'neutral', 'skipped']);

/** The newest run of each check. A new event starts a new suite on the same commit. */
export function lastRuns(runs: readonly CheckRun[]): readonly (Check & { readonly id: number })[] {
  const oldestFirst = runs.toSorted((a, b) => a.id - b.id);
  return [...Map.groupBy(oldestFirst, ({ name }) => name).values()].flatMap((all) =>
    all.slice(-1).map(({ id, name, suite, conclusion, isJob }) => {
      const result = PASSED.has(conclusion ?? '') ? 'passed' : 'failed';
      // The factory can only run a job of GitHub Actions again.
      const count = isJob ? all.filter((run) => run.suite === suite).length : Infinity;
      return { id, name, result: conclusion === null ? 'running' : result, runs: count };
    })
  );
}

/** The number after `Score:` in the last review of the commit that has one, or null. */
export function scoreOf(
  reviews: PullDetails['reviews'],
  commit: string,
  config: ProjectConfig
): number | null {
  const scores = reviews
    .filter((review) => review.commit === commit && isReadable(review, config))
    .flatMap(({ body }) => /\bscore[^\w\n]*:[^\w\n]*(\d+)/i.exec(body)?.[1] ?? []);
  return scores.length > 0 ? Number(scores.at(-1)) : null;
}

/** `act` writes this comment. It is the memory of the gate, because GitHub can show a run late. */
const isAnnouncement = ({ author, body }: Comment, { app }: ProjectConfig): boolean =>
  author === app.login && /^Fix round \d+ of \d+ starts\./.test(body);

/** Says if a fix round works now, or if its run can still come. */
function isBusy(runs: readonly WorkerRun[], rounds: readonly Comment[], now: number): boolean {
  if (runs.some(({ isActive }) => isActive)) return true;
  const last = Date.parse(rounds.at(-1)?.createdAt ?? '');
  return now - last <= WORKER_MINUTES * 60_000 && !runs.some(({ createdAt }) => createdAt >= last);
}

/** What the gate does now on each open pull request of the factory. `base` is the default branch. */
export function decide(
  base: string,
  config: ProjectConfig,
  github: Pick<GateGitHub, Reads>,
  note: Note,
  now: number
): readonly Action[] {
  const isOurs = (pull: OpenPull): boolean =>
    refuseFix(pull, pull, config) === null && !pull.labels.includes(HANDOFF);
  const failingOnBase = github.failingChecks(base);
  const workerRuns = github.workerRuns();
  const actionsOf = ({ number: pull, branch }: OpenPull): readonly Action[] => {
    const { comments } = github.readIssue(pull);
    const rounds = comments.filter((comment) => isAnnouncement(comment, config));
    const runs = workerRuns.filter(({ issue }) => issue === pull);
    // The worker does not start on such an issue, and each try would count as a round.
    const isHeld = refuseTask(github.readIssue(issueOfBranch(branch) ?? 0), config) !== null;
    if (isHeld || isBusy(runs, rounds, now)) {
      note(`#${pull}: wait for ${isHeld ? 'its issue' : 'the fix round'}.`);
      return [];
    }
    const { head, reviews } = github.readPull(pull);
    const checks = lastRuns(github.checkRuns(head));
    const reviewScore = scoreOf(reviews, head, config);
    const next = nextStep({ checks, failingOnBase, reviewScore, fixRounds: rounds.length }, config);
    note(`#${pull}: ${next.step}.`);
    if (next.step === 'wait' || next.step === 'merge') return [];
    const again = checks
      .filter(({ result, runs: count }) => result === 'failed' && count < MAX_RUNS)
      .filter(({ name }) => config.requiredChecks.includes(name))
      .map(({ id }) => id);
    return [{ pull, next, round: rounds.length + 1, again }];
  };
  const pulls = github.openPulls().filter(isOurs);
  return pulls.flatMap((pull) => {
    try {
      return actionsOf(pull);
    } catch (error) {
      note(`#${pull.number}: ${(error as Error).message}`);
      return [];
    }
  });
}

/** Does each action. An error on one pull request does not stop the other ones. */
export function act(
  actions: readonly Action[],
  { maintainers, limits }: ProjectConfig,
  github: Pick<GateGitHub, 'rerun' | 'startWorker' | 'comment' | 'addLabel'>,
  note: Note
): void {
  const errors: string[] = [];
  for (const { pull, next, round, again } of actions) {
    try {
      if (next.step === 'rerun') github.rerun(again);
      if (next.step === 'fix') {
        // The comment comes first, so a worker that never starts also ends after the last round.
        const reasons = next.reasons.join(' ');
        github.comment(pull, `Fix round ${round} of ${limits.fixRounds} starts. ${reasons}`);
        github.startWorker(pull);
      }
      if (next.step === 'person') {
        const start = `@${maintainers[0]} This pull request needs you.`;
        const end = `The gate leaves it alone while it has the label \`${HANDOFF}\`.`;
        github.comment(pull, `${start} ${next.reasons.join(' ')} ${end}`);
        // The label comes last, because a second mention is better than none.
        github.addLabel(pull, HANDOFF);
      }
    } catch (error) {
      note(`#${pull}: ${(error as Error).message}`);
      errors.push(`#${pull}`);
    }
  }
  if (errors.length > 0) throw new Error(`The gate could not act on ${errors.join(', ')}.`);
}
