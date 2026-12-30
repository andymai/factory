import { describe, expect, it } from 'vitest';
import { aRepo, git } from '../test/repo.ts';
import { excludePathspecs, isPattern, matches } from './patterns.ts';

describe('isPattern', () => {
  it.each(['package.json', '.github/', '**/.claude/', 'docs/*.md', 'a b/c', 'a/**'])(
    'accepts "%s"',
    (text) => {
      expect(isPattern(text)).toBe(true);
    }
  );

  it.each(['', '/etc', './a', '../a', 'a//b', 'a**', "a'b", '$(a)', 'a`b', ':(top)a', 'a\nb'])(
    'refuses "%s", which would match nothing or end a quoted shell argument',
    (text) => {
      expect(isPattern(text)).toBe(false);
    }
  );
});

describe('matches', () => {
  const FILES = [
    'a.lock',
    'docs.md',
    'docs/a.md',
    'docs/b/c.md',
    'lib/docs/a.md',
    'lib/x/a.snap',
    'x.snap',
  ];

  it.each([
    ['a.lock', ['a.lock']],
    ['docs/', ['docs/a.md', 'docs/b/c.md']],
    ['docs', ['docs/a.md', 'docs/b/c.md']],
    ['Docs/A.md', ['docs/a.md']],
    ['docs.md/', ['docs.md']],
    ['docs/*/', ['docs/a.md', 'docs/b/c.md']],
    ['**/B', ['docs/b/c.md']],
    ['docs/*.md', ['docs/a.md']],
    ['**/docs/', ['docs/a.md', 'docs/b/c.md', 'lib/docs/a.md']],
    ['**/*.snap', ['lib/x/a.snap', 'x.snap']],
    ['*.snap', ['x.snap']],
    ['docs/**', ['docs/a.md', 'docs/b/c.md']],
    ['lib/**/a.*', ['lib/docs/a.md', 'lib/x/a.snap']],
  ])('finds the same files for "%s" as git', (pattern, found) => {
    expect(FILES.filter((path) => matches(path, pattern))).toEqual(found);
    const cwd = aRepo(FILES);
    const kept = git(cwd, 'ls-files', '--', '.', ...excludePathspecs(pattern));
    expect(kept.trim().split('\n')).toEqual(FILES.filter((path) => !found.includes(path)));
  });

  it('finds a link with the name of a folder, and no longer name', () => {
    expect(matches('.claude', '**/.claude/')).toBe(true);
    expect(matches('.github-old/a', '.github/')).toBe(false);
  });
});
