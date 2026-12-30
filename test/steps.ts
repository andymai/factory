import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aFolder } from './repo.ts';
import { readWorkflow, type Job, type Step } from './workflows.ts';

export const workerJob = (name: string): Job => {
  const job = readWorkflow('.github/workflows/worker.yml').jobs[name];
  if (job === undefined) throw new Error(`worker.yml has no job "${name}".`);
  return job;
};

export const stepsOf = (job: Job): readonly Step[] => job.steps ?? [];

/** The shell text of a step, so that a test can run it. */
export function scriptOf(job: Job, name: string): string {
  const script = stepsOf(job).find((step) => step.name === name)?.run;
  if (script === undefined) throw new Error(`No step with a script has the name "${name}".`);
  return script;
}

/** A folder for the `PATH` with stand-ins for programs, each one a line of shell. */
export function programs(lines: Readonly<Record<string, string>>): string {
  const folder = join(aFolder(), 'bin');
  mkdirSync(folder);
  for (const [name, line] of Object.entries(lines)) {
    writeFileSync(join(folder, name), `#!/bin/sh\n${line}\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return folder;
}

export const runScript = (script: string, cwd: string, env: Record<string, string>) =>
  spawnSync('/bin/bash', ['-eo', 'pipefail', '-c', script], { cwd, env, encoding: 'utf8' });
