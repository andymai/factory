import { agentArguments, workerPrompt } from './agent.ts';
import { buildBrief } from './brief.ts';
import type { Project } from './config.ts';
import { buildFixBrief, refuseFix } from './fix.ts';
import type { GitHub } from './github.ts';
import { holdReason, issueOfBranch, refuseWork, type Issue } from './issue.ts';

export interface Preparation {
  /** The files of `.factory/`, which the agent and its reviewers read. */
  readonly files: Readonly<Record<string, string>>;
  /** What the later steps of the workflow need. */
  readonly outputs: Readonly<Record<string, string>>;
}

export interface Start {
  readonly template: string;
  readonly base: string;
  readonly branch: string;
}

function stopFor(reason: string | null, { number }: Issue): void {
  if (reason !== null) {
    throw new Error(`The factory does not start on #${number}, because it ${reason}.`);
  }
}

/** Decides if the worker may start on the issue, and gives it all that it needs. */
export function prepare(issue: Issue, project: Project, start: Start): Preparation {
  stopFor(refuseWork(issue, project.config), issue);
  return prepareRun(buildBrief(issue, project.config), project, start);
}

/** The same for a pull request of the factory, which has open findings. */
export function prepareFix(
  pull: Issue,
  project: Project,
  start: Start,
  github: Pick<GitHub, 'readIssue' | 'readPull'>
): Preparation {
  const { config } = project;
  const details = github.readPull(pull.number);
  stopFor(refuseFix(pull, details, config), pull);
  const issue = github.readIssue(issueOfBranch(details.branch) ?? 0);
  stopFor(issue.isOpen ? holdReason(issue, config) : 'is closed', issue);
  const brief = buildFixBrief(pull, details, issue, config);
  stopFor(brief === null ? 'has no open review comment and no comment to read' : null, pull);
  return prepareRun(brief ?? '', project, start);
}

function prepareRun(brief: string, project: Project, start: Start): Preparation {
  const { config, notes } = project;
  return {
    files: { 'brief.md': brief, 'notes.md': `${notes}\n` },
    outputs: {
      branch: start.branch,
      node: config.node ?? '',
      setup: config.setup.join('\n'),
      prompt: workerPrompt(start.template, project, start.base),
      claude_args: agentArguments(config),
      bot_id: String(config.app.userId),
      bot_name: config.app.login,
    },
  };
}
