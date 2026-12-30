import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../test/workflows.ts';
import { decide, FILES, missingReferences, RULESET, SECRETS, type Found } from './plan.ts';

const COMPLETE: Found = {
  secrets: SECRETS,
  files: FILES,
  hasRunnerBranch: true,
  runnerRules: ['required_signatures', ...RULESET.rules.map(({ type }) => type)],
  enabled: 'true',
};
const NEW: Found = {
  secrets: [],
  files: [],
  hasRunnerBranch: false,
  runnerRules: [],
  enabled: null,
};
const secretSteps = SECRETS.map((name) => ({ kind: 'secret', name }));

describe('decide', () => {
  it('sets only the secrets before the files are merged, and names the files', () => {
    const { steps, notes } = decide({ ...NEW, files: FILES.slice(0, 1) });
    expect(steps).toEqual(secretSteps);
    const link = 'https://github.com/settings/personal-access-tokens';
    const missing = `does not have ${FILES.slice(1).join(', ')}.`;
    expect(notes).toEqual([link, missing].map((text) => expect.stringContaining(text)));
  });

  it('turns the factory on last, after the files are merged', () => {
    const { steps, notes } = decide({ ...NEW, secrets: SECRETS, files: FILES });
    expect(steps.map(({ kind }) => kind)).toEqual(['branch', 'ruleset', 'variable']);
    expect(notes).toEqual([]);
  });

  it('finds nothing to do in a complete project', () => {
    expect(decide(COMPLETE)).toEqual({ steps: [], notes: [] });
    // GitHub compares text in a condition without its case.
    expect(decide({ ...COMPLETE, enabled: 'True' })).toEqual({ steps: [], notes: [] });
  });

  it.each([
    ['secret', { secrets: SECRETS.slice(1) }, { kind: 'secret', name: SECRETS[0] }],
    ['branch', { hasRunnerBranch: false }, { kind: 'branch' }],
    ['ruleset', { runnerRules: ['deletion', 'non_fast_forward'] }, { kind: 'ruleset' }],
    ['variable', { enabled: null }, { kind: 'variable' }],
  ])('adds only the %s when the rest is there', (_name, change, step) => {
    expect(decide({ ...COMPLETE, ...change }).steps).toEqual([step]);
  });

  it.each(['false', ''])(
    'does not turn on a factory that a person stopped with "%s"',
    (enabled) => {
      const { steps, notes } = decide({ ...COMPLETE, enabled });
      expect(steps).toEqual([]);
      expect(notes).toEqual([expect.stringContaining('the factory is off')]);
    }
  );
});

describe('missingReferences', () => {
  it('names each one that the steps need, also one with a secret in place of a reference', () => {
    const env = { CLAUDE_CODE_OAUTH_TOKEN_REF: 'op://a/b/c', FACTORY_PR_TOKEN_REF: 'a-token' };
    const missing = missingReferences(decide(NEW).steps, env);
    expect(missing).toEqual(['FACTORY_APP_PRIVATE_KEY_REF', 'FACTORY_PR_TOKEN_REF']);
    expect(missingReferences([{ kind: 'branch' }], {})).toEqual([]);
  });
});

it('has the ruleset of the docs', () => {
  const docs = readFileSync(join(ROOT, 'docs/project-files.md'), 'utf8');
  expect(JSON.parse(/<<'EOF'\n([^]*?)\nEOF/.exec(docs)?.[1] ?? '')).toEqual(RULESET);
});
