import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readProject } from './config.ts';
import { act, decide, type Action } from './decide.ts';
import { openGit } from './git.ts';
import { openGitHub } from './github.ts';
import { branchName } from './issue.ts';
import { prepare, prepareFix } from './prepare.ts';
import { publish } from './publish.ts';
import { dispatch, finishedIssue } from './queue.ts';
import { describeSession } from './session.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

/** Writes a line to the log and to the summary page of the run. */
function note(line: string): void {
  process.stdout.write(`${line}\n`);
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${line}\n\n`);
}

/** A random end mark, because a value must not end its own block and start another output. */
function setOutput(name: string, value: string): void {
  const end = randomUUID();
  appendFileSync(env('GITHUB_OUTPUT'), `${name}<<${end}\n${value}\n${end}\n`);
}

function issueNumber(): number {
  const issue = Number(env('ISSUE'));
  if (!Number.isInteger(issue) || issue <= 0) throw new Error(`Not an issue: ${env('ISSUE')}`);
  return issue;
}

/**
 * Both jobs make the name from the run, because the agent's job must not choose
 * what gets pushed. A second attempt of the work makes other commits, so it gets
 * its own branch. A second attempt of the publish job finds the first branch.
 */
const branch = (): string => branchName(issueNumber(), env('GITHUB_RUN_ID'), env('WORK_ATTEMPT'));

const github = () =>
  openGitHub({
    repo: env('GITHUB_REPOSITORY'),
    personalToken: process.env.FACTORY_PR_TOKEN || null,
    actionsToken: process.env.ACTIONS_TOKEN,
    note,
  });

/** Each command runs in a checkout of the project's default branch. */
const COMMANDS: Readonly<Record<string, () => void | Promise<void>>> = {
  act: () => {
    const actions = JSON.parse(process.env.ACTIONS ?? '') as Action[];
    act(actions, readProject('.').config, github(), note);
  },
  decide: () => {
    const { config } = readProject('.');
    const actions = decide(env('BASE'), config, github(), note, Date.now());
    // Without an action, the output is empty, and the second job does not start.
    setOutput('actions', actions.length > 0 ? JSON.stringify(actions) : '');
  },
  dispatch: () => {
    const { config } = readProject('.');
    const { ISSUE: issue = '', LABEL: label = '', SENDER: sender = '' } = process.env;
    const attempt = env('GITHUB_RUN_ATTEMPT');
    const finished = finishedIssue({ issue, label, sender, attempt }, config);
    dispatch(env('BASE'), config, { github: github(), note, now: Date.now(), finished });
  },
  prepare: () => {
    const api = github();
    const task = api.readIssue(issueNumber());
    const project = readProject('.');
    const start = {
      template: readFileSync(join(import.meta.dirname, '../prompts/worker.md'), 'utf8'),
      base: env('BASE'),
      branch: branch(),
    };
    const { files, outputs } = task.isPullRequest
      ? prepareFix(task, project, start, api)
      : prepare(task, project, start);
    mkdirSync('.factory', { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join('.factory', name), text);
    appendFileSync(join('.git', 'info', 'exclude'), '/.factory/\n');
    for (const [name, value] of Object.entries(outputs)) setOutput(name, value);
    note(`The worker starts on #${issueNumber()}.`);
  },
  session: () => {
    const file = process.env.EXECUTION_FILE ?? '';
    note(
      existsSync(file)
        ? describeSession(JSON.parse(readFileSync(file, 'utf8')))
        : 'The agent left no execution file.'
    );
  },
  publish: () => {
    const repoUrl = `${env('GITHUB_SERVER_URL')}/${env('GITHUB_REPOSITORY')}`;
    const run = {
      issue: issueNumber(),
      folder: env('WORK_FOLDER'),
      branch: branch(),
      start: env('START_SHA'),
      pullHead: process.env.PULL_HEAD || null,
      base: env('BASE'),
      workResult: env('WORK_RESULT'),
      url: `${repoUrl}/actions/runs/${env('GITHUB_RUN_ID')}`,
      repoUrl,
    };
    return publish(run, readProject('.').config, {
      github: github(),
      git: openGit('.'),
      note,
      wait,
    });
  },
};

const name = process.argv[2] ?? '';
const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
if (command === undefined) {
  process.stderr.write(`Usage: main.ts ${Object.keys(COMMANDS).join(' | ')}\n`);
  process.exit(2);
}
await command();
