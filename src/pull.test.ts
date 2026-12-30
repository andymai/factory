import { describe, expect, it } from 'vitest';
import { chooseTitle, composeBody, refuseToken } from './pull.ts';

describe('refuseToken', () => {
  it.each([
    ['a missing token', null, 'is missing'],
    ['a token that reaches every repo of its owner', 'ghp_wide', 'is not a fine-grained token'],
  ])('refuses %s', (_name, token, reason) => {
    expect(refuseToken(token)).toContain(reason);
  });

  it('takes a fine-grained token', () => {
    expect(refuseToken('github_pat_new')).toBeNull();
  });
});

describe('chooseTitle', () => {
  const PLAIN = 'Letters keep their color';

  it.each([
    ['a breaking change of a person', 'feat(api)!: drop the old format', 'fix: x'],
    ['the issue when the agent takes back a breaking change', 'feat(api)!: x', 'feat(api): x'],
    ['the issue when the agent gives no title', PLAIN, null],
    ['the conventional issue when the agent gives no title', 'fix(api): x', null],
    ['the issue when the agent changes the scope', 'fix(api): x', 'fix(editor): x'],
    ['the issue when the agent leaves out the scope', 'fix(api): x', 'fix: x'],
    ['the issue when the agent adds a scope', 'fix: x', 'fix(api): x'],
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
    [
      'an issue title that says more than the change does',
      'fix(parser): refuse an empty name and an empty date',
      'fix(parser): refuse an empty name',
    ],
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

  it.each([
    ['a line', 'It works.\n\nCloses #42\n\n## Why', 'It works.\n\n\n## Why'],
    ['the first line', 'Closes #42.\n\n## Why', '## Why'],
    ['the last line', '## Why\n\nfixes: #42', '## Why'],
    ['the line below a heading', '## Issue\nCloses #42\n## Why', '## Issue\n## Why'],
    ['a line with the line end of Windows', 'It works.\r\n\r\nCloses #42\r\n', 'It works.'],
    ['an item of a list', '- Resolves #42\n- It works.', '- It works.'],
    ['an item with a plus', '+ Closes #42\n+ It works.', '+ It works.'],
    ['an item with a number', '1. It works.\n2. Closes #42', '1. It works.'],
    ['a line below a code block', '```\nx\n```\n\nCloses #42', '```\nx\n```'],
    ['the start of a paragraph', 'Closes #42. It works.', 'It works.'],
    ['the start of an item', '- Closes #42. It works.', '- It works.'],
  ])('leaves out %s of the agent that closes the issue again', (_name, agentBody, rest) => {
    expect(composeBody(agentBody, 42, 'https://run')).toBe(
      `Closes #42. The factory worker opened this pull request in [this run](https://run).\n\n${rest}\n`
    );
  });

  it.each([
    'Closes #421',
    'Closes #7',
    'This closes #42 for one of two browsers.',
    'Closes #42 only for new files.',
    'Closes #42\nonly for new files.',
    'For new files, this change\ncloses #42.',
    'For new files, this change\ncloses #42. It works.',
    '- Closes #42\n  - only for new files',
    'An example:\n\n```md\n\nCloses #42\n\n```',
    '~~~~\n~~~\n\nCloses #42\n\n~~~~',
  ])('keeps the text %j', (agentBody) => {
    expect(composeBody(agentBody, 42, 'https://run')).toContain(`\n\n${agentBody}\n`);
  });

  it.each([null, '  ', 'Closes #42'])('says that the agent wrote no text for %j', (body) => {
    expect(composeBody(body, 42, 'https://run')).toContain('The worker wrote no text');
  });
});
