import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { aFolder, aRepo, commitFiles, git } from '../test/repo.ts';
import { openGit, type Git } from './git.ts';
import type { PullDetails } from './fix.ts';
import type { NewPull, PullEdit } from './github.ts';
import type { Issue } from './issue.ts';
import { publish } from './publish.ts';

const BRANCH = 'factory/issue-5-1';
const PULL_BRANCH = 'factory/issue-5-77-1';
const WORKFLOW = '.github/workflows/factory.yml';
const READY = { 'result.json': '{"status":"ready"}', 'pr-body.md': 'Part 1 is the store.\n' };
const config = aConfig({ refusedText: ['[deploy]'], holdLabels: ['needs-design'] });

interface Scene {
  readonly issue?: Partial<Issue>;
  /** What is different when the factory reads the issue again. */
  readonly later?: Partial<Issue>;
  /** The text files that the agent left. */
  readonly files?: Readonly<Record<string, string>>;
  /** What the agent does in its clone of the project, on its branch. */
  readonly work?: ((cwd: string) => void) | null;
  /** Files with a number of lines each, which `main` gets while the agent works. */
  readonly onMain?: Readonly<Record<string, number>>;
  /** Runs the job two times. `main` gets one more commit between them. */
  readonly again?: boolean;
  readonly failedPushes?: number;
  /** Why the token of the person does not work, in a project that needs a person as the author. */
  readonly tokenFault?: string;
  /** How many times the token does not work. */
  readonly faults?: number;
  readonly fix?: FixScene | undefined;
}

/** What is different in a fix round. Its pull request adds 300 lines. */
interface FixScene {
  readonly details?: Partial<PullDetails>;
  readonly editFails?: boolean;
  /** What happens to the branch in the origin while the agent works. */
  readonly meanwhile?: (origin: string, agent: string, clean: string) => void;
}

function addCommit(origin: string, lines: number): void {
  git(origin, 'switch', '--quiet', PULL_BRANCH);
  commitFiles(origin, { 'src/old.ts': lines });
  git(origin, 'switch', '--quiet', 'main');
}

const dropCommit = (origin: string) =>
  void git(origin, 'branch', '--force', PULL_BRANCH, `${PULL_BRANCH}~1`);
const pushOfAgent = (origin: string, agent: string) =>
  void git(origin, 'fetch', '--quiet', agent, `HEAD:${PULL_BRANCH}`);

const rewriteMain = (_origin: string, _agent: string, clean: string) =>
  void git(clean, 'commit', '--quiet', '--amend', '--message', 'test: other');

const TOO_LARGE: Scene = { work: (cwd) => commitFiles(cwd, { 'src/a.ts': 400 }) };

