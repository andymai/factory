import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { aFolder, aRepo, commitFiles, git } from '../test/repo.ts';
import { openGit, type Git } from './git.ts';
import type { NewPull } from './github.ts';
import type { Issue } from './issue.ts';
import { publish } from './publish.ts';

const BRANCH = 'factory/issue-5-1';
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
  readonly failedPushes?: number;
  /** Why the token of the person does not work, in a project that needs a person as the author. */
  readonly tokenFault?: string;
  /** How many times the token does not work. */
  readonly faults?: number;
}

const TOO_LARGE: Scene = { work: (cwd) => commitFiles(cwd, { 'src/a.ts': 400 }) };

/** Runs the publish step with real git between three repos, and a stand-in for GitHub. */
async function run({
  issue = {},
  later = {},
  files = READY,
  work = (cwd) => commitFiles(cwd, { 'src/a.ts': 3 }),
  failedPushes = 0,
  tokenFault,
  faults = Infinity,
}: Scene) {
  const origin = aRepo(['readme.md', '.github/ci.yml']);
  const [agent, clean, folder] = ['agent', 'clean', 'files'].map((name) =>
    mkdtempSync(join(aFolder(), name))
  ) as [string, string, string];
  for (const clone of [agent, clean]) git(origin, 'clone', '--quiet', origin, clone);
  const start = git(agent, 'rev-parse', 'HEAD').trim();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  if (work !== null) {
    git(agent, 'switch', '--quiet', '--create', BRANCH);
    work(agent);
    git(agent, 'bundle', 'create', '--quiet', join(folder, 'work.bundle'), `${start}..HEAD`);
  }

  const real = openGit(clean);
  let pushes = 0;
  const flaky: Git = {
    ...real,
    push: (commit, branch) => {
      pushes += 1;
      if (pushes <= failedPushes) throw new Error('git failed with status 1.');
      real.push(commit, branch);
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
  await publish(
    {
      issue: 5,
      folder,
      branch: BRANCH,
      start,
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
      },
      git: flaky,
      note: (line) => void notes.push(line),
      wait: (ms) => Promise.resolve(void waits.push(ms)),
    }
  );
  const isPushed = git(origin, 'branch', '--list', BRANCH) !== '';
  return { pulls, labels, comment: comments.join('\n'), isPushed, pushes, notes, opens, waits };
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
    ['is for a pull request', 'is a pull request', { issue: { isPullRequest: true } }],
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
