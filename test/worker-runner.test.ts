import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { aFolder, aRepo, commitFiles, git } from './repo.ts';
import { programs, runScript, scriptOf, stepsOf, workerJob } from './steps.ts';
import { readWorkflow, ROOT } from './workflows.ts';

const work = workerJob('work');

describe('the worker', () => {
  it('takes the number of the issue as text', () => {
    const call = readWorkflow('.github/workflows/worker.yml').on?.workflow_call;
    expect(call?.inputs.issue).toMatchObject({ required: true, type: 'string' });
  });
});

describe('the work job', () => {
  it('runs only on the branch whose cache main never restores, and only reads caches', () => {
    expect(work.if).toBe("github.ref == 'refs/heads/factory/runner'");
    expect(work['cache-mode']).toBe('read');
  });
});

function installFactory(owner: string, mode: number) {
  const cwd = aFolder();
  const lib = join(aFolder(), 'lib');
  mkdirSync(lib);
  onTestFinished(() => void spawnSync('/bin/chmod', ['-R', 'u+w', lib]));
  mkdirSync(join(cwd, 'factory'));
  const parts = ['src', 'prompts', 'agents', 'package.json'].map((name) => join(ROOT, name));
  spawnSync('cp', ['-r', ...parts, join(cwd, 'factory')]);
  const script = scriptOf(work, 'Install the factory for root only')
    .replaceAll('/usr/lib/factory', `${lib}/factory`)
    .replace(
      'for folder in / /usr /usr/lib ',
      `chmod ${mode.toString(8)} ${lib}/factory/src ${lib}/factory\nfor folder in `
    );
  const standIns = programs({
    sudo: 'exec "$@"',
    stat: `echo ${owner}`,
    // The step copies this file. The real one has more than 100 MB, and a slow disk needs seconds for it.
    node: `exec '${process.execPath.replaceAll("'", String.raw`'\''`)}' "$@"`,
  });
  const PATH = `${standIns}:${process.env.PATH}`;
  const { status, stdout } = runScript(script, cwd, { PATH });
  const session = spawnSync(`${lib}/factory/node`, [`${lib}/factory/src/main.ts`, 'session'], {
    env: { EXECUTION_FILE: 'none' },
    encoding: 'utf8',
  });
  return { status, stdout, session: session.stdout };
}

describe('the copy of the factory for root only', () => {
  // Root can write to each folder, so the step stops for root.
  it.skipIf(process.getuid?.() === 0)('runs without the checkout that it came from', () => {
    expect(installFactory('root', 0o555)).toMatchObject({
      status: 0,
      session: 'The agent left no execution file.\n',
    });
  });

  it.each([
    ['belongs to another user', 'runner', 0o555],
    ['is open for writing', 'root', 0o755],
  ])('stops the run when a folder %s', (_name, owner, mode) => {
    const { status, stdout } = installFactory(owner, mode);
    expect(status).toBe(1);
    expect(stdout).toContain('::error::Only root may own and write');
  });
});

describe('the comparison of the runner branch', () => {
  const FILE = '.github/workflows/factory[1].yml';

  function compare(changedOnMain: string) {
    const cwd = aRepo([FILE, 'a.ts']);
    const runner = git(cwd, 'rev-parse', 'HEAD').trim();
    commitFiles(cwd, { [changedOnMain]: 2 });
    const output = join(aFolder(), 'output');
    const { status, stdout } = runScript(
      scriptOf(work, 'Compare the runner branch with the default branch'),
      cwd,
      {
        PATH: process.env.PATH ?? '',
        BASE: 'main',
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SHA: runner,
        GITHUB_WORKFLOW_REF: `o/r/${FILE}@refs/heads/factory/runner`,
      }
    );
    const outputs = existsSync(output) ? readFileSync(output, 'utf8') : '';
    return { status, stdout, outputs, main: git(cwd, 'rev-parse', 'HEAD').trim() };
  }

  it.each([
    ['another file', 'a.ts'],
    ['a file that the name finds as a pattern', '.github/workflows/factory1.yml'],
  ])('gives the commit of main when only %s is different', (_name, changed) => {
    const { status, outputs, main } = compare(changed);
    expect({ status, outputs }).toEqual({ status: 0, outputs: `sha=${main}\n` });
  });

  it('stops the run when main has a newer workflow file', () => {
    const { status, stdout } = compare(FILE);
    expect(status).toBe(1);
    expect(stdout).toContain('git push origin origin/main:refs/heads/factory/runner');
  });
});

