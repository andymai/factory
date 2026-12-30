import { PROJECT_DIR } from '../src/config.ts';

export const SECRETS = ['CLAUDE_CODE_OAUTH_TOKEN', 'FACTORY_APP_PRIVATE_KEY', 'FACTORY_PR_TOKEN'];
export const CONFIG_FILE = `${PROJECT_DIR}/config.json`;
export const NOTES_FILE = `${PROJECT_DIR}/notes.md`;
export const WORKFLOW_FILE = '.github/workflows/factory.yml';
export const FILES = [CONFIG_FILE, NOTES_FILE, WORKFLOW_FILE];
export const RUNNER_BRANCH = 'factory/runner';
/** The branch of the pull request that adds the files. */
export const SETUP_BRANCH = 'factory/setup';
export const SWITCH = 'FACTORY_ENABLED';

export const RULESET = {
  name: 'factory runner',
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: [`refs/heads/${RUNNER_BRANCH}`], exclude: [] } },
  rules: ['creation', 'update', 'deletion', 'non_fast_forward'].map((type) => ({ type })),
  bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
};

interface Actor {
  readonly actor_id: number | null;
  readonly actor_type: string;
}

/** GitHub gives no actors to a person who cannot change the ruleset. */
export const isAdminOnly = (actors: readonly Actor[] | null): boolean =>
  actors?.every(
    ({ actor_id, actor_type }) =>
      actor_type === 'OrganizationAdmin' ||
      RULESET.bypass_actors.some((it) => it.actor_id === actor_id && it.actor_type === actor_type)
  ) ?? false;

/** What the project has on GitHub. The files are the ones on its default branch. */
export interface Found {
  readonly secrets: readonly string[];
  readonly files: readonly string[];
  /** With the link of its open pull request. Null when the branch is not there. */
  readonly setupBranch: { readonly pull: string | null } | null;
  readonly hasRunnerBranch: boolean;
  /** The types of the active rules for the runner branch that only an admin can go around. */
  readonly runnerRules: readonly string[];
  /** The value of the variable, or null when it is not there. */
  readonly enabled: string | null;
}

export type Step =
  | { readonly kind: 'secret'; readonly name: string }
  | { readonly kind: 'pull'; readonly files: readonly string[] }
  | { readonly kind: 'branch' | 'ruleset' | 'variable' };

export interface Plan {
  readonly steps: readonly Step[];
  /** What only a person can do. */
  readonly notes: readonly string[];
}

export function decide(found: Found, replaceSecrets = false): Plan {
  const names = SECRETS.filter((name) => replaceSecrets || !found.secrets.includes(name));
  const steps: Step[] = names.map((name) => ({ kind: 'secret', name }));
  const notes: string[] = [];
  if (names.includes('FACTORY_PR_TOKEN')) {
    notes.push(
      'By hand: add this project to the repositories of the token in FACTORY_PR_TOKEN, at https://github.com/settings/personal-access-tokens'
    );
  }
  const files = FILES.filter((path) => !found.files.includes(path));
  if (files.length > 0) {
    if (found.setupBranch === null) steps.push({ kind: 'pull', files });
    notes.push(
      found.setupBranch !== null && found.setupBranch.pull === null
        ? `By hand: the branch ${SETUP_BRANCH} has no open pull request. Delete the branch, and run this command again.`
        : `By hand: do what the text of ${found.setupBranch?.pull ?? 'the pull request'} says, and merge it. Then run this command again.`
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

export function titleOf(step: Step): string {
  if (step.kind === 'secret') return `Set the secret ${step.name}`;
  if (step.kind === 'pull') return `Open a pull request with ${step.files.join(', ')}`;
  return TITLES[step.kind];
}

export const referenceOf = (secret: string): string => `${secret}_REF`;

/** Has the name of the App in its link, `https://github.com/apps/<name>`. */
export const APP_VARIABLE = 'FACTORY_APP';

/**
 * Each value becomes an argument of `op` or `gh`. So a secret that somebody put
 * there by mistake counts as missing.
 */
export const missingVariables = (steps: readonly Step[], env: NodeJS.ProcessEnv): string[] =>
  steps.flatMap((step) => {
    if (step.kind === 'secret') {
      const name = referenceOf(step.name);
      return env[name]?.startsWith('op://') ? [] : [name];
    }
    const needsApp = step.kind === 'pull' && step.files.includes(CONFIG_FILE);
    return needsApp && !/^[a-z\d-]+$/i.test(env[APP_VARIABLE] ?? '') ? [APP_VARIABLE] : [];
  });
