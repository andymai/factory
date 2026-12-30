import { describe, expect, it } from 'vitest';
import { chooseTitle, composeBody } from './pull.ts';

describe('chooseTitle', () => {
  const PLAIN = 'Letters keep their color';

  it.each([
    ['the conventional title of the issue', 'fix: from the issue', 'fix: from the agent'],
    ['a breaking change of a person', 'feat(api)!: drop the old format', 'fix: x'],
    ['the issue when the agent gives no title', PLAIN, null],
    ['the issue when the agent title has another form', PLAIN, 'Recolor letters'],
    ['the issue when the agent title starts with a capital', PLAIN, 'fix: Recolor letters'],
    ['the issue when the agent title is one capital', 'fix: Recolor letters', 'fix: A'],
    ['the issue when the agent title has two lines', PLAIN, 'fix: \nRecolor letters'],
    ['the issue when the agent title ends with a new line', PLAIN, 'fix: recolor letters\n'],
    ['the issue when the agent title is too long for GitHub', PLAIN, `fix: ${'a'.repeat(252)}`],
    ['the issue when the agent announces a breaking change', PLAIN, 'feat!: recolor letters'],
    ['the issue when the agent breaks one scope', PLAIN, 'feat(api)!: recolor letters'],
    ['the issue when the agent changes its type', 'fix: GitHub login fails', 'chore: x'],
    ['the issue when the agent makes it breaking', 'fix: GitHub login fails', 'fix!: x'],
  ])('takes %s', (_name, issue, agent) => {
    expect(chooseTitle(issue, agent)).toBe(issue);
  });

  it.each([
    ['a plain issue title', PLAIN, 'fix(designer): recolor letters'],
    ['a capital after the type', 'fix: GitHub login fails', 'fix: keep the login with GitHub'],
    ['a breaking change with a capital', 'feat!: Drop the format', 'feat!: drop the format'],
  ])('takes the conventional title of the agent for %s', (_name, issue, agent) => {
    expect(chooseTitle(issue, agent)).toBe(agent);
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
