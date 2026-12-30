/**
 * The path patterns of a project's config. They start at the root of the repo:
 * `*` is a part of one name, `**` is any number of folders, and a pattern that
 * ends with `/` is a folder with all that is in it.
 */
export const isPattern = (text: string): boolean =>
  text
    .replace(/\/$/, '')
    .split('/')
    .every((name) => name === '**' || (/^[\w@.*+ -]+$/.test(name) && !/^\.\.?$|\*\*/.test(name)));

/**
 * A folder pattern also finds a link with the name of the folder. Upper and
 * lower case are the same, because they are the same file on some computers.
 */
export function matches(path: string, pattern: string): boolean {
  const names = pattern.replace(/\/$/, '').split('/');
  const source = names
    .map((name, index) => {
      if (name === '**') return index === names.length - 1 ? '.*' : '(?:.*/)?';
      const part = name.split('*').map(RegExp.escape).join('[^/]*');
      return index === names.length - 1 ? part : `${part}/`;
    })
    .join('');
  return new RegExp(`^${source}${pattern.endsWith('/') ? '(?:/.*)?' : ''}$`, 'is').test(path);
}

/** The pattern as a git pathspec that leaves its files out. */
export const excludePathspec = (pattern: string): string =>
  `:(exclude,glob)${pattern.replace(/\/$/, '/**')}`;
