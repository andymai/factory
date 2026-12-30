import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aFolder, aRepo, git } from '../test/repo.ts';
import { ROOT } from '../test/workflows.ts';

const CONFIG = {
  maintainers: ['ann'],
  app: { id: 1, login: 'builder[bot]', userId: 2 },
  setup: ['make deps', 'make fonts'],
};
const ISSUE = {
  number: 5,
  title: 'fix: a thing',
  html_url: 'https://github.com/o/r/issues/5',
  user: { login: 'ann' },
  state: 'open',
  labels: [],
  assignees: [],
};

function main(command: string, cwd: string, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(ROOT, 'src/main.ts'), command], {
    cwd,
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
}

/** Reads the outputs as the runner does: `name<<end`, the value, `end`. */
const outputsOf = (file: string): Record<string, string> =>
  Object.fromEntries(
    [...readFileSync(file, 'utf8').matchAll(/^(\w+)<<(\S+)\n([\s\S]*?)\n\2$/gm)].map(
      ([, name, , value]) => [name, value]
    )
  );

describe('main.ts', () => {
  it('prepares the run in a checkout of the project', () => {
    const cwd = aRepo(['readme.md']);
    mkdirSync(join(cwd, '.github/factory'), { recursive: true });
    writeFileSync(join(cwd, '.github/factory/config.json'), JSON.stringify(CONFIG));
    writeFileSync(join(cwd, '.github/factory/notes.md'), 'branch<<x\nevil\nx\n');
    git(cwd, 'add', '--all');
    git(cwd, 'commit', '--quiet', '--message', 'chore: join the factory');
    const bin = aFolder();
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/bash\ncase "$*" in *comments*) ;; *) echo '${JSON.stringify(ISSUE)}' ;; esac\n`
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const output = join(bin, 'output');

    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '77',
      WORK_ATTEMPT: '2',
      GITHUB_OUTPUT: output,
      BASE: 'main',
      ISSUE: '5',
    };
    const { status, stderr } = main('prepare', cwd, env);
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    const outputs = outputsOf(output);
    expect(outputs).toMatchObject({
      branch: 'factory/issue-5-77-2',
      setup: 'make deps\nmake fonts',
      node: '',
    });
    expect(outputs.prompt).toContain('branch<<x\nevil\nx');
    expect(readFileSync(join(cwd, '.factory/brief.md'), 'utf8')).toContain('# Task #5');
    expect(git(cwd, 'status', '--porcelain')).toBe('');

    // The same number as a pull request, from a branch that the factory did not make.
    const pull = JSON.stringify({ ...ISSUE, pull_request: {} });
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/bash\ncase "$*" in *pulls/5) echo '{"head":{"ref":"mine","repo":{"id":1}},"base":{"repo":{"id":1}}}' ;; *per_page*) ;; *) echo '${pull}' ;; esac\n`
    );
    const refused = main('prepare', cwd, { ...env, WORK_ATTEMPT: '3' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('is not from a branch of the factory');
    expect(readFileSync(output, 'utf8')).not.toContain('factory/issue-5-77-3');
  });

  it('describes a session without any token or repository', () => {
    const cwd = aFolder();
    const file = join(cwd, 'session.json');
    writeFileSync(file, '[{"type":"result","num_turns":3}]');
    expect(main('session', cwd, { EXECUTION_FILE: file }).stdout).toContain('3 turns');
    for (const none of ['', join(cwd, 'none')]) {
      expect(main('session', cwd, { EXECUTION_FILE: none }).stdout).toContain(
        'left no execution file'
      );
    }
  });

  it('stops at an unknown command and at a wrong issue number', () => {
    const cwd = aFolder();
    for (const command of ['deploy', 'toString', '__proto__', '']) {
      expect(main(command, cwd).status).toBe(2);
    }
    const { status, stderr } = main('prepare', cwd, { GITHUB_REPOSITORY: 'o/r', ISSUE: '5; ls' });
    expect(status).toBe(1);
    expect(stderr).toContain('Not an issue: 5; ls');
  });
});
