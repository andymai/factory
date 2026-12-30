import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { run } from '../src/command.ts';

export const ROOT = join(import.meta.dirname, '..');

export type Permissions = string | Readonly<Record<string, string>>;

export interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly shell?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly with?: Readonly<Record<string, string>>;
}

export interface Job {
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly permissions?: Permissions;
  readonly outputs?: Readonly<Record<string, string>>;
  readonly 'cache-mode'?: string;
  readonly 'timeout-minutes'?: number;
  readonly steps?: readonly Step[];
  readonly with?: Readonly<Record<string, string>>;
  readonly secrets?: Readonly<Record<string, string>>;
}

interface CallInput {
  readonly required?: boolean;
  readonly type?: string;
}

export interface Workflow {
  readonly env?: Readonly<Record<string, string>>;
  readonly on?: {
    readonly issues?: { readonly types: readonly string[] };
    readonly workflow_dispatch?: { readonly inputs: Readonly<Record<string, CallInput>> };
    readonly workflow_call?: Readonly<
      Record<'inputs' | 'secrets', Readonly<Record<string, CallInput>>>
    >;
  };
  readonly concurrency?: { readonly group: string; readonly 'cancel-in-progress': boolean };
  readonly permissions?: Permissions;
  readonly jobs: Readonly<Record<string, Job>>;
}

export const readWorkflow = (path: string): Workflow =>
  parse(readFileSync(join(ROOT, path), 'utf8')) as Workflow;

/** A workflow of this repo as it was at a commit. The clone needs its history for this. */
export const readWorkflowAt = (commit: string, path: string): Workflow =>
  parse(run('git', ['show', `${commit}:${path}`], { cwd: ROOT })) as Workflow;

export const workflowFiles = globSync('.github/workflows/*.{yml,yaml}', { cwd: ROOT }).toSorted();

export const canWrite = (permissions: Permissions = {}): boolean =>
  typeof permissions === 'string'
    ? permissions !== 'read-all'
    : Object.values(permissions).some((access) => access !== 'read' && access !== 'none');
