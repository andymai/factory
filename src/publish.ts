import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig } from './config.ts';
import { refuseFix } from './fix.ts';
import type { Git } from './git.ts';
import type { GitHub, NewPull, PullEdit } from './github.ts';
import { isTrusted, issueOfBranch, refuseTask, refuseWork, type Issue } from './issue.ts';
import { parseResult, reportOutcome, type Outcome, type Ready } from './outcome.ts';
import type { AgentResult } from './outcome.ts';
import { chooseTitle, composeBody } from './pull.ts';
import { refuseChange } from './refusal.ts';
import { addedLines, isTooLarge, sizeArgs } from './size.ts';

export interface Run {
  /** The number of an issue, or of a pull request for a fix round. */
  readonly issue: number;
  /** The files that the work job left: the result, the text of the pull request and the bundle. */
  readonly folder: string;
  readonly branch: string;
  /** The commit of the default branch that the run started from. */
  readonly start: string;
  /** The last commit of the pull request when a fix round started, or null for an issue. */
  readonly pullHead: string | null;
  readonly base: string;
  /** How the work job ended, as GitHub says it. */
  readonly workResult: string;
  readonly url: string;
  readonly repoUrl: string;
}

export interface Services {
  readonly github: Pick<
    GitHub,
    'readIssue' | 'readPull' | 'setOutcome' | 'comment' | 'openPull' | 'editPull'
  >;
  readonly git: Git;
  readonly note: (line: string) => void;
  readonly wait: (ms: number) => Promise<void>;
}

const PUSH_ATTEMPTS = 3;
const OPEN_ATTEMPTS = 3;
const KEPT = 'For 7 days, the commits are in the `factory-work` artifact of the run.';

const failed = (reason: string, agentText: string | null = null): Outcome => ({
  status: 'failed',
  reason,
  agentText,
});

function read(run: Run, file: string): string | null {
  const path = join(run.folder, file);
  return statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : null;
}

