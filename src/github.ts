import { run } from './command.ts';
import type { FailedCheck, PullDetails } from './fix.ts';
import { LABELS, type Comment, type Issue, type IssueState } from './issue.ts';
import { refuseToken } from './pull.ts';

/** The names that `template/.github/workflows/factory.yml` gives to each project. */
const WORKER_FILE = 'factory.yml';
const WORKER_BRANCH = 'factory/runner';

const NOT_OPENED = '`FACTORY_PR_TOKEN` could not open the pull request';

export interface NewPull {
  readonly title: string;
  readonly body: string;
  readonly head: string;
  readonly base: string;
}

/** A part that is not there stays as it is. */
export type PullEdit = Partial<Pick<NewPull, 'title' | 'body'>>;

/** A run of the worker. The times here and below are in milliseconds. */
export interface WorkerRun {
  readonly id: number;
  readonly url: string;
  /** The issue or the pull request, or null when the title of the run names none. */
  readonly issue: number | null;
  readonly createdAt: number;
  readonly isActive: boolean;
  readonly isFailed: boolean;
}

/** One run of a check on a commit. A later run has a higher id. */
export interface CheckRun extends FailedCheck {
  readonly suite: number;
  /** Null until the run ends. */
  readonly conclusion: string | null;
  /** False for a check of another service than GitHub Actions. */
  readonly isJob: boolean;
}

export interface OpenPull extends IssueState, Pick<PullDetails, 'branch' | 'isFork'> {
  readonly openedAt: number;
}

export interface GitHub {
  readonly readIssue: (issue: number) => Issue;
  readonly readPull: (pull: number) => PullDetails;
  /**
   * Who started the run of a check the first time and the last time. The name of
   * a deleted account is empty. The list is empty when GitHub does not say it.
   */
  readonly startersOf: (check: number) => readonly string[];
  /** The log of a check, or null when GitHub does not give it. */
  readonly readLog: (check: number) => string | null;
  /** All issues with the label, also the closed ones. */
  readonly listIssues: (label: string) => readonly IssueState[];
  /** When the issue got the label the last time, in milliseconds. */
  readonly labeledAt: (issue: number, label: string) => number;
  /** The newest 100 runs of the worker. */
  readonly workerRuns: () => readonly WorkerRun[];
  /** A run that ended without a job never started, because GitHub refused its workflow file. */
  readonly hasJob: (run: number) => boolean;
  /** All open pull requests, also of other people. Empty when a private repo does not give them. */
  readonly openPulls: () => readonly OpenPull[];
  /** Names of the checks that fail on the newest commit of the branch. */
  readonly failingChecks: (branch: string) => readonly string[];
  readonly startWorker: (issue: number) => void;
  readonly addLabel: (issue: number, label: string) => void;
  /** Gives the issue this label of the factory and takes away the other ones. */
  readonly setOutcome: (issue: Pick<Issue, 'number' | 'labels'>, label: string) => void;
  readonly removeLabel: (issue: number, label: string) => void;
  readonly comment: (issue: number, body: string) => void;
  /**
   * Gives the number of the pull request. With `personAsAuthor`, the App never
   * opens it, and the answer can be why the personal token does not work.
   */
  readonly openPull: (
    pull: NewPull,
    personAsAuthor: boolean
  ) => number | { readonly tokenFault: string };
  readonly editPull: (pull: number, edit: PullEdit) => void;
}

/** Also has the requests that only the gate makes. */
export interface GateGitHub extends GitHub {
  /** All runs of all checks on the commit. */
  readonly checkRuns: (commit: string) => readonly CheckRun[];
  /** Runs all failed jobs again in the workflow runs that have these checks. */
  readonly rerun: (checks: readonly number[]) => void;
}

interface RestIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly html_url: string;
  readonly user: { readonly login: string } | null;
  readonly state: string;
  readonly pull_request?: unknown;
  readonly labels: readonly { readonly name: string }[];
  readonly assignees: readonly { readonly login: string }[];
}

interface RestPull {
  /** The repository is null when a person deleted the fork. */
  readonly head: {
    readonly ref: string;
    readonly sha: string;
    readonly repo: { readonly id: number } | null;
  };
  readonly base: { readonly repo: { readonly id: number } };
}

interface RestRun {
  readonly id: number;
  readonly html_url: string;
  readonly display_title: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
}

const isFork = ({ head, base }: RestPull): boolean => head.repo?.id !== base.repo.id;

type Review = Comment & { readonly state: string };

export interface GitHubOptions {
  readonly repo: string;
  /**
   * The owner of this token becomes the author of the pull requests. Without it,
   * the App does, unless the project needs a person as the author.
   */
  readonly personalToken: string | null;
  /** Starts workflows, because the App has no right to do it. Without it, `GH_TOKEN` does it. */
  readonly actionsToken?: string | undefined;
  readonly note: (line: string) => void;
}

const api = (args: readonly string[], token?: string): string =>
  run('gh', ['api', ...args], {
    env: token === undefined ? process.env : { ...process.env, GH_TOKEN: token },
  });

