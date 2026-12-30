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
    ['the issue when the agent announces a breaking change', PLAIN, 'feat!: recolor letters'],
    ['the issue when the agent breaks one scope', PLAIN, 'feat(api)!: recolor letters'],
  ])('takes %s', (_name, issue, agent) => {
    expect(chooseTitle(issue, agent)).toBe(issue);
  });

  it('takes the conventional title of the agent for a plain issue title', () => {
    expect(chooseTitle(PLAIN, 'fix(designer): recolor letters')).toBe(
      'fix(designer): recolor letters'
    );
  });
});

describe('composeBody', () => {
  it('closes the issue and links the run', () => {
    expect(composeBody('## Why\n\nDone.\n', 42, 'https://run')).toBe(
      '## Why\n\nDone.\n\nCloses #42\n\n<sub>Opened by the factory worker. Run: https://run</sub>\n'
    );
  });

  it.each(['Closes #42', 'fixes #42', 'Resolved #42', 'Closes: #42'])(
    'adds no second closing line after "%s"',
    (line) => {
      expect(composeBody(`${line}. More.`, 42, 'https://run').match(/#42\b/g)).toHaveLength(1);
    }
  );

  it('does not take a longer number for the issue', () => {
    expect(composeBody('Closes #420', 42, 'https://run')).toContain('\n\nCloses #42\n');
  });

  it.each([null, '  '])('says that the agent wrote no text for %j', (body) => {
    expect(composeBody(body, 42, 'https://run')).toContain('The worker wrote no text');
  });
});
