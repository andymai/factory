import { describe, expect, it } from 'vitest';
import { describeSession } from './session.ts';

const START = { type: 'system', subtype: 'init', permissionMode: 'default' };
const end = (...permission_denials: unknown[]) => ({
  type: 'result',
  num_turns: 11,
  total_cost_usd: 0.4234,
  permission_denials,
});
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

describe('describeSession', () => {
  it('gives the mode, the turns and the cost in one line', () => {
    expect(describeSession([START, { type: 'assistant' }, end()])).toBe(
      'Agent session: permission mode default, 11 turns, cost $0.42.'
    );
  });

  it('names each denied tool call', () => {
    const text = describeSession([
      START,
      end(
        { tool_name: 'Write', tool_input: { file_path: 'a.json' } },
        bash('make\n  test'),
        bash('echo `x`'),
        { tool_name: 'TodoWrite', tool_input: { todos: [] } },
        { tool_input: { command: 'no tool name' } }
      ),
    ]);
    expect(text.split('\n').slice(1)).toEqual([
      '',
      'Denied tool calls (4):',
      '- Write: a.json',
      '- Bash: make test',
      "- Bash: echo 'x'",
      '- TodoWrite',
    ]);
  });

  it('cuts a long command', () => {
    const line = describeSession([end(bash('x'.repeat(500)))])
      .split('\n')
      .at(-1);
    expect(line).toBe(`- Bash: ${'x'.repeat(117)}...`);
  });

  it.each([null, {}, 'text', [], [null, 3]])('reads %j without an error', (messages) => {
    expect(describeSession(messages)).toBe(
      'Agent session: permission mode unknown, unknown turns, cost unknown.'
    );
  });
});
