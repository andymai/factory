const CONVENTIONAL =
  /^(?:feat|fix|perf|refactor|revert|chore|test|docs|style|ci|build)(?:\([^()]+\))?(?<breaking>!)?: (?![A-Z]).+$/;

/**
 * A project can make its next version number from the title. Only a person can
 * announce a breaking change, so the factory does not take one from the agent.
 */
export function chooseTitle(issueTitle: string, agentTitle: string | null): string {
  if (CONVENTIONAL.test(issueTitle)) return issueTitle;
  const match = agentTitle === null ? null : CONVENTIONAL.exec(agentTitle);
  return match === null || match.groups?.breaking !== undefined ? issueTitle : match[0];
}

/** A closing word and the number, as GitHub reads them: `Closes #5`, `fixed: #5`. */
const closes = (issue: number): RegExp =>
  new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::\\s*|\\s+)#${issue}\\b`, 'i');

export function composeBody(agentBody: string | null, issue: number, runUrl: string): string {
  const body = agentBody?.trim() || '_The worker wrote no text for this pull request._';
  return [
    body,
    ...(closes(issue).test(body) ? [] : [`Closes #${issue}`]),
    `<sub>Opened by the factory worker. Run: ${runUrl}</sub>\n`,
  ].join('\n\n');
}
