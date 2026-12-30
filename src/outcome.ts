import { LABELS } from './issue.ts';
import { parseFields } from './json.ts';
import { cutText } from './text.ts';

/** What the agent says at its end, in `.factory/result.json`. */
export type AgentResult =
  | Ready
  | { readonly status: 'blocked'; readonly question: string }
  | Failure;

export interface Ready {
  readonly status: 'ready';
  readonly title: string | null;
  /** What the agent says about each finding of a fix round. */
  readonly answers: string | null;
}

export interface Failure {
  readonly status: 'failed';
  readonly reason: string;
  /** Words of the agent that belong to the reason. */
  readonly agentText?: string | null;
}

export type Outcome =
  | { readonly status: 'pr_opened'; readonly pr: number }
  /** What the factory did in a fix round, in full sentences. */
  | { readonly status: 'fixed'; readonly done: string; readonly answers: string | null }
  | Exclude<AgentResult, Ready>;

/** The agent writes the file, so a wrong form is a normal case and not an error. */
export function parseResult(text: string | null): AgentResult | null {
  const result = text === null ? null : parseFields(text);
  const field = (name: string): string | null => {
    const value = result?.[name];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  };
  const question = field('question');
  const reason = field('reason');
  if (result?.status === 'ready') {
    return { status: 'ready', title: field('title'), answers: field('answers') };
  }
  if (result?.status === 'blocked' && question !== null) return { status: 'blocked', question };
  if (result?.status === 'failed' && reason !== null) {
    return { status: 'failed', reason: 'The agent gives this reason:', agentText: reason };
  }
  return null;
}

export interface Report {
  readonly label: string;
  readonly comment: string | null;
}

/**
 * The App posts the comment, so a reader must see which words are the agent's.
 * Text in the repository can steer the agent, also to ask for a secret.
 */
const quote = (text: string): string => cutText(text.trim()).replace(/^/gm, '> ');

/** A pull request speaks for itself, because GitHub links it on the issue. */
export function reportOutcome(
  outcome: Outcome,
  maintainer: string,
  runUrl: string,
  place: 'issue' | 'pull request' = 'issue'
): Report {
  switch (outcome.status) {
    case 'fixed': {
      const answers =
        outcome.answers === null
          ? 'The agent gave no answer to the findings.'
          : `The agent gives these answers:\n\n${quote(outcome.answers)}`;
      return { label: LABELS.prOpen, comment: `${outcome.done} ${answers}\n\nRun log: ${runUrl}` };
    }
    case 'pr_opened':
      return { label: LABELS.prOpen, comment: null };
    case 'blocked':
      return {
        label: LABELS.blocked,
        comment: `@${maintainer} I need an answer before I can finish this task.\n\n${quote(outcome.question)}\n\nAnswer here, then start the worker on this ${place} again. It reads your answer.`,
      };
    case 'failed':
      return {
        label: LABELS.failed,
        comment: `@${maintainer} I stopped ${place === 'issue' ? 'without a pull request' : 'this fix round'}. ${outcome.reason}${outcome.agentText ? `\n\n${quote(outcome.agentText)}` : ''}\n\nRun log: ${runUrl}\n\nTo try again, start the worker on this ${place} again. It reads each comment that you add here.`,
      };
  }
}
