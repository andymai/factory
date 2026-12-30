export type Fields = Readonly<Record<string, unknown>>;

/** The value as an object, or null when it is anything else. */
export const asFields = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;

/** For a file that the agent can write: null also when the text is not JSON. */
export function parseFields(text: string): Fields | null {
  try {
    return asFields(JSON.parse(text));
  } catch {
    return null;
  }
}
