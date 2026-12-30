import { describe, expect, it } from 'vitest';
import { reportOutcome } from './outcome.ts';
import { composeBody } from './pull.ts';
import { cutText, endOfLog } from './text.ts';

const NOTE = 'The factory cut this text.';
const LIMIT_OF_GITHUB = 65_536;

describe('endOfLog', () => {
  const time = '2026-12-30T03:57:00.1234567Z';

  it('keeps the end of a long line before the last error', () => {
    const end = endOfLog(`${'a'.repeat(15_000)}b\n##[error]Exit code 1.\n`);
    expect(end).toMatch(/^a+b\n##\[error\]Exit code 1\.$/);
    expect(end).toHaveLength(10_000);
  });

  it('keeps a step that explains the failure, and an error of the cleanup', () => {
    const report = '##[error]Exit code 1.\nThe server had no port.';
    expect(endOfLog(`${report}\nPost job cleanup.\ngit version 2`)).toBe(report);
    const cleanup = `${report}\nPost job cleanup.\n##[error]No space left.`;
    expect(endOfLog(cleanup)).toBe(cleanup);
  });

  it('leaves out the times, the colors and the cleanup after the last error', () => {
    const log = [
      `\uFEFF${time} \u001B[31mFAIL\u001B[0m a.test.ts`,
      `${time}   expected 2`,
      `${time} ##[error]Process completed with exit code 1.`,
      `${time} Post job cleanup.`,
    ].join('\r\n');
    expect(endOfLog(log)).toBe(
      'FAIL a.test.ts\n  expected 2\n##[error]Process completed with exit code 1.'
    );
  });

  it('keeps all lines of a log without an error', () => {
    expect(endOfLog(`${time} one\n${time} two\n`)).toBe('one\ntwo');
  });

  it('keeps only whole lines from the end of a long log', () => {
    const end = endOfLog(`first\n${'a line\n'.repeat(5_000)}last`);
    expect(end).toMatch(/^a line\n[^]*\nlast$/);
    expect(end.length).toBeLessThanOrEqual(10_000);
    expect(end.length).toBeGreaterThan(9_900);
  });

  it('keeps the end of one line that is too long', () => {
    expect(endOfLog(`${'a'.repeat(20_000)}b`)).toBe(`${'a'.repeat(9_999)}b`);
  });

  it('cuts no character in half', () => {
    expect(endOfLog(`😀${'a'.repeat(9_999)}`)).toBe('a'.repeat(9_999));
  });
});

describe('cutText', () => {
  it('keeps a text that fits', () => {
    const text = 'a'.repeat(20_000);
    expect(cutText(text)).toBe(text);
  });

  it('puts the note first, and cuts no character in half', () => {
    const cut = cutText(`<!-- ${'a'.repeat(19_994)}😀 -->`);
    expect(cut).toMatch(/^The factory cut this text\./);
    expect(cut).toMatch(/a$/);
  });

  // Each line has one character, so the quote marks make the text as long as they can.
  const long = 'a\n'.repeat(40_000);

  it('makes a question and a reason fit into a comment, and says so', () => {
    for (const outcome of [
      { status: 'blocked', question: long },
      { status: 'failed', reason: 'Too large.', agentText: long },
    ] as const) {
      const { comment } = reportOutcome(outcome, 'ann', 'https://run');
      expect(comment).toContain(`> ${NOTE}`);
      expect(comment?.length).toBeLessThan(LIMIT_OF_GITHUB);
    }
  });

  it('makes the text of a pull request fit, and says so', () => {
    const body = composeBody(long, 5, 'https://run');
    expect(body).toContain(NOTE);
    expect(body.length).toBeLessThan(LIMIT_OF_GITHUB);
  });
});
