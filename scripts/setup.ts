import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { run } from '../src/command.ts';
import type { AppIdentity } from '../src/config.ts';
import { fillConfig, followMain, pullText } from './files.ts';
import {
  APP_VARIABLE,
  CONFIG_FILE,
  decide,
  FILES,
  isAdminOnly,
  missingVariables,
  referenceOf,
  RULESET,
  RUNNER_BRANCH,
  SETUP_BRANCH,
  SWITCH,
  titleOf,
  WORKFLOW_FILE,
  type Step,
} from './plan.ts';

const USAGE =
  'Usage: npm run setup -- <owner>/<repo> [--dry-run] [--follow-main] [--replace-secrets]';
const PULL_TITLE = 'ci: add the files of the factory';

/** GitHub gives null for each part that is not there, and no error. */
const QUERY = `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    viewerCanAdminister
    defaultBranchRef { name target { oid ... on Commit { tree { oid } } } }
    runner: ref(qualifiedName: "refs/heads/${RUNNER_BRANCH}") { name }
    setup: ref(qualifiedName: "refs/heads/${SETUP_BRANCH}") {
      associatedPullRequests(states: OPEN, first: 1) { nodes { url } }
    }
    ${FILES.map((path, index) => `file${index}: object(expression: "HEAD:${path}") { oid }`).join(' ')}
  }
}`;

interface Branch {
  readonly name: string;
  readonly target: { readonly oid: string; readonly tree: { readonly oid: string } };
}

interface Repository extends Readonly<Record<`file${number}`, object | null>> {
  readonly viewerCanAdminister: boolean;
  readonly defaultBranchRef: Branch | null;
  readonly runner: object | null;
  readonly setup: {
    readonly associatedPullRequests: { readonly nodes: readonly { readonly url: string }[] };
  } | null;
}

interface Answer {
  readonly viewer: { readonly login: string };
  readonly repository: Repository;
}

