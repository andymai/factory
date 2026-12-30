import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { aConfig } from '../test/fixtures.ts';
import { aRepo, commitFiles, git } from '../test/repo.ts';
import { addedLines, isTooLarge, sizeArgs, sizeCommand } from './size.ts';

const config = aConfig({ generatedPaths: ['deps.lock', '**/*.snap', 'docs/api/'] });

describe('the size of a change', () => {
  it('counts the added lines, tests included, and no generated file', () => {
    const cwd = aRepo(['readme.md']);
    commitFiles(cwd, { 'src/old.ts': 50, 'src/gone.ts': 30 });
    git(cwd, 'switch', '--quiet', '--create', 'work');
    git(cwd, 'mv', 'src/old.ts', 'src/moved.ts');
    git(cwd, 'rm', '--quiet', 'src/gone.ts');
    commitFiles(cwd, { 'src/a.ts': 3, 'src/a.test.ts': 4 });
    commitFiles(cwd, { 'deps.lock': 100, 'src/x/a.snap': 100, 'docs/api/b/c.md': 100 });

    expect(addedLines(git(cwd, ...sizeArgs('main...work', config)))).toBe(7);
    expect(addedLines(git(cwd, ...sizeArgs('main...main', config)))).toBe(0);
  });

  it.each(['work', "ann's-work", "a';echo;'b"])(
    'is a shell command for the branch %j',
    (branch) => {
      const cwd = aRepo(['readme.md']);
      git(cwd, 'switch', '--quiet', '--create', branch);
      commitFiles(cwd, { 'src/a.ts': 3, 'deps.lock': 100 });

      const command = sizeCommand(`main...${branch}`, config);
      const shortstat = execFileSync('bash', ['-c', command], { cwd, encoding: 'utf8' });
      expect(addedLines(shortstat)).toBe(3);
    }
  );

  it.each([
    [' 1 file changed, 1 insertion(+)\n', 1],
    [' 2 files changed, 12 insertions(+), 900 deletions(-)\n', 12],
    [' 1 file changed, 1 deletion(-)\n', 0],
  ])('reads %j', (shortstat, added) => {
    expect(addedLines(shortstat)).toBe(added);
  });

  it('does not take an unknown text for a small change', () => {
    expect(() => addedLines('warning: 3 things')).toThrow('Git gave no size');
  });

  it('is too large at the limit of the project', () => {
    expect(isTooLarge(399, aConfig())).toBe(false);
    expect(isTooLarge(400, aConfig())).toBe(true);
    const limits = { ...aConfig().limits, addedLines: 100 };
    expect(isTooLarge(100, aConfig({ limits }))).toBe(true);
  });
});
