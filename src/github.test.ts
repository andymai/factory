import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { aFolder } from '../test/repo.ts';
import { openGitHub, type GateGitHub } from './github.ts';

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
const GOOD = { body: 'Good.', state: 'APPROVED' };
const REVIEWS = [
  { ...GOOD, user: { login: 'ann' }, submitted_at: '2026-01-02', commit_id: 'abc' },
  { user: { login: 'ann' }, body: '', submitted_at: '2026-01-03' },
  { user: { login: 'ann' }, body: 'Bad.', submitted_at: '2026-01-04', state: 'DISMISSED' },
];
const LINE_COMMENTS = [
  { ...COMMENTS[0], id: 1, path: 'a.ts', line: 3 },
  { ...COMMENTS[1], id: 2, path: 'a.ts', line: null, in_reply_to_id: 1 },
];
const PULL = { title: 'fix: a', body: 'Text', head: 'factory/issue-5-1', base: 'main' };

/** What GitHub answers to the requests of the queue, by a part of the path. */
const ANSWERS = {
  'issues?state=all&labels=factory%3Aqueued&': [
    ISSUE,
    { ...ISSUE, number: 6, user: null, pull_request: {} },
  ],
  'issues/5/events?': [
    { event: 'labeled', label: { name: 'factory:running' }, created_at: '2026-01-01T00:00:00Z' },
    { event: 'labeled', label: { name: 'factory:running' }, created_at: '2026-01-02T00:00:00Z' },
    { event: 'unlabeled', label: { name: 'factory:running' }, created_at: '2026-01-03T00:00:00Z' },
    { event: 'labeled', label: { name: 'bug' }, created_at: '2026-01-04T00:00:00Z' },
  ],
  'issues/5 --jq .updated_at': { updated_at: '2026-01-05T00:00:00Z' },
  'factory.yml/runs?branch=factory/runner&': {
    workflow_runs: [
      { status: 'queued', display_title: 'Factory worker #12', created_at: '2026-01-04' },
      { status: 'in_progress', display_title: 'Another title', created_at: '2026-01-03' },
      { status: 'completed', display_title: 'Factory worker #3', created_at: '2026-01-02' },
      { conclusion: 'failure', display_title: 'Factory worker #2', created_at: '2026-01-01' },
      { conclusion: 'startup_failure', display_title: 'Factory', created_at: '2026-01-01' },
    ].map((run, index) => ({
      status: 'completed',
      conclusion: run.status === 'completed' ? 'success' : null,
      ...run,
      id: 50 + index,
      html_url: `https://github.com/o/r/actions/runs/${50 + index}`,
    })),
  },
  'actions/runs/53/jobs?': { total_count: 2 },
  'actions/runs/54/jobs?': { total_count: 0 },
  'pulls?per_page=100': [
    {
      ...ISSUE,
      created_at: '2026-01-02T00:00:00Z',
      head: { ref: 'factory/issue-4-1-1', repo: { id: 1 } },
      base: { repo: { id: 1 } },
    },
    {
      ...ISSUE,
      number: 6,
      user: null,
      created_at: '2026-01-03T00:00:00Z',
      head: { ref: 'mine', repo: null },
      base: { repo: { id: 1 } },
    },
  ],
  'commits/main/check-runs?': {
    check_runs: [
      { id: 21, name: 'Test', conclusion: 'failure' },
      { id: 22, name: 'Slow', conclusion: 'timed_out' },
      { id: 23, name: 'Build', conclusion: 'success' },
      { id: 24, name: 'Lint', conclusion: null },
    ],
  },
  'commits/def/check-runs?filter=all&': {
    check_runs: [
      { id: 41, name: 'Test', check_suite: { id: 4 }, conclusion: null, app: { slug: 'other' } },
    ],
  },
  'commits/abc/check-runs?': {
    check_runs: [
      { id: 31, name: 'Test', conclusion: 'failure' },
      { id: 32, name: 'Build', conclusion: 'success' },
    ],
  },
  'actions/jobs/31 ': { run_id: 8, run_attempt: 2 },
  'actions/runs/8/attempts/2 ': { actor: { login: 'ann' }, triggering_actor: { login: 'ben' } },
  'actions/jobs/33 ': { run_id: 9, run_attempt: 1 },
  'actions/runs/9/attempts/1 ': { actor: null, triggering_actor: { login: 'ann' } },
};

