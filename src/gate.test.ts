import { describe, expect, it } from 'vitest';
import { aConfig } from '../test/fixtures.ts';
import { nextStep, type Check, type PullState } from './gate.ts';

const limits = { ...aConfig().limits, fixRounds: 2, reviewScore: 4 };
const config = aConfig({ requiredChecks: ['Build', 'Test'], limits });

const aCheck = (name: string, fields: Partial<Check> = {}): Check => ({
  name,
  result: 'passed',
  runs: 1,
  ...fields,
});
const build = aCheck('Build');
const running = aCheck('Test', { result: 'running' });
const failedOnce = aCheck('Test', { result: 'failed' });
const failedTwice = aCheck('Test', { result: 'failed', runs: 2 });

/** Ready to merge, except for the given fields. */
const aPull = (fields: Partial<PullState> = {}): PullState => ({
  checks: [build, aCheck('Test')],
  failingOnBase: [],
  reviewScore: 4,
  fixRounds: 0,
  ...fields,
});
const step = (fields: Partial<PullState>) => nextStep(aPull(fields), config);

const FIX_TEST = { step: 'fix', reasons: ['The check "Test" fails.'] };
const FIX_REVIEW = { step: 'fix', reasons: ['The review gives 3, and the limit is 4.'] };

describe('nextStep', () => {
  it('merges when each required check passes and the review is at the limit', () => {
    expect(step({})).toEqual({ step: 'merge' });
  });

  it.each([
    ['a required check runs', { checks: [build, running] }],
    ['a required check did not start', { checks: [build] }],
    ['another check with the same name runs', { checks: [build, failedOnce, running] }],
    ['there is no review yet', { reviewScore: null }],
    [
      'only the default branch is at fault, and there is no review yet',
      { checks: [build, failedTwice], failingOnBase: ['Test'], reviewScore: null },
    ],
  ])('waits while %s', (_name, fields) => {
    expect(step(fields)).toEqual({ step: 'wait' });
  });

  it('runs a required check that fails one more time', () => {
    expect(step({ checks: [build, failedOnce] })).toEqual({ step: 'rerun', checks: ['Test'] });
  });

  it('runs only the checks again that had one run', () => {
    const checks = [aCheck('Build', { result: 'failed' }), failedTwice];
    expect(step({ checks })).toEqual({ step: 'rerun', checks: ['Build'] });
  });

  it('starts a fix round when a check fails again, and does not wait for the review', () => {
    expect(step({ checks: [build, failedTwice] })).toEqual(FIX_TEST);
    expect(step({ checks: [build, failedTwice], reviewScore: null })).toEqual(FIX_TEST);
  });

  it('runs a check one more time also when it fails on the default branch', () => {
    expect(step({ checks: [build, failedOnce], failingOnBase: ['Test'] })).toEqual({
      step: 'rerun',
      checks: ['Test'],
    });
  });

  it('gives the first fault to a person when the project wants no fix round', () => {
    const noRounds = { ...config, limits: { ...limits, fixRounds: 0 } };
    expect(nextStep(aPull({ reviewScore: 3 }), noRounds)).toEqual({
      step: 'person',
      reasons: FIX_REVIEW.reasons,
    });
  });

  it('starts no fix round for a check that also fails on the default branch', () => {
    expect(step({ checks: [build, failedTwice], failingOnBase: ['Test'] })).toEqual({
      step: 'person',
      reasons: ['The check "Test" also fails on the default branch.'],
    });
  });

  it('starts a fix round for the other faults when the default branch fails too', () => {
    const failingOnBase = ['Build'];
    const failedBuild = aCheck('Build', { result: 'failed', runs: 2 });
    expect(step({ checks: [failedBuild, failedTwice], failingOnBase })).toEqual(FIX_TEST);
    const checks = [failedBuild, aCheck('Test')];
    expect(step({ checks, failingOnBase, reviewScore: 3 })).toEqual(FIX_REVIEW);
  });

  it('does not wait for a check that did not start when another one fails', () => {
    expect(step({ checks: [failedOnce] })).toEqual({ step: 'rerun', checks: ['Test'] });
    expect(step({ checks: [failedTwice] })).toEqual(FIX_TEST);
    expect(step({ checks: [failedTwice], failingOnBase: ['Test'] })).toMatchObject({
      step: 'person',
    });
  });

  it('names two checks with the same name one time', () => {
    const once = { checks: [build, failedOnce, failedOnce] };
    expect(step(once)).toEqual({ step: 'rerun', checks: ['Test'] });
    expect(step({ checks: [build, failedTwice, failedTwice] })).toEqual(FIX_TEST);
  });

  it('gives a person all faults, also the ones of the default branch', () => {
    const checks = [build, failedTwice];
    expect(step({ checks, failingOnBase: ['Test'], reviewScore: 3, fixRounds: 2 })).toEqual({
      step: 'person',
      reasons: [...FIX_REVIEW.reasons, 'The check "Test" also fails on the default branch.'],
    });
  });

  it('starts a fix round for a review below the limit', () => {
    expect(step({ reviewScore: 3 })).toEqual(FIX_REVIEW);
  });

  it('gives one fix round all faults', () => {
    expect(step({ checks: [build, failedTwice], reviewScore: 3 })).toEqual({
      step: 'fix',
      reasons: [...FIX_TEST.reasons, ...FIX_REVIEW.reasons],
    });
  });

  it('hands over to a person after the last fix round', () => {
    expect(step({ reviewScore: 3, fixRounds: 1 })).toEqual(FIX_REVIEW);
    expect(step({ reviewScore: 3, fixRounds: 2 })).toEqual({
      step: 'person',
      reasons: FIX_REVIEW.reasons,
    });
  });

  it('merges a pull request that its last fix round corrected', () => {
    expect(step({ fixRounds: 2 })).toEqual({ step: 'merge' });
  });

  it('does not look at a check that the project does not require', () => {
    const checks = [...aPull().checks, aCheck('Preview', { result: 'failed' })];
    expect(step({ checks })).toEqual({ step: 'merge' });
  });

  it('does not look at the review when the project has no limit for it', () => {
    const noReview = { ...config, limits: { ...limits, reviewScore: null } };
    expect(nextStep(aPull({ reviewScore: null }), noReview)).toEqual({ step: 'merge' });
    expect(nextStep(aPull({ reviewScore: 1 }), noReview)).toEqual({ step: 'merge' });
  });

  it('leaves the merge to a person when the project requires no check', () => {
    expect(nextStep(aPull(), { ...config, requiredChecks: [] })).toEqual({
      step: 'person',
      reasons: ['The project has no required checks, so nothing shows that the change works.'],
    });
  });
});
