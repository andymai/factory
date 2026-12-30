import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder } from '../test/repo.ts';
import { ROOT } from '../test/workflows.ts';
import { FILES, RULESET, SECRETS } from './plan.ts';

const VARIABLES = {
  ...Object.fromEntries(SECRETS.map((name) => [`${name}_REF`, `op://v/${name}`])),
  FACTORY_APP: 'my-app',
};

const GH = `#!/bin/bash
folder="\${0%/*}"
echo "gh $*" >> "$folder/log"
case "$*" in
  'secret set '*) cat > "$folder/in-$3"; exit "$GH_STATUS" ;;
  *'--input -') name="$(basename "$4")"; cat > "$folder/in-$name"
    [ "$name" != "$LOST" ] || exit 1
    [ "$name" != "$REFUSED" ] || { echo '{"message":"No","status":"422"}'; exit 1; }
    echo "{\\"sha\\":\\"new-$name\\",\\"html_url\\":\\"https://pull\\"}" ;;
  'api -X DELETE '*) exit "\${DELETE_STATUS:-0}" ;;
  # GitHub finds a name in any case, and answers with the right one.
  'api apps/'[Mm]y-[Aa]pp) echo '{"id":7}' ;;
  'api users/'[Mm]y-[Aa]pp%5Bbot%5D) echo '{"id":8,"login":"my-app[bot]"}' ;;
  'api users/no-app'*) exit 1 ;;
  "api --paginate repos/o/r/rulesets/$GONE?"*) exit 1 ;;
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
  /** The link of an open pull request with the files. */
  readonly pull?: string;
  /** Who can go around the ruleset. Undefined when GitHub does not tell it. */
  readonly bypass?: readonly object[] | undefined;
}
const NEW: Project = { files: false, rest: false };
const MERGED: Project = { files: true, rest: false };
const COMPLETE: Project = { files: true, rest: true };

function setup(project: Project, args: string[] = [], env: object = VARIABLES) {
  const folder = aFolder();
  const { files, rest, admin = true, enabled = 'true', pull } = project;
  const { bypass } = { bypass: RULESET.bypass_actors, ...project };
  const file = files ? { oid: '1' } : null;
  const repository = {
    viewerCanAdminister: admin,
    defaultBranchRef: { name: 'trunk', target: { oid: 'abc', tree: { oid: 'def' } } },
    setup: pull ? { associatedPullRequests: { nodes: [{ url: pull }] } } : null,
    runner: rest ? { name: 'factory/runner' } : null,
    ...Object.fromEntries(FILES.map((_, index) => [`file${index}`, file])),
  };
  const answers = {
    graphql: { data: { viewer: { login: 'ann' }, repository } },
    secrets: { secrets: rest ? SECRETS.map((name) => ({ name })) : [] },
    variables: { variables: rest ? [{ name: 'FACTORY_ENABLED', value: enabled }] : [] },
    'factory%2Frunner': (rest ? RULESET.rules : RULESET.rules.slice(1)).map(({ type }) => ({
      type,
      ruleset_id: 5,
    })),
    5: { bypass_actors: bypass },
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
  const changes = log.split('\n').filter((line) => /POST|DELETE|secret set|^op /.test(line));
  return { status, output: stdout + stderr, log, input, changes };
}

describe('setup', () => {
  it('gives each secret to GitHub only through the standard input', () => {
    const { status, output, log, input } = setup(NEW);
    expect(status).toBe(0);
    for (const name of SECRETS) expect(input(name)).toBe(`hidden\nop://v/${name}`);
    const pull = ['trees', 'commits', 'refs', 'pulls'].map(input).join('');
    expect(log + output + pull).not.toContain('hidden');
    expect(output).toContain('https://github.com/settings/personal-access-tokens');
  });

  it.each([
    ['at the fixed commit', [], /worker\.yml@[0-9a-f]{40} /],
    ['at main with --follow-main', ['--follow-main'], /worker\.yml@main /],
  ])('opens a pull request that calls the worker %s', (_name, args, call) => {
    const { output, input, changes } = setup(NEW, args);
    const { base_tree, tree } = JSON.parse(input('trees'));
    expect(base_tree).toBe('def');
    expect(tree.map(({ path }: { path: string }) => path)).toEqual(FILES);
    const { maintainers, app } = JSON.parse(tree[0].content);
    expect(maintainers).toEqual(['ann']);
    expect(app).toEqual({ id: 7, login: 'my-app[bot]', userId: 8 });
    expect(tree[2].content).toMatch(call);
    expect(JSON.parse(input('commits'))).toMatchObject({ tree: 'new-trees', parents: ['abc'] });
    const ref = { ref: 'refs/heads/factory/setup', sha: 'new-commits' };
    expect(JSON.parse(input('refs'))).toEqual(ref);
    const pull = JSON.parse(input('pulls'));
    expect(pull).toMatchObject({ head: 'factory/setup', base: 'trunk' });
    expect(pull.body).toContain('`requiredChecks`');
    expect(output).toContain('https://pull');
    // The branch of the worker, the ruleset and the variable wait for the merge.
    expect(changes.filter((line) => line.includes('POST'))).toHaveLength(4);
  });

  it('writes the login of the App as GitHub does', () => {
    const { input } = setup(NEW, [], { ...VARIABLES, FACTORY_APP: 'My-App' });
    const { app } = JSON.parse(JSON.parse(input('trees')).tree[0].content);
    expect(app).toEqual({ id: 7, login: 'my-app[bot]', userId: 8 });
  });

  it.each([
    ['deletes its branch', '0'],
    ['gives the first error when the branch stays', '1'],
  ])('%s when GitHub refuses the pull request', (_name, DELETE_STATUS) => {
    const env = { ...VARIABLES, REFUSED: 'pulls', DELETE_STATUS };
    const { status, output, changes } = setup(NEW, [], env);
    expect(status).toBe(1);
    expect(output).toContain('GitHub did not open the pull request.');
    expect(output.includes('Delete the branch factory/setup')).toBe(DELETE_STATUS === '1');
    expect(changes.at(-1)).toBe('gh api -X DELETE repos/o/r/git/refs/heads/factory/setup');
  });

  it('keeps its branch when GitHub gives no answer about the pull request', () => {
    const { status, output, changes } = setup(NEW, [], { ...VARIABLES, LOST: 'pulls' });
    expect(status).toBe(1);
    expect(output).toContain('Run this command again.');
    expect(changes.join()).not.toContain('DELETE');
  });

  it('keeps a branch that it did not make', () => {
    const { status, changes } = setup(NEW, [], { ...VARIABLES, REFUSED: 'refs' });
    expect(status).toBe(1);
    expect(changes.join()).not.toContain('DELETE');
  });

  it('opens no second pull request while the first one is open', () => {
    const { status, output, changes } = setup({ ...NEW, pull: 'https://first' });
    expect(status).toBe(0);
    expect(output).toContain('https://first');
    expect(changes.filter((line) => line.includes('POST'))).toEqual([]);
  });

  it('sets the secrets of a complete project again with --replace-secrets', () => {
    const { input, changes } = setup(COMPLETE, ['--replace-secrets']);
    for (const name of SECRETS) expect(input(name)).toBe(`hidden\nop://v/${name}`);
    expect(changes).toHaveLength(2 * SECRETS.length);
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

  it.each([
    ['a team', [...RULESET.bypass_actors, { actor_id: 1, actor_type: 'Team' }], true],
    ['each person who can write', [{ actor_id: 4, actor_type: 'RepositoryRole' }], true],
    ['a person that GitHub does not name', undefined, true],
    ['only an owner', [{ actor_id: 1, actor_type: 'OrganizationAdmin' }], false],
    ['nobody', [], false],
  ])('looks at a ruleset that %s can go around', (_name, bypass, isAdded) => {
    const { status, input } = setup({ ...COMPLETE, bypass });
    expect(status).toBe(0);
    expect(input('rulesets') !== '').toBe(isAdded);
  });

  it('adds its ruleset when it cannot read the one that is there', () => {
    const { status, input } = setup(COMPLETE, [], { ...VARIABLES, GONE: '5' });
    expect(status).toBe(0);
    expect(JSON.parse(input('rulesets'))).toEqual(RULESET);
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
    ['a variable is missing', NEW, {}, Object.keys(VARIABLES).join(', '), 0],
    ['the App is not there', NEW, { ...VARIABLES, FACTORY_APP: 'no-app' }, 'the App no-app', 0],
    ['the person is no admin', { ...NEW, admin: false }, VARIABLES, 'admin rights', 0],
    ['1Password has no value', NEW, { ...VARIABLES, EMPTY: '1' }, `value for ${SECRETS[0]}`, 1],
    ['GitHub refuses it', NEW, { ...VARIABLES, GH_STATUS: '1' }, 'gh failed with status 1.', 2],
  ])('stops without a secret in the error when %s', (_name, project, env, message, count) => {
    const { status, output, log, changes } = setup(project, [], env);
    expect(status).toBe(1);
    expect(output).toContain(message);
    expect(log + output).not.toContain('hidden');
    expect(changes).toHaveLength(count);
  });
});
