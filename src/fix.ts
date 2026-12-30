import { buildBrief } from './brief.ts';
import type { ProjectConfig } from './config.ts';
import { holdReason, isTrusted, issueOfBranch, normalizeLogin } from './issue.ts';
import type { Comment, Issue } from './issue.ts';

/** A comment on a line of the change, or an answer to one. */
export interface ReviewComment extends Comment {
  readonly id: number;
  /** The first comment of the thread, or null when this is the first one. */
  readonly replyTo: number | null;
  readonly path: string;
  /** Null when a later commit changed the line, or when the comment is on the whole file. */
  readonly line: number | null;
}

/** What a pull request has on top of an issue. */
export interface PullDetails {
  readonly branch: string;
  readonly isFork: boolean;
  /** The text that a review has next to its comments on lines. */
  readonly reviews: readonly Comment[];
  readonly reviewComments: readonly ReviewComment[];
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

/** A stranger can ask a review bot to say something, so its comments after theirs stay out. */
function readableComments(thread: readonly ReviewComment[], config: ProjectConfig) {
  const stranger = thread.findIndex((comment) => !isReadable(comment, config));
  return thread.filter(
    ({ author }, index) =>
      isTrusted(author, config) ||
      (config.reviewers.includes(author) && (stranger === -1 || index < stranger))
  );
}

function openThreads(comments: readonly ReviewComment[], config: ProjectConfig) {
  const threads = Map.groupBy(comments, ({ id, replyTo }) => replyTo ?? id);
  return [...threads.values()]
    .filter((thread) => isOpen(thread, config))
    .map((thread) => readableComments(thread, config))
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

/** The task of a fix round, or null when nothing is open on the pull request. */
export function buildFixBrief(
  pull: Issue,
  { branch, reviews, reviewComments }: PullDetails,
  issue: Issue,
  config: ProjectConfig
): string | null {
  const threads = openThreads(reviewComments, config);
  const comments = [
    ...reviews.filter((review) => isReadable(review, config)),
    ...pull.comments.filter(({ author }) => isTrusted(author, config)),
  ].toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (threads.length + comments.length === 0) return null;
  return [
    `# Open findings of pull request #${pull.number}: ${pull.title}`,
    `Source: ${pull.url}. Its commits are on \`origin/${branch}\`. Text from other people is left out on purpose, and this brief does not name the checks that failed. Task #${issue.number} at the end is the issue that the pull request closes.`,
    ...(threads.length > 0 ? ['## Review comments without an answer'] : []),
    ...threads.map(showThread),
    ...(comments.length > 0 ? ['## Comments'] : []),
    ...comments.map((comment) => showComment('###', comment)),
    buildBrief(issue, config),
  ].join('\n\n');
}
