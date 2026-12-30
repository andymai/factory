This repository is the factory itself. After a merge, each project that calls the worker at `main` runs your change on its next start, with its secrets. There is no release step between the merge and those projects.

## What you must not do

- Do not break a project that you cannot see. Its `config.json` does not have your new key. Give each new key a default in `src/config.ts`, and add a test for a config without the key. Do not rename or remove a key, and do not make its rule stricter.
- Do not write the name of a project or of a package manager in `src/`, `agents/`, `prompts/` or `worker.yml`. `test/neutral.test.ts` finds them. When a rule is right for only one project, it needs a key in the config.
- Do not let text of a person who is not a maintainer reach a prompt, a brief or a log line that the App posts. `isTrusted` in `src/issue.ts` decides who is trusted. When your code reads a new kind of text from GitHub, add a test with an author who is not trusted.
- Do not give the job of the agent a secret or a token that can write. `docs/two-jobs.md` gives the reason.

## When the issue needs a workflow file

You cannot publish a file in `.github/`, and several issues need one. Do this:

1. Write the scripts that the workflow calls, with their tests.
2. Put the full text of the new workflow, or the exact lines to change, in the pull request text under the heading "Workflow for a person to add". Name the file.
3. Give each input, secret and permission that it needs, with one reason for each.
4. When you have a commit, report ready. Do not report blocked only because of the workflow file.
5. When the workflow file is the only change, you have no commit, and the factory opens no pull request. Report failed. Give the name of the file and the exact lines in the reason, because the factory posts the reason on the issue.

You can change `template/.github/`, because it only has examples for other projects.

## Read first

- `README.md` and `docs/safety.md`. When you change a property in the table of `docs/safety.md`, change its row too.
- The file in `docs/` for the decision that your change touches: `two-jobs.md`, `reusable-workflows.md`, `runner-branch.md`, `size-limit.md` or `project-files.md`.
- An issue can link to code in another repository. You cannot open the link. Use the rules that the issue gives, and do not guess what the linked code does.

## Code

- Put each decision in a pure function with its own test. Keep the calls to GitHub in `src/github.ts` and the calls to git in `src/git.ts`.
- Node.js runs the `.ts` files as they are, with no build. Import with the `.ts` ending, and add no runtime dependency.
- Write a comment only for a reason that the code cannot show.
- Write docs, comments and messages in short sentences with simple words, as the files around them do. Do not use an em dash.

## Before each commit

1. Run `npm run format -- docs prompts scripts src template test README.md package.json`. Without the paths, it stops at `.mcp.json`, a file that the sandbox makes.
2. Run `npm run typecheck` and `npm run lint`.
3. Run `npm test`. It runs all tests in a few seconds.

`npm run check:workflows` needs programs that this runner does not have. CI runs it. When you changed `template/.github/workflows/`, say in the pull request text that you did not run it.

## Pull request

- The title is a conventional commit with a scope from the history, such as `feat(queue): start the oldest issue`.
- Use the headings of `.github/pull_request_template.md`.
