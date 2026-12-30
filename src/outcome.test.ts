import { describe, expect, it } from 'vitest';
import { parseResult, reportOutcome } from './outcome.ts';

describe('parseResult', () => {
  it.each([
    ['{"status":"ready"}', { status: 'ready', title: null, answers: null }],
    ['{"status":"ready","answers":["a"]}', { status: 'ready', title: null, answers: null }],
    [
      '{"status":"ready","title":" fix: x ","answers":" a "}',
      { status: 'ready', title: 'fix: x', answers: 'a' },
    ],
    ['{"status":"blocked","question":" Which? "}', { status: 'blocked', question: 'Which?' }],
    [
      '{"status":"failed","reason":"No."}',
      { status: 'failed', reason: 'The agent gives this reason:', agentText: 'No.' },
    ],
  ])('reads %s', (text, result) => {
    expect(parseResult(text)).toEqual(result);
  });

  it.each([
    null,
    'not json',
    'null',
    '["ready"]',
    '{"status":"blocked","question":""}',
    '{"status":"failed"}',
    '{"status":"done"}',
  ])('takes %j for no result', (text) => {
    expect(parseResult(text)).toBeNull();
  });
});

const report = (outcome: Parameters<typeof reportOutcome>[0]) =>
  reportOutcome(outcome, 'ann', 'https://run');

describe('reportOutcome', () => {
  it('writes no comment for a pull request', () => {
    expect(report({ status: 'pr_opened', pr: 7 })).toEqual({
      label: 'factory:pr-open',
      comment: null,
    });
  });

  it('asks the question of the agent, and says how to go on', () => {
    const { label, comment } = report({ status: 'blocked', question: 'Which one?\n\nA or B?' });
    expect(label).toBe('factory:blocked');
    expect(comment).toContain('@ann I need an answer');
    expect(comment).toContain('\n\n> Which one?\n> \n> A or B?\n\nAnswer here');
    expect(comment).toContain('start the worker on this issue again');
  });

  it('gives the reason and the log of a run that failed', () => {
    const { label, comment } = report({ status: 'failed', reason: 'No commits.' });
    expect(label).toBe('factory:failed');
    expect(comment).toContain('@ann I stopped without a pull request. No commits.');
    expect(comment).toContain('Run log: https://run');
  });

  it('shows which words are from the agent', () => {
    const { comment } = report({
      status: 'failed',
      reason: 'Too large.',
      agentText: '<!-- a\nb\n',
    });
    expect(comment).toContain(' Too large.\n\n> <!-- a\n> b\n\nRun log: https://run');
  });
});
