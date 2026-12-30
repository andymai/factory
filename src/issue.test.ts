import { describe, expect, it } from 'vitest';
import { anIssue, aConfig } from '../test/fixtures.ts';
import { isTrusted, normalizeLogin, priorityOf, refuseWork } from './issue.ts';

const config = aConfig({ maintainers: ['ann', 'ben'], holdLabels: ['needs-design', 'feature'] });

describe('isTrusted', () => {
  it('maps the gh spelling of an App to the REST spelling', () => {
    expect(normalizeLogin('app/builder')).toBe('builder[bot]');
    expect(normalizeLogin('ann')).toBe('ann');
  });

  it.each(['ann', 'ben', 'builder[bot]', 'app/builder'])('trusts %s', (login) => {
    expect(isTrusted(login, config)).toBe(true);
  });

  it.each(['stranger', 'app/other', 'builder', 'Ann', ''])('does not trust "%s"', (login) => {
    expect(isTrusted(login, config)).toBe(false);
  });
});

describe('priorityOf', () => {
  it('goes from critical to low', () => {
    const labels = ['priority:low', 'priority:critical', 'priority:medium', 'priority:high'];
    const sorted = labels.toSorted((a, b) => priorityOf([b]) - priorityOf([a]));
    expect(sorted.map((label) => label.slice('priority:'.length))).toEqual([
      'critical',
      'high',
      'medium',
      'low',
    ]);
  });

  it('reads a label with a space or a capital letter', () => {
    expect(priorityOf(['Priority: High'])).toBe(priorityOf(['priority:high']));
  });

  it('is medium without a label that it knows, and the highest one of two', () => {
    const medium = priorityOf(['priority:medium']);
    expect(priorityOf([])).toBe(medium);
    expect(priorityOf(['bug', 'priority:some'])).toBe(medium);
    expect(priorityOf(['priority:low', 'priority:high'])).toBe(priorityOf(['priority:high']));
  });
});

describe('refuseWork', () => {
  it('lets the worker start on an open issue by a trusted author', () => {
    expect(refuseWork(anIssue(), config)).toBeNull();
    expect(refuseWork(anIssue({ author: 'app/builder', labels: ['bug'] }), config)).toBeNull();
    expect(refuseWork(anIssue({ labels: ['factory:failed'] }), config)).toBeNull();
  });

  it.each([
    ['is a pull request', { isPullRequest: true }],
    ['is closed', { isOpen: false }],
    ['is not by a trusted author', { author: 'stranger' }],
    ['has the needs-design label', { labels: ['bug', 'needs-design'] }],
    ['has the feature label', { labels: ['feature'] }],
    ['has the factory:pr-open label', { labels: ['factory:pr-open'] }],
    ['is assigned to cat', { assignees: ['cat'] }],
  ])('stops on an issue that %s', (reason, issue) => {
    expect(refuseWork(anIssue(issue), config)).toBe(reason);
  });
});
