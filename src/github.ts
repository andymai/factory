import { execFileSync } from 'node:child_process';
import { LABELS, type Issue } from './issue.ts';

export interface NewPull {
  readonly title: string;
  readonly body: string;
  readonly head: string;
  readonly base: string;
}

export interface GitHub {
  readonly readIssue: (issue: number) => Issue;
  /** Gives the issue this outcome label and takes away the other ones. */
  readonly setOutcome: (issue: Pick<Issue, 'number' | 'labels'>, label: string) => void;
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
  execFileSync('gh', ['api', ...args], {
    env: token === undefined ? process.env : { ...process.env, GH_TOKEN: token },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });

/**
 * Uses the GitHub CLI, which reads the App's token from `GH_TOKEN`. The API can
 * leave out the user of a deleted account, and an empty name is never trusted.
 */
export function openGitHub({ repo, personalToken, note }: GitHubOptions): GitHub {
  const readComments = (issue: number): Issue['comments'] =>
    api([
      '--paginate',
      `repos/${repo}/issues/${issue}/comments?per_page=100`,
      '--jq',
      '.[] | {author: (.user.login // ""), body: (.body // ""), createdAt: .created_at} | tojson',
    ])
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Issue['comments'][number]);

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
        number: issue.number,
        title: issue.title,
        body: issue.body ?? '',
        url: issue.html_url,
        author: issue.user?.login ?? '',
        isOpen: issue.state === 'open',
        isPullRequest: issue.pull_request !== undefined,
        labels: issue.labels.map(({ name }) => name),
        assignees: issue.assignees.map(({ login }) => login),
        comments: readComments(number),
      };
    },
    setOutcome: ({ number, labels }, label) => {
      const path = `repos/${repo}/issues/${number}/labels`;
      api([path, '-f', `labels[]=${label}`]);
      const old = Object.values(LABELS).filter((name) => name !== label && labels.includes(name));
      for (const name of old) {
        try {
          api(['-X', 'DELETE', `${path}/${encodeURIComponent(name)}`]);
        } catch {
          note(`GitHub did not remove the label ${name}.`);
        }
      }
    },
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
