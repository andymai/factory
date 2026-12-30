import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder, aRepo, commitFiles, git } from '../test/repo.ts';
import { openGit } from './git.ts';

const BRANCH = 'factory/issue-5-1';

describe('openGit', () => {
  it('lists both names of a moved file, and unusual names as they are', () => {
    const cwd = aRepo(['.github/ci.yml', 'a.ts']);
    git(cwd, 'switch', '--quiet', '--create', 'work');
    git(cwd, 'mv', '.github/ci.yml', 'ci.yml');
    commitFiles(cwd, { 'ü "x".ts': 1 });
    expect(openGit(cwd).changedPaths('main', 'work').toSorted()).toEqual([
      '.github/ci.yml',
      'ci.yml',
      'ü "x".ts',
    ]);
  });

  it('lists a file that one commit changes and the next one changes back', () => {
    const cwd = aRepo(['ci.yml']);
    git(cwd, 'switch', '--quiet', '--create', 'work');
    commitFiles(cwd, { 'ci.yml': 2 });
    commitFiles(cwd, { 'ci.yml': 1 });
    expect(openGit(cwd).changedPaths('main', 'work')).toEqual(['ci.yml']);
  });

  it('lists what a merge brings in', () => {
    const cwd = aRepo(['a.ts']);
    git(cwd, 'switch', '--quiet', '--create', 'side');
    commitFiles(cwd, { 'side.ts': 1 });
    git(cwd, 'switch', '--quiet', '--create', 'work', 'main');
    commitFiles(cwd, { 'b.ts': 1 });
    git(cwd, 'merge', '--quiet', '--no-ff', '--no-commit', 'side');
    commitFiles(cwd, { 'in-merge.ts': 1 });
    expect(openGit(cwd).changedPaths('main', 'work').toSorted()).toEqual([
      'b.ts',
      'in-merge.ts',
      'side.ts',
    ]);
  });

  it('knows which commit comes first', () => {
    const cwd = aRepo(['a.ts']);
    git(cwd, 'switch', '--quiet', '--create', 'work');
    commitFiles(cwd, { 'b.ts': 1 });
    const { isAncestor, commitMessages } = openGit(cwd);
    expect(isAncestor('main', 'work')).toBe(true);
    expect(isAncestor('main', 'main')).toBe(true);
    expect(isAncestor('work', 'main')).toBe(false);
    expect(commitMessages('main', 'work')).toBe('test: a commit\n\n');
  });

  it('pushes the commit of the branch, also when a tag has the same name', () => {
    const origin = aRepo(['a.ts']);
    const [work, clean] = [join(aFolder(), 'work'), join(aFolder(), 'clean')];
    for (const clone of [work, clean]) git(origin, 'clone', '--quiet', origin, clone);
    git(work, 'switch', '--quiet', '--create', BRANCH);
    commitFiles(work, { 'harmless.ts': 1 });
    git(work, 'tag', BRANCH);
    commitFiles(work, { 'b.ts': 1 });
    const commit = git(work, 'rev-parse', 'HEAD').trim();
    const bundle = join(work, 'work.bundle');
    const refs = [`refs/heads/${BRANCH}`, `refs/tags/${BRANCH}`];
    git(work, 'bundle', 'create', '--quiet', bundle, '^main', ...refs);

    const { fetchBundle, push } = openGit(clean);
    expect(fetchBundle(bundle, BRANCH)).toBe(commit);
    push(commit, BRANCH);
    expect(git(origin, 'for-each-ref', '--format=%(objectname) %(refname)', ...refs)).toBe(
      `${commit} refs/heads/${BRANCH}\n`
    );
  });
});
