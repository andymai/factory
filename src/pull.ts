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
 * accept no capital letter after it. The agent knows best what its change does,
 * so its title wins. But it must keep the type and the scope of a person, and
 * only a person announces a breaking change.
 */
export function chooseTitle(issueTitle: string, agentTitle: string | null): string {
  const issue = parse(issueTitle);
  const agent = parse(agentTitle);
  if (agentTitle === null || agent === undefined || hasCapital(agent.text)) return issueTitle;
  const isAllowed =
    issue === undefined ? agent.breaking === undefined : agent.start === issue.start;
  return isAllowed ? agentTitle : issueTitle;
}

/** Leaves out each line and each first sentence that only closes the issue. */
function withoutCloses(body: string, issue: number): string {
  const start = String.raw`^([ \t]*(?:[-*][ \t]+)?)`;
  const closes = String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+#${issue}`;
  return body
    .replace(new RegExp(String.raw`${start}${closes}\.?[ \t]*(?:\n|$)`, 'gim'), '')
    .replace(new RegExp(String.raw`${start}${closes}\.[ \t]+`, 'gim'), '$1');
}

/**
 * The lines of the factory come first. An open comment or code block in the
 * agent's text hides everything after it, and GitHub then also ignores a
 * `Closes` line.
 */
export function composeBody(agentBody: string | null, issue: number, runUrl: string): string {
  const text = withoutCloses(agentBody ?? '', issue).trim();
  const body = cutText(text || '_The worker wrote no text for this pull request._');
  return `Closes #${issue}. The factory worker opened this pull request in [this run](${runUrl}).\n\n${body}\n`;
}
