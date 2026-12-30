# Project files

A project has three files. [`template/.github`](../template/.github) has an example of each one.

| File                            | What it holds                                             |
| ------------------------------- | --------------------------------------------------------- |
| `.github/factory/config.json`   | Settings for the scripts                                  |
| `.github/factory/notes.md`      | Rules for the agent, at the end of its prompt             |
| `.github/workflows/factory.yml` | The call of the worker, in the template at a fixed commit |

## Setup

`npm run setup -- <owner>/<repo>` in a clone of the factory finds what the project does not have yet, and adds only that. Run it two times: before the project files merge, and after. It needs Node.js, the [GitHub CLI](https://cli.github.com) with the account of an admin, and the [1Password CLI](https://developer.1password.com/docs/cli/). The pull request has a workflow file, so the GitHub CLI also needs the scope `workflow`: `gh auth refresh --scopes workflow`.

| Option              | What it does                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--dry-run`         | Prints the steps and changes nothing                                                                                |
| `--follow-main`     | The new `factory.yml` calls the worker at [`main`](reusable-workflows.md). It does not change a file that is there. |
| `--replace-secrets` | Sets all three secrets again                                                                                        |

- **The secrets** come from 1Password. Give the reference of each one, such as `op://vault/item/field`, in `CLAUDE_CODE_OAUTH_TOKEN_REF`, `FACTORY_APP_PRIVATE_KEY_REF` and `FACTORY_PR_TOKEN_REF`. The command needs only the ones of the secrets that are missing, or all three with `--replace-secrets`. It always wants `FACTORY_PR_TOKEN`, also when `personAsAuthor` is `false`. Do the steps by hand for a project without this token.
- **The files** come in a pull request from the branch `factory/setup`, with only the ones that are missing. Your account becomes the maintainer. Give the name of the App in `FACTORY_APP`, such as `my-app` for `https://github.com/apps/my-app`. The text of the pull request lists the values that you must still choose. When GitHub makes the branch but refuses the pull request, the command deletes the branch, so you can run it again. If it cannot delete the branch, it asks you to do that. When the branch is already there, the command opens no second pull request. If the first one is closed, delete the branch and run the command again.
- **The branch, the ruleset and the variable** come after the three files are on the default branch.
- **What is there** stays as it is, except the secrets with `--replace-secrets`. A factory that you stopped stays off. The command does not look at the secrets and variables of an organization. It adds the ruleset when the active rules for the branch are not complete. A rule that somebody without admin rights can go around does not count. It does not change a ruleset that is there.

By hand, add the [secrets](#secrets) first. Copy [`template/.github`](../template/.github) into your project, change the values, and merge the files. Then, with the name of your default branch in place of `main`, run `git push origin origin/main:refs/heads/factory/runner`, add the [ruleset](#runner-branch), and run `gh variable set FACTORY_ENABLED --body true`.

## Settings

The factory stops at an unknown key, so a spelling error does not turn off a rule.

| Key              | Value                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `maintainers`    | GitHub names of the people whose issues and comments the agent may read. The first one gets the mentions.        |
| `reviewers`      | Accounts whose reviews of a pull request the agent may read, on top of the maintainers. A bot has `[bot]`.       |
| `app`            | `id` and `login` (`my-app[bot]`) of the GitHub App, and the `userId` from `gh api '/users/my-app[bot]' --jq .id` |
| `node`           | The Node.js version, for a project that needs one                                                                |
| `setup`          | Commands that install the project before the agent starts                                                        |
| `commands`       | The first words of each command that the agent may run, such as `make test`                                      |
| `requiredChecks` | Names of the checks that must pass on the pull request. In a fix round, the agent may read their logs.           |
| `generatedPaths` | Files that a tool writes. Their lines do not count for the size.                                                 |
| `refusedPaths`   | Files that only a person changes, on top of the ones that the [factory always refuses](../src/refusal.ts)        |
| `refusedText`    | Text that no commit, title or description may have, such as one that starts a release                            |
| `holdLabels`     | Labels that keep an issue or a pull request away from the worker. An assignee does the same.                     |
| `personAsAuthor` | With `true`, the App never opens a pull request in place of a person. `false` when you leave it out.             |
| `limits`         | `addedLines` (400 at most), `turns`, `workers` and `runsPerDay` (queue), `fixRounds` and `reviewScore` (gate)    |

A project at an older commit of the factory does not know `reviewers`, and stops at it. The App itself cannot be a reviewer, because its comment counts as the answer to a finding.

Set `personAsAuthor` to `true` when a check of your project skips the pull requests of an App. It needs the secret `FACTORY_PR_TOKEN`. When the token is missing or does not work, the factory opens no pull request. The commits stay on their branch. A comment on the issue gives the reason and a link to open the pull request by hand. A project at an older commit of the factory stops at this key.

In a path, `*` stands for a part of one name, and `**/` for any folders. A folder covers all files in it.

## Gate

The [gate](../src/gate.ts) decides what a pull request needs next, and [does it](../src/decide.ts). It works only on a public repo. A project at an older commit of the factory does not know its two limits, and stops at them.

- `fixRounds` is 2 when you leave it out. After this many fix rounds, a person takes over a pull request that is not ready. With 0, a person gets it at the first fault. Only the rounds that the gate started count.
- `reviewScore` is the lowest score of a review that needs no fix round. The gate reads the number after `Score:` in the last review of the newest commit that has one, from a maintainer, the App or one of the `reviewers`. When you leave it out, the gate does not look at the review.
- A review service can also have a check that fails when its score is too low, such as `Greptile Review`. Then put this check into `requiredChecks`. It can pass while a finding is still open. The gate cannot run it again, so its first fault starts a fix round.
- It runs a job of GitHub Actions again after the first fault. GitHub sends no event for the end of this second run, so the next step can take an hour. The agent then gets the name of the check without its log.
- It leaves a pull request alone that has the label `factory:handoff`, a hold label or an assignee. To give one back, remove the label. The rounds before it still count.

## Queue

The [queue](../src/queue.ts) starts the worker on the most important issue with the label `factory:queued`. It looks when an issue gets this label, when a run gives its issue a result, and when a merge closes such an issue. A schedule starts it too, but GitHub can be hours late with it. The template does not have it. To use it, add this workflow and the label `factory:queued`. Call the queue and the worker at the same commit, because an older worker does not take away `factory:running`.

```yaml
name: Factory queue

on:
  schedule:
    - cron: '*/15 * * * *'
  issues:
    types: [labeled, closed]

permissions: {}

jobs:
  queue:
    permissions:
      actions: write
      checks: read
      contents: read
      issues: write
    cache-mode: none
    uses: andymai/factory/.github/workflows/queue.yml@<commit>
```

- The labels `priority:critical`, `priority:high`, `priority:medium` and `priority:low` give the order. An issue without one of them counts as medium. With the same priority, the oldest issue starts first.
- `limits.runsPerDay` is the number of runs in one UTC day, 100 at most. After it, the queue starts no run until the next day. A run that a person started and a fix round count too. A second attempt of a run does not. When you leave it out, there is no limit. A project at an older commit of the factory stops at this key.
- An open pull request of the factory comes before new work. When one is open for more than 1 hour, one worker stays free for its fix round. With one worker, no new issue starts then. After 2 hours, no new issue starts at all. The log names the pull request.
- A pull request does not count when it has an assignee, a hold label or the label `factory:handoff`. So assign it to yourself when you take it over. On a private repo, the queue cannot read the pull requests, so none of them counts.
- `limits.workers` is 1 when you leave it out. The queue starts no run when this many are active. A run that a person started counts too. A project at an older commit of the factory stops at this key.
- It starts nothing while one of the `requiredChecks` fails on the newest commit of the default branch. It does not see a commit status, only a check.
- An issue that the worker must not start on stays in the queue. When the queue has a place for a run and gets to this issue, its log gives the reason.
- When a run that had a job ends without a result, its issue loses `factory:running` after 130 minutes. Until then, it keeps its place. To try again, give it `factory:queued`.
- When GitHub refuses the workflow file, the run ends without a job. The next time that the queue looks, it writes a comment with the link of the run on the issue, and gives it `factory:failed`. When you already gave it `factory:queued` again, it stays in the queue instead. Such a run does not start the queue, so this can wait for the schedule. Then the queue goes on with the next issue. The queue does not report a run that a person started.
- Keep the `run-name` of the template, because the queue reads the number of the issue from it.

## Notes

Write what a new colleague must know and cannot see in the code:

- the checks to run before a commit
- the files to read first
- what must never happen

Do not repeat the rules in `CLAUDE.md`, because the agent reads that file too.

## Secrets

| Secret                    | Where it comes from                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN` | The output of `claude setup-token`                                                                                                                         |
| `FACTORY_APP_PRIVATE_KEY` | The private key of the App. The App can write contents, issues and pull requests, and nothing else.                                                        |
| `FACTORY_PR_TOKEN`        | Optional without `personAsAuthor`. A fine-grained token for this one repo that can write pull requests. Its owner becomes the author of each pull request. |

## Runner branch

This ruleset lets only an admin of the repo change `factory/runner`. [A branch of its own](runner-branch.md) gives the reason for the branch.

```
gh api -X POST repos/<owner>/<repo>/rulesets --input - <<'EOF'
{
  "name": "factory runner",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/factory/runner"], "exclude": [] } },
  "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }, { "type": "non_fast_forward" }],
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }]
}
EOF
```
