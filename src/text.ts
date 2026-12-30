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
