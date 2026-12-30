import { describe, expect, it } from 'vitest';
import { run } from './command.ts';

const TEXT = 'a text\n::warning::of the agent';

describe('run', () => {
  it('gives the output of the program', () => {
    expect(run('echo', ['a'])).toBe('a\n');
  });

  it('gives the program its input, and an empty one without it', () => {
    expect(run('cat', [], { input: TEXT })).toBe(TEXT);
    expect(run('cat', [])).toBe('');
  });

  it.each([
    ['fails', 'false', [TEXT], 'false failed with status 1.'],
    ['is stopped', 'sh', ['-c', 'kill $$', TEXT], 'sh failed with SIGTERM.'],
    ['does not exist', 'no-such-program', [TEXT], 'no-such-program failed with ENOENT.'],
    ['cannot take the text', 'echo', [`${TEXT}\0`], 'echo failed with ERR_INVALID_ARG_VALUE.'],
  ])(
    'keeps the arguments out of the error when the program %s',
    (_name, program, args, message) => {
      let caught: unknown;
      try {
        run(program, args);
      } catch (error) {
        caught = error;
      }
      expect(caught).toEqual(new Error(message));
      expect(JSON.stringify(caught)).toBe('{}');
      expect((caught as Error).cause).toBeUndefined();
    }
  );
});
