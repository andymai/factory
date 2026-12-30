import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { aFolder } from '../test/repo.ts';
import { openGitHub, type GitHub } from './github.ts';

const ISSUE = {
  number: 5,
  title: 'fix: a thing',
  body: null,
  html_url: 'https://github.com/o/r/issues/5',
  user: { login: 'ann' },
  state: 'open',
  labels: [{ name: 'bug' }],
  assignees: [{ login: 'ben' }],
};
const COMMENTS = [
  { user: { login: 'ann' }, body: 'Yes.\nNow.', created_at: '2026-01-02' },
  { user: null, body: null, created_at: '2026-01-03' },
];
const REVIEWS = [
  { user: { login: 'ann' }, body: 'Good.', submitted_at: '2026-01-02', state: 'APPROVED' },
  { user: { login: 'ann' }, body: '', submitted_at: '2026-01-03' },
  { user: { login: 'ann' }, body: 'Bad.', submitted_at: '2026-01-04', state: 'DISMISSED' },
];
const LINE_COMMENTS = [
  { ...COMMENTS[0], id: 1, path: 'a.ts', line: 3 },
  { ...COMMENTS[1], id: 2, path: 'a.ts', line: null, in_reply_to_id: 1 },
];
const PULL = { title: 'fix: a', body: 'Text', head: 'factory/issue-5-1', base: 'main' };

/** Puts a stand-in for `gh` in front, which logs each call with its token. */
function withGh(
  personalToken: string | null = null,
  open = '',
  headRepo: { id: number } | null = { id: 1 }
): {
  github: GitHub;
  notes: string[];
  calls: () => string[];
} {
  const folder = aFolder();
  const log = join(folder, 'log');
  writeFileSync(join(folder, 'issue'), JSON.stringify(ISSUE));
  writeFileSync(join(folder, 'comments'), JSON.stringify(COMMENTS));
  const pull = { head: { ref: 'factory/issue-5-1-1', repo: headRepo }, base: { repo: { id: 1 } } };
  writeFileSync(join(folder, 'pull'), JSON.stringify(pull));
  writeFileSync(join(folder, 'reviews'), JSON.stringify(REVIEWS));
  writeFileSync(join(folder, 'lines'), JSON.stringify(LINE_COMMENTS));
  const script = `#!/bin/bash
echo "$GH_TOKEN $*" >> '${log}'
case "$GH_TOKEN $*" in
  github_pat_old* | *DELETE*failed | *title=bad*) exit 1 ;;
  *state=open*) echo ${open} ;;
  *pulls/7/reviews?per_page*) jq -r "\${@: -1}" '${folder}/reviews' ;;
  *pulls/7/comments?per_page*) jq -r "\${@: -1}" '${folder}/lines' ;;
  *pulls/7) cat '${folder}/pull' ;;
  *comments?per_page*) jq -r "\${@: -1}" '${folder}/comments' ;;
  *pulls*) echo 9 ;;
  *"api repos/o/r/issues/5") cat '${folder}/issue' ;;
esac
`;
  writeFileSync(join(folder, 'gh'), script);
  chmodSync(join(folder, 'gh'), 0o755);
  onTestFinished(() => void vi.unstubAllEnvs());
  vi.stubEnv('PATH', `${folder}:${process.env.PATH}`);
  vi.stubEnv('GH_TOKEN', 'app');
  const notes: string[] = [];
  return {
    github: openGitHub({ repo: 'o/r', personalToken, note: (line) => notes.push(line) }),
    notes,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
  };
}

describe('readIssue', () => {
  it('reads the issue with its comments', () => {
    expect(withGh().github.readIssue(5)).toEqual({
      number: 5,
      title: 'fix: a thing',
      body: '',
      url: 'https://github.com/o/r/issues/5',
      author: 'ann',
      isOpen: true,
      isPullRequest: false,
      labels: ['bug'],
      assignees: ['ben'],
      comments: [
        { author: 'ann', body: 'Yes.\nNow.', createdAt: '2026-01-02' },
        { author: '', body: '', createdAt: '2026-01-03' },
      ],
    });
  });
});

describe('readPull', () => {
  it('reads the branch, the reviews with a text, and the comments on lines', () => {
    const place = { path: 'a.ts', createdAt: '2026-01-02' };
    expect(withGh().github.readPull(7)).toEqual({
      branch: 'factory/issue-5-1-1',
      isFork: false,
      reviews: [{ author: 'ann', body: 'Good.', createdAt: '2026-01-02', state: 'APPROVED' }],
      reviewComments: [
        { ...place, id: 1, replyTo: null, line: 3, author: 'ann', body: 'Yes.\nNow.' },
        {
          path: 'a.ts',
          createdAt: '2026-01-03',
          id: 2,
          replyTo: 1,
          line: null,
          author: '',
          body: '',
        },
      ],
    });
  });

  it.each([{ id: 2 }, null])('sees a fork when the branch is in the repository %j', (headRepo) => {
    expect(withGh(null, '', headRepo).github.readPull(7).isFork).toBe(true);
  });
});

describe('setOutcome', () => {
  it('adds the new label before it removes the old ones, and keeps the other labels', () => {
    const { github, calls } = withGh();
    const labels = ['bug', 'factory:failed', 'factory:blocked'];
    github.setOutcome({ number: 5, labels }, 'factory:pr-open');
    expect(calls()).toEqual([
      'app api repos/o/r/issues/5/labels -f labels[]=factory:pr-open',
      'app api -X DELETE repos/o/r/issues/5/labels/factory%3Ablocked',
      'app api -X DELETE repos/o/r/issues/5/labels/factory%3Afailed',
    ]);
  });

  it('goes on when an old label is gone', () => {
    const { github, notes } = withGh();
    github.setOutcome({ number: 5, labels: ['factory:failed'] }, 'factory:pr-open');
    expect(notes).toEqual(['GitHub did not remove the label factory:failed.']);
  });
});

describe('openPull', () => {
  const REQUEST =
    'api repos/o/r/pulls -f title=fix: a -f body=Text -f head=factory/issue-5-1 -f base=main --jq .number';

  it.each([
    ['the App without a personal token', null, ['app']],
    ['the owner of a fine-grained token', 'github_pat_new', ['github_pat_new']],
    ['the App when the token reaches every repo of its owner', 'ghp_wide', ['app']],
    ['the App when the token does not work', 'github_pat_old', ['github_pat_old', 'app']],
  ])('makes %s the author', (_name, token, used) => {
    const { github, calls, notes } = withGh(token);
    expect(github.openPull(PULL)).toBe(9);
    const requests = calls().filter((call) => !call.includes('state=open'));
    expect(requests).toEqual(used.map((name) => `${name} ${REQUEST}`));
    expect(notes).toHaveLength(token === null || token === 'github_pat_new' ? 0 : 1);
  });

  it('finds the pull request that GitHub opened when the answer got lost', () => {
    const { github, calls } = withGh('github_pat_old', '7');
    expect(github.openPull(PULL)).toBe(7);
    expect(calls().at(-1)).toContain('repos/o/r/pulls?state=open&head=o:factory/issue-5-1');
  });

  it('stops when GitHub opens no pull request', () => {
    expect(() => withGh().github.openPull({ ...PULL, title: 'bad' })).toThrow('did not open');
  });
});
