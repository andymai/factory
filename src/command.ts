import { execFileSync } from 'node:child_process';

export interface CommandOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** What the program reads from its standard input. */
  readonly input?: string;
}

interface NodeFailure {
  readonly code?: string;
  readonly signal?: string | null;
  readonly status?: number | null;
}

/**
 * Runs a program and gives its output. The errors of Node have the whole command
 * in them. Here, that is often a text of the agent, and in the log of a run, a
 * line of it could be a command to the runner. So this error has only the
 * program and the code, the signal or the status.
 */
export function run(
  program: string,
  args: readonly string[],
  options: CommandOptions = {}
): string {
  let failure: NodeFailure;
  try {
    return execFileSync(program, args, {
      ...options,
      encoding: 'utf8',
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    failure = error as NodeFailure;
  }
  const { code, signal, status } = failure;
  throw new Error(`${program} failed with ${code ?? signal ?? `status ${status}`}.`);
}
