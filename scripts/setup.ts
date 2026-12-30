import { parseArgs } from 'node:util';
import { run } from '../src/command.ts';
import {
  decide,
  FILES,
  missingReferences,
  referenceOf,
  RULESET,
  RUNNER_BRANCH,
  SWITCH,
  titleOf,
  type Step,
} from './plan.ts';

const USAGE = 'Usage: npm run setup -- <owner>/<repo> [--dry-run]';

/** GitHub gives null for each part that is not there, and no error. */
const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    viewerCanAdminister
    defaultBranchRef { target { oid } }
    runner: ref(qualifiedName: "refs/heads/${RUNNER_BRANCH}") { name }
    ${FILES.map((path, index) => `file${index}: object(expression: "HEAD:${path}") { oid }`).join(' ')}
  }
}`;

interface Repository extends Readonly<Record<`file${number}`, object | null>> {
  readonly viewerCanAdminister: boolean;
  readonly defaultBranchRef: { readonly target: { readonly oid: string } } | null;
  readonly runner: object | null;
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function readRepository(repo: string): Repository {
  const [owner, name] = repo.split('/');
  const fields = ['-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${QUERY}`];
  return JSON.parse(run('gh', ['api', 'graphql', ...fields, '--jq', '.data.repository']));
}

const list = (path: string, filter: string): string[] =>
  run('gh', ['api', '--paginate', `${path}?per_page=100`, '--jq', filter])
    .split('\n')
    .filter(Boolean);

const post = (path: string, body: object): void =>
  void run('gh', ['api', '-X', 'POST', path, '--input', '-'], { input: JSON.stringify(body) });

function setSecret(repo: string, name: string): void {
  const input = run('op', ['read', '--no-newline', process.env[referenceOf(name)] ?? '']);
  if (input.trim() === '') throw new Error(`1Password has no value for ${name}.`);
  run('gh', ['secret', 'set', name, '--repo', repo], { input });
}

function act(repo: string, commit: string, step: Step): void {
  switch (step.kind) {
    case 'secret':
      return setSecret(repo, step.name);
    case 'branch':
      return post(`repos/${repo}/git/refs`, { ref: `refs/heads/${RUNNER_BRANCH}`, sha: commit });
    case 'ruleset':
      return post(`repos/${repo}/rulesets`, RULESET);
    case 'variable':
      return post(`repos/${repo}/actions/variables`, { name: SWITCH, value: 'true' });
  }
}

function setup(repo: string, isDry: boolean): void {
  const { viewerCanAdminister, defaultBranchRef, runner, ...files } = readRepository(repo);
  if (!viewerCanAdminister) throw new Error(`You need admin rights on ${repo}.`);
  if (defaultBranchRef === null) throw new Error(`${repo} has no commit yet.`);
  // As JSON, because an empty value would give no line.
  const valueOfSwitch = `.variables[] | select(.name == "${SWITCH}") | .value | tojson`;
  const [enabled] = list(`repos/${repo}/actions/variables`, valueOfSwitch);
  const { steps, notes } = decide({
    secrets: list(`repos/${repo}/actions/secrets`, '.secrets[].name'),
    files: FILES.filter((_, index) => files[`file${index}`] !== null),
    hasRunnerBranch: runner !== null,
    runnerRules: list(
      `repos/${repo}/rules/branches/${encodeURIComponent(RUNNER_BRANCH)}`,
      '.[].type'
    ),
    enabled: enabled === undefined ? null : (JSON.parse(enabled) as string),
  });

  const missing = isDry ? [] : missingReferences(steps, process.env);
  if (missing.length > 0) {
    const help = 'Each one needs a reference of 1Password, such as op://vault/item/field.';
    throw new Error(`Set these environment variables: ${missing.join(', ')}. ${help}`);
  }
  // Before the steps, because the next run does not give the same notes when a step fails.
  for (const note of notes) say(note);
  for (const step of steps) {
    if (!isDry) act(repo, defaultBranchRef.target.oid, step);
    say(`${isDry ? 'To do' : 'Done'}: ${titleOf(step)}.`);
  }
  if (steps.length === 0 && notes.length === 0) say('The project is complete.');
  if (steps.length === 0 || isDry) say('Nothing changed.');
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean' } },
  });
  const [repo = '', ...others] = positionals;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || others.length > 0) throw new Error(USAGE);
  setup(repo, values['dry-run'] === true);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
}