/** Runs the publish step with real git between three repos, and a stand-in for GitHub. */
async function run({
  issue = {},
  later = {},
  files = READY,
  work = (cwd) => commitFiles(cwd, { 'src/a.ts': 3 }),
  onMain,
  again = false,
  failedPushes = 0,
  tokenFault,
  faults = Infinity,
  fix,
}: Scene) {
  const origin = aRepo(['readme.md', '.github/ci.yml']);
  if (fix) {
    git(origin, 'branch', PULL_BRANCH);
    addCommit(origin, 300);
    commitFiles(origin, { '.github/ci.yml': 2, 'src/new.ts': 200 });
  }
  const tip = () => git(origin, 'rev-parse', fix ? PULL_BRANCH : 'main').trim();
  const head = tip();
  const [agent, clean, folder] = ['agent', 'clean', 'files'].map((name) =>
    mkdtempSync(join(aFolder(), name))
  ) as [string, string, string];
  for (const clone of [agent, clean]) git(origin, 'clone', '--quiet', origin, clone);
  const start = git(agent, 'rev-parse', 'HEAD').trim();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  if (work !== null) {
    git(agent, 'switch', '--quiet', '--create', BRANCH, head);
    work(agent);
    git(agent, 'bundle', 'create', '--quiet', join(folder, 'work.bundle'), `${start}..HEAD`);
  }
  const commit = git(agent, 'rev-parse', 'HEAD').trim();
  fix?.meanwhile?.(origin, agent, clean);
  if (onMain) {
    commitFiles(origin, onMain);
    git(clean, 'pull', '--quiet');
  }

  const real = openGit(clean);
  let pushes = 0;
  const flaky: Git = {
    ...real,
    push: (...args) => {
      pushes += 1;
      if (pushes <= failedPushes) throw new Error('git failed with status 1.');
      real.push(...args);
    },
  };
  const versions = [anIssue(issue), anIssue({ ...issue, ...later })] as const;
  let reads = 0;
  let opens = 0;
  const waits: number[] = [];
  const pulls: NewPull[] = [];
  const labels: string[] = [];
  const comments: string[] = [];
  const notes: string[] = [];
  const edits: PullEdit[] = [];
  const job: Parameters<typeof publish> = [
    {
      issue: 5,
      folder,
      branch: BRANCH,
      start,
      pullHead: fix ? head : null,
      base: 'main',
      workResult: 'failure',
      url: 'https://run',
      repoUrl: 'https://github.com/o/r',
    },
    { ...config, personAsAuthor: tokenFault !== undefined },
    {
      github: {
        readIssue: () => versions[reads++ === 0 ? 0 : 1],
        setOutcome: (_issue, label) => void labels.push(label),
        comment: (_issue, body) => void comments.push(body),
        openPull: (pull, personAsAuthor) =>
          personAsAuthor && tokenFault !== undefined && opens++ < faults
            ? { tokenFault }
            : pulls.push(pull),
        readPull: () => ({
          branch: PULL_BRANCH,
          head: tip(),
          isFork: false,
          reviews: [],
          reviewComments: [],
          failedChecks: [],
          ...fix?.details,
        }),
        editPull: (_pull, edit) => {
          if (fix?.editFails) throw new Error('gh failed with status 1.');
          edits.push(edit);
        },
      },
      git: flaky,
      note: (line) => void notes.push(line),
      wait: (ms) => Promise.resolve(void waits.push(ms)),
    },
  ];
  await publish(...job);
  if (again) {
    commitFiles(origin, { [WORKFLOW]: 9 });
    git(clean, 'pull', '--quiet');
    await publish(...job);
  }
  const isPushed = git(origin, 'branch', '--list', BRANCH) !== '';
  const comment = comments.join('\n');
  const seen = { pulls, labels, comment, notes, waits, edits };
  const pushed = isPushed ? git(origin, 'rev-parse', BRANCH).trim() : null;
  const linesOf = (path: string) => git(origin, 'show', `${BRANCH}:${path}`).split('\n').length - 1;
  return { ...seen, isPushed, pushed, linesOf, pushes, opens, commit, tip: tip() };
}