/** GitHub can answer a push with an error, and take the same push seconds later. */
async function push(
  commit: string,
  branch: string,
  { git, note, wait }: Services,
  expected?: string
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      git.push(commit, branch, expected);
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

/** Why the commits after `from`, or the text of the pull request, must not go to GitHub. */
function refuseCommits(
  commit: string,
  from: { readonly commit: string; readonly branch: string },
  pullText: readonly string[],
  { start, base }: Run,
  config: ProjectConfig,
  git: Git
): string | null {
  if (!git.isAncestor(start, 'HEAD')) {
    return `The history of \`${base}\` changed during the run, and the commit that the run began with is not in it.`;
  }
  if (!git.isAncestor(from.commit, commit)) {
    return `The commits do not start at the commit of \`${from.branch}\` that the run began with.`;
  }
  const text = [git.commitMessages(from.commit, commit), ...pullText].join('\n');
  return refuseChange({ paths: git.changedPaths(from.commit, commit), text }, config);
}

/** Counts all lines that the pull request adds, also the ones of earlier runs. */
function refuseSize(commit: string, run: Run, config: ProjectConfig, git: Git): string | null {
  const added = addedLines(git.output(sizeArgs(`${run.start}...${commit}`, config)));
  return isTooLarge(added, config)
    ? `The change adds ${added} lines, and a pull request of the factory must add fewer than ${config.limits.addedLines}. Tests count, and deleted lines and generated files do not.`
    : null;
}

/**
 * GitHub takes a workflow file from the App only when another branch has the same file. When the
 * default branch gets a new one during the run, no branch has the file of the agent's commits.
 */
function withNewWorkflows(
  commit: string,
  { start, branch }: Run,
  { app }: ProjectConfig,
  { git, note }: Services
): string | null {
  // A new merge would be a different commit, so GitHub would refuse it after an earlier attempt.
  const ref = `refs/remotes/origin/${branch}`;
  const pushed = git.output(['for-each-ref', '--format=%(objectname)', ref]).trim();
  if (pushed !== '' && git.isAncestor(commit, pushed)) return pushed;
  const changed = git.output(['diff', '--name-only', start, 'HEAD', '--', '.github/workflows']);
  if (changed === '') return commit;
  const email = `${app.userId}+${app.login}@users.noreply.github.com`;
  try {
    return git.merge(commit, 'HEAD', { name: app.login, email });
  } catch (error) {
    note(`The factory did not merge the default branch: ${(error as Error).message}`);
    return null;
  }
}

async function openPull(
  issue: Issue,
  { title: agentTitle }: Ready,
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

  const agentBody = read(run, 'pr-body.md');
  const title = chooseTitle(issue.title, agentTitle);
  const body = composeBody(agentBody, issue.number, run.url);
  const from = { commit: start, branch: base };
  const refused = refuseCommits(commit, from, [title, body], run, config, git);
  if (refused !== null) return failed(refused);

  const pushable = withNewWorkflows(commit, run, config, services);
  if (pushable === null) {
    return failed(
      `A workflow file changed on \`${base}\` during the run. GitHub takes the work only together with this change, and the two do not merge. ${KEPT}`,
      agentBody
    );
  }
  await push(pushable, branch, services);
  const place = `The work is on the branch [\`${branch}\`](${run.repoUrl}/tree/${branch}).`;

  const tooLarge = refuseSize(commit, run, config, git);
  if (tooLarge !== null) {
    const reason = `${tooLarge} ${place} In a comment, say which part I must do first.`;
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

/** Puts the commits of a fix round on the branch of its pull request. */
async function updatePull(
  pull: Issue,
  { title: agentTitle, answers }: Ready,
  run: Run,
  config: ProjectConfig,
  services: Services
): Promise<Outcome> {
  const { git, github, note } = services;
  const { pullHead } = run;
  const refuse = (reason: string): Outcome =>
    failed(`${reason} I pushed nothing. ${KEPT}`, answers);
  if (pullHead === null) {
    return refuse('The work job did not say at which commit of the pull request it began.');
  }
  const details = github.readPull(pull.number);
  const { branch } = details;
  const heldPull = refuseFix(pull, details, config);
  if (heldPull !== null) return refuse(`This pull request ${heldPull}.`);
  const issue = github.readIssue(issueOfBranch(branch) ?? 0);
  const heldIssue = refuseTask(issue, config);
  if (heldIssue !== null) return refuse(`The issue #${issue.number} ${heldIssue}.`);

  const bundle = join(run.folder, 'work.bundle');
  if (!existsSync(bundle)) {
    // The bundle also has the older commits of the pull request, so each good run has one.
    return failed('The run did not save the commits of the agent. I pushed nothing.', answers);
  }
  const commit = git.fetchBundle(bundle);
  const hasCommits = commit !== pullHead;
  // Only what the agent changes, so the words of a person stay as they are.
  const title = chooseTitle(pull.title, agentTitle);
  const agentBody = read(run, 'pr-body.md')?.trim();
  const edit: PullEdit = {
    ...(title === pull.title ? {} : { title }),
    ...(agentBody
      ? { body: composeBody(agentBody, issue.number, run.url, 'wrote this text') }
      : {}),
  };
  const texts = Object.values(edit);
  const refused =
    refuseCommits(commit, { commit: pullHead, branch }, texts, run, config, git) ??
    (hasCommits ? refuseSize(commit, run, config, git) : null);
  if (refused !== null) return refuse(refused);

  if (hasCommits) await push(commit, branch, services, pullHead);
  let done = hasCommits
    ? `I pushed [\`${commit.slice(0, 7)}\`](${run.repoUrl}/commit/${commit}) to this pull request.`
    : 'I pushed nothing, because the agent made no commit.';
  if (texts.length > 0) {
    try {
      github.editPull(pull.number, edit);
      done += ' I corrected its title or its text.';
    } catch (error) {
      note(`The factory did not edit the pull request: ${(error as Error).message}`);
      done += ' GitHub did not take its new title or text.';
    }
  }
  return { status: 'fixed', done, answers };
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
    const finish = issue.isPullRequest ? updatePull : openPull;
    return await finish(issue, result, run, config, services);
  } catch (error) {
    services.note(`The publish step stopped: ${(error as Error).message}`);
    const state = issue.isPullRequest
      ? 'the factory could not finish. A push fails when the branch moved while the agent worked. When the push worked, the commits are on the branch of this pull request.'
      : `the factory could not open the pull request. When the push worked, the work is on the branch \`${run.branch}\`.`;
    return failed(`The work was ready, but ${state} ${KEPT}`, result.answers);
  }
}

/** Turns the files of the work job into a pull request, a fix of an open one, or a comment. */
export async function publish(run: Run, config: ProjectConfig, services: Services): Promise<void> {
  const { github, note } = services;
  const issue = github.readIssue(run.issue);
  if (!isTrusted(issue.author, config)) {
    note(`#${run.issue} is not by a trusted author, so the factory leaves it alone.`);
    return;
  }
  const outcome = await settle(parseResult(read(run, 'result.json')), issue, run, config, services);
  const place = issue.isPullRequest ? 'pull request' : 'issue';
  const { label, comment } = reportOutcome(outcome, config.maintainers[0] ?? '', run.url, place);
  // The labels say where an issue is, and a fix round does not change that.
  if (!issue.isPullRequest) github.setOutcome(issue, label);
  if (comment !== null) github.comment(issue.number, comment);
  note(
    `Finished #${issue.number}: ${outcome.status === 'pr_opened' ? `opened #${outcome.pr}` : outcome.status}.`
  );
}
