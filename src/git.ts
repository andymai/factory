import { run } from './command.ts';

/** The git commands of the publish step, in a clean checkout of the project. */
export interface Git {
  /**
   * Brings in the last commit of the agent, which is the HEAD of the bundle.
   * Every later step uses this commit and no name from the agent's checkout, so
   * all of them see the same work.
   */
  readonly fetchBundle: (file: string) => string;
  readonly isAncestor: (older: string, newer: string) => boolean;
  /**
   * Each path that a commit after `from` changes, also when a later commit
   * changes it back. `from` must be an ancestor of `to`.
   */
  readonly changedPaths: (from: string, to: string) => string[];
  readonly commitMessages: (from: string, to: string) => string;
  readonly output: (args: readonly string[]) => string;
  /** Gives a new commit with both, and leaves the checkout as it is. It throws when they conflict. */
  readonly merge: (
    commit: string,
    other: string,
    author: { readonly name: string; readonly email: string }
  ) => string;
  /** With `expected`, the push fails when the branch is no longer at that commit. */
  readonly push: (commit: string, branch: string, expected?: string) => void;
}

export function openGit(cwd: string): Git {
  const output = (args: readonly string[]): string => run('git', args, { cwd });
  return {
    output,
    fetchBundle: (file) => {
      output(['fetch', '--quiet', '--no-tags', file, 'HEAD']);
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
    merge: (commit, other, { name, email }) => {
      // With renames, git could carry an edit to a refused path that no commit of the agent names.
      const plain = ['-c', 'merge.renames=false', '-c', 'merge.directoryRenames=false'];
      const both = ['merge-tree', '--write-tree', '--no-messages', commit, other];
      const tree = output([...plain, ...both]).trim();
      const identity = ['-c', `user.name=${name}`, '-c', `user.email=${email}`];
      const parents = ['-p', commit, '-p', other];
      const message = 'chore: merge the default branch';
      return output([...identity, 'commit-tree', tree, ...parents, '-m', message]).trim();
    },
    // The token of the App comes from the environment, so no file holds it.
    push: (commit, branch, expected) => {
      output([
        '-c',
        'credential.helper=',
        '-c',
        'credential.helper=!gh auth git-credential',
        'push',
        '--quiet',
        ...(expected === undefined ? [] : [`--force-with-lease=refs/heads/${branch}:${expected}`]),
        'origin',
        `${commit}:refs/heads/${branch}`,
      ]);
    },
  };
}
