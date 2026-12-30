import { PROJECT_DIR } from '../src/config.ts';

export const SECRETS = ['CLAUDE_CODE_OAUTH_TOKEN', 'FACTORY_APP_PRIVATE_KEY', 'FACTORY_PR_TOKEN'];
export const FILES = [
  `${PROJECT_DIR}/config.json`,
  `${PROJECT_DIR}/notes.md`,
  '.github/workflows/factory.yml',
];
export const RUNNER_BRANCH = 'factory/runner';
export const SWITCH = 'FACTORY_ENABLED';

export const RULESET = {
  name: 'factory runner',
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: [`refs/heads/${RUNNER_BRANCH}`], exclude: [] } },
  rules: ['creation', 'update', 'deletion', 'non_fast_forward'].map((type) => ({ type })),
  bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
};

/** What the project has on GitHub. The files are the ones on its default branch. */
export interface Found {
  readonly secrets: readonly string[];
  readonly files: readonly string[];
  readonly hasRunnerBranch: boolean;
  /** The types of the active rules for the runner branch, from all rulesets. */
  readonly runnerRules: readonly string[];
  /** The value of the variable, or null when it is not there. */
  readonly enabled: string | null;
}

export type Step =
  | { readonly kind: 'secret'; readonly name: string }
  | { readonly kind: 'branch' | 'ruleset' | 'variable' };

export interface Plan {
  readonly steps: readonly Step[];
  /** What only a person can do. */
  readonly notes: readonly string[];
}

export function decide(found: Found): Plan {
  const names = SECRETS.filter((name) => !found.secrets.includes(name));
  const steps: Step[] = names.map((name) => ({ kind: 'secret', name }));
  const notes: string[] = [];
  if (names.includes('FACTORY_PR_TOKEN')) {
    notes.push(
      'By hand: add this project to the repositories of the token in FACTORY_PR_TOKEN, at https://github.com/settings/personal-access-tokens'
    );
  }
  const files = FILES.filter((path) => !found.files.includes(path));
  if (files.length > 0) {
    notes.push(
      `By hand: the default branch does not have ${files.join(', ')}. Copy each one from template/, change its values, and merge it. Then run this command again.`
    );
    return { steps, notes };
  }
  if (!found.hasRunnerBranch) steps.push({ kind: 'branch' });
  if (!RULESET.rules.every(({ type }) => found.runnerRules.includes(type))) {
    steps.push({ kind: 'ruleset' });
  }
  // The last step, because the worker can start after it.
  if (found.enabled === null) steps.push({ kind: 'variable' });
  // A person stops the factory with another value, so it stays.
  else if (found.enabled.toLowerCase() !== 'true') {
    notes.push(`${SWITCH} is not true, so the factory is off.`);
  }
  return { steps, notes };
}

const TITLES = {
  branch: `Make the branch ${RUNNER_BRANCH}`,
  ruleset: `Add the ruleset "${RULESET.name}"`,
  variable: `Set the variable ${SWITCH} to true`,
};

export const titleOf = (step: Step): string =>
  step.kind === 'secret' ? `Set the secret ${step.name}` : TITLES[step.kind];

export const referenceOf = (secret: string): string => `${secret}_REF`;

/**
 * A reference becomes an argument of `op`. So a secret that somebody put there
 * by mistake counts as missing.
 */
export const missingReferences = (steps: readonly Step[], env: NodeJS.ProcessEnv): string[] =>
  steps
    .flatMap((step) => (step.kind === 'secret' ? [referenceOf(step.name)] : []))
    .filter((name) => !env[name]?.startsWith('op://'));
