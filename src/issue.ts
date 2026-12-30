import type { ProjectConfig } from './config.ts';

export interface Comment {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface Issue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly author: string;
  readonly isOpen: boolean;
  readonly isPullRequest: boolean;
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly comments: readonly Comment[];
}

/** What decides if the worker may start. It has no words of the author. */
export type IssueState = Pick<
  Issue,
  'number' | 'author' | 'isOpen' | 'isPullRequest' | 'labels' | 'assignees'
>;

/** Where an issue is in the factory. When the factory gives one label, it takes away the others. */
export const LABELS = {
  queued: 'factory:queued',
  running: 'factory:running',
  prOpen: 'factory:pr-open',
  blocked: 'factory:blocked',
  failed: 'factory:failed',
} as const;

/** A person has the pull request now. It is not in `LABELS`, because those are for issues. */
export const HANDOFF = 'factory:handoff';

/** The part of a label after `priority:`. A later one is more important. */
const PRIORITIES = ['low', 'medium', 'high', 'critical'];

/** A higher number is more important. Without a label that says it, an issue is medium. */
export function priorityOf(labels: readonly string[]): number {
  const known = labels.flatMap((label) => {
    const level = /^priority:\s*(\w+)$/i.exec(label)?.[1] ?? '';
    const priority = PRIORITIES.indexOf(level.toLowerCase());
    return priority === -1 ? [] : [priority];
  });
  return known.length > 0 ? Math.max(...known) : PRIORITIES.indexOf('medium');
}

type Trust = Pick<ProjectConfig, 'maintainers' | 'app'>;

/** GitHub names an App's account `my-app[bot]` in the REST API and `app/my-app` in the output of gh. */
export const normalizeLogin = (login: string): string =>
  login.startsWith('app/') ? `${login.slice('app/'.length)}[bot]` : login;

/** Only the maintainers and the factory's own App. Everyone else can write on a public issue. */
export function isTrusted(login: string, { maintainers, app }: Trust): boolean {
  const name = normalizeLogin(login);
  return name === app.login || maintainers.includes(name);
}

/** The branch for the work of one run on an issue. */
export const branchName = (issue: number, run: string, attempt: string): string =>
  `factory/issue-${issue}-${run}-${attempt}`;

/** The issue of a branch with such a name, or null for each other branch. */
export function issueOfBranch(branch: string): number | null {
  const issue = /^factory\/issue-([1-9]\d*)-\d+-\d+$/.exec(branch)?.[1];
  return issue === undefined ? null : Number(issue);
}

/** Completes a sentence that starts with the issue: why a person keeps it from the factory. */
export function holdReason(
  { labels, assignees }: Pick<Issue, 'labels' | 'assignees'>,
  { holdLabels }: Pick<ProjectConfig, 'holdLabels'>
): string | null {
  const label = holdLabels.find((name) => labels.includes(name));
  if (label !== undefined) return `has the ${label} label`;
  const assignee = assignees.at(0);
  return assignee === undefined ? null : `is assigned to ${assignee}`;
}

/** Completes the same sentence: why the agent must not get the issue as its task. */
export function refuseTask(issue: IssueState, config: ProjectConfig): string | null {
  if (issue.isPullRequest) return 'is a pull request';
  if (!issue.isOpen) return 'is closed';
  if (!isTrusted(issue.author, config)) return 'is not by a trusted author';
  return holdReason(issue, config);
}

/** Completes the same sentence: why the worker must not start on the issue. */
export function refuseWork(issue: IssueState, config: ProjectConfig): string | null {
  const reason = refuseTask(issue, config);
  if (reason !== null) return reason;
  return issue.labels.includes(LABELS.prOpen) ? `has the ${LABELS.prOpen} label` : null;
}
