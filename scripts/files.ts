import type { AppIdentity } from '../src/config.ts';
import { CONFIG_FILE, NOTES_FILE } from './plan.ts';

const DOCS = 'https://github.com/andymai/factory/blob/main/docs/project-files.md';

export const fillConfig = (template: string, maintainer: string, app: AppIdentity): string =>
  `${JSON.stringify({ ...JSON.parse(template), maintainers: [maintainer], app }, null, 2)}\n`;

/** The worker at `main` needs one more right than the worker at the commit of the template. */
export const followMain = (workflow: string): string =>
  workflow
    .replace(/@[0-9a-f]{40} #.*$/m, '@main # zizmor: ignore[unpinned-uses]')
    .replace(/^ {4}permissions:\r?\n/m, '$&      actions: read\n');

/** The text of the pull request. `files` has the content of each file that it adds. */
export function pullText(files: ReadonlyMap<string, string>): string {
  const { maintainers: _, app: __, ...open } = JSON.parse(files.get(CONFIG_FILE) ?? '{}');
  const choices = Object.entries(open).map(
    ([key, value]) => `- \`${key}\`: now \`${JSON.stringify(value)}\``
  );
  if (files.has(NOTES_FILE)) choices.push(`- All of \`${NOTES_FILE}\`, which is only an example`);
  return [
    'This pull request adds the files that the factory needs in this project:',
    [...files.keys()].map((path) => `- \`${path}\``).join('\n'),
    ...(choices.length > 0
      ? [
          `The values below are examples. Before the merge, a person must choose each one. [Project files](${DOCS}) explains them.`,
          choices.join('\n'),
        ]
      : []),
    'After the merge, run the setup command again. It does the steps that are left.',
  ].join('\n\n');
}