const fieldArgs = (fields: Readonly<Record<string, string>>): string[] =>
  Object.entries(fields).flatMap(([name, value]) => ['-f', `${name}=${value}`]);

/** Gives each line that the filter writes, from all pages unless `pages` is empty. */
const lines = (path: string, filter: string, pages = ['--paginate']): string[] =>
  api([...pages, path, '--jq', filter])
    .split('\n')
    .filter(Boolean);

const stateOf = (issue: RestIssue): IssueState => ({
  number: issue.number,
  author: issue.user?.login ?? '',
  isOpen: issue.state === 'open',
  isPullRequest: issue.pull_request !== undefined,
  labels: issue.labels.map(({ name }) => name),
  assignees: issue.assignees.map(({ login }) => login),
});

/**
 * Uses the GitHub CLI, which reads the App's token from `GH_TOKEN`. The API can
 * leave out the user of a deleted account, and an empty name is never trusted.
 */
export function openGitHub(options: GitHubOptions): GateGitHub {
  const { repo, personalToken, actionsToken, note } = options;
  /** Each kind of comment has an author and a body. `fields` names the rest for jq. */
  const readAll = <T extends Comment>(path: string, fields: string): readonly T[] =>
    lines(
      `repos/${repo}/${path}?per_page=100`,
      `.[] | {author: (.user.login // ""), body: (.body // ""), ${fields}} | tojson`
    ).map((line) => JSON.parse(line) as T);

  const failedChecks = (ref: string): readonly FailedCheck[] =>
    lines(
      `repos/${repo}/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`,
      '.check_runs[] | select(.conclusion | IN("failure", "timed_out", "startup_failure")) | {id, name} | tojson'
    ).map((line) => JSON.parse(line) as FailedCheck);

  const addLabel = (issue: number, label: string): void => {
    api([`repos/${repo}/issues/${issue}/labels`, '-f', `labels[]=${label}`]);
  };

  const removeLabel = (issue: number, label: string): void => {
    try {
      api(['-X', 'DELETE', `repos/${repo}/issues/${issue}/labels/${encodeURIComponent(label)}`]);
    } catch {
      note(`GitHub did not remove the label ${label}.`);
    }
  };

  const create = ({ title, body, head, base }: NewPull, token?: string): number => {
    const args = fieldArgs({ title, body, head, base });
    return Number(api([`repos/${repo}/pulls`, ...args, '--jq', '.number'], token));
  };

  const findOpen = ({ head }: NewPull): number | null => {
    const path = `repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${head}`;
    return Number(api([path, '--jq', '.[0].number // empty'])) || null;
  };

  /** GitHub can open the pull request, and its answer can still get lost. */
  const tryCreate = (pull: NewPull, token?: string): number | null => {
    try {
      return create(pull, token);
    } catch {
      return findOpen(pull);
    }
  };

  const openAsPerson = (pull: NewPull): number | { readonly tokenFault: string } => {
    const fault = refuseToken(personalToken);
    try {
      // Without a token that works, a person can still have opened it by hand before a second run.
      const number =
        personalToken !== null && fault === null ? tryCreate(pull, personalToken) : findOpen(pull);
      if (number !== null) return number;
    } catch {
      note('GitHub did not say if the pull request is open.');
    }
    return { tokenFault: fault ?? NOT_OPENED };
  };

  return {
    readIssue: (number) => {
      const issue = JSON.parse(api([`repos/${repo}/issues/${number}`])) as RestIssue;
      return {
        ...stateOf(issue),
        title: issue.title,
        body: issue.body ?? '',
        url: issue.html_url,
        comments: readAll(`issues/${number}/comments`, 'createdAt: .created_at'),
      };
    },
    readPull: (number) => {
      const path = `pulls/${number}`;
      const pull = JSON.parse(api([`repos/${repo}/${path}`])) as RestPull;
      const { head } = pull;
      const ofReview = 'createdAt: .submitted_at, state, commit: .commit_id';
      const reviews = readAll<Review>(`${path}/reviews`, ofReview);
      return {
        branch: head.ref,
        head: head.sha,
        isFork: isFork(pull),
        // A review that only has comments on lines gives an empty text.
        reviews: reviews.filter(({ body, state }) => body.trim() !== '' && state !== 'DISMISSED'),
        reviewComments: readAll(
          `${path}/comments`,
          'createdAt: .created_at, id, replyTo: .in_reply_to_id, path, line'
        ),
        failedChecks: failedChecks(head.sha),
      };
    },
    // A job of GitHub Actions has the number of its check. Another service has no job, so both fail.
    startersOf: (check) => {
      try {
        const job = `repos/${repo}/actions/jobs/${check}`;
        const [runId, attempt] = lines(job, '.run_id, .run_attempt', []);
        const path = `repos/${repo}/actions/runs/${runId}/attempts/${attempt}`;
        const filter = '[.actor.login, .triggering_actor.login] | map(. // "") | tojson';
        return JSON.parse(api([path, '--jq', filter])) as string[];
      } catch {
        note(`GitHub did not say who started the check ${check}.`);
        return [];
      }
    },
    readLog: (check) => {
      try {
        // The CLI refuses a text with colors without this option.
        return api(['--allow-escape-sequences', `repos/${repo}/actions/jobs/${check}/logs`]);
      } catch {
        note(`GitHub did not give the log of the check ${check}.`);
        return null;
      }
    },
    listIssues: (label) =>
      lines(
        `repos/${repo}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`,
        '.[] | del(.title, .body) | tojson'
      ).map((line) => stateOf(JSON.parse(line) as RestIssue)),
    labeledAt: (issue, label) => {
      const isLabel = `.event == "labeled" and .label.name == ${JSON.stringify(label)}`;
      const path = `repos/${repo}/issues/${issue}/events?per_page=100`;
      const times = lines(path, `.[] | select(${isLabel}) | .created_at`);
      // GitHub can show the event late. The label also counts as an update of the issue.
      const known =
        times.length > 0 ? times : lines(`repos/${repo}/issues/${issue}`, '.updated_at', []);
      return Math.max(...known.map((time) => Date.parse(time)));
    },
    workerRuns: () => {
      // The newest 100 runs are enough, because a run and the daily limit have a maximum.
      const path = `repos/${repo}/actions/workflows/${WORKER_FILE}/runs?branch=${WORKER_BRANCH}&per_page=100`;
      const filter =
        '.workflow_runs[] | {id, html_url, display_title, status, conclusion, created_at} | tojson';
      return lines(path, filter, []).map((line) => {
        const workerRun = JSON.parse(line) as RestRun;
        return {
          id: workerRun.id,
          url: workerRun.html_url,
          issue: Number(/#(\d+)$/.exec(workerRun.display_title)?.[1]) || null,
          createdAt: Date.parse(workerRun.created_at),
          isActive: workerRun.status !== 'completed',
          isFailed: ['failure', 'startup_failure'].includes(workerRun.conclusion ?? ''),
        };
      });
    },
    hasJob: (id) =>
      Number(api([`repos/${repo}/actions/runs/${id}/jobs?per_page=1`, '--jq', '.total_count'])) > 0,
    openPulls: () => {
      try {
        const path = `repos/${repo}/pulls?per_page=100`;
        return lines(path, '.[] | del(.title, .body) | tojson').map((line) => {
          const pull = JSON.parse(line) as RestIssue & RestPull & { readonly created_at: string };
          return {
            ...stateOf(pull),
            isPullRequest: true,
            branch: pull.head.ref,
            isFork: isFork(pull),
            openedAt: Date.parse(pull.created_at),
          };
        });
      } catch (error) {
        // On a private repo, the token of the queue cannot read them, and there are no fix rounds.
        if (api([`repos/${repo}`, '--jq', '.private']).trim() !== 'true') throw error;
        note('GitHub did not give the open pull requests, so none of them stops new work.');
        return [];
      }
    },
    failingChecks: (branch) => failedChecks(branch).map(({ name }) => name),
    checkRuns: (commit) =>
      lines(
        `repos/${repo}/commits/${commit}/check-runs?filter=all&per_page=100`,
        '.check_runs[] | {id, name, suite: .check_suite.id, conclusion, isJob: (.app.slug == "github-actions")} | tojson'
      ).map((line) => JSON.parse(line) as CheckRun),
    rerun: (checks) => {
      const jobs = checks.map((check) => `repos/${repo}/actions/jobs/${check}`);
      for (const id of new Set(jobs.flatMap((job) => lines(job, '.run_id', [])))) {
        api(['-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`], actionsToken);
      }
    },
    startWorker: (issue) => {
      const path = `repos/${repo}/actions/workflows/${WORKER_FILE}/dispatches`;
      api([path, '-f', `ref=${WORKER_BRANCH}`, '-f', `inputs[issue]=${issue}`], actionsToken);
    },
    setOutcome: ({ number, labels }, label) => {
      addLabel(number, label);
      const old = Object.values(LABELS).filter((name) => name !== label && labels.includes(name));
      for (const name of old) removeLabel(number, name);
    },
    addLabel,
    removeLabel,
    comment: (issue, body) => {
      api([`repos/${repo}/issues/${issue}/comments`, '-f', `body=${body}`]);
    },
    editPull: (pull, edit) => {
      api(['-X', 'PATCH', `repos/${repo}/pulls/${pull}`, ...fieldArgs(edit)]);
    },
    openPull: (pull, personAsAuthor) => {
      if (personAsAuthor) return openAsPerson(pull);
      if (personalToken !== null) {
        const fault = refuseToken(personalToken);
        const number = fault === null ? tryCreate(pull, personalToken) : null;
        if (number !== null) return number;
        note(`${fault ?? NOT_OPENED}, so the App is the author.`);
      }
      const number = tryCreate(pull);
      if (number === null) throw new Error('GitHub did not open the pull request.');
      return number;
    },
  };
}
