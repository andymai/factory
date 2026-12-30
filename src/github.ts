import { run } from './command.ts';
import { LABELS, type Issue, type IssueState } from './issue.ts';

/** The names that `template/.github/workflows/factory.yml` gives to each project. */
const WORKER_FILE = 'factory.yml';
const WORKER_BRANCH = 'factory/runner';

export interface NewPull {
  readonly title: string;
  readonly body: string;
  readonly head: string;
  readonly base: string;
}

export interface GitHub {
  readonly readIssue: (issue: number) => Issue;
  /** All issues with the label, also the closed ones. */
  readonly listIssues: (label: string) => readonly IssueState[];
  /** When the issue got the label the last time, in milliseconds. */
  readonly labeledAt: (issue: number, label: string) => number;
  /** The issue of each run of the worker that did not end, or null when its title names none. */
  readonly activeRuns: () => readonly (number | null)[];
  /** Names of the checks that fail on the newest commit of the branch. */
  readonly failingChecks: (branch: string) => readonly string[];
  readonly startWorker: (issue: number) => void;
  readonly addLabel: (issue: number, label: string) => void;
  /** Gives the issue this label of the factory and takes away the other ones. */
  readonly setOutcome: (issue: Pick<Issue, 'number' | 'labels'>, label: string) => void;
  readonly removeLabel: (issue: number, label: string) => void;
  readonly comment: (issue: number, body: string) => void;
  readonly openPull: (pull: NewPull) => number;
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

export interface GitHubOptions {
  readonly repo: string;
  /** The owner of this token becomes the author of the pull requests. Without it, the App does. */
  readonly personalToken: string | null;
  readonly note: (line: string) => void;
}

const api = (args: readonly string[], token?: string): string =>
  run('gh', ['api', ...args], {
    env: token === undefined ? process.env : { ...process.env, GH_TOKEN: token },
  });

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
export function openGitHub({ repo, personalToken, note }: GitHubOptions): GitHub {
  const readComments = (issue: number): Issue['comments'] =>
    lines(
      `repos/${repo}/issues/${issue}/comments?per_page=100`,
      '.[] | {author: (.user.login // ""), body: (.body // ""), createdAt: .created_at} | tojson'
    ).map((line) => JSON.parse(line) as Issue['comments'][number]);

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
    const fields = Object.entries({ title, body, head, base });
    const args = fields.flatMap(([name, value]) => ['-f', `${name}=${value}`]);
    return Number(api([`repos/${repo}/pulls`, ...args, '--jq', '.number'], token));
  };

  /** GitHub can open the pull request, and its answer can still get lost. */
  const tryCreate = (pull: NewPull, token?: string): number | null => {
    try {
      return create(pull, token);
    } catch {
      const path = `repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${pull.head}`;
      return Number(api([path, '--jq', '.[0].number // empty'])) || null;
    }
  };

  return {
    readIssue: (number) => {
      const issue = JSON.parse(api([`repos/${repo}/issues/${number}`])) as RestIssue;
      return {
        ...stateOf(issue),
        title: issue.title,
        body: issue.body ?? '',
        url: issue.html_url,
        comments: readComments(number),
      };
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
    activeRuns: () => {
      // The newest 100 runs are enough, because a run has a time limit.
      const path = `repos/${repo}/actions/workflows/${WORKER_FILE}/runs?branch=${WORKER_BRANCH}&per_page=100`;
      const filter = '.workflow_runs[] | select(.status != "completed") | .display_title | tojson';
      return lines(path, filter, []).map((title) => Number(/#(\d+)"$/.exec(title)?.[1]) || null);
    },
    failingChecks: (branch) =>
      lines(
        `repos/${repo}/commits/${encodeURIComponent(branch)}/check-runs?per_page=100`,
        '.check_runs[] | select(.conclusion | IN("failure", "timed_out", "startup_failure")) | .name'
      ),
    startWorker: (issue) => {
      const path = `repos/${repo}/actions/workflows/${WORKER_FILE}/dispatches`;
      api([path, '-f', `ref=${WORKER_BRANCH}`, '-f', `inputs[issue]=${issue}`]);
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
    openPull: (pull) => {
      // Only a fine-grained token can be limited to this repository and to pull requests.
      const isFineGrained = personalToken?.startsWith('github_pat_') === true;
      if (personalToken !== null && !isFineGrained) {
        note('`FACTORY_PR_TOKEN` is not a fine-grained token, so the App opens the pull request.');
      }
      if (personalToken !== null && isFineGrained) {
        const number = tryCreate(pull, personalToken);
        if (number !== null) return number;
        note('`FACTORY_PR_TOKEN` could not open the pull request, so the App opens it.');
      }
      const number = tryCreate(pull);
      if (number === null) throw new Error('GitHub did not open the pull request.');
      return number;
    },
  };
}
