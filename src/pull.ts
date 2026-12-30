import { cutText } from './text.ts';

const CONVENTIONAL =
  /^(?<start>(?:feat|fix|perf|refactor|revert|chore|test|docs|style|ci|build)(?:\([^()]+\))?(?<breaking>!)?: )(?<text>.+)$/;

/** GitHub accepts no longer title. */
const MAX_TITLE = 256;

const parse = (title: string | null) =>
  title === null || title.length > MAX_TITLE ? undefined : CONVENTIONAL.exec(title)?.groups;

const hasCapital = (text = ''): boolean => /^[A-Z]/.test(text);

/**
 * Many projects make their next version number from the type in the title, and
 * accept no capital letter after it. The agent can put a title into this form,
 * but the type of a person stays, and only a person announces a breaking change.
 */
export function chooseTitle(issueTitle: string, agentTitle: string | null): string {
  const issue = parse(issueTitle);
  if (issue !== undefined && !hasCapital(issue.text)) return issueTitle;
  const agent = parse(agentTitle);
  if (agentTitle === null || agent === undefined || hasCapital(agent.text)) return issueTitle;
  const isAllowed =
    issue === undefined ? agent.breaking === undefined : agent.start === issue.start;
  return isAllowed ? agentTitle : issueTitle;
}

/**
 * The lines of the factory come first. An open comment or code block in the
 * agent's text hides everything after it, and GitHub then also ignores a
 * `Closes` line.
 */
export function composeBody(agentBody: string | null, issue: number, runUrl: string): string {
  const body = cutText(agentBody?.trim() || '_The worker wrote no text for this pull request._');
  return `Closes #${issue}. The factory worker opened this pull request in [this run](${runUrl}).\n\n${body}\n`;
}
