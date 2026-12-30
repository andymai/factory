/**
 * The path patterns of a project's config. They start at the root of the repo:
 * `*` is a part of one name, and `**` is any number of folders. A pattern that
 * finds a folder also finds all that is in it. A `/` at the end changes nothing.
 */
export const isPattern = (text: string): boolean =>
  namesOf(text).every(
    (name) => name === '**' || (/^[\w@.*+ -]+$/.test(name) && !/^\.\.?$|\*\*/.test(name))
  );

const namesOf = (pattern: string): string[] => pattern.replace(/\/$/, '').split('/');

/** Upper and lower case are the same, because they are the same file on some computers. */
export function matches(path: string, pattern: string): boolean {
  const names = namesOf(pattern);
  const source = names
    .map((name, index) => {
      const isLast = index === names.length - 1;
      if (name === '**') return isLast ? '.*' : '(?:.*/)?';
      const part = name.split('*').map(RegExp.escape).join('[^/]*');
      return isLast ? part : `${part}/`;
    })
    .join('');
  return new RegExp(`^${source}(?:/.*)?$`, 'is').test(path);
}

/** Git pathspecs that leave out the same files. Git looks into a folder only without a `*`. */
export function excludePathspecs(pattern: string): string[] {
  const path = namesOf(pattern).join('/');
  const paths = path.includes('*') ? [path, `${path}/**`] : [path];
  return paths.map((spec) => `:(exclude,glob,icase)${spec}`);
}
