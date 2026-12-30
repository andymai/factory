import { describe, expect, it } from 'vitest';
import { MAX_ADDED_LINES, parseConfig } from './config.ts';

const APP = { id: 1, login: 'builder[bot]', userId: 2 };
const MINIMAL = { maintainers: ['ann'], app: APP };
/** The defaults of the limits that an older config does not have. */
const NEW_LIMITS = { workers: 1, runsPerDay: null, fixRounds: 2, reviewScore: null };
const parse = (extra: object) => parseConfig(JSON.stringify({ ...MINIMAL, ...extra }));

describe('parseConfig', () => {
  it('needs only the maintainers and the App', () => {
    expect(parse({})).toEqual({
      ...MINIMAL,
      reviewers: [],
      node: null,
      setup: [],
      commands: [],
      requiredChecks: [],
      generatedPaths: [],
      refusedPaths: [],
      refusedText: [],
      holdLabels: [],
      personAsAuthor: false,
      limits: { addedLines: MAX_ADDED_LINES, turns: 400, ...NEW_LIMITS },
    });
  });

  it('gives a project with older limits the defaults of the new ones', () => {
    const limits = { addedLines: 200, turns: 50 };
    expect(parse({ limits }).limits).toEqual({ ...limits, ...NEW_LIMITS });
  });

  it('takes zero for the limits of the gate', () => {
    const limits = { fixRounds: 0, reviewScore: 0 };
    expect(parse({ limits }).limits).toMatchObject(limits);
  });

  it('reads each setting of a project', () => {
    const settings = {
      reviewers: ['checker[bot]', 'ben'],
      node: '24',
      setup: ['make deps && make fonts'],
      commands: ['make test', 'cargo clippy'],
      requiredChecks: ['Build'],
      generatedPaths: ['Cargo.lock', '**/*.snap'],
      refusedPaths: ['deploy/', 'site.json'],
      refusedText: ['[deploy]'],
      holdLabels: ['needs-design'],
      personAsAuthor: true,
      limits: {
        addedLines: 200,
        turns: 50,
        workers: 3,
        runsPerDay: 100,
        fixRounds: 1,
        reviewScore: 4,
      },
    };
    expect(parse(settings)).toEqual({ ...MINIMAL, ...settings });
  });

  it.each([
    ['no maintainers', { maintainers: [] }, '"maintainers" must name at least one person'],
    ['a bot as a maintainer', { maintainers: ['x[bot]'] }, '"maintainers" has an entry'],
    ['a reviewer with a space', { reviewers: ['x y'] }, '"reviewers" has an entry'],
    ['the App as a reviewer', { reviewers: [APP.login] }, '"reviewers" must not name the App'],
    ['no App', { app: undefined }, '"app" must be an object'],
    ['a person as the App', { app: { ...APP, login: 'ann' } }, '"app.login" must be the bot'],
    ['a key with a spelling mistake', { refusedPath: ['x'] }, 'unknown key "refusedPath"'],
    ['a list that is a string', { setup: 'make' }, '"setup" must be a list'],
    ['a switch as text', { personAsAuthor: 'true' }, '"personAsAuthor" must be true or false'],
    ['a switch that is null', { personAsAuthor: null }, '"personAsAuthor" must be true or false'],
    ['a limit above the maximum', { limits: { addedLines: 401 } }, 'can be 400 at most'],
    ['a limit of zero', { limits: { turns: 0 } }, '"limits.turns" must be a positive'],
    ['no workers', { limits: { workers: 0 } }, '"limits.workers" must be a positive'],
    ['a day without runs', { limits: { runsPerDay: 0 } }, '"limits.runsPerDay" must be a positive'],
    ['more runs than the queue can count', { limits: { runsPerDay: 101 } }, 'can be 100 at most'],
    ['a limit that is null', { limits: { turns: null } }, '"limits.turns" must be a positive'],
    ['a review limit as text', { limits: { reviewScore: '4' } }, '"limits.reviewScore" must be'],
    ['a review limit below zero', { limits: { reviewScore: -1 } }, 'whole number of 0 or more'],
    ['a part of a fix round', { limits: { fixRounds: 1.5 } }, 'whole number of 0 or more'],
    ['limits that are null', { limits: null }, '"limits" must be an object'],
    ['a version with a command', { node: '24; curl x' }, '"node" must be a version'],
    ['a version without quotes', { node: 20.1 }, '"node" must be a version in quotes'],
  ])('refuses %s', (_name, extra, message) => {
    expect(() => parse(extra)).toThrow(message);
  });

  it('refuses a file that is not JSON', () => {
    expect(() => parseConfig('{')).toThrow('.github/factory/config.json: the file is not valid');
  });

  it.each([
    'bash',
    '/bin/bash',
    'Bash',
    './bin/sh x',
    'node',
    'python3.12 x.py',
    'curl',
    'pwsh x.ps1',
    'java Check.java',
    'socat',
    'gh api',
    'git push',
    'npx tool',
    'env A=1 x',
    'A=1 make',
    'timeout 5 bash',
  ])('does not let the agent run "%s"', (command) => {
    expect(() => parse({ commands: [command] })).toThrow('must not allow');
  });

  it.each(['make test', './gradlew check', 'cargo test', 'go vet'])('allows "%s"', (command) => {
    expect(parse({ commands: [command] }).commands).toEqual([command]);
  });

  it.each(['make,Bash(curl', 'make" --model x', 'make; ls', 'make $(ls)', 'a | b', ''])(
    'refuses a command that could change the allow list: %j',
    (command) => {
      expect(() => parse({ commands: [command] })).toThrow('"commands" has an entry');
    }
  );

  it.each(['generatedPaths', 'refusedPaths'])('refuses a bad pattern in "%s"', (name) => {
    expect(() => parse({ [name]: ["a' b"] })).toThrow(`"${name}" has an entry`);
  });
});
