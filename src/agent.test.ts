import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aConfig } from '../test/fixtures.ts';
import { ROOT } from '../test/workflows.ts';
import { agentArguments, fillTemplate, workerPrompt } from './agent.ts';
import { ALWAYS_REFUSED } from './refusal.ts';
import { sizeCommand } from './size.ts';

const config = aConfig({
  commands: ['make test'],
  requiredChecks: ['Build'],
  generatedPaths: ['deps.lock'],
  refusedPaths: ['site.json'],
  refusedText: ['[deploy]'],
  limits: { ...aConfig().limits, addedLines: 250, turns: 60 },
});

const rules = (option: string): string[] =>
  new RegExp(`--${option} "([^"]*)"`).exec(agentArguments(config))?.[1]?.split(',') ?? [];

describe('agentArguments', () => {
  it('allows the commands of the project, and edits in the repository only', () => {
    expect(rules('allowedTools')).toContain('Bash(make test:*)');
    expect(rules('allowedTools').filter((rule) => !rule.startsWith('Bash('))).toEqual([
      'Edit(./**)',
    ]);
    expect(agentArguments(config)).toContain('--max-turns 60 ');
  });

  it('keeps git local', () => {
    const git = rules('allowedTools').filter((rule) => rule.startsWith('Bash(git'));
    expect(git).toHaveLength(9);
    expect(git.join()).not.toMatch(/push|fetch|remote|config|-c|checkout|git:/);
  });

  it('denies the web, the GitHub CLI and the hooks of git', () => {
    expect(rules('disallowedTools')).toEqual([
      'WebFetch',
      'WebSearch',
      'Bash(gh:*)',
      'Bash(curl:*)',
      'Bash(wget:*)',
      'Edit(./.git/**)',
    ]);
  });
});

describe('fillTemplate', () => {
  it('does not fill a name inside a value', () => {
    expect(fillTemplate('{{a}} {{b}}', { a: '{{b}}', b: '$&' })).toBe('{{b}} $&');
  });

  it('stops at a name without a value', () => {
    expect(() => fillTemplate('{{a}}', {})).toThrow('no value for "a"');
  });
});

describe('workerPrompt', () => {
  const template = readFileSync(join(ROOT, 'prompts/worker.md'), 'utf8');
  const prompt = workerPrompt(template, { config, notes: 'Use the metric system.' }, 'main');

  it('gives the agent the same limits that the publish step uses', () => {
    expect(prompt).toContain('fewer than 250 lines');
    expect(prompt).toContain(`\n    ${sizeCommand('main...HEAD', config)}\n`);
    for (const path of [...ALWAYS_REFUSED, 'site.json']) expect(prompt).toContain(`\`${path}\``);
    expect(prompt).toContain('pull request text, in upper or lower case: `[deploy]`. When');
  });

  it('names the commands and the checks, and ends with the notes', () => {
    expect(prompt).toContain('For this project you can run: `make test`.');
    expect(prompt).toContain('must pass on the pull request: `Build`.');
    expect(prompt.endsWith('# Notes of this project\n\nUse the metric system.\n')).toBe(true);
  });

  it('has no sentence about forbidden text for a project without one', () => {
    const plain = workerPrompt(template, { config: aConfig(), notes: '' }, 'main');
    expect(plain).toContain('`.factory/`. When the brief needs');
  });
});

describe('the reviewer agents', () => {
  it.each(['factory-reviewer', 'factory-rule-reviewer'])(
    'only read, and get the diff from the file that the worker writes: %s',
    (name) => {
      const text = readFileSync(join(ROOT, 'agents', `${name}.md`), 'utf8');
      expect(text).toContain(`\nname: ${name}\n`);
      expect(text).toContain('\ntools: Read, Grep, Glob\n');
      const prompt = readFileSync(join(ROOT, 'prompts/worker.md'), 'utf8');
      expect(prompt).toContain(`"${name}"`);
      const diff = /git diff \S+ --output=(\S+)`/.exec(prompt)?.[1];
      expect(text).toContain(`Read all of \`${diff}\``);
    }
  );
});