describe('the work branch', () => {
  it('starts no git hook, also when the setup of the project installed one', () => {
    const cwd = aRepo(['a.ts']);
    const hooks = join(cwd, '.git/hooks');
    mkdirSync(hooks, { recursive: true });
    for (const hook of ['post-checkout', 'pre-commit']) {
      writeFileSync(join(hooks, hook), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    const PATH = `${programs({ install: ':' })}:${process.env.PATH}`;
    const env = { PATH, HOME: aFolder(), BRANCH: 'factory/issue-5-1-1' };
    expect(runScript(scriptOf(work, 'Start the work branch'), cwd, env).status).toBe(0);
    commitFiles(cwd, { 'b.ts': 1 });
    expect(git(cwd, 'log', '--oneline', 'main..factory/issue-5-1-1')).toContain('a commit');
  });

  it.each([
    ['at the last commit of the pull request in a fix round', 'pull'],
    ['at the default branch for an issue', 'main'],
  ])('starts %s', (_name, from) => {
    const cwd = aRepo(['a.ts']);
    git(cwd, 'switch', '--quiet', '--create', 'pull');
    commitFiles(cwd, { 'b.ts': 1 });
    git(cwd, 'switch', '--quiet', 'main');
    const start = git(cwd, 'rev-parse', from).trim();
    const PATH = `${programs({ install: ':' })}:${process.env.PATH}`;
    const env = {
      PATH,
      HOME: aFolder(),
      BRANCH: 'factory/issue-5-1-1',
      PULL_HEAD: from === 'main' ? '' : start,
    };
    expect(runScript(scriptOf(work, 'Start the work branch'), cwd, env).status).toBe(0);
    expect(git(cwd, 'rev-parse', 'factory/issue-5-1-1').trim()).toBe(start);
  });

  it('gives the files of the pull request when the setup changed the same files', () => {
    const cwd = aRepo(['a.ts']);
    git(cwd, 'switch', '--quiet', '--create', 'pull');
    commitFiles(cwd, { 'a.ts': 2, 'b.ts': 2 });
    git(cwd, 'switch', '--quiet', 'main');
    for (const file of ['a.ts', 'b.ts']) writeFileSync(join(cwd, file), 'setup\n');
    const PATH = `${programs({ install: ':' })}:${process.env.PATH}`;
    const PULL_HEAD = git(cwd, 'rev-parse', 'pull').trim();
    const env = { PATH, HOME: aFolder(), BRANCH: 'factory/issue-5-1-1', PULL_HEAD };
    expect(runScript(scriptOf(work, 'Start the work branch'), cwd, env).status).toBe(0);
    expect(git(cwd, 'status', '--short')).toBe('');
    expect(readFileSync(join(cwd, 'b.ts'), 'utf8')).toBe('b.ts\nb.ts\n');
  });

  it('starts after the setup, so the setup runs only code of the default branch', () => {
    const names = stepsOf(work).map((step) => step.name);
    expect(names.indexOf('Set up the project')).toBeGreaterThan(-1);
    expect(names.indexOf('Start the work branch')).toBeGreaterThan(
      names.indexOf('Set up the project')
    );
    expect(
      stepsOf(work).find((step) => step.name === 'Start the work branch')?.env?.PULL_HEAD
    ).toBe('${{ steps.prepare.outputs.pull_head }}');
  });
});

function installIsolation(update: number, add: number, tools: readonly string[]) {
  const log = join(aFolder(), 'log');
  const PATH = `${programs({
    sudo: 'exec "$@"',
    sleep: ':',
    sysctl: ':',
    'apt-get': `echo $1 >> '${log}'; [ $1 = update ] && exit ${update}; exit ${add}`,
  })}:${programs(Object.fromEntries(tools.map((tool) => [tool, ':'])))}`;
  const { status, stdout } = runScript(scriptOf(work, 'Install the isolation of the agent'), '/', {
    PATH,
  });
  return { status, stdout, calls: readFileSync(log, 'utf8').trim().split('\n') };
}

describe('the isolation of the agent', () => {
  it.each([
    ['works', 0, ['update', 'install']],
    ['fails three times', 100, ['update', 'update', 'update', 'install']],
  ])('is there when the update %s and the install works', (_name, update, calls) => {
    expect(installIsolation(update, 0, ['bwrap', 'socat'])).toMatchObject({ status: 0, calls });
  });

  it.each([['bwrap'], ['socat']])('stops the run when only %s is there', (tool) => {
    const { status, stdout, calls } = installIsolation(0, 100, [tool]);
    expect(status).toBe(1);
    expect(calls).toEqual(['update', 'install', 'install', 'install']);
    expect(stdout).toContain('the agent cannot run isolated');
  });
});

interface Ways {
  /** The start of the only command that still works. */
  readonly open?: string;
  /** The unit that gives `status` when a command stops it, also together with others. */
  readonly unit?: string;
  readonly status?: number;
}

function closeWays({ open = 'nothing', unit = 'none', status = 0 }: Ways) {
  const answer = `case "$*" in '${open}'*) exit 0 ;; esac; exit 1`;
  const PATH = `${programs({
    sudo: `case "$*" in 'systemctl stop '*'${unit}'*) exit ${status} ;; -n*) ${answer} ;; tee*) cat >/dev/null ;; esac`,
    docker: answer,
    systemctl: answer,
    bash: answer,
  })}:${process.env.PATH}`;
  return runScript(scriptOf(work, 'Close the ways out of the isolation'), '/', { PATH });
}

describe('the ways out of the isolation', () => {
  it('lets the run go on when each way is closed', () => {
    expect(closeWays({}).status).toBe(0);
  });

  it.each(['docker.socket', 'sshd-unix-local.socket'])(
    'lets the run go on when the image does not have %s',
    (unit) => {
      expect(closeWays({ unit, status: 5 }).status).toBe(0);
    }
  );

  it.each(['docker.socket', 'sshd-vsock.socket'])('stops the run when %s does not stop', (unit) => {
    expect(closeWays({ unit, status: 1 }).status).toBe(1);
  });

  it.each(['-n true', 'info', '--user', 'is-active --quiet docker', '-c : </dev/tcp/127.0.0.1/22'])(
    'stops the run when a program still answers "%s"',
    (open) => {
      const { status, stdout } = closeWays({ open });
      expect(status).toBe(1);
      expect(stdout).toContain('this command works: ');
      expect(stdout).toContain(open);
    }
  );
});
