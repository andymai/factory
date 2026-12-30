import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asFields, type Fields } from './json.ts';
import { isPattern } from './patterns.ts';

/** The project's folder. No agent change under .github/ is published, so only a person edits it. */
export const PROJECT_DIR = '.github/factory';

/** No pull request of the factory adds this many lines or more, whatever the project's config says. */
export const MAX_ADDED_LINES = 400;

/** The queue reads this many runs, so it cannot count more. */
const MAX_RUNS_PER_DAY = 100;

const DEFAULT_TURNS = 400;
const DEFAULT_WORKERS = 1;
const DEFAULT_FIX_ROUNDS = 2;

export interface AppIdentity {
  readonly id: number;
  /** The App's bot account, as the REST API writes it: `<slug>[bot]`. */
  readonly login: string;
  readonly userId: number;
}

export interface ProjectConfig {
  /** People whose issues and comments the agent may read. The first one gets the mentions. */
  readonly maintainers: readonly string[];
  /** Accounts whose reviews of a pull request the agent may read, also bots. */
  readonly reviewers: readonly string[];
  readonly app: AppIdentity;
  /** The Node.js version of the project, for a project that needs one. */
  readonly node: string | null;
  readonly setup: readonly string[];
  /** Command prefixes that the agent may run, on top of local git and tools that read files. */
  readonly commands: readonly string[];
  readonly requiredChecks: readonly string[];
  /** Files that a tool writes. Their lines do not count for the size. */
  readonly generatedPaths: readonly string[];
  readonly refusedPaths: readonly string[];
  /** Text that no commit message, title or body may have, such as one that starts a deploy. */
  readonly refusedText: readonly string[];
  /** Labels that keep an issue away from the factory. */
  readonly holdLabels: readonly string[];
  /** With true, the App never opens a pull request in place of the owner of the personal token. */
  readonly personAsAuthor: boolean;
  readonly limits: {
    readonly addedLines: number;
    readonly turns: number;
    /** The queue starts no more runs of the worker than this at the same time. */
    readonly workers: number;
    /** The queue starts no run after this many in one UTC day. Null for no limit. */
    readonly runsPerDay: number | null;
    /** After this many fix rounds, a person takes over a pull request that is not ready. */
    readonly fixRounds: number;
    /** A review with a lower score starts a fix round. Null for a project without such a review. */
    readonly reviewScore: number | null;
  };
}

/**
 * Tools that run or reach anything, which a person can allow by mistake. This
 * list is not the border: the tests that the agent runs are its own code, so
 * the sandbox of the run must hold without it.
 */
const UNSAFE_TOOLS: ReadonlySet<string> = new Set(
  [
    'bash sh zsh dash ksh fish busybox',
    'env eval exec command sudo xargs find awk timeout nohup nice time',
    'pwsh powershell tclsh docker podman',
    'node nodejs deno bun python perl ruby php lua rscript java npx',
    'curl wget ssh scp rsync nc ncat socat telnet gh git',
  ].flatMap((tools) => tools.split(' '))
);

/** Sees `/bin/bash`, `python3.12` and `A=1 make` for what they start. */
function isUnsafe(command: string): boolean {
  const [first = ''] = command.split(' ');
  const tool = first.split('/').at(-1) ?? '';
  return first.includes('=') || UNSAFE_TOOLS.has(tool.toLowerCase().replace(/[\d.]+$/, ''));
}

/** The rules become one quoted argument, so a quote, a comma or a bracket could end a rule early. */
const SAFE_COMMAND = /^[\w@./:=-]+(?: [\w@./:=-]+)*$/;

const CONFIG_KEYS = [
  'maintainers',
  'reviewers',
  'app',
  'node',
  'setup',
  'commands',
  'requiredChecks',
  'generatedPaths',
  'refusedPaths',
  'refusedText',
  'holdLabels',
  'personAsAuthor',
  'limits',
] as const satisfies readonly (keyof ProjectConfig)[];

const fail = (message: string): never => {
  throw new Error(`${PROJECT_DIR}/config.json: ${message}`);
};

function object(value: unknown, name: string, allowed: readonly string[]): Fields {
  const fields = asFields(value);
  if (fields === null) return fail(`${name} must be an object.`);
  const unknown = Object.keys(fields).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) fail(`${name} has the unknown key "${unknown.join('", "')}".`);
  return fields;
}

function strings(
  value: unknown,
  name: string,
  isValid: (item: string) => boolean = (item) => item.trim() !== ''
): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail(`"${name}" must be a list.`);
  return value.map((item: unknown) =>
    typeof item === 'string' && isValid(item)
      ? item
      : fail(`"${name}" has an entry that is not valid: ${JSON.stringify(item)}.`)
  );
}

