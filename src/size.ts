import type { ProjectConfig } from './config.ts';
import { excludePathspecs } from './patterns.ts';

/** The arguments of `git diff` that count a change. The agent and the publish step use the same ones. */
export const sizeArgs = (
  range: string,
  { generatedPaths }: Pick<ProjectConfig, 'generatedPaths'>
): string[] => [
  'diff',
  '--shortstat',
  range,
  '--',
  '.',
  ...generatedPaths.flatMap(excludePathspecs),
];

const quoted = (arg: string): string =>
  /^[\w./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", String.raw`'\''`)}'`;

/** The same count as a command for the agent. */
export const sizeCommand = (range: string, config: Pick<ProjectConfig, 'generatedPaths'>): string =>
  ['git', ...sizeArgs(range, config)].map(quoted).join(' ');

const SHORTSTAT =
  /^ \d+ files? changed(?:, (?<added>\d+) insertions?\(\+\))?(?:, \d+ deletions?\(-\))?\n?$/;

/** Git prints nothing for no change, and leaves out a count of zero. */
export function addedLines(shortstat: string): number {
  if (shortstat === '') return 0;
  const match = SHORTSTAT.exec(shortstat);
  if (match === null) throw new Error(`Git gave no size: ${JSON.stringify(shortstat)}`);
  return Number(match.groups?.added ?? 0);
}

export const isTooLarge = (added: number, { limits }: Pick<ProjectConfig, 'limits'>): boolean =>
  added >= limits.addedLines;
