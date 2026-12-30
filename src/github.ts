import { run } from './command.ts';
import type { PullDetails } from './fix.ts';
import { LABELS, type Comment, type Issue } from './issue.ts';

export interface NewPull {
  readonly title: string;
  readonly body: string;
  readonly head: string;
  readonly base: string;
}

export interface GitHub {
  readonly readIssue: (issue: number) => Issue;
  readonly readPull: (pull: number) => PullDetails;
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

interface RestPull {
  /** The repository is null when a person deleted the fork. */
  readonly head: { readonly ref: string; readonly repo: { readonly id: number } | null };
  readonly base: { readonly repo: { readonly id: number } };
}

type Review = Comment & { readonly state: string };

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

/**
 * Uses the GitHub CLI, which reads the App's token from `GH_TOKEN`. The API can
 * leave out the user of a deleted account, and an empty name is never trusted.
 */
export function openGitHub({ repo, personalToken, note }: GitHubOptions): GitHub {
  /** Each kind of comment has an author and a body. `fields` names the rest for jq. */
  const readAll = <T extends Comment>(path: string, fields: string): readonly T[] =>
    api([
      '--paginate',
      `repos/${repo}/${path}?per_page=100`,
      '--jq',
      `.[] | {author: (.user.login // ""), body: (.body // ""), ${fields}} | tojson`,
    ])
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);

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
        comments: readAll(`issues/${number}/comments`, 'createdAt: .created_at'),
      };
    },
    readPull: (number) => {
      const path = `pulls/${number}`;
      const { head, base } = JSON.parse(api([`repos/${repo}/${path}`])) as RestPull;
      const reviews = readAll<Review>(`${path}/reviews`, 'createdAt: .submitted_at, state');
      return {
        branch: head.ref,
        isFork: head.repo?.id !== base.repo.id,
        // A review that only has comments on lines gives an empty text.
        reviews: reviews.filter(({ body, state }) => body.trim() !== '' && state !== 'DISMISSED'),
        reviewComments: readAll(
          `${path}/comments`,
          'createdAt: .created_at, id, replyTo: .in_reply_to_id, path, line'
        ),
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