function count(value: unknown, name: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  return Number.isInteger(value) && Number(value) > 0
    ? Number(value)
    : fail(`"${name}" must be a positive whole number.`);
}

function countFromZero(value: unknown, name: string): number {
  return Number.isInteger(value) && Number(value) >= 0
    ? Number(value)
    : fail(`"${name}" must be a whole number of 0 or more.`);
}

function flag(value: unknown, name: string): boolean {
  if (value === undefined) return false;
  return typeof value === 'boolean' ? value : fail(`"${name}" must be true or false.`);
}

function parseApp(value: unknown): AppIdentity {
  const app = object(value, '"app"', ['id', 'login', 'userId']);
  if (typeof app.login !== 'string' || !/^[\w-]+\[bot\]$/.test(app.login)) {
    return fail('"app.login" must be the bot account of the App, such as "my-app[bot]".');
  }
  return { id: count(app.id, 'app.id'), login: app.login, userId: count(app.userId, 'app.userId') };
}

/** Only a string, because JSON reads the number 20.10 as 20.1. */
function parseNode(value: unknown): string | null {
  if (value === undefined) return null;
  return typeof value === 'string' && /^\d+(\.\d+){0,2}$/.test(value)
    ? value
    : fail('"node" must be a version in quotes, such as "24".');
}

function parseLimits(value: unknown): ProjectConfig['limits'] {
  const keys = ['addedLines', 'turns', 'workers', 'runsPerDay', 'fixRounds', 'reviewScore'];
  const limits = object(value, '"limits"', keys);
  const addedLines = count(limits.addedLines, 'limits.addedLines', MAX_ADDED_LINES);
  if (addedLines > MAX_ADDED_LINES) fail(`"limits.addedLines" can be ${MAX_ADDED_LINES} at most.`);
  const runsPerDay =
    limits.runsPerDay === undefined ? null : count(limits.runsPerDay, 'limits.runsPerDay');
  if (runsPerDay !== null && runsPerDay > MAX_RUNS_PER_DAY) {
    fail(`"limits.runsPerDay" can be ${MAX_RUNS_PER_DAY} at most.`);
  }
  return {
    addedLines,
    turns: count(limits.turns, 'limits.turns', DEFAULT_TURNS),
    workers: count(limits.workers, 'limits.workers', DEFAULT_WORKERS),
    runsPerDay,
    fixRounds:
      limits.fixRounds === undefined
        ? DEFAULT_FIX_ROUNDS
        : countFromZero(limits.fixRounds, 'limits.fixRounds'),
    reviewScore:
      limits.reviewScore === undefined
        ? null
        : countFromZero(limits.reviewScore, 'limits.reviewScore'),
  };
}

export function parseConfig(text: string): ProjectConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('the file is not valid JSON.');
  }
  const config = object(value, 'the file', CONFIG_KEYS);
  const maintainers = strings(config.maintainers, 'maintainers', (name) => /^[\w-]+$/.test(name));
  if (maintainers.length === 0) fail('"maintainers" must name at least one person.');
  const app = parseApp(config.app);
  const reviewers = strings(config.reviewers, 'reviewers', (name) =>
    /^[\w-]+(?:\[bot\])?$/.test(name)
  );
  // A comment of the App counts as the answer to a finding, so its own findings would get lost.
  if (reviewers.includes(app.login)) fail('"reviewers" must not name the App.');
  const commands = strings(config.commands, 'commands', (command) => SAFE_COMMAND.test(command));
  const unsafe = commands.find(isUnsafe);
  if (unsafe !== undefined) fail(`"commands" must not allow "${unsafe}".`);
  return {
    maintainers,
    reviewers,
    app,
    node: parseNode(config.node),
    setup: strings(config.setup, 'setup'),
    commands,
    requiredChecks: strings(config.requiredChecks, 'requiredChecks'),
    generatedPaths: strings(config.generatedPaths, 'generatedPaths', isPattern),
    refusedPaths: strings(config.refusedPaths, 'refusedPaths', isPattern),
    refusedText: strings(config.refusedText, 'refusedText'),
    holdLabels: strings(config.holdLabels, 'holdLabels'),
    personAsAuthor: flag(config.personAsAuthor, 'personAsAuthor'),
    limits: parseLimits(config.limits === undefined ? {} : config.limits),
  };
}

export interface Project {
  readonly config: ProjectConfig;
  /** What the agent must know about this project, in Markdown. */
  readonly notes: string;
}

/** `root` must be a checkout of the default branch, so that no pull request sets its own rules. */
export function readProject(root: string): Project {
  const read = (file: string): string => readFileSync(join(root, PROJECT_DIR, file), 'utf8');
  return { config: parseConfig(read('config.json')), notes: read('notes.md').trim() };
}
