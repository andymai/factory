# Workflows that a project calls

**Decision.** The factory is a [reusable workflow](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows). A project calls it and keeps only its own settings. The template calls it at a fixed commit. My own projects call it at `main`, which the [setup](project-files.md#setup) does with `--follow-main`.

**Why.** The first version was a folder in one repo. A second project with a copy of that folder must repeat each fix by hand. With one shared repo, a fix goes to one place.

**Why a fixed commit.** The workflow gets secrets. A branch or a tag can move, so a project would run code that nobody there read. A commit cannot change. The project takes a new version in a normal pull request.

**Why my projects follow `main`.** I maintain them and the factory, so a second pull request in each project adds no review. The next run of a project has the change, with no push of `factory/runner`. A run uses one commit for all its jobs, also when `main` moves during the run.

**What protects `main`.** A push to `main` runs with the secrets of each project that follows it. So a ruleset lets a change in only through a pull request, after the CI jobs and the review of [Greptile](https://www.greptile.com) pass. No person has to read a pull request that the factory opens in this repo. This repo is also a project of the factory, and a [test](../test/template.test.ts) compares its call with the worker of the same commit. A change that breaks the call fails there before it can reach another project.

**Where the differences go.** Three files in the project hold them: settings for the scripts, notes for the agent, and the workflow that calls. They come from the default branch, so a pull request cannot change the rules that apply to it.

**What it costs.** A project with a fixed commit must change one line to get a fix. A project that follows `main` also gets a fault with its next run, until somebody reverts the change here. In both cases, a new secret or a new right of the worker needs a change in the `factory.yml` of the project. Then a person pushes `factory/runner`.

**What I did not choose.** A GitHub App with its own server can serve many projects with less setup. It also needs a machine that I must run, pay for and protect, and it holds the keys of each project in one place.
