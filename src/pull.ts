const CONVENTIONAL =
  /^(?:feat|fix|perf|refactor|revert|chore|test|docs|style|ci|build)(?:\([^()]+\))?(?<breaking>!)?: .+$/;

/** The usual rules for a conventional commit refuse `fix: Repair it`, but take `fix: API is slow`. */
const withoutCapital = (title: string): string =>
  title.replace(/(?<=^[^:]+: )[A-Z](?=[a-z])/, (letter) => letter.toLowerCase());

/**
 * A project can make its next version number from the title. Only a person can
 * announce a breaking change, so the factory does not take one from the agent.
 */
export function chooseTitle(issueTitle: string, agentTitle: string | null): string {
  if (CONVENTIONAL.test(issueTitle)) return withoutCapital(issueTitle);
  const match = agentTitle === null ? null : CONVENTIONAL.exec(agentTitle);
  return match === null || match.groups?.breaking !== undefined
    ? issueTitle
    : withoutCapital(match[0]);
}

/**
 * The lines of the factory come first. An open comment or code block in the
 * agent's text hides everything after it, and GitHub then also ignores a
 * `Closes` line.
 */
export function composeBody(agentBody: string | null, issue: number, runUrl: string): string {
  const body = agentBody?.trim() || '_The worker wrote no text for this pull request._';
  return `Closes #${issue}. The factory worker opened this pull request in [this run](${runUrl}).\n\n${body}\n`;
}
