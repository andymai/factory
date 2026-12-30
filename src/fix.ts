import { buildBrief } from './brief.ts';
import type { ProjectConfig } from './config.ts';
import { holdReason, isTrusted, issueOfBranch, normalizeLogin } from './issue.ts';
import type { Comment, Issue } from './issue.ts';
import { endOfLog } from './text.ts';

/** A comment on a line of the change, or an answer to one. */
export interface ReviewComment extends Comment {
  readonly id: number;
  /** The first comment of the thread, or null when this is the first one. */
  readonly replyTo: number | null;
  readonly path: string;
  /** Null when a later commit changed the line, or when the comment is on the whole file. */
  readonly line: number | null;
}

/** A check that failed on the newest commit of the pull request. */
export interface FailedCheck {
  readonly id: number;
  readonly name: string;
}

/** The log is null when the agent must not read it, or when GitHub does not give it. */
export interface CheckLog {
  readonly name: string;
  readonly log: string | null;
}

/** What a pull request has on top of an issue. */
export interface PullDetails {
  readonly branch: string;
  readonly isFork: boolean;
  /** The text that a review has next to its comments on lines. */
  readonly reviews: readonly Comment[];
  readonly reviewComments: readonly ReviewComment[];
  readonly failedChecks: readonly FailedCheck[];
}

/** Completes a sentence that starts with the pull request: why the worker must not start on it. */
export function refuseFix(
  pull: Issue,
  { branch, isFork }: Pick<PullDetails, 'branch' | 'isFork'>,
  config: ProjectConfig
): string | null {
  if (!pull.isOpen) return 'is closed';
  if (isFork || issueOfBranch(branch) === null) return 'is not from a branch of the factory';
  if (!isTrusted(pull.author, config)) return 'is not by a trusted author';
  return holdReason(pull, config);
}

const isReadable = ({ author }: Comment, config: ProjectConfig): boolean =>
  isTrusted(author, config) || config.reviewers.includes(author);

/**
 * Only the App closes a thread. An answer of a maintainer can ask for a change,
 * and an answer of a stranger must not hide a finding.
 */
const isOpen = (thread: readonly ReviewComment[], config: ProjectConfig): boolean =>
  thread.findLast((comment) => isReadable(comment, config))?.author !== config.app.login;

/** A stranger can ask a review bot for an answer and then delete the question, so answers stay out. */
const isShown = (comment: ReviewComment, config: ProjectConfig): boolean =>
  comment.replyTo === null ? isReadable(comment, config) : isTrusted(comment.author, config);

function openThreads(comments: readonly ReviewComment[], config: ProjectConfig) {
  const threads = Map.groupBy(comments, ({ id, replyTo }) => replyTo ?? id);
  return [...threads.values()]
    .filter((thread) => isOpen(thread, config))
    .map((thread) => thread.filter((comment) => isShown(comment, config)))
    .filter((thread) => thread.length > 0);
}

const showComment = (level: string, { author, body, createdAt }: Comment): string =>
  `${level} ${normalizeLogin(author)}, ${createdAt}\n\n${body.trim()}`;

function showThread(thread: readonly ReviewComment[]): string {
  const [first] = thread;
  const line = first?.line ? `, line ${first.line}` : '';
  const comments = thread.map((comment) => showComment('####', comment));
  return [`### \`${first?.path}\`${line}`, ...comments].join('\n\n');
}

/**
 * A log can show text of the person who started the run, for example of a
 * review by a stranger. So each person who started it must be trusted.
 */
export function readCheckLogs(
  failed: readonly FailedCheck[],
  config: ProjectConfig,
  github: {
    readonly startersOf: (check: number) => readonly string[];
    readonly readLog: (check: number) => string | null;
  }
): readonly CheckLog[] {
  return failed
    .filter(({ name }) => config.requiredChecks.includes(name))
    .map(({ id, name }) => {
      const starters = github.startersOf(id);
      const isReadableLog =
        starters.length > 0 && starters.every((starter) => isTrusted(starter, config));
      return { name, log: isReadableLog ? github.readLog(id) : null };
    });
}

function showCheck({ name, log }: CheckLog): string {
  if (log === null) {
    return `### ${name}\n\nIts log is not here, because GitHub did not give it, or because a person who is not trusted started the run.`;
  }
  const end = endOfLog(log);
  const ticks = (end.match(/`+/g) ?? []).map((run) => run.length);
  const fence = '`'.repeat(Math.max(2, ...ticks) + 1);
  return `### ${name}\n\nThe end of its log:\n\n${fence}\n${end}\n${fence}`;
}

/** The task of a fix round, or null when nothing is open on the pull request. */
export function buildFixBrief(
  pull: Issue,
  { branch, reviews, reviewComments }: PullDetails,
  checks: readonly CheckLog[],
  issue: Issue,
  config: ProjectConfig
): string | null {
  const threads = openThreads(reviewComments, config);
  const comments = [
    ...reviews.filter((review) => isReadable(review, config)),
    ...pull.comments.filter(({ author }) => isTrusted(author, config)),
  ].toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (threads.length + checks.length + comments.length === 0) return null;
  return [
    `# Open findings of pull request #${pull.number}: ${pull.title}`,
    `Source: ${pull.url}. Its commits are on \`origin/${branch}\`. Text from other people is left out on purpose. Task #${issue.number} at the end is the issue that the pull request closes.`,
    ...(threads.length > 0 ? ['## Review comments without an answer'] : []),
    ...threads.map(showThread),
    ...(checks.length > 0 ? ['## Required checks that failed'] : []),
    ...checks.map(showCheck),
    ...(comments.length > 0 ? ['## Comments'] : []),
    ...comments.map((comment) => showComment('###', comment)),
    buildBrief(issue, config),
  ].join('\n\n');
}