describe('publish', () => {
  it('pushes the commits and opens the pull request', async () => {
    const { pulls, labels, comment, isPushed } = await run({});
    expect(isPushed).toBe(true);
    expect(pulls).toEqual([
      {
        title: 'fix: a thing',
        body: expect.stringMatching(
          /^Closes #5\. .*\(https:\/\/run\)\.\n\nPart 1 is the store\.\n$/
        ),
        head: BRANCH,
        base: 'main',
      },
    ]);
    expect(labels).toEqual(['factory:pr-open']);
    expect(comment).toBe('');
  });

  it.each<[string, string, Scene]>([
    [
      'edits a refused file',
      'The change edits `.github/ci.yml`',
      { work: (cwd) => commitFiles(cwd, { '.github/ci.yml': 2 }) },
    ],
    [
      'moves a refused file',
      'The change edits `.github/ci.yml`',
      {
        work: (cwd) => {
          git(cwd, 'mv', '.github/ci.yml', 'ci.yml');
          commitFiles(cwd, {});
        },
      },
    ],
    [
      'edits a refused file and changes it back',
      'The change edits `.github/ci.yml`',
      {
        work: (cwd) => {
          commitFiles(cwd, { '.github/ci.yml': 2 });
          commitFiles(cwd, { '.github/ci.yml': 1, 'src/a.ts': 1 });
        },
      },
    ],
    [
      'has a forbidden text in its pull request',
      'contain `[deploy]`',
      { files: { ...READY, 'pr-body.md': 'Now [Deploy] it.' } },
    ],
    [
      'does not start at the commit of the run',
      'do not start at the commit of `main`',
      {
        work: (cwd) => {
          git(cwd, 'switch', '--quiet', '--orphan', 'other');
          commitFiles(cwd, { 'src/a.ts': 1 });
          git(cwd, 'branch', '--force', BRANCH);
        },
      },
    ],
    ['has no commits', 'has no commits of it', { work: null }],
  ])('pushes nothing when the change %s', async (_name, reason, scene) => {
    const { pulls, labels, comment, isPushed } = await run(scene);
    expect({ pulls, isPushed }).toEqual({ pulls: [], isPushed: false });
    expect(labels).toEqual(['factory:failed']);
    expect(comment).toContain(reason);
  });

  it.each<[string, string, Scene]>([
    ['is too large', 'The change adds 400 lines', TOO_LARGE],
    [
      'has an issue with a hold label',
      'has the needs-design label',
      { issue: { labels: ['needs-design'] } },
    ],
    ['has an issue that a person took', 'is assigned to ann', { issue: { assignees: ['ann'] } }],
    ['has an issue that is closed', 'is closed', { issue: { isOpen: false } }],
    [
      'has an issue that gets a hold label at the last moment',
      'has the needs-design label',
      { later: { labels: ['needs-design'] } },
    ],
  ])(
    'keeps the branch and opens no pull request when the change %s',
    async (_name, reason, scene) => {
      const { pulls, labels, comment, isPushed } = await run(scene);
      expect({ pulls, isPushed }).toEqual({ pulls: [], isPushed: true });
      expect(labels).toEqual(['factory:failed']);
      expect(comment).toContain(reason);
      expect(comment).toContain(`https://github.com/o/r/tree/${BRANCH}`);
    }
  );

  it('says how to open the pull request by hand when the token of the person fails', async () => {
    const tokenFault = '`FACTORY_PR_TOKEN` is missing';
    const issue = { title: 'fix(api): a "thing"' };
    const { pulls, labels, comment, isPushed, notes } = await run({ tokenFault, issue });
    expect({ pulls, isPushed }).toEqual({ pulls: [], isPushed: true });
    expect(labels).toEqual(['factory:failed']);
    expect(comment).toContain(tokenFault);
    expect(comment).toContain(`(https://github.com/o/r/tree/${BRANCH})`);
    expect(comment).toContain(
      `(https://github.com/o/r/compare/main...${BRANCH}?expand=1&title=fix%28api%29%3A+a+%22thing%22&body=Closes+%235)`
    );
    expect(comment).toContain('If the token is missing, expired or wrong, set the secret');
    expect(comment).toContain('\n> Part 1 is the store.');
    expect(notes).toContain(`The factory opened no pull request, because ${tokenFault}.`);
  });

  it('waits before it looks again for a pull request that GitHub shows late', async () => {
    const late = await run({ tokenFault: 'GitHub is late', faults: 2 });
    expect(late).toMatchObject({ opens: 3, waits: [10_000, 20_000], labels: ['factory:pr-open'] });
    expect(late.pulls).toHaveLength(1);
    const never = await run({ tokenFault: 'GitHub is late' });
    expect(never).toMatchObject({ opens: 3, waits: [10_000, 20_000], labels: ['factory:failed'] });
  });

  it('gives the text of the agent with a change that is too large', async () => {
    const { comment } = await run(TOO_LARGE);
    expect(comment).toContain('\n> Part 1 is the store.');
  });

  it('cuts a text that is too long for GitHub, and says so', async () => {
    const long = '\n-'.repeat(40_000);
    const question = JSON.stringify({ status: 'blocked', question: long });
    const large = await run({ ...TOO_LARGE, files: { ...READY, 'pr-body.md': long } });
    const blocked = await run({ files: { 'result.json': question } });
    const opened = await run({ files: { ...READY, 'pr-body.md': long } });
    expect(blocked.labels).toEqual(['factory:blocked']);
    for (const text of [large.comment, blocked.comment, opened.pulls[0]?.body ?? '']) {
      expect(text).toContain('The factory cut this text.');
      expect(text.length).toBeLessThan(65_536);
    }
  });

  it('merges the default branch when a workflow file changed on it during the run', async () => {
    const onMain = { [WORKFLOW]: 2, 'src/new.ts': 500 };
    const { pulls, labels, linesOf } = await run({ onMain });
    expect({ pulls: pulls.length, labels }).toEqual({ pulls: 1, labels: ['factory:pr-open'] });
    expect([WORKFLOW, 'src/new.ts', 'src/a.ts'].map(linesOf)).toEqual([2, 500, 3]);
  });

  it('pushes the commits as they are when only other files changed on it', async () => {
    const { pushed, commit } = await run({ onMain: { 'src/new.ts': 5 } });
    expect(pushed).toBe(commit);
  });

  it('uses the merge that is on the branch when a person runs the job again', async () => {
    const { pushes, labels, linesOf } = await run({ onMain: { [WORKFLOW]: 2 }, again: true });
    expect({ pushes, labels }).toEqual({
      pushes: 2,
      labels: ['factory:pr-open', 'factory:pr-open'],
    });
    expect(linesOf(WORKFLOW)).toBe(2);
  });

  it('gives the reason when the work does not merge with the new workflow files', async () => {
    const onMain = { [WORKFLOW]: 2, 'src/a.ts': 9 };
    const { isPushed, labels, comment } = await run({ onMain });
    expect({ isPushed, labels }).toEqual({ isPushed: false, labels: ['factory:failed'] });
    expect(comment).toContain('A workflow file changed on `main` during the run');
    expect(comment).toContain('`factory-work` artifact');
  });

  it('pushes again when a push fails', async () => {
    const { pulls, pushes } = await run({ failedPushes: 2 });
    expect({ pushes, pulls: pulls.length }).toEqual({ pushes: 3, pulls: 1 });
  });

  it('stops after three pushes, and says where the work is', async () => {
    const { pulls, pushes, comment, notes } = await run({ failedPushes: 9 });
    expect({ pushes, pulls }).toEqual({ pushes: 3, pulls: [] });
    expect(comment).toContain('`factory-work` artifact');
    expect(notes).toContain('The publish step stopped: git failed with status 1.');
  });

  it('asks the question of an agent that is blocked', async () => {
    const files = { 'result.json': '{"status":"blocked","question":"Which one?"}' };
    const { labels, comment, isPushed } = await run({ files });
    expect({ labels, isPushed }).toEqual({ labels: ['factory:blocked'], isPushed: false });
    expect(comment).toContain('Which one?');
  });

  it('reports a worker that ended with no result', async () => {
    const { labels, comment, isPushed } = await run({ files: {} });
    expect({ labels, isPushed }).toEqual({ labels: ['factory:failed'], isPushed: false });
    expect(comment).toContain('ended with status `failure` and wrote no valid result');
  });

  it('writes nothing on the issue of a stranger', async () => {
    const { pulls, labels, comment } = await run({ issue: { author: 'stranger' } });
    expect({ pulls, labels, comment }).toEqual({ pulls: [], labels: [], comment: '' });
  });
});

