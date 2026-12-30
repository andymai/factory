import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig } from './config.ts';
import type { Git } from './git.ts';
import type { GitHub, NewPull } from './github.ts';
import { isTrusted, refuseWork, type Issue } from './issue.ts';
import { parseResult, reportOutcome, type AgentResult, type Outcome } from './outcome.ts';
import { chooseTitle, composeBody } from './pull.ts';
import { refuseChange } from './refusal.ts';
import { addedLines, isTooLarge, sizeArgs } from './size.ts';

export interface Run {
  readonly issue: number;
  /** The files that the work job left: the result, the text of the pull request and the bundle. */
  readonly folder: string;
  readonly branch: string;
  /** The commit of the default branch that the agent started from. */
  readonly start: string;
  readonly base: string;
  /** How the work job ended, as GitHub says it. */
  readonly workResult: string;
  readonly url: string;
  readonly repoUrl: string;
}

export interface Services {
  readonly github: Pick<GitHub, 'readIssue' | 'setOutcome' | 'comment' | 'openPull'>;
  readonly git: Git;
  readonly note: (line: string) => void;
  readonly wait: (ms: number) => Promise<void>;
}

const PUSH_ATTEMPTS = 3;
const OPEN_ATTEMPTS = 3;
const KEPT = 'For 7 days, the commits are in the `factory-work` artifact of the run.';

const failed = (reason: string): Outcome => ({ status: 'failed', reason });

function read(run: Run, file: string): string | null {
  const path = join(run.folder, file);
  return statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : null;
}

/** GitHub can answer a push with an error, and take the same push seconds later. */
async function push(commit: string, branch: string, { git, note, wait }: Services): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      git.push(commit, branch);
      return;
    } catch (error) {
      if (attempt === PUSH_ATTEMPTS) throw error;
      note(`Push ${attempt} of ${PUSH_ATTEMPTS} failed, so the factory tries again.`);
      await wait(attempt * 10_000);
    }
  }
}

/** GitHub can open a pull request, lose the answer, and show the pull request seconds later. */
async function openAndLook(
  pull: NewPull,
  personAsAuthor: boolean,
  { github, wait }: Services
): Promise<ReturnType<GitHub['openPull']>> {
  for (let attempt = 1; ; attempt++) {
    const opened = github.openPull(pull, personAsAuthor);
    if (typeof opened === 'number' || attempt === OPEN_ATTEMPTS) return opened;
    await wait(attempt * 10_000);
  }
}

async function openPull(
  issue: Issue,
  agentTitle: string | null,
  run: Run,
  config: ProjectConfig,
  services: Services
): Promise<Outcome> {
  const { git, github } = services;
  const { branch, start, base } = run;
  const bundle = join(run.folder, 'work.bundle');
  if (!existsSync(bundle))
    return failed('The worker reported the task ready, but the run has no commits of it.');
  const commit = git.fetchBundle(bundle);
  if (!git.isAncestor(start, 'HEAD') || !git.isAncestor(start, commit)) {
    return failed(`The commits do not start at the commit of \`${base}\` that the run began with.`);
  }

  const agentBody = read(run, 'pr-body.md');
  const title = chooseTitle(issue.title, agentTitle);
  const body = composeBody(agentBody, issue.number, run.url);
  const text = [git.commitMessages(start, commit), title, body].join('\n');
  const refused = refuseChange({ paths: git.changedPaths(start, commit), text }, config);
  if (refused !== null) return failed(refused);

  await push(commit, branch, services);
  const place = `The work is on the branch [\`${branch}\`](${run.repoUrl}/tree/${branch}).`;

  const added = addedLines(git.output(sizeArgs(`${start}...${commit}`, config)));
  if (isTooLarge(added, config)) {
    const reason = `The change adds ${added} lines, and a pull request of the factory must add fewer than ${config.limits.addedLines}. Tests count, and deleted lines and generated files do not. ${place} In a comment, say which part I must do first.`;
    return { status: 'failed', reason, agentText: agentBody };
  }

  // A person can put the issue on hold while the agent works, or while a push waits.
  const held = refuseWork(github.readIssue(issue.number), config);
  if (held !== null) {
    return failed(
      `The work is ready, but I opened no pull request, because this issue ${held}. ${place}`
    );
  }

  const pull = { title, body, head: branch, base };
  const opened = await openAndLook(pull, config.personAsAuthor, services);
  if (typeof opened === 'number') return { status: 'pr_opened', pr: opened };
  services.note(`The factory opened no pull request, because ${opened.tokenFault}.`);
  // This also encodes a bracket, which could end the Markdown link.
  const fields = new URLSearchParams({ expand: '1', title, body: `Closes #${issue.number}` });
  const page = `${run.repoUrl}/compare/${base}...${branch}?${fields}`;
  return {
    status: 'failed',
    reason: `The work is ready, but this project needs a person as the author. ${opened.tokenFault}. ${place} [Open the pull request by hand](${page}). If the token is missing, expired or wrong, set the secret to a fine-grained token that can write the pull requests of this repository.`,
    agentText: agentBody,
  };
}

async function settle(
  result: AgentResult | null,
  issue: Issue,
  run: Run,
  config: ProjectConfig,
  services: Services
): Promise<Outcome> {
  if (result === null) {
    return failed(
      `The worker job ended with status \`${run.workResult}\` and wrote no valid result.`
    );
  }
  if (result.status !== 'ready') return result;
  try {
    return await openPull(issue, result.title, run, config, services);
  } catch (error) {
    services.note(`The publish step stopped: ${(error as Error).message}`);
    return failed(
      `The work was ready, but the factory could not open the pull request. When the push worked, the work is on the branch \`${run.branch}\`. ${KEPT}`
    );
  }
}

/** Turns the files of the work job into a pull request, or into a comment on the issue. */
export async function publish(run: Run, config: ProjectConfig, services: Services): Promise<void> {
  const { github, note } = services;
  const issue = github.readIssue(run.issue);
  if (!isTrusted(issue.author, config)) {
    note(`#${run.issue} is not by a trusted author, so the factory leaves it alone.`);
    return;
  }
  const outcome = await settle(parseResult(read(run, 'result.json')), issue, run, config, services);
  const { label, comment } = reportOutcome(outcome, config.maintainers[0] ?? '', run.url);
  github.setOutcome(issue, label);
  if (comment !== null) github.comment(issue.number, comment);
  note(
    `Finished #${issue.number}: ${outcome.status === 'pr_opened' ? `opened #${outcome.pr}` : outcome.status}.`
  );
}
