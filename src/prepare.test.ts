import { describe, expect, it } from 'vitest';
import { aConfig, anIssue } from '../test/fixtures.ts';
import { prepare } from './prepare.ts';

const project = {
  config: aConfig({ node: '24', setup: ['make deps', 'make fonts'], holdLabels: ['feature'] }),
  notes: 'Use the metric system.',
};
const start = { template: '{{base}}: {{notes}}', base: 'main', branch: 'factory/issue-5-77-1' };

describe('prepare', () => {
  it('gives the agent its files and the workflow its values', () => {
    const { files, outputs } = prepare(anIssue(), project, start);
    expect(files['brief.md']).toContain('# Task #5: fix: a thing');
    expect(files['notes.md']).toBe('Use the metric system.\n');
    expect(outputs).toMatchObject({
      branch: 'factory/issue-5-77-1',
      node: '24',
      setup: 'make deps\nmake fonts',
      prompt: 'main: Use the metric system.',
      bot_id: '2',
      bot_name: 'builder[bot]',
    });
  });

  it('gives an empty version for a project that needs none', () => {
    const { outputs } = prepare(anIssue(), { ...project, config: aConfig() }, start);
    expect(outputs).toMatchObject({ node: '', setup: '' });
  });

  it.each([
    ['is not by a trusted author', { author: 'stranger' }],
    ['has the feature label', { labels: ['feature'] }],
    ['has the factory:pr-open label', { labels: ['factory:pr-open'] }],
  ])('does not start on an issue that %s', (reason, issue) => {
    expect(() => prepare(anIssue(issue), project, start)).toThrow(`because it ${reason}.`);
  });
});
