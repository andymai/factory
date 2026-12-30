import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder } from '../test/repo.ts';
import { ROOT } from '../test/workflows.ts';
import { FILES, RULESET, SECRETS } from './plan.ts';

const REFERENCES = Object.fromEntries(SECRETS.map((name) => [`${name}_REF`, `op://v/${name}`]));

const GH = `#!/bin/bash
folder="\${0%/*}"
echo "gh $*" >> "$folder/log"
case "$*" in
  'secret set '*) cat > "$folder/in-$3"; exit "$GH_STATUS" ;;
  *'--input -') cat > "$folder/in-$(basename "$4")" ;;
  *graphql*) jq "\${@: -1}" "$folder/graphql" ;;
  *) jq -r "\${@: -1}" "$folder/$(basename "\${3%\\?*}")" ;;
esac
`;
const OP = `#!/bin/bash
echo "op $*" >> "\${0%/*}/log"
[ -n "$EMPTY" ] || printf 'hidden\\n%s' "\${@: -1}"
`;

interface Project {
  readonly files: boolean;
  readonly rest: boolean;
  readonly admin?: boolean;
  readonly enabled?: string;
}
const NEW: Project = { files: false, rest: false };
const MERGED: Project = { files: true, rest: false };
const COMPLETE: Project = { files: true, rest: true };

function setup(project: Project, args: string[] = [], env: object = REFERENCES) {
  const folder = aFolder();
  const { files, rest, admin = true, enabled = 'true' } = project;
  const file = files ? { oid: '1' } : null;
  const repository = {
    viewerCanAdminister: admin,
    defaultBranchRef: { target: { oid: 'abc' } },
    runner: rest ? { name: 'factory/runner' } : null,
    ...Object.fromEntries(FILES.map((_, index) => [`file${index}`, file])),
  };
  const answers = {
    graphql: { data: { repository } },
    secrets: { secrets: rest ? SECRETS.map((name) => ({ name })) : [] },
    variables: { variables: rest ? [{ name: 'FACTORY_ENABLED', value: enabled }] : [] },
    'factory%2Frunner': rest ? RULESET.rules : RULESET.rules.slice(1),
  };
  for (const [name, answer] of Object.entries(answers)) {
    writeFileSync(join(folder, name), JSON.stringify(answer));
  }
  writeFileSync(join(folder, 'gh'), GH, { mode: 0o755 });
  writeFileSync(join(folder, 'op'), OP, { mode: 0o755 });
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(ROOT, 'scripts/setup.ts'), 'o/r', ...args],
    { encoding: 'utf8', env: { PATH: `${folder}:${process.env.PATH}`, GH_STATUS: '0', ...env } }
  );
  const log = readFileSync(join(folder, 'log'), 'utf8');
  const input = (name: string): string => {
    const path = join(folder, `in-${name}`);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  const changes = log.split('\n').filter((line) => /POST|secret set|^op /.test(line));
  return { status, output: stdout + stderr, log, input, changes };
}

describe('setup', () => {
  it('gives each secret to GitHub only through the standard input', () => {
    const { status, output, log, input, changes } = setup(NEW);
    expect(status).toBe(0);
    for (const name of SECRETS) expect(input(name)).toBe(`hidden\nop://v/${name}`);
    expect(log + output).not.toContain('hidden');
    expect(changes.filter((line) => line.includes('POST'))).toEqual([]);
    expect(output).toContain('https://github.com/settings/personal-access-tokens');
  });

  it('makes the branch, the ruleset and the variable after the merge', () => {
    const { status, input } = setup(MERGED);
    expect(status).toBe(0);
    expect(JSON.parse(input('refs'))).toEqual({ ref: 'refs/heads/factory/runner', sha: 'abc' });
    expect(JSON.parse(input('rulesets'))).toEqual(RULESET);
    expect(JSON.parse(input('variables'))).toEqual({ name: 'FACTORY_ENABLED', value: 'true' });
  });

  it('changes nothing in a complete project, and needs no reference for it', () => {
    const { status, output, changes } = setup(COMPLETE, [], {});
    expect(output).toBe('The project is complete.\nNothing changed.\n');
    expect({ status, changes }).toEqual({ status: 0, changes: [] });
  });

  it('changes nothing when the variable is there without a value', () => {
    const { status, output, changes } = setup({ ...COMPLETE, enabled: '' }, [], {});
    expect(output).toBe('FACTORY_ENABLED is not true, so the factory is off.\nNothing changed.\n');
    expect({ status, changes }).toEqual({ status: 0, changes: [] });
  });

  it('prints the steps and changes nothing with --dry-run', () => {
    const { output, changes } = setup(MERGED, ['--dry-run'], {});
    expect(output.match(/^To do: /gm)).toHaveLength(6);
    expect(changes).toEqual([]);
  });

  it.each([
    ['a reference is missing', NEW, {}, Object.keys(REFERENCES).join(', '), 0],
    ['the person is no admin', { ...NEW, admin: false }, REFERENCES, 'admin rights', 0],
    ['1Password has no value', NEW, { ...REFERENCES, EMPTY: '1' }, `value for ${SECRETS[0]}`, 1],
    ['GitHub refuses it', NEW, { ...REFERENCES, GH_STATUS: '1' }, 'gh failed with status 1.', 2],
  ])('stops without a secret in the error when %s', (_name, project, env, message, count) => {
    const { status, output, log, changes } = setup(project, [], env);
    expect(status).toBe(1);
    expect(output).toContain(message);
    expect(log + output).not.toContain('hidden');
    expect(changes).toHaveLength(count);
  });
});
