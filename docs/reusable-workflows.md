# Workflows that a project calls

**Decision.** The factory is a [reusable workflow](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows). A project calls it at a fixed commit and keeps only its own settings.

**Why.** The first version was a folder in one repo. A second project with a copy of that folder must repeat each fix by hand. With one shared repo, a fix goes to one place.

**Why a fixed commit.** The workflow gets secrets. A branch or a tag can move, so a project would run code that nobody there read. A commit cannot change. The project takes a new version in a normal pull request.

**Where the differences go.** Three files in the project hold them: settings for the scripts, notes for the agent, and the workflow that calls. They come from the default branch, so a pull request cannot change the rules that apply to it.

**What it costs.** Each project must change the commit to get a fix. For a small number of projects, that is one line for each.

**What I did not choose.** A GitHub App with its own server can serve many projects with less setup. It also needs a machine that I must run, pay for and protect, and it holds the keys of each project in one place.
