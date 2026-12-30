import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './workflows.ts';

const PROJECT_WORDS = /gridfinity|brepjs|brepkit|pnpm|npm/i;

/** Everything that runs in a project or that its agent reads. */
const shared = globSync(['src/**', 'agents/**', 'prompts/**', '.github/workflows/worker.yml'], {
  cwd: ROOT,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile() && !entry.name.endsWith('.test.ts'))
  .map((entry) => join(entry.parentPath, entry.name));

describe('the shared code and prompts', () => {
  it('include the config', () => {
    expect(shared).toContain(join(ROOT, 'src/config.ts'));
  });

  it.each(shared)('name no project and no package manager in %s', (path) => {
    expect(readFileSync(path, 'utf8')).not.toMatch(PROJECT_WORDS);
  });
});
