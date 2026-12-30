# Safety

An agent that writes code also runs code. On a public repo, it can also read text of anyone. So the factory does not trust the agent, and it limits what a wrong agent can reach.

## Which job holds which token

| Token                                               | Job     | Who can use it                                         |
| --------------------------------------------------- | ------- | ------------------------------------------------------ |
| `GITHUB_TOKEN`, write actions and issues            | Queue   | The step that starts the worker. No agent runs here.   |
| `GITHUB_TOKEN`, read actions, contents and issues   | Work    | The steps that read the task, and Claude Code          |
| `CLAUDE_CODE_OAUTH_TOKEN`                           | Work    | The agent step only                                    |
| `GITHUB_TOKEN`, read actions, checks and issues     | Decide  | The step of the gate that decides. No agent runs here. |
| `GITHUB_TOKEN`, write actions                       | Act     | The step of the gate that acts. No agent runs here.    |
| App token, write issues and pull requests           | Act     | The same step. The job that decides has no secret.     |
| App token, write contents, issues and pull requests | Publish | The last step only. It cannot change a workflow file.  |
| `FACTORY_PR_TOKEN`, write pull requests             | Publish | The last step only. Optional without `personAsAuthor`. |

## What the text of an issue can reach

- **It reaches the agent** when its author is a maintainer or the App. The agent gets the title, the body and the comments of these authors.
- **It does not reach the agent** when another person wrote it. The worker does not start on an issue of another person. It leaves out each comment of another person, and the name too.
- **It never becomes a command.** The workflow reads the issue in a script, and no `run` line contains text of an issue.

A run can also start with the number of a pull request. This works only on a public repo, because the token has no right to read the pull requests of a private one. The same rules hold for the comments, and four more rules hold:

- **The title and the text** of the pull request reach the agent when its author is a maintainer or the App. Each account that can write to the repo can change them, so a project also trusts these accounts.
- **The branch** must be in the repo itself, and its name must have the form that the factory gives.
- **A review** reaches the agent when a maintainer, the App or one of the `reviewers` in the config wrote it. So a project trusts the text that its `reviewers` write in a review. A stranger can ask a review bot a question, so the answers of the `reviewers` in a thread stay out. If your review service can ignore strangers, turn that on, because a stranger can also change its next review.
- **The log of a check** reaches the agent when the check is one of the `requiredChecks`, it failed, and only maintainers or the App started its run. In all other cases, the agent gets at most the name of the required check. A log shows all that the scripts of the project print. So a required check must not print text of strangers, such as the comments of a pull request. The work job has the right `actions: read` for this, so its agent can also read the logs of other runs.

## Which test proves each property

| Property                                                                                                                                       | Test                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| From an issue, only text of trusted authors reaches the agent                                                                                  | [`brief.test.ts`](../src/brief.test.ts), [`prepare.test.ts`](../src/prepare.test.ts)     |
| On a pull request, only comments of trusted authors and of the `reviewers` reach the agent, and only a branch of the factory starts a run      | [`fix.test.ts`](../src/fix.test.ts)                                                      |
| The log of a check reaches the agent only when each account that started its run is trusted                                                    | [`fix.test.ts`](../src/fix.test.ts)                                                      |
| Only the queue and the gate give a job a token that can write. Each action has a fixed commit, except the calls of this repo to its own files. | [`workflows.test.ts`](../test/workflows.test.ts)                                         |
| The gate acts only on pull requests of the factory, and it reads no score from a stranger                                                      | [`decide.test.ts`](../src/decide.test.ts)                                                |
| Only the agent step gets the Claude token, and the agent's commands do not get it                                                              | [`worker-agent.test.ts`](../test/worker-agent.test.ts)                                   |
| The agent does not run without its isolation, or while one of four known ways leads out of it                                                  | [`worker-runner.test.ts`](../test/worker-runner.test.ts)                                 |
| The scripts after the agent use no program or setting that it could change, and no step after it holds a secret                                | [`worker-agent.test.ts`](../test/worker-agent.test.ts)                                   |
| The publish job starts only the factory, and gives each token to one step                                                                      | [`worker-publish.test.ts`](../test/worker-publish.test.ts)                               |
| A change to CI, to the agent settings or to the code owners does not become a pull request                                                     | [`refusal.test.ts`](../src/refusal.test.ts), [`publish.test.ts`](../src/publish.test.ts) |
| A fix round pushes only to a branch of the factory that did not move, and the same refusals apply                                              | [`publish.test.ts`](../src/publish.test.ts)                                              |
| A file name or an error does not show words of the agent as words of the App                                                                   | [`refusal.test.ts`](../src/refusal.test.ts), [`command.test.ts`](../src/command.test.ts) |
| A change that one commit makes and the next one takes back still counts                                                                        | [`git.test.ts`](../src/git.test.ts)                                                      |
| With `personAsAuthor`, the App never opens a pull request, and the reason does not show the token                                              | [`github.test.ts`](../src/github.test.ts)                                                |
| The setup command gives the value of a secret to GitHub only through the standard input                                                        | [`setup.test.ts`](../scripts/setup.test.ts)                                              |
| The worker runs only on the branch whose cache `main` never restores                                                                           | [`worker-runner.test.ts`](../test/worker-runner.test.ts)                                 |

## The limits

- A project that follows `main` trusts each merge in this repo. [Workflows that a project calls](reusable-workflows.md) says what protects `main`.
- The agent runs the project's own scripts, and the runner has access to the internet. The list of commands that it may start is a help, not a border. The border is the token that can only read.
- Claude Code itself needs the token of the Claude account. The isolation keeps this token from the commands of the agent. It is a layer of Claude Code, and not of this repo.
- The factory closes four ways out of the isolation: `sudo`, Docker, the service manager of the user, and SSH. The runner has many other programs, so a different way can exist. A program that gets out could take the Claude token, but it finds no token that can write.
- A bad change can still be in the pull request. The checks, the review and the person who merges must find it. In this repo, a pull request of the factory merges when CI and Greptile pass, and no person has to read the code. A maintainer turns on auto-merge for each one. When the text of a pull request names a workflow for a person to add, the maintainer adds that file first.
