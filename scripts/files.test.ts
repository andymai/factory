import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';
import { ROOT } from '../test/workflows.ts';
import { fillConfig, followMain, pullText } from './files.ts';
import { FILES } from './plan.ts';

const template = readFileSync(join(ROOT, 'template/.github/factory/config.json'), 'utf8');
const app = { id: 7, login: 'my-app[bot]', userId: 8 };

describe('fillConfig', () => {
  it('fills in the maintainer and the App, and keeps the other values', () => {
    const config = parseConfig(fillConfig(template, 'ann', app));
    expect(config).toEqual({ ...parseConfig(template), maintainers: ['ann'], app });
  });
});

it('followMain adds the right also in a checkout with the line ends of Windows', () => {
  expect(followMain('    permissions:\r\n')).toContain('      actions: read\n');
});

describe('pullText', () => {
  it('lists each value of the config that a person must still choose, and the notes', () => {
    const config = fillConfig(template, 'ann', app);
    const text = pullText(new Map(FILES.map((path) => [path, config])));
    const open = Object.keys(JSON.parse(template)).filter(
      (key) => key !== 'maintainers' && key !== 'app'
    );
    expect([...text.matchAll(/^- `(\w+)`: /gm)].map(([, key]) => key)).toEqual(open);
    expect(text).toContain('- `requiredChecks`: now `["Test"]`\n');
    expect(text).toContain('- All of `.github/factory/notes.md`');
  });

  it('names only the files that the pull request adds', () => {
    const text = pullText(new Map([['.github/workflows/factory.yml', 'name: Factory']]));
    expect(text).toContain('.github/workflows/factory.yml');
    expect(text).not.toMatch(/config\.json|notes\.md|choose/);
    // A factory that a person stopped stays off.
    expect(text).not.toContain('turns the factory on');
  });
});