interface Options {
  readonly isDry: boolean;
  readonly followsMain: boolean;
  readonly replaceSecrets: boolean;
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function readGitHub(repo: string): Answer {
  const [owner, name] = repo.split('/');
  const fields = ['-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${QUERY}`];
  return JSON.parse(run('gh', ['api', 'graphql', ...fields, '--jq', '.data']));
}

const list = (path: string, filter: string): string[] =>
  run('gh', ['api', '--paginate', `${path}?per_page=100`, '--jq', filter])
    .split('\n')
    .filter(Boolean);

const post = (path: string, body: object): string =>
  run('gh', ['api', '-X', 'POST', path, '--input', '-'], { input: JSON.stringify(body) });

function setSecret(repo: string, name: string): void {
  const input = run('op', ['read', '--no-newline', process.env[referenceOf(name)] ?? '']);
  if (input.trim() === '') throw new Error(`1Password has no value for ${name}.`);
  run('gh', ['secret', 'set', name, '--repo', repo], { input });
}

const read = (path: string) => JSON.parse(run('gh', ['api', path]));

function readApp(): AppIdentity {
  const name = process.env[APP_VARIABLE] ?? '';
  try {
    // The login of GitHub, because the worker compares it with its case, and a person can write My-App.
    const { id: userId, login } = read(`users/${encodeURIComponent(`${name}[bot]`)}`);
    return { id: read(`apps/${name}`).id, login, userId };
  } catch {
    throw new Error(`GitHub did not give the App ${name}, which ${APP_VARIABLE} names.`);
  }
}

/** The content of each file, with the values that the command knows. */
function fillFiles(paths: readonly string[], maintainer: string, followsMain: boolean) {
  const fill = (path: string): string => {
    const text = readFileSync(join(import.meta.dirname, '../template', path), 'utf8');
    if (path === CONFIG_FILE) return fillConfig(text, maintainer, readApp());
    return path === WORKFLOW_FILE && followsMain ? followMain(text) : text;
  };
  return new Map(paths.map((path) => [path, fill(path)]));
}

/** Makes one commit through the API, so the command needs no clone of the project. */
function openPull(repo: string, base: Branch, files: ReadonlyMap<string, string>): void {
  const create = (path: string, body: object): { readonly sha: string } =>
    JSON.parse(post(`repos/${repo}/git/${path}`, body));
  const entries = [...files].map(([path, content]) => ({
    path,
    mode: '100644',
    type: 'blob',
    content,
  }));
  const tree = create('trees', { base_tree: base.target.tree.oid, tree: entries }).sha;
  const commit = { message: PULL_TITLE, tree, parents: [base.target.oid] };
  const { sha } = create('commits', commit);
  create('refs', { ref: `refs/heads/${SETUP_BRANCH}`, sha });
  const pull = { title: PULL_TITLE, body: pullText(files), head: SETUP_BRANCH, base: base.name };
  // Not with `run`, because its error does not have the answer of GitHub.
  const { status, stdout } = spawnSync(
    'gh',
    ['api', '-X', 'POST', `repos/${repo}/pulls`, '--input', '-'],
    { input: JSON.stringify(pull), encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] }
  );
  if (status === 0) return say(JSON.parse(stdout).html_url);
  if (/"status":\s*"4\d\d"/.test(stdout)) {
    throw new Error(`GitHub did not open the pull request. ${deleteBranch(repo)}`);
  }
  // GitHub can still open it, and it closes a pull request that loses its branch.
  throw new Error('GitHub gave no answer about the pull request. Run this command again.');
}

/** The next run opens no pull request while the branch is there. Gives what a person does next. */
function deleteBranch(repo: string): string {
  try {
    run('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${SETUP_BRANCH}`]);
    return 'Run this command again.';
  } catch {
    return `Delete the branch ${SETUP_BRANCH}, and run this command again.`;
  }
}

function act(repo: string, base: Branch, files: ReadonlyMap<string, string>, step: Step): void {
  switch (step.kind) {
    case 'secret':
      return setSecret(repo, step.name);
    case 'pull':
      return openPull(repo, base, files);
    case 'branch':
      post(`repos/${repo}/git/refs`, { ref: `refs/heads/${RUNNER_BRANCH}`, sha: base.target.oid });
      return;
    case 'ruleset':
      post(`repos/${repo}/rulesets`, RULESET);
      return;
    case 'variable':
      post(`repos/${repo}/actions/variables`, { name: SWITCH, value: 'true' });
      return;
  }
}

/** The types of the active rules for the branch of the worker that only an admin can go around. */
function readRunnerRules(repo: string): string[] {
  const path = `repos/${repo}/rules/branches/${encodeURIComponent(RUNNER_BRANCH)}`;
  const rules = list(path, '.[] | [.type, .ruleset_id] | tojson').map((line): [string, number] =>
    JSON.parse(line)
  );
  const isStrict = (id: number): boolean => {
    try {
      const [actors = 'null'] = list(`repos/${repo}/rulesets/${id}`, '.bypass_actors | tojson');
      return isAdminOnly(JSON.parse(actors));
    } catch {
      // The command then adds its own ruleset, and that can only add protection.
      return false;
    }
  };
  const strict = new Set([...new Set(rules.map(([, id]) => id))].filter(isStrict));
  return rules.filter(([, id]) => strict.has(id)).map(([type]) => type);
}

function setup(repo: string, { isDry, followsMain, replaceSecrets }: Options): void {
  const { viewer, repository } = readGitHub(repo);
  const { viewerCanAdminister, defaultBranchRef, runner, setup: branch, ...found } = repository;
  if (!viewerCanAdminister) throw new Error(`You need admin rights on ${repo}.`);
  if (defaultBranchRef === null) throw new Error(`${repo} has no commit yet.`);
  // As JSON, because an empty value would give no line.
  const valueOfSwitch = `.variables[] | select(.name == "${SWITCH}") | .value | tojson`;
  const [enabled] = list(`repos/${repo}/actions/variables`, valueOfSwitch);
  const { steps, notes } = decide(
    {
      secrets: list(`repos/${repo}/actions/secrets`, '.secrets[].name'),
      files: FILES.filter((_, index) => found[`file${index}`] !== null),
      setupBranch: branch && { pull: branch.associatedPullRequests.nodes[0]?.url ?? null },
      hasRunnerBranch: runner !== null,
      runnerRules: readRunnerRules(repo),
      enabled: enabled === undefined ? null : (JSON.parse(enabled) as string),
    },
    replaceSecrets
  );

  const missing = isDry ? [] : missingVariables(steps, process.env);
  if (missing.length > 0) {
    const help = `Each _REF needs a reference of 1Password, such as op://vault/item/field. ${APP_VARIABLE} needs the name of the App in its link, such as my-app.`;
    throw new Error(`Set these environment variables: ${missing.join(', ')}. ${help}`);
  }
  // Before the steps, so that a wrong name of the App changes nothing.
  const paths = isDry ? [] : steps.flatMap((step) => (step.kind === 'pull' ? step.files : []));
  const files = fillFiles(paths, viewer.login, followsMain);
  // Before the steps, because the next run does not give the same notes when a step fails.
  for (const note of notes) say(note);
  for (const step of steps) {
    if (!isDry) act(repo, defaultBranchRef, files, step);
    say(`${isDry ? 'To do' : 'Done'}: ${titleOf(step)}.`);
  }
  if (steps.length === 0 && notes.length === 0) say('The project is complete.');
  if (steps.length === 0 || isDry) say('Nothing changed.');
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      'follow-main': { type: 'boolean', default: false },
      'replace-secrets': { type: 'boolean', default: false },
    },
  });
  const [repo = '', ...others] = positionals;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || others.length > 0) throw new Error(USAGE);
  setup(repo, {
    isDry: values['dry-run'],
    followsMain: values['follow-main'],
    replaceSecrets: values['replace-secrets'],
  });
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
}
