import type { Project, ProjectConfig } from './config.ts';
import { ALWAYS_REFUSED } from './refusal.ts';
import { sizeCommand } from './size.ts';

const MODEL = 'claude-opus-5-6';

/** Local git without a push, a remote, a config change or `-c`, and tools that read files. */
const COMMANDS = [
  'git status',
  'git diff',
  'git log',
  'git show',
  'git add',
  'git commit',
  'git restore',
  'git rm',
  'git mv',
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'rg',
  'grep',
  'mkdir',
];

/** A file in `.git` can be a hook, and `git commit` starts it. */
const DENIED = [
  'WebFetch',
  'WebSearch',
  'Bash(gh:*)',
  'Bash(curl:*)',
  'Bash(wget:*)',
  'Edit(./.git/**)',
];

/**
 * With `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, Claude Code always uses the default
 * permission mode, so each edit and each command of the agent needs a rule
 * here. `Edit(./**)` keeps the edits in the repository.
 */
export function agentArguments({ commands, limits }: ProjectConfig): string {
  const allowed = [
    'Edit(./**)',
    ...[...commands, ...COMMANDS].map((command) => `Bash(${command}:*)`),
  ];
  return [
    `--model ${MODEL}`,
    `--max-turns ${limits.turns}`,
    `--allowedTools "${allowed.join(',')}"`,
    `--disallowedTools "${DENIED.join(',')}"`,
  ].join(' ');
}

const list = (items: readonly string[], none: string): string =>
  items.length === 0 ? none : items.map((item) => `\`${item}\``).join(', ');

/** Fills each `{{name}}` one time, so a value that contains `{{` stays as it is. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The prompt has no value for "${name}".`);
    return value;
  });
}

/** The agent reads its rules from the same config that the publish step uses to refuse work. */
export function workerPrompt(template: string, { config, notes }: Project, base: string): string {
  const { refusedText } = config;
  return fillTemplate(template, {
    base,
    notes,
    limit: String(config.limits.addedLines),
    size_command: sizeCommand(`${base}...HEAD`, config),
    commands: list(config.commands, 'no command of its own'),
    required_checks: list(config.requiredChecks, 'all of them'),
    refused_paths: list([...ALWAYS_REFUSED, ...config.refusedPaths], ''),
    refused_text:
      refusedText.length === 0
        ? ''
        : `Do not write one of these texts in a commit message, the title, or the pull request text, in upper or lower case: ${list(refusedText, '')}. `,
  });
}