/** Puts a stand-in for `gh` in front, which logs each call with its token. */
function withGh(
  personalToken: string | null = null,
  open = '',
  headRepo: { id: number } | null = { id: 1 },
  refused = 'none'
): {
  github: GateGitHub;
  notes: string[];
  calls: () => string[];
} {
  const folder = aFolder();
  const log = join(folder, 'log');
  writeFileSync(join(folder, 'issue'), JSON.stringify(ISSUE));
  writeFileSync(join(folder, 'comments'), JSON.stringify(COMMENTS));
  const head = { ref: 'factory/issue-5-1-1', sha: 'abc', repo: headRepo };
  const pull = { head, base: { repo: { id: 1 } } };
  writeFileSync(join(folder, 'pull'), JSON.stringify(pull));
  writeFileSync(join(folder, 'reviews'), JSON.stringify(REVIEWS));
  writeFileSync(join(folder, 'lines'), JSON.stringify(LINE_COMMENTS));
  for (const [index, answer] of Object.values(ANSWERS).entries()) {
    writeFileSync(join(folder, `answer-${index}`), JSON.stringify(answer));
  }
  const script = `#!/bin/bash
echo "$GH_TOKEN $*" >> '${log}'
case "$GH_TOKEN $*" in
  github_pat_old* |*DELETE*failed | *title=bad* | *jobs/40* | ${refused}) exit 1 ;;
  *--allow-escape-sequences*jobs/31/logs) echo 'It fails.' ;;
  *jobs/31/logs) exit 1 ;;
  *state=open*) echo ${open} ;;
  *pulls/7/reviews?per_page*) jq -r "\${@: -1}" '${folder}/reviews' ;;
  *pulls/7/comments?per_page*) jq -r "\${@: -1}" '${folder}/lines' ;;
  *pulls/7) cat '${folder}/pull' ;;
  *comments?per_page*) jq -r "\${@: -1}" '${folder}/comments' ;;
${Object.keys(ANSWERS)
  .map((path, index) => `  *'${path}'*) jq -r "\${@: -1}" '${folder}/answer-${index}' ;;`)
  .join('\n')}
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
  it('reads the branch, the reviews with a text, the comments on lines, and the failed checks', () => {
    const place = { path: 'a.ts', createdAt: '2026-01-02' };
    expect(withGh().github.readPull(7)).toEqual({
      branch: 'factory/issue-5-1-1',
      head: 'abc',
      isFork: false,
      reviews: [{ ...GOOD, author: 'ann', createdAt: '2026-01-02', commit: 'abc' }],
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
      failedChecks: [{ id: 31, name: 'Test' }],
    });
  });

  it.each([{ id: 2 }, null])('sees a fork when the branch is in the repository %j', (headRepo) => {
    expect(withGh(null, '', headRepo).github.readPull(7).isFork).toBe(true);
  });
});

describe('the log of a check', () => {
  it('comes with the people who started its run the first and the last time', () => {
    const { github } = withGh();
    expect(github.startersOf(31)).toEqual(['ann', 'ben']);
    expect(github.readLog(31)).toBe('It fails.\n');
  });

  it('keeps an empty name for a deleted account, which nobody trusts', () => {
    expect(withGh().github.startersOf(33)).toEqual(['', 'ann']);
  });

  it('is missing, with a note, when GitHub does not give it', () => {
    const { github, notes } = withGh();
    expect(github.startersOf(40)).toEqual([]);
    expect(github.readLog(40)).toBeNull();
    expect(notes).toEqual([
      'GitHub did not say who started the check 40.',
      'GitHub did not give the log of the check 40.',
    ]);
  });
});

describe('setOutcome', () => {
  it('adds the new label before it removes the old ones, and keeps the other labels', () => {
    const { github, calls } = withGh();
    const labels = ['bug', 'factory:failed', 'factory:blocked', 'factory:running'];
    github.setOutcome({ number: 5, labels }, 'factory:pr-open');
    expect(calls()).toEqual([
      'app api repos/o/r/issues/5/labels -f labels[]=factory:pr-open',
      'app api -X DELETE repos/o/r/issues/5/labels/factory%3Arunning',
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

const run = (id: number, day: number) => ({
  id,
  url: `https://github.com/o/r/actions/runs/${id}`,
  createdAt: Date.UTC(2026, 0, day),
});

