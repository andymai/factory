import { stripVTControlCharacters } from 'node:util';

/** Enough for the summary of a test run, and short enough for the agent to read in one piece. */
const MAX_LOG = 10_000;
const MAX_HALF_LINE = 500;

/** GitHub puts the time before each line of a log. */
const LOG_TIME = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm;

/**
 * The part of a log that shows why a job failed. The runner cleans up at the
 * end of each job, so the text stops there, unless the cleanup has an error.
 */
export function endOfLog(log: string): string {
  const text = stripVTControlCharacters(log).replaceAll('\r\n', '\n').replace(LOG_TIME, '');
  const cleanup = text.indexOf('\nPost job cleanup.', text.lastIndexOf('##[error]'));
  const all = text.slice(0, cleanup === -1 ? undefined : cleanup).trimEnd();
  if (all.length <= MAX_LOG) return all;
  const end = all.slice(-MAX_LOG).replace(/^[\uDC00-\uDFFF]/, '');
  // A half line goes away only when it is short, because a long one can have the reason.
  const firstLine = end.indexOf('\n') + 1;
  return firstLine <= MAX_HALF_LINE ? end.slice(firstLine) : end;
}

/** GitHub takes 65,536 characters in a text. A quote can add two to each character, so this fits. */
const MAX_TEXT = 20_000;

/**
 * Makes a text of the agent short enough for GitHub, and says where the rest is.
 * The note comes first, because an open comment in the text hides what follows.
 * The cut never leaves the first half of a character that has two.
 */
export const cutText = (text: string): string =>
  text.length <= MAX_TEXT
    ? text
    : `The factory cut this text. For 7 days, all of it is in the \`factory-work\` artifact of the run.\n\n${text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '')}`;
