import type { ProjectConfig } from './config.ts';

/** A check on the newest commit of the pull request, with the result of its last run. */
export interface Check {
  readonly name: string;
  readonly result: 'running' | 'passed' | 'failed';
  /** How many times it ran on this commit. */
  readonly runs: number;
}

export interface PullState {
  readonly checks: readonly Check[];
  /** Names of the checks that fail on the default branch. */
  readonly failingOnBase: readonly string[];
  /** The score of the review of the newest commit, or null while there is none. */
  readonly reviewScore: number | null;
  /** How many fix rounds the pull request had. */
  readonly fixRounds: number;
}

export type Step =
  | { readonly step: 'wait' | 'merge' }
  | { readonly step: 'rerun'; readonly checks: readonly string[] }
  /** Each reason is a full sentence. */
  | { readonly step: 'fix' | 'person'; readonly reasons: readonly string[] };

/** The first run and one more, because a check can fail by chance. */
export const MAX_RUNS = 2;

type Rules = Pick<ProjectConfig, 'requiredChecks' | 'limits'>;

/** Two workflows can have a check with the same name. */
const uniqueNames = (checks: readonly Check[]): readonly string[] => [
  ...new Set(checks.map(({ name }) => name)),
];

/** What an open pull request of the factory needs next. */
export function nextStep(pull: PullState, { requiredChecks, limits }: Rules): Step {
  const checks = pull.checks.filter(({ name }) => requiredChecks.includes(name));
  if (checks.some(({ result }) => result === 'running')) return { step: 'wait' };

  const failed = checks.filter(({ result }) => result === 'failed');
  const again = failed.filter(({ runs }) => runs < MAX_RUNS);
  if (again.length > 0) return { step: 'rerun', checks: uniqueNames(again) };

  const { reviewScore } = pull;
  const minScore = limits.reviewScore;
  const isFromBase = (name: string): boolean => pull.failingOnBase.includes(name);
  const failedNames = uniqueNames(failed);
  const faults = failedNames
    .filter((name) => !isFromBase(name))
    .map((name) => `The check "${name}" fails.`);
  if (minScore !== null && reviewScore !== null && reviewScore < minScore) {
    faults.push(`The review gives ${reviewScore}, and the limit is ${minScore}.`);
  }
  const baseFaults = failedNames
    .filter(isFromBase)
    .map((name) => `The check "${name}" also fails on the default branch.`);
  if (faults.length > 0) {
    return pull.fixRounds < limits.fixRounds
      ? { step: 'fix', reasons: faults }
      : { step: 'person', reasons: [...faults, ...baseFaults] };
  }

  // A review can still start a fix round, so a person does not get the pull request before it.
  if (minScore !== null && reviewScore === null) return { step: 'wait' };
  if (baseFaults.length > 0) return { step: 'person', reasons: baseFaults };

  // This comes after the faults, because a check can need another one to pass before it starts.
  const isMissing = requiredChecks.some((name) => !checks.some((check) => check.name === name));
  if (isMissing) return { step: 'wait' };

  if (requiredChecks.length === 0) {
    const reason = 'The project has no required checks, so nothing shows that the change works.';
    return { step: 'person', reasons: [reason] };
  }
  return { step: 'merge' };
}
