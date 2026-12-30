export interface Item {
  readonly number: number;
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly mergedAt?: string | null;
  readonly additions?: number;
  readonly labeled: readonly { readonly at: string; readonly name: string }[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

/** Two days in UTC, and both of them count. */
export interface Range {
  readonly from: string;
  readonly to: string;
}

function readDay(text: string): number {
  const time = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(time) || dayOf(time) !== text) {
    throw new Error(`Not a day: "${text}". Write it as 2026-01-31.`);
  }
  return time;
}

/** Each day of the range. A day that does not exist, such as February 30, is an error. */
export function daysOf({ from, to }: Range): string[] {
  const length = (readDay(to) - readDay(from)) / DAY + 1;
  if (length < 1) throw new Error(`${from} is after ${to}.`);
  return Array.from({ length }, (_, index) => dayOf(readDay(from) + index * DAY));
}

/** The pull requests with at least `from` added lines, and fewer than the `from` of the next size. */
export interface Size {
  readonly from: number;
  readonly closed: number;
  readonly noFixRound: number;
}

export interface Summary {
  readonly range: Range;
  readonly closed: number;
  readonly merged: number;
  readonly fixRounds: Readonly<Record<'none' | 'one' | 'more', number>>;
  readonly sizes: readonly Size[];
  readonly handedOver: number;
  readonly medianAdded: number;
  readonly medianHours: number;
  readonly started: number;
  readonly failed: number;
  readonly blocked: number;
}

/** The first factory used the second name. */
const BLOCKED = ['factory:blocked', 'agent-blocked'];

const SIZES = [0, 100, 200, 300, 400];

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const [low = 0, high = 0] = [sorted[Math.ceil(middle) - 1], sorted[Math.floor(middle)]];
  return (low + high) / 2;
}

const times = ({ labeled }: Item, name: string): number =>
  labeled.filter((label) => label.name === name).length;

function sizesOf(pulls: readonly Item[]): Size[] {
  return SIZES.map((from, index) => {
    const upTo = SIZES[index + 1] ?? Infinity;
    const some = pulls.filter(({ additions = 0 }) => additions >= from && additions < upTo);
    const clean = some.filter((pull) => times(pull, 'factory:fixing') === 0);
    return { from, closed: some.length, noFixRound: clean.length };
  });
}

/**
 * `pulls` closed in the range. `issues` opened in it, and can hold more than
 * the ones that the worker started on. Each one counts with all its labels up
 * to now, also when a run ended after the range.
 */
export function summarize(pulls: readonly Item[], issues: readonly Item[], range: Range): Summary {
  const merged = pulls.filter((pull) => pull.mergedAt);
  const rounds = pulls.map((pull) => times(pull, 'factory:fixing'));
  const started = issues.filter((issue) => times(issue, 'factory:running') > 0);
  const having = (...names: string[]): number =>
    started.filter((issue) => names.some((name) => times(issue, name) > 0)).length;
  return {
    range,
    closed: pulls.length,
    merged: merged.length,
    fixRounds: {
      none: rounds.filter((count) => count === 0).length,
      one: rounds.filter((count) => count === 1).length,
      more: rounds.filter((count) => count > 1).length,
    },
    sizes: sizesOf(pulls),
    handedOver: pulls.filter((pull) => times(pull, 'factory:handoff') > 0).length,
    medianAdded: median(merged.map((pull) => pull.additions ?? 0)),
    medianHours: median(
      merged.map((pull) => (Date.parse(pull.mergedAt ?? '') - Date.parse(pull.createdAt)) / HOUR)
    ),
    started: started.length,
    failed: having('factory:failed'),
    blocked: having(...BLOCKED),
  };
}

const share = (part: number, whole: number): string =>
  whole === 0 ? '0' : `${part} (${Math.round((part / whole) * 100)}%)`;

const lines = (from: number, next: number | undefined): string =>
  next === undefined ? `${from} or more` : `${from} to ${next - 1}`;

export function table(summary: Summary): string {
  const { range, closed, merged, fixRounds, started } = summary;
  const rows = [
    ['Pull requests that closed', String(closed)],
    ['Merged', share(merged, closed)],
    ['Closed without a merge', share(closed - merged, closed)],
    ['Needed no fix round', share(fixRounds.none, closed)],
    ['Needed one fix round', share(fixRounds.one, closed)],
    ['Needed two or more fix rounds', share(fixRounds.more, closed)],
    ['Handed over to a person', share(summary.handedOver, closed)],
    ['Median of the added lines, merged', String(summary.medianAdded)],
    ['Median time from the pull request to the merge', `${summary.medianHours.toFixed(1)} hours`],
    ['Issues from this period that the worker started on', String(started)],
    ['Stopped at least once without a pull request', share(summary.failed, started)],
    ['Asked at least once for a decision', share(summary.blocked, started)],
  ];
  return [
    `| ${range.from} to ${range.to} | Count |`,
    '| --- | --- |',
    ...rows.map(([name, value]) => `| ${name} | ${value} |`),
    '',
    '| Added lines | Pull requests that closed | Needed no fix round |',
    '| --- | --- | --- |',
    ...summary.sizes.map(({ from, closed: count, noFixRound }, index) => {
      const size = lines(from, summary.sizes[index + 1]?.from);
      return `| ${size} | ${count} | ${share(noFixRound, count)} |`;
    }),
    '',
  ].join('\n');
}
