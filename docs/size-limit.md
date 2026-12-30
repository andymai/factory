# Fewer than 400 added lines

**Decision.** The factory opens no pull request with 400 added lines or more. Tests count. Deleted lines and generated files do not. A project can set a lower limit, but not a higher one.

**Why.** A person must be able to read the change. The data also shows that small changes need fewer fix rounds. These are the 276 pull requests of the factory in gridfinity-layout-tool that closed from December 10 to 29, 2026:

| Added lines | Pull requests | Needed no fix round |
| ----------- | ------------- | ------------------- |
| 0 to 99     | 63            | 45 (71%)            |
| 100 to 199  | 61            | 30 (49%)            |
| 200 to 299  | 43            | 15 (35%)            |
| 300 to 399  | 35            | 10 (29%)            |
| 400 or more | 74            | 10 (14%)            |

Here, the lines include generated files. The size is not the only cause, because a large change is often also a difficult one. That factory got its limit [on December 28](https://github.com/andymai/gridfinity-layout-tool/pull/7006), so most of these changes had none.

**How.** The agent gets the limit and the command that counts, so it can plan for a smaller change. The publish job counts again. When the change is too large, the work stays on a branch. A comment on the issue has the count, a link to the branch and the text of the agent. The prompt tells the agent to start that text with a proposal for smaller parts. In a fix round, the count covers the full pull request. When new commits make it too large, the publish job does not push them, and a comment on the pull request has the count. A round without a new commit has no count.

**What it costs.** A larger task needs more than one issue, and a person must decide which part comes first.
