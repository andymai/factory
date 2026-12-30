import { describe, expect, it } from 'vitest';
import { daysOf, summarize, table, type Item } from './summary.ts';

const RANGE = { from: '2026-12-01', to: '2026-12-02' };
const at = '2026-12-01T10:00:00Z';

const pull = (hours: number | null, additions: number, ...labels: string[]): Item => ({
  number: 1,
  createdAt: at,
  closedAt: at,
  mergedAt: hours === null ? null : new Date(Date.parse(at) + hours * 3_600_000).toISOString(),
  additions,
  labeled: labels.map((name) => ({ at, name })),
});
const issue = (...labels: string[]): Item => pull(null, 0, ...labels);

describe('summarize', () => {
  const summary = summarize(
    [
      pull(1, 100),
      pull(2, 300, 'factory:fix', 'factory:fixing'),
      pull(4, 200, 'factory:fixing', 'factory:fixing'),
      pull(null, 900, 'factory:handoff'),
    ],
    [
      issue('bug'),
      issue('factory:running'),
      issue('factory:running', 'factory:failed', 'factory:running', 'factory:failed'),
      issue('factory:running', 'agent-blocked'),
      issue('factory:running', 'factory:blocked'),
    ],
    RANGE
  );

  it('counts how the pull requests ended', () => {
    expect(summary).toMatchObject({
      closed: 4,
      merged: 3,
      fixRounds: { none: 2, one: 1, more: 1 },
      handedOver: 1,
    });
  });

  it('takes the medians from the merged ones only', () => {
    expect(summary).toMatchObject({ medianAdded: 200, medianHours: 2 });
    expect(summarize([pull(1, 100), pull(2, 300)], [], RANGE).medianAdded).toBe(200);
  });

  it('puts each pull request in one size', () => {
    expect(summary.sizes).toEqual([
      { from: 0, closed: 0, noFixRound: 0 },
      { from: 100, closed: 1, noFixRound: 1 },
      { from: 200, closed: 1, noFixRound: 0 },
      { from: 300, closed: 1, noFixRound: 0 },
      { from: 400, closed: 1, noFixRound: 1 },
    ]);
  });

  it('counts each issue one time, and only an issue that the worker started on', () => {
    expect(summary).toMatchObject({ started: 4, failed: 1, blocked: 2 });
  });

  it('writes a table with the dates and the shares', () => {
    const text = table(summary);
    expect(text).toContain('| 2026-12-01 to 2026-12-02 | Count |');
    expect(text).toContain('| Merged | 3 (75%) |');
    expect(text).toContain('| Needed two or more fix rounds | 1 (25%) |');
    expect(text).toContain('| 100 to 199 | 1 | 1 (100%) |');
    expect(text).toContain('| 400 or more | 1 | 1 (100%) |');
  });

  it('reads an empty period', () => {
    expect(table(summarize([], [], RANGE))).toContain('| Merged | 0 |');
  });
});

describe('daysOf', () => {
  it('gives both ends and the days between them', () => {
    expect(daysOf({ from: '2026-02-27', to: '2026-03-01' })).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
    ]);
  });

  it.each([
    ['2026-02-30', '2026-03-02', 'Not a day: "2026-02-30"'],
    ['2026-02-01', 'soon', 'Not a day: "soon"'],
    ['2026-12-29', '2026-12-10', '2026-12-29 is after 2026-12-10'],
  ])('refuses %s to %s', (from, to, message) => {
    expect(() => daysOf({ from, to })).toThrow(message);
  });
});