describe('the requests of the queue and the gate', () => {
  it('read the issues with a label, without the words of their authors', () => {
    const state = { isOpen: true, labels: ['bug'], assignees: ['ben'] };
    expect(withGh().github.listIssues('factory:queued')).toEqual([
      { ...state, number: 5, author: 'ann', isPullRequest: false },
      { ...state, number: 6, author: '', isPullRequest: true },
    ]);
  });

  it('read when an issue got its label the last time', () => {
    const { github } = withGh();
    expect(github.labeledAt(5, 'factory:running')).toBe(Date.parse('2026-01-02'));
    expect(github.labeledAt(5, 'factory:queued')).toBe(Date.parse('2026-01-05'));
  });

  it('read the runs of the worker', () => {
    expect(withGh().github.workerRuns()).toEqual([
      { ...run(50, 4), issue: 12, isActive: true, isFailed: false },
      { ...run(51, 3), issue: null, isActive: true, isFailed: false },
      { ...run(52, 2), issue: 3, isActive: false, isFailed: false },
      { ...run(53, 1), issue: 2, isActive: false, isFailed: true },
      { ...run(54, 1), issue: null, isActive: false, isFailed: true },
    ]);
  });

  it('read if a run has a job', () => {
    const { github } = withGh();
    expect(github.hasJob(53)).toBe(true);
    expect(github.hasJob(54)).toBe(false);
  });

  it('read the open pull requests, without the words of their authors', () => {
    const state = { isOpen: true, isPullRequest: true, labels: ['bug'], assignees: ['ben'] };
    const [first, second] = withGh().github.openPulls();
    expect(first).toEqual({
      ...state,
      number: 5,
      author: 'ann',
      branch: 'factory/issue-4-1-1',
      isFork: false,
      openedAt: Date.parse('2026-01-02'),
    });
    expect(second).toMatchObject({ number: 6, author: '', isFork: true });
  });

  it('stop when GitHub does not give the pull requests of a public repo', () => {
    const { github } = withGh(null, '', { id: 1 }, '*pulls?per_page*');
    expect(() => github.openPulls()).toThrow('gh failed');
  });

  it('go on with a note when the token cannot read the pull requests of a private repo', () => {
    const refused = `*pulls?per_page*) exit 1 ;; *'repos/o/r --jq .private') echo true ;; none`;
    const { github, notes } = withGh(null, '', { id: 1 }, refused);
    expect(github.openPulls()).toEqual([]);
    expect(notes).toEqual([
      'GitHub did not give the open pull requests, so none of them stops new work.',
    ]);
  });

  it('read the checks that fail on a branch', () => {
    expect(withGh().github.failingChecks('main')).toEqual(['Test', 'Slow']);
  });

  it('start the worker on its own branch', () => {
    const { github, calls } = withGh();
    github.startWorker(5);
    expect(calls()).toEqual([
      'app api repos/o/r/actions/workflows/factory.yml/dispatches -f ref=factory/runner -f inputs[issue]=5',
    ]);
  });

  it('read all runs of the checks on a commit', () => {
    const check = { id: 41, name: 'Test', suite: 4, conclusion: null, isJob: false };
    expect(withGh().github.checkRuns('def')).toEqual([check]);
  });

  it('start workflows with their own token, and run the failed jobs again one time', () => {
    const { calls } = withGh();
    const tokens = { personalToken: null, actionsToken: 'own' };
    const github = openGitHub({ ...tokens, repo: 'o/r', note: () => {} });
    github.rerun([31, 31]);
    github.startWorker(7);
    expect(calls().filter((call) => call.startsWith('own'))).toEqual([
      'own api -X POST repos/o/r/actions/runs/8/rerun-failed-jobs',
      expect.stringContaining('own api repos/o/r/actions/workflows/factory.yml/dispatches'),
    ]);
  });
});

describe('editPull', () => {
  it('sends only the parts that change', () => {
    const { github, calls } = withGh('github_pat_new');
    github.editPull(7, { title: 'fix: b' });
    expect(calls()).toEqual(['app api -X PATCH repos/o/r/pulls/7 -f title=fix: b']);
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
    expect(github.openPull(PULL, false)).toBe(9);
    const requests = calls().filter((call) => !call.includes('state=open'));
    expect(requests).toEqual(used.map((name) => `${name} ${REQUEST}`));
    expect(notes).toHaveLength(token === null || token === 'github_pat_new' ? 0 : 1);
  });

  it.each([
    ['', false],
    [' of a person', true],
  ])(
    'finds the pull request%s that GitHub opened when the answer got lost',
    (_name, personAsAuthor) => {
      const { github, calls } = withGh('github_pat_old', '7');
      expect(github.openPull(PULL, personAsAuthor)).toBe(7);
      expect(calls().at(-1)).toContain('repos/o/r/pulls?state=open&head=o:factory/issue-5-1');
    }
  );

  it('stops when GitHub opens no pull request', () => {
    const { github } = withGh();
    expect(() => github.openPull({ ...PULL, title: 'bad' }, false)).toThrow('did not open');
  });

  it.each([
    ['is missing', null, 0, 'is missing'],
    ['is not fine-grained', 'ghp_wide', 0, 'is not a fine-grained token'],
    ['is refused by GitHub', 'github_pat_old', 1, 'could not open the pull request'],
  ])(
    'never lets the App replace a person when the token %s',
    (_name, token, requests, tokenFault) => {
      const { github, calls, notes } = withGh(token);
      const opened = github.openPull(PULL, true);
      expect(opened).toEqual({ tokenFault: expect.stringContaining(tokenFault) });
      const creates = calls().filter((call) => !call.includes('state=open'));
      expect(creates).toEqual(Array.from({ length: requests }, () => `${token} ${REQUEST}`));
      expect(JSON.stringify([opened, notes])).not.toMatch(/ghp_|github_pat_|wide|old/);
    }
  );

  it('makes the owner of a token that works the author', () => {
    const { github, calls } = withGh('github_pat_new');
    expect(github.openPull(PULL, true)).toBe(9);
    expect(calls()).toEqual([`github_pat_new ${REQUEST}`]);
  });

  it.each([
    [null, 'is missing'],
    ['github_pat_old', 'could not open the pull request'],
  ])('gives the reason for the token %j when GitHub does not answer', (token, tokenFault) => {
    const { github } = withGh(token, '; exit 1');
    expect(github.openPull(PULL, true)).toEqual({
      tokenFault: expect.stringContaining(tokenFault),
    });
  });

  it.each([null, 'ghp_wide'])('finds an open pull request with the token %j', (token) => {
    expect(withGh(token, '7').github.openPull(PULL, true)).toBe(7);
  });
});
