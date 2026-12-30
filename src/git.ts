import { execFileSync } from 'node:child_process';

/** The git commands of the publish step, in a clean checkout of the project. */
export interface Git {
  /**
   * Brings in the agent's branch and gives its commit. The agent can write the
   * bundle, and a tag in it can have the name of the branch. Every later step
   * uses the commit, so all of them see the same work.
   */
  readonly fetchBundle: (file: string, branch: string) => string;
  readonly isAncestor: (older: string, newer: string) => boolean;
  /**
   * Each path that a commit after `from` changes, also when a later commit
   * changes it back. `from` must be an ancestor of `to`.
   */
  readonly changedPaths: (from: string, to: string) => string[];
  readonly commitMessages: (from: string, to: string) => string;
  readonly output: (args: readonly string[]) => string;
  readonly push: (commit: string, branch: string) => void;
}

export function openGit(cwd: string): Git {
  const output = (args: readonly string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 256 * 1024 * 1024,
    });
  return {
    output,
    fetchBundle: (file, branch) => {
      output(['fetch', '--quiet', '--no-tags', file, `refs/heads/${branch}`]);
      return output(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).trim();
    },
    isAncestor: (older, newer) =>
      output(['rev-list', '--count', older, `^${newer}`]).trim() === '0',
    // Without --no-renames, a rename lists only its new path. Without -z, git
    // quotes unusual names, and a refused path would not match its pattern.
    changedPaths: (from, to) => {
      const log = ['log', '--format=', '--name-only', '--no-renames', '-m', '-z', `${from}..${to}`];
      return [...new Set(output(log).split('\0').filter(Boolean))];
    },
    commitMessages: (from, to) => output(['log', '--format=%B', `${from}..${to}`]),
    // The token of the App comes from the environment, so no file holds it.
    push: (commit, branch) => {
      output([
        '-c',
        'credential.helper=',
        '-c',
        'credential.helper=!gh auth git-credential',
        'push',
        '--quiet',
        'origin',
        `${commit}:refs/heads/${branch}`,
      ]);
    },
  };
}