describe('publish for a fix round', () => {
  const PULL = { number: 7, title: 'fix(api): a and b', isPullRequest: true };
  const answers = '**src/a.ts**\nIt ends now.\n\n**Test**\nIt is wrong.';
  const result = (fields: object = {}) => ({
    'result.json': JSON.stringify({ status: 'ready', answers, ...fields }),
  });
  const runFix = ({ issue, later, ...scene }: Scene) =>
    run({
      fix: {},
      files: result(),
      issue: { ...PULL, ...issue },
      later: { number: 5, isPullRequest: false, ...later },
      ...scene,
    });

  it('pushes to the branch of the pull request, and names the commit and each answer', async () => {
    const { commit, tip, isPushed, pulls, edits, labels, comment } = await runFix({});
    expect(tip).toBe(commit);
    expect(isPushed).toBe(false);
    expect([...pulls, ...edits, ...labels]).toEqual([]);
    expect(comment).toBe(
      `I pushed [\`${commit.slice(0, 7)}\`](https://github.com/o/r/commit/${commit}) to this pull request. The agent gives these answers:\n\n> **src/a.ts**\n> It ends now.\n> \n> **Test**\n> It is wrong.\n\nRun log: https://run`
    );
  });

  it('gives the same comment when the first attempt of the job pushed the commit', async () => {
    const { commit, tip, comment } = await runFix({ fix: { meanwhile: pushOfAgent } });
    expect(tip).toBe(commit);
    expect(comment).toContain('I pushed [');
  });

  it.each<[string, string, Scene]>([
    ['got a commit', 'the branch moved', { fix: { meanwhile: (origin) => addCommit(origin, 1) } }],
    ['lost a commit', 'the branch moved', { fix: { meanwhile: dropCommit } }],
    ['has a new `main`', 'The history of `main` changed', { fix: { meanwhile: rewriteMain } }],
    ['is in a fork', 'not from a branch of the', { fix: { details: { isFork: true } } }],
    ['is of a person', 'not from a branch of the', { fix: { details: { branch: 'mine' } } }],
    ['has no known start', 'did not say at which commit', { fix: undefined }],
    ['has a pull request on hold', 'needs-design', { issue: { labels: ['needs-design'] } }],
    ['has an issue on hold', 'needs-design', { later: { labels: ['needs-design'] } }],
    [
      'gets a refused file',
      'The change edits `.github/ci.yml`',
      { work: (cwd) => commitFiles(cwd, { '.github/ci.yml': 3 }) },
    ],
    ['gets a refused text', '`[deploy]`', { files: { ...result(), 'pr-body.md': '[Deploy]' } }],
    [
      'gets too large with the first commits',
      'The change adds 400 lines',
      { work: (cwd) => commitFiles(cwd, { 'src/a.ts': 100 }) },
    ],
    [
      'loses a commit of the pull request',
      `do not start at the commit of \`${PULL_BRANCH}\``,
      { work: (cwd) => void git(cwd, 'commit', '--quiet', '--amend', '--message', 'test: b') },
    ],
  ])('does not push the work when the branch %s', async (_name, reason, scene) => {
    const { commit, tip, edits, labels, comment } = await runFix(scene);
    expect(tip).not.toBe(commit);
    expect({ edits, labels }).toEqual({ edits: [], labels: [] });
    expect(comment).toContain('@ann I stopped this fix round.');
    expect(comment).toContain(reason);
    expect(comment).toContain('`factory-work` artifact');
    expect(comment).toContain('> It ends now.');
  });

  it('pushes nothing and gives the answers when the agent makes no commit', async () => {
    const { pushes, comment } = await runFix({ work: () => {} });
    expect(pushes).toBe(0);
    expect(comment).toContain('I pushed nothing, because the agent made no commit. The agent');
    expect(comment).toContain('> It ends now.');
    const silent = await runFix({ files: { 'result.json': '{"status":"ready"}' } });
    expect(silent.comment).toContain('The agent gave no answer to the findings.');
  });

  it('does not say that the agent made no commit when the run lost its commits', async () => {
    const { pushes, comment } = await runFix({ work: null });
    expect(pushes).toBe(0);
    expect(comment).toContain('@ann I stopped this fix round. The run did not save the commits');
    expect(comment).toContain('> It ends now.');
  });

  it.each([
    [{ status: 'failed', reason: 'It needs a key.' }, '> It needs a key.'],
    [{ status: 'blocked', question: 'Which one?' }, '> Which one?'],
  ])('pushes nothing and gives the reason for the result %j', async (fields, reason) => {
    const { pushes, comment } = await runFix({ files: result(fields) });
    expect(pushes).toBe(0);
    expect(comment).toContain(reason);
    expect(comment).toContain('start the worker on this pull request again');
  });

  it('corrects the title and the text of the pull request, also without a commit', async () => {
    const files = { ...result({ title: 'fix(api): a' }), 'pr-body.md': 'Only a.\n' };
    const { edits, comment } = await runFix({ files, work: () => {} });
    const line = 'Closes #5. The factory worker wrote this text in [this run](https://run).';
    expect(edits).toEqual([{ title: 'fix(api): a', body: `${line}\n\nOnly a.\n` }]);
    expect(comment).toContain('I corrected its title or its text.');
  });

  it('names the commit and the answers when GitHub does not take the new title', async () => {
    const files = result({ title: 'fix(api): a' });
    const { commit, comment } = await runFix({ files, fix: { editFails: true } });
    expect(comment).toContain(`/commit/${commit}) to this pull request. GitHub did not take`);
    expect(comment).toContain('> It ends now.');
  });
});
