import { describe, expect, it } from 'vitest';
import { chooseTitle, composeBody } from './pull.ts';

describe('chooseTitle', () => {
  const PLAIN = 'Letters keep their color';

  it.each([
    ['the conventional title of the issue', 'fix: from the issue', 'fix: from the agent'],
    ['a breaking change of a person', 'feat(api)!: drop the old format', 'fix: x'],
    ['an abbreviation in the issue', 'fix: API gives no answer', 'chore: x'],
    ['the issue when the agent gives no title', PLAIN, null],
    ['the issue when the agent title has another form', PLAIN, 'Recolor letters'],
    ['the issue when the agent announces a breaking change', PLAIN, 'feat!: recolor letters'],
    ['the issue when the agent breaks one scope', PLAIN, 'feat(api)!: recolor letters'],
  ])('takes %s', (_name, issue, agent) => {
    expect(chooseTitle(issue, agent)).toBe(issue);
  });

  it.each([
    [PLAIN, 'fix(designer): recolor letters'],
    [PLAIN, 'fix(designer): Recolor letters'],
    ['fix(designer): Recolor letters', 'chore: x'],
  ])('makes the usual form from the issue "%s" and the agent\'s "%s"', (issue, agent) => {
    expect(chooseTitle(issue, agent)).toBe('fix(designer): recolor letters');
  });
});

describe('composeBody', () => {
  it('closes the issue and links the run before the text of the agent', () => {
    expect(composeBody('## Why\n\n<!-- Closes #42\n', 42, 'https://run')).toBe(
      'Closes #42. The factory worker opened this pull request in [this run](https://run).\n\n## Why\n\n<!-- Closes #42\n'
    );
  });

  it.each([null, '  '])('says that the agent wrote no text for %j', (body) => {
    expect(composeBody(body, 42, 'https://run')).toContain('The worker wrote no text');
  });
});
