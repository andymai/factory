import { describe, expect, it } from 'vitest';
import { aConfig } from '../test/fixtures.ts';
import { refuseChange } from './refusal.ts';

const config = aConfig({
  refusedPaths: ['site.json', 'scripts/deploy-*'],
  refusedText: ['[deploy]'],
});
const change = (...paths: string[]) => ({ paths, text: 'fix: a thing\n' });

describe('refuseChange', () => {
  it.each([
    '.github',
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
    '.github/CODEOWNERS',
    '.github/factory/config.json',
    '.GitHub/workflows/ci.yml',
    '.claude',
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/hooks/guard.sh',
    '.claude/agents/reviewer.md',
    '.claude/skills/testing/SKILL.md',
    'packages/a/.claude/settings.json',
    '.mcp.json',
    'packages/a/.mcp.json',
    '.gitattributes',
    'src/.gitattributes',
    'CODEOWNERS',
    'docs/CODEOWNERS',
    '.factory/result.json',
  ])('refuses "%s" in every project', (path) => {
    expect(refuseChange(change('src/a.ts', path), aConfig())).toContain(`edits \`${path}\`.`);
  });

  it('refuses the paths of the project, and names each one', () => {
    const reason = refuseChange(change('site.json', 'src/a.ts', 'scripts/deploy-all.sh'), config);
    expect(reason).toContain('The change edits `site.json`, `scripts/deploy-all.sh`.');
  });

  it('names ten paths of a long list', () => {
    const paths = Array.from({ length: 12 }, (_, index) => `.github/${index}.yml`);
    expect(refuseChange(change(...paths), config)).toContain(
      '`.github/9.yml`, 2 more. The factory'
    );
  });

  it('keeps each file name inside its code marks', () => {
    const reason = refuseChange(
      change('.github/a`b.yml', '.github/c\n\n@ann\u202e.yml', `.github/${'d'.repeat(4000)}`),
      aConfig()
    );
    expect(reason).toContain('`.github/a?b.yml`, `.github/c??@ann?.yml`, `.github/ddd');
    expect(reason?.length).toBeLessThan(500);
  });

  it('accepts other files', () => {
    const paths = ['package.json', 'CLAUDE.md', 'docs/site.json', 'scripts/deploy/x.ts'];
    expect(refuseChange(change(...paths), config)).toBeNull();
  });

  it('refuses the text that the project forbids, in upper or lower case', () => {
    const marked = { paths: ['src/a.ts'], text: 'fix: a\n\nbody [Deploy]\n' };
    expect(refuseChange(marked, config)).toContain('contain `[deploy]`');
    expect(refuseChange(marked, aConfig())).toBeNull();
  });
});
