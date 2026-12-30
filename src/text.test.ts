import { describe, expect, it } from 'vitest';
import { reportOutcome } from './outcome.ts';
import { composeBody } from './pull.ts';
import { cutText } from './text.ts';

const NOTE = 'The factory cut this text.';
const LIMIT_OF_GITHUB = 65_536;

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
