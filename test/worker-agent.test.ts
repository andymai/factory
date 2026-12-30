import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder, aRepo, commitFiles, git } from './repo.ts';
import { runScript, scriptOf, stepsOf, workerJob } from './steps.ts';

const work = workerJob('work');
const steps = stepsOf(work);
const agent = steps.findIndex((step) => step.id === 'agent');

describe('the agent step', () => {
  it('gives the Claude token to the agent step only, and no other secret to any step', () => {
    const holders = steps.filter((step) => JSON.stringify(step).includes('secrets.'));
    expect(holders.map((step) => step.id)).toEqual(['agent']);
    expect(JSON.stringify(holders).match(/secrets\.\w+/g)).toEqual([
      'secrets.CLAUDE_CODE_OAUTH_TOKEN',
    ]);
  });

  it('keeps the tokens away from the programs that the agent starts', () => {
    expect(steps[agent]?.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1');
    const isolation = steps.findIndex((step) => step.run?.includes('bubblewrap'));
    const closed = steps.findIndex((step) => step.name === 'Close the ways out of the isolation');
    expect(isolation).toBeGreaterThan(-1);
    expect(closed).toBeGreaterThan(isolation);
    expect(agent).toBe(closed + 1);
    expect(JSON.stringify(steps.slice(agent))).not.toContain('sudo');
  });
});

describe('the steps after the agent', () => {
  it('uses nothing that the agent could change in the steps after it', () => {
    const after = steps.slice(agent + 1);
    expect(after).toHaveLength(4);
    for (const step of after) {
      expect(step.env).toMatchObject({
        BASH_ENV: '',
        LD_AUDIT: '',
        LD_LIBRARY_PATH: '',
        LD_PRELOAD: '',
        NODE_EXTRA_CA_CERTS: '',
        NODE_TLS_REJECT_UNAUTHORIZED: '',
        OPENSSL_CONF: '',
      });
      expect(step.uses ?? '').not.toMatch(/^\.\//);
      if (step.run === undefined) continue;
      expect(step.shell).toBe('/usr/bin/bash --noprofile --norc -p -eo pipefail {0}');
      expect(step.run).toMatch(/^exit 1$|\/usr\/bin\/env -i /);
    }
  });

  it('declares a shell that bash can start', () => {
    const script = join(aFolder(), 'step.sh');
    writeFileSync(script, 'echo ran\n');
    const [, ...options] = (steps.at(-1)?.shell ?? '').replace('{0}', script).split(' ');
    const { stdout, stderr } = spawnSync('/bin/bash', options, { env: {}, encoding: 'utf8' });
    expect({ stdout, stderr }).toEqual({ stdout: 'ran\n', stderr: '' });
  });
});

function collect(act: (cwd: string) => void) {
  const cwd = aRepo(['a.ts']);
  const start = git(cwd, 'rev-parse', 'HEAD').trim();
  mkdirSync(join(cwd, '.factory'));
  act(cwd);
  const temp = aFolder();
  const output = join(temp, 'output');
  const { status } = runScript(scriptOf(work, 'Collect the work'), cwd, {
    GITHUB_OUTPUT: output,
    RUNNER_TEMP: temp,
    START_SHA: start,
  });
  const folder = /^folder=(.*)$/m.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
  return { status, cwd, file: (name: string) => join(folder, name) };
}

describe('the collection of the work', () => {
  it('takes the two text files and a bundle of the new commits', () => {
    const { status, cwd, file } = collect((repo) => {
      writeFileSync(join(repo, '.factory/result.json'), '{"status":"ready"}');
      writeFileSync(join(repo, '.factory/pr-body.md'), 'Text');
      git(repo, 'switch', '--quiet', '--create', 'a-name-of-the-agent');
      commitFiles(repo, { 'b.ts': 1 });
    });
    expect(status).toBe(0);
    expect(readFileSync(file('result.json'), 'utf8')).toBe('{"status":"ready"}');
    expect(readFileSync(file('pr-body.md'), 'utf8')).toBe('Text');
    expect(git(cwd, 'bundle', 'list-heads', file('work.bundle'))).toBe(
      `${git(cwd, 'rev-parse', 'HEAD').trim()} HEAD\n`
    );
  });

  it('takes no link, no bundle of the agent and no other file', () => {
    const secret = join(aFolder(), 'secret');
    writeFileSync(secret, 'secret');
    const { status, file } = collect((repo) => {
      symlinkSync(secret, join(repo, '.factory/pr-body.md'));
      writeFileSync(join(repo, '.factory/work.bundle'), 'of the agent');
      writeFileSync(join(repo, '.factory/other'), 'x');
    });
    expect(status).toBe(0);
    for (const name of ['pr-body.md', 'work.bundle', 'other']) {
      expect(existsSync(file(name))).toBe(false);
    }
  });

  it('keeps the text files when git cannot make the bundle', () => {
    const { status, file } = collect((repo) => {
      writeFileSync(join(repo, '.factory/result.json'), '{"status":"ready"}');
      writeFileSync(join(repo, '.git/HEAD'), 'broken');
    });
    expect(status).not.toBe(0);
    expect(existsSync(file('result.json'))).toBe(true);
  });

  it('takes nothing through a link in the place of the folder', () => {
    const { status, file } = collect((repo) => {
      const other = aFolder();
      writeFileSync(join(other, 'result.json'), '{}');
      spawnSync('rm', ['-r', join(repo, '.factory')]);
      symlinkSync(other, join(repo, '.factory'));
    });
    expect({ status, taken: existsSync(file('result.json')) }).toEqual({ status: 0, taken: false });
  });
});
