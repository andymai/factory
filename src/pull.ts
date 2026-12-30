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

/** Why the token cannot make a person the author, or null when GitHub must decide. Never shows the token. */
export function refuseToken(token: string | null): string | null {
  if (token === null) return '`FACTORY_PR_TOKEN` is missing';
  // Only a fine-grained token can be limited to this repository and to pull requests.
  return token.startsWith('github_pat_') ? null : '`FACTORY_PR_TOKEN` is not a fine-grained token';
}

const LIST_ITEM = String.raw`(?:[-*+]|\d+[.)])[ \t]+`;
const HEADING_OR_EMPTY = /^(?:#{1,6}[ \t]|\s*$)/;
const NEXT_BLOCK = new RegExp(String.raw`^(?:#{1,6}[ \t]|\s*$|${LIST_ITEM})`);
const CODE_FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;

/**
 * Leaves out each sentence that only closes the issue. A second one does no
 * harm, but a lost half of a wrapped sentence does, so an unclear line stays.
 */
function withoutCloses(body: string, issue: number): string {
  const closes = new RegExp(
    String.raw`^(${LIST_ITEM})?(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+#${issue}(\.)?(?:\s+|$)`,
    'i'
  );
  let fence: string | undefined;
  const lines = body.split('\n');
  const kept = lines.flatMap((line, at) => {
    if (fence !== undefined) {
      if (new RegExp(String.raw`^\s*${fence}+\s*$`).test(line)) fence = undefined;
      return [line];
    }
    fence = CODE_FENCE.exec(line)?.[1];
    const match = closes.exec(line);
    if (match === null) return [line];
    const [found, item, stop] = match;
    const rest = line.slice(found.length);
    const isStart = item !== undefined || HEADING_OR_EMPTY.test(lines[at - 1] ?? '');
    const isEnd = stop !== undefined || (rest === '' && NEXT_BLOCK.test(lines[at + 1] ?? ''));
    if (!isStart || !isEnd) return [line];
    return rest === '' ? [] : [`${item ?? ''}${rest}`];
  });
  return kept.join('\n');
}

/**
 * The lines of the factory come first. An open comment or code block in the
 * agent's text hides everything after it, and GitHub then also ignores a
 * `Closes` line.
 */
export function composeBody(
  agentBody: string | null,
  issue: number,
  runUrl: string,
  action: 'opened this pull request' | 'wrote this text' = 'opened this pull request'
): string {
  const text = withoutCloses(agentBody ?? '', issue).trim();
  const body = cutText(text || '_The worker wrote no text for this pull request._');
  return `Closes #${issue}. The factory worker ${action} in [this run](${runUrl}).\n\n${body}\n`;
}
