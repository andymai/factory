import { parseConfig, type ProjectConfig } from '../src/config.ts';
import type { Issue } from '../src/issue.ts';

export const aConfig = (settings: Partial<ProjectConfig> = {}): ProjectConfig => ({
  ...parseConfig(
    JSON.stringify({ maintainers: ['ann'], app: { id: 1, login: 'builder[bot]', userId: 2 } })
  ),
  ...settings,
});

export const anIssue = (fields: Partial<Issue> = {}): Issue => ({
  number: 5,
  title: 'fix: a thing',
  body: 'The thing is broken.',
  url: 'https://github.com/o/r/issues/5',
  author: 'ann',
  isOpen: true,
  isPullRequest: false,
  labels: [],
  assignees: [],
  comments: [],
  ...fields,
});
