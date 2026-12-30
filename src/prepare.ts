import { agentArguments, workerPrompt } from './agent.ts';
import { buildBrief } from './brief.ts';
import type { Project } from './config.ts';
import { refuseWork, type Issue } from './issue.ts';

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

/** Decides if the worker may start on the issue, and gives it all that it needs. */
export function prepare(issue: Issue, project: Project, start: Start): Preparation {
  const { config, notes } = project;
  const reason = refuseWork(issue, config);
  if (reason !== null) {
    throw new Error(`The factory does not start on #${issue.number}, because it ${reason}.`);
  }
  return {
    files: { 'brief.md': buildBrief(issue, config), 'notes.md': `${notes}\n` },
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
