import type { ProjectConfig } from './config.ts';
import { isTrusted, normalizeLogin, type Issue } from './issue.ts';

/**
 * The agent's whole task. On a public repository anyone can comment, and their
 * text must not steer the agent, so only text of trusted authors goes in.
 */
export function buildBrief(issue: Issue, config: ProjectConfig): string {
  if (!isTrusted(issue.author, config)) {
    throw new Error(`#${issue.number} is not by a trusted author, so the agent must not read it.`);
  }
  const thread = issue.comments
    .filter((comment) => isTrusted(comment.author, config))
    .map(
      ({ author, body, createdAt }) =>
        `### ${normalizeLogin(author)}, ${createdAt}\n\n${body.trim()}`
    );
  const parts = [
    `# Task #${issue.number}: ${issue.title}`,
    `Source: ${issue.url}. Author: ${normalizeLogin(issue.author)}. Comments from other people are left out on purpose.`,
    issue.body.trim() || '_The issue has no body._',
    ...(thread.length > 0 ? ['## Thread', ...thread] : []),
  ];
  return `${parts.join('\n\n')}\n`;
}
