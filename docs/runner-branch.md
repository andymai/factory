# A branch of its own for the worker

**Decision.** The worker runs only on the branch `factory/runner`. On another branch, its jobs do nothing.

**Why.** GitHub Actions keeps a cache for each branch. A run can [restore the caches](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache) of its own branch and of the default branch, but not the ones of a sibling branch. If the agent ran on `main`, a changed cache could go into a release. From `factory/runner`, no cache reaches `main` or a pull request.

**A second layer.** The job also has `cache-mode: read`, so its token cannot save a cache at all. Each layer holds without the other one.

**How it stays up to date.** The branch has a copy of the workflow file. The worker compares it with the default branch, and stops with the correct command when the copy is old. The settings, the notes and the code always come from the default branch.

**What it costs.** After a change to the workflow file, a person pushes `main` to this branch. The factory cannot do this itself, because its App may not change workflow files.
