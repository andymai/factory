import { stripVTControlCharacters } from 'node:util';

/** Enough for the summary of a test run, and short enough for the agent to read in one piece. */
const MAX_LOG = 10_000;

/** GitHub puts the time before each line of a log. */
const LOG_TIME = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm;

/**
 * The part of a log that shows why a job failed. The steps that clean up come
 * after the failed step, so the text ends at the last error.
 */
export function endOfLog(log: string): string {
  const text = stripVTControlCharacters(log).replaceAll('\r\n', '\n').replace(LOG_TIME, '');
  const error = text.lastIndexOf('##[error]');
  const stop = error === -1 ? -1 : text.indexOf('\n', error);
  const all = text.slice(0, stop === -1 ? undefined : stop).trimEnd();
  if (all.length <= MAX_LOG) return all;
  const end = all.slice(-MAX_LOG);
  return end.slice(end.indexOf('\n') + 1);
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
