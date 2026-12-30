import type { ProjectConfig } from './config.ts';
import { matches } from './patterns.ts';

/**
 * The files that decide what CI, the reviewers and the next agent do, in every
 * project. A branch runs its own copy of the workflow files, and an agent that
 * starts on a branch loads the agent settings of that branch. Git attributes
 * can hide a file from the diff that a reviewer reads, and the code owners
 * decide who must review it.
 */
export const ALWAYS_REFUSED: readonly string[] = [
  '.github/',
  '**/.claude/',
  '**/.mcp.json',
  '**/.gitattributes',
  '**/CODEOWNERS',
  '.factory/',
];

export interface Change {
  /** Each path that the change adds, edits, deletes or renames, under the old and the new name. */
  readonly paths: readonly string[];
  /** The commit messages, and the title and the body of the pull request. */
  readonly text: string;
}

const NAMED = 10;
const MAX_NAME = 200;

/**
 * The agent chooses the name of a file, and the App posts it. A backtick or a
 * new line would end the code marks, and the rest would look like words of the App.
 */
const asCode = (path: string): string =>
  `\`${path.slice(0, MAX_NAME).replace(/[\p{C}\p{Zl}\p{Zp}`]/gu, '?')}\``;

type Rules = Pick<ProjectConfig, 'refusedPaths' | 'refusedText'>;

/** Why the factory does not publish the change, or null when it may. */
export function refuseChange({ paths, text }: Change, rules: Rules): string | null {
  const patterns = [...ALWAYS_REFUSED, ...rules.refusedPaths];
  const refused = paths.filter((path) => patterns.some((pattern) => matches(path, pattern)));
  if (refused.length > 0) {
    const named = refused.slice(0, NAMED).map(asCode);
    const more = refused.length - named.length;
    const list = [...named, ...(more > 0 ? [`${more} more`] : [])].join(', ');
    return `The change edits ${list}. The factory does not publish changes to these files, so a person must make that part.`;
  }
  const lowerCase = text.toLowerCase();
  const found = rules.refusedText.find((entry) => lowerCase.includes(entry.toLowerCase()));
  return found === undefined
    ? null
    : `The commits or the text of the pull request contain \`${found}\`. This project does not let the factory publish that text.`;
}
