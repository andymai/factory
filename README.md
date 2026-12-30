<div align="center">

# Factory

A maintainer gives it a GitHub issue. An agent makes the change with its tests, and the project gets a pull request that is small enough to review.

[How it works](#how-it-works) · [Quick Start](#quick-start) · [Example](#a-real-example) · [Results](#results) · [Safety](#safety) · [Design](#design) · [Status](#status)

</div>

---

Factory is a set of GitHub Actions workflows, with [Claude Code](https://code.claude.com/docs/en/overview) as the agent. One copy of the code serves each project. A project adds a settings file, a file of notes and one short workflow.

I built the first version inside [gridfinity-layout-tool](https://github.com/andymai/gridfinity-layout-tool), where it merged 258 pull requests in 20 days. This repo is the version for any project. Its parts come over one at a time, so read [Status](#status) for what works today.

## How it works

![Six steps. 1: a maintainer writes an issue and starts the worker. 2: an agent works on runner 1, where the token can only read. 3: a script checks the commits on runner 2, where the token can write. 4: it opens a pull request. 5: the checks and reviews of the project run. 6: a person merges. Without a pull request, the issue gets the reason or a question.](docs/flow.svg)

- **The agent** reads the issue, the rules of the project (`CLAUDE.md`, skills) and the notes. It writes a test that fails, makes the change, and runs the project's own checks.
- **Two more agents** review the diff before the run ends. They get the issue, the notes and the change, but not the reasons of the first agent. When a review fails, the run goes on, and the pull request says that the review is missing.
- **The publish job** refuses a change that a person must make, such as a change to CI. It also refuses a change with 400 added lines or more.

Labels say where an issue is. A person gives the first one. The factory gives the other ones, and then takes away the old one:

| Label             | What it says                                                          |
| ----------------- | --------------------------------------------------------------------- |
| `factory:queued`  | It waits for the [queue](docs/project-files.md#queue).                |
| `factory:running` | The queue started the worker on it.                                   |
| `factory:pr-open` | The pull request is open.                                             |
| `factory:blocked` | The agent asks a question in a comment. Answer it, and start again.   |
| `factory:failed`  | There is no pull request. A comment gives the reason and the run log. |
| `factory:handoff` | A person has the pull request now, and only a person takes this away. |

The worker does not start on some issues, for example on a closed one or on one with a hold label. The reason is then only in the log of the run or of the queue.

## Quick Start

You need a project with CI on its pull requests, a Claude subscription, and admin rights on the repo. If your default branch has another name than `main`, use that name in this section.

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) that can write contents, issues and pull requests. Install it on this one repo.
2. In a clone of this repo, run `npm run setup -- <owner>/<repo>`. It adds the secrets and opens a pull request with the [project files](docs/project-files.md). The [setup](docs/project-files.md#setup) says which variables it needs. It uses 1Password, and it has the same steps by hand.
3. In that pull request, choose the values that its text lists. Merge it, and run the same command again. It adds the branch of the worker and its ruleset, and turns the factory on.
4. Start the worker on an issue: `gh workflow run factory.yml --ref factory/runner -f issue=<number>`.

To stop the factory, set `FACTORY_ENABLED` to `false`. To get a later version, change the commit in your `factory.yml`, merge it, and run `git push origin origin/main:refs/heads/factory/runner`. If you can merge to the factory yourself, your project can [follow `main`](docs/reusable-workflows.md) instead.

## A real example

This is one task of the factory in gridfinity-layout-tool, on December 16, 2026 (UTC). [Status](#status) says which of these steps are in this repo.

| Time  | What happened                                                                                                                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 03:25 | I open [issue 6174](https://github.com/andymai/gridfinity-layout-tool/issues/6174). On a slow connection, the app stops the download of its 3D engine after 60 seconds and starts it again from zero.                           |
| 03:35 | The worker starts.                                                                                                                                                                                                              |
| 03:41 | It opens [pull request 6177](https://github.com/andymai/gridfinity-layout-tool/pull/6177). Now each progress report of the download restarts the time limit.                                                                    |
| 03:44 | [Greptile](https://www.greptile.com), an AI review service, [finds a gap](https://github.com/andymai/gridfinity-layout-tool/pull/6177#discussion_r4940476369): the test still passes when the reports stop after the first one. |
| 03:51 | A fix round starts.                                                                                                                                                                                                             |
| 03:57 | The agent pushes [the missing test](https://github.com/andymai/gridfinity-layout-tool/commit/77529b2).                                                                                                                          |
| 03:59 | Greptile approves the change.                                                                                                                                                                                                   |
| 04:07 | The factory merges the pull request, 42 minutes after I opened the issue.                                                                                                                                                       |

## Results

I counted these numbers on December 30, 2026 from the public data of gridfinity-layout-tool. They cover the 276 pull requests of its factory that closed from December 10 to 29.

| Result                                         | Count     |
| ---------------------------------------------- | --------- |
| Merged                                         | 258 (93%) |
| Closed without a merge                         | 18 (7%)   |
| Needed no fix round                            | 110 (40%) |
| Needed one fix round                           | 121 (44%) |
| Needed two or more fix rounds                  | 45 (16%)  |
| Handed over to a person                        | 37 (13%)  |
| Median time from the pull request to the merge | 0.5 hours |

What does not go well:

- Six of ten pull requests were not ready at the first try. The cause was a review, a check that failed, or a conflict with `main`.
- Large changes do worse. Of the ones with 400 added lines or more, 14% needed no fix round. Of the ones with fewer than 100, 71% needed none. This is one reason for the [size limit](docs/size-limit.md).
- The worker started on 279 issues of this period. On 22 of them (8%), it stopped at least once without a pull request.
- These numbers count merges. They do not say how many merged changes needed a correction later.

To count again, run `node scripts/results.ts andymai/gridfinity-layout-tool daiku/issue 2026-12-10 2026-12-29`.

## Safety

The agent runs code that it wrote, and it reads text from a public site. The factory takes for granted that an agent can go wrong, and limits what it can reach.

| Job     | What runs there                               | What its tokens can do                                                                                        |
| ------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Work    | The agent, and the scripts of the project     | Read code, issues and logs. The token of the Claude account is for the agent, and its commands do not get it. |
| Queue   | Only the code of the factory                  | Start workflows, and write issues. They cannot change the code.                                               |
| Gate    | Only the code of the factory                  | Start workflows, and write issues and pull requests. They cannot change the code.                             |
| Publish | Only the code of the factory, on a new runner | Write contents, issues and pull requests. They cannot change a workflow file.                                 |

From the issue and its comments, the agent gets only the text of the maintainers and of the App. From a pull request of a maintainer or the App, it also gets the title and the text, the reviews of the accounts that the config names, and the logs of the required checks that failed, when only maintainers or the App started their runs. It also reads the files of the project, such as the code and `CLAUDE.md`. [Safety](docs/safety.md) lists each property with the test that proves it, and the limits.

## Design

| Decision                                                     | Reason                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------- |
| [Two jobs on two runners](docs/two-jobs.md)                  | The agent never runs where a token can write.                     |
| [Workflows that a project calls](docs/reusable-workflows.md) | A fix goes to one repo, and each project decides when to take it. |
| [A branch of its own for the worker](docs/runner-branch.md)  | Nothing that the agent leaves in a cache reaches `main`.          |
| [Fewer than 400 added lines](docs/size-limit.md)             | A person can review it, and it needs fewer fix rounds.            |

## Scope

By design, Factory does not:

- **Decide what to build.** It works only on issues that a maintainer or the project's own App wrote.
- **Work for strangers.** It does not start on an issue of another person, and the agent does not read their comments.
- **Change its own rules.** A person changes the CI, the agent settings, the code owners and the settings of the factory.
- **Replace your checks.** It is only as good as the tests and the review that a project has.
- **Need a server.** All of it runs in GitHub Actions, in the account of the project.

## Status

| Part                                                          | State                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker: from an issue to a pull request                       | Ready. The first project is [brepjs](https://github.com/andymai/brepjs), where it opened its [first pull request](https://github.com/andymai/brepjs/pull/3072) on December 30, 2026. This repo is a project too. |
| Queue: a label on an issue starts the worker                  | Ready in this repo. The template does not have it                                                                                                                                                                |
| Fix rounds: the agent corrects what a review or a check finds | The gate or a person starts the worker with the number of the pull request, on a public repo. It [pushes](src/publish.ts) to the same branch and answers each finding in one comment                             |
| Gate: it decides what each pull request needs next            | It [does the next step](docs/project-files.md#gate) after a review, after the CI and one time an hour. The template does not have it. It does not merge yet                                                      |
| Merge: the factory merges when each check is green            | After the gate                                                                                                                                                                                                   |

## Contributing

The shared code and prompts name no project and no package manager, and a [test](test/neutral.test.ts) fails when they do. What only one project needs goes into its settings or its notes.

You need the Node.js version in `.nvmrc`, `jq`, [actionlint](https://github.com/rhysd/actionlint) and [zizmor](https://docs.zizmor.sh). Run these commands before you open a pull request. CI runs the same ones:

```
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
npm run check:workflows
```
