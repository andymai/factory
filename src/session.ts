import { asFields } from './json.ts';

const DENIAL_LENGTH = 120;

function describeDenial(value: unknown): string | null {
  const denial = asFields(value);
  if (typeof denial?.tool_name !== 'string') return null;
  const input = asFields(denial.tool_input);
  const target = [input?.command, input?.file_path, input?.path].find(
    (field) => typeof field === 'string'
  );
  if (target === undefined) return denial.tool_name;
  const line = target.replace(/\s+/g, ' ').replaceAll('`', "'").trim();
  return `${denial.tool_name}: ${line.length > DENIAL_LENGTH ? `${line.slice(0, DENIAL_LENGTH - 3)}...` : line}`;
}

/**
 * Reads the execution file of the Claude Code action, which hides the agent's
 * transcript from the log. A wrong allow list ends in denied tool calls and not
 * in an error, so the summary names each denied call.
 */
export function describeSession(messages: unknown): string {
  const list = Array.isArray(messages) ? messages.map(asFields) : [];
  const start = list.find((message) => message?.type === 'system' && message.subtype === 'init');
  const end = list.findLast((message) => message?.type === 'result');
  const denied = Array.isArray(end?.permission_denials)
    ? end.permission_denials.flatMap((denial: unknown) => describeDenial(denial) ?? [])
    : [];
  const mode = typeof start?.permissionMode === 'string' ? start.permissionMode : 'unknown';
  const turns = typeof end?.num_turns === 'number' ? end.num_turns : 'unknown';
  const cost =
    typeof end?.total_cost_usd === 'number' ? `$${end.total_cost_usd.toFixed(2)}` : 'unknown';
  return [
    `Agent session: permission mode ${mode}, ${turns} turns, cost ${cost}.`,
    ...(denied.length > 0 ? ['', `Denied tool calls (${denied.length}):`] : []),
    ...denied.map((line) => `- ${line}`),
  ].join('\n');
}
