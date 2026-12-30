import { LABELS } from './issue.ts';
import { parseFields } from './json.ts';

/** What the agent says at its end, in `.factory/result.json`. */
export type AgentResult =
  | { readonly status: 'ready'; readonly title: string | null }
  | { readonly status: 'blocked'; readonly question: string }
  | { readonly status: 'failed'; readonly reason: string };

export type Outcome =
  | { readonly status: 'pr_opened'; readonly pr: number }
  | Exclude<AgentResult, { status: 'ready' }>;

/** The agent writes the file, so a wrong form is a normal case and not an error. */
export function parseResult(text: string | null): AgentResult | null {
  const result = text === null ? null : parseFields(text);
  const field = (name: string): string | null => {
    const value = result?.[name];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  };
  const question = field('question');
  const reason = field('reason');
  if (result?.status === 'ready') return { status: 'ready', title: field('title') };
  if (result?.status === 'blocked' && question !== null) return { status: 'blocked', question };
  if (result?.status === 'failed' && reason !== null) return { status: 'failed', reason };
  return null;
}

export interface Report {
  readonly label: string;
  readonly comment: string | null;
}

/** A pull request speaks for itself, because GitHub links it on the issue. */
export function reportOutcome(outcome: Outcome, maintainer: string, runUrl: string): Report {
  switch (outcome.status) {
    case 'pr_opened':
      return { label: LABELS.prOpen, comment: null };
    case 'blocked':
      return {
        label: LABELS.blocked,
        comment: `@${maintainer} I need an answer before I can finish this task.\n\n${outcome.question}\n\nAnswer here, then start the worker on this issue again. It reads your answer.`,
      };
    case 'failed':
      return {
        label: LABELS.failed,
        comment: `@${maintainer} I stopped without a pull request. ${outcome.reason}\n\nRun log: ${runUrl}\n\nTo try again, start the worker on this issue again. It reads each comment that you add here.`,
      };
  }
}
