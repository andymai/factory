# Two jobs on two runners

**Decision.** The agent works in one job with a token that can only read. A second job on a new runner pushes the commits with a token that can write.

**Why.** The agent runs tests, build scripts and packages. Any of these can leave a changed program or a background process on the runner. A step that comes later on the same runner can start it. If that step holds a token that can write, the agent holds it too.

**How.** The work job puts the commits into a [git bundle](https://git-scm.com/docs/git-bundle), which is one file with commits and no settings or hooks. The publish job downloads it, reads the commits, and does not run anything from them. It makes the name of the branch from the issue, the run and the attempt, so the agent cannot choose where the push goes. A fix round pushes to the branch of its pull request. The publish job asks GitHub for this branch, and refuses a name that the factory did not give. A step before the agent notes the last commit of the branch. The push works only when the branch is still at this commit.

GitHub takes a workflow file from the App only when another branch has the same file. So when a workflow file changes on the default branch during a run, the publish job merges that branch into the commits before it pushes a new branch. When the two do not merge, a comment gives the reason.

**What it costs.** Each run needs a second runner, which checks out the project again. A failure between the two jobs also needs its own message on the issue or the pull request.

**What I did not choose.** One job is simpler, with the token only in its last step. That protects the token in the settings, but not on a runner where the agent worked before.
