import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';

/** A folder that goes away at the end of the test. */
export function aFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'factory-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Runs git without the settings of the computer, and fails the test when git fails. */
export function git(cwd: string, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync(
    'git',
    ['-c', 'user.name=a', '-c', 'user.email=a', ...args],
    {
      cwd,
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    }
  );
  if (status !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  return stdout;
}

/** Writes files with a number of lines each, and commits them. */
export function commitFiles(cwd: string, files: Readonly<Record<string, number>>): void {
  for (const [name, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), `${name}\n`.repeat(lines));
  }
  git(cwd, 'add', '--all');
  git(cwd, 'commit', '--quiet', '--message', 'test: a commit');
}

/** A repo with a `main` branch and one commit of one-line files. */
export function aRepo(files: readonly string[]): string {
  const cwd = aFolder();
  git(cwd, 'init', '--quiet', '--initial-branch', 'main');
  commitFiles(cwd, Object.fromEntries(files.map((name) => [name, 1])));
  return cwd;
}
