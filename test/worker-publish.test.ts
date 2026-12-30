import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder } from './repo.ts';
import { runScript, scriptOf, stepsOf, workerJob } from './steps.ts';
import { ROOT, readWorkflow, type Step } from './workflows.ts';

const publish = workerJob('publish');
const steps = stepsOf(publish);
const last = steps.at(-1);
const holdersOf = (text: string) =>
  steps.filter((step) => JSON.stringify(step).includes(text)).map((step) => step.name);

describe('the publish job', () => {
  it('runs after each accepted task, also when the agent failed, but not after a cancel', () => {
    expect(publish.if).toBe(
      "!cancelled() && github.ref == 'refs/heads/factory/runner' && needs.work.outputs.accepted == 'true'"
    );
  });

  it('gives the key and the tokens to one step each', () => {
    expect(holdersOf('secrets.FACTORY_APP_PRIVATE_KEY')).toEqual(['Get a token of the App']);
    expect(holdersOf('steps.token.outputs.token')).toEqual([last?.name]);
    expect(holdersOf('secrets.FACTORY_PR_TOKEN')).toEqual([last?.name]);
    expect(JSON.stringify(publish)).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(JSON.stringify(workerJob('work'))).not.toMatch(/FACTORY_\w+_(?:KEY|TOKEN)/);
  });

  it('asks for a token that cannot change a workflow file', () => {
    const token = steps.find((step) => step.id === 'token')?.with ?? {};
    const permissions = Object.entries(token).filter(([name]) => name.startsWith('permission-'));
    expect(Object.fromEntries(permissions)).toEqual({
      'permission-contents': 'write',
      'permission-issues': 'write',
      'permission-pull-requests': 'write',
    });
  });

  it('starts only the factory, and nothing from the project or from the artifact', () => {
    expect(steps.flatMap((step) => step.run ?? [])).toEqual([
      expect.stringMatching(/^id="\$\(jq .*\necho "id=\$id" >> "\$GITHUB_OUTPUT"\n$/),
      'node ../factory/src/main.ts publish',
    ]);
    expect(steps.filter((step) => step.uses?.startsWith('./'))).toEqual([]);
  });

  it('takes no name of a branch from the job of the agent', () => {
    expect(
      JSON.stringify(publish)
        .match(/needs\.work\.[\w.]+/g)
        ?.toSorted()
    ).toEqual([
      'needs.work.outputs.accepted',
      'needs.work.outputs.artifact',
      'needs.work.outputs.attempt',
      'needs.work.outputs.pull_head',
      'needs.work.outputs.start_sha',
      'needs.work.result',
    ]);
  });

  it('gets the last commit of the pull request from a step before the agent', () => {
    const work = workerJob('work');
    const ids = stepsOf(work).map((step) => step.id);
    expect(work.outputs?.pull_head).toBe('${{ steps.prepare.outputs.pull_head }}');
    expect(ids.indexOf('prepare')).toBeLessThan(ids.indexOf('agent'));
    expect(last?.env?.PULL_HEAD).toBe('${{ needs.work.outputs.pull_head }}');
  });

  it('sets each value that a command reads, in the step that runs the command', () => {
    const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8');
    const read = [...main.matchAll(/env\('(\w+)'\)/g)].map(([, name]) => name ?? '');
    const names = new Set(read.filter((name) => !name.startsWith('GITHUB_')));
    const toPrepare = ['BASE', 'ISSUE', 'WORK_ATTEMPT'];
    expect(names).toEqual(new Set([...toPrepare, 'START_SHA', 'WORK_FOLDER', 'WORK_RESULT']));

    const shared = Object.keys(readWorkflow('.github/workflows/worker.yml').env ?? {});
    const given = (step?: Step) => [...shared, ...Object.keys(step?.env ?? {})];
    const prepare = stepsOf(workerJob('work')).find((step) => step.id === 'prepare');
    expect(given(prepare)).toEqual(expect.arrayContaining(toPrepare));
    expect(given(last)).toEqual(expect.arrayContaining([...names]));
  });

  it('does not blame the agent when the download of its work fails', () => {
    const download = steps.find((step) => step.uses?.startsWith('actions/download-artifact@'));
    expect(download).toMatchObject({ if: "needs.work.outputs.artifact != ''" });
    expect(download).not.toHaveProperty('continue-on-error');
  });

  it('reads the App from the config of the project, and stops without it', () => {
    const cwd = aFolder();
    const output = join(cwd, 'output');
    const env = { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output };
    const script = scriptOf(publish, 'Read the App from the config');
    expect(runScript(script, cwd, env).status).not.toBe(0);
    mkdirSync(join(cwd, 'project/.github/factory'), { recursive: true });
    writeFileSync(join(cwd, 'project/.github/factory/config.json'), '{"app":{"id":7}}');
    expect(runScript(script, cwd, env).status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe('id=7\n');
  });
});
