# Four older test lines: wait for root's command

File: `tests/scrub-restore.test.vitest.mts` (line numbers of `next`, 8a2c7032). Only the word `await` is added, four times. No expected value changes.

| Line | Before | After |
| --- | --- | --- |
| 1111 | `waive(` | `await waive(` |
| 1137 | `waive(["example-org/repo", "labels", "bug", "--reason", "permission wall"], …` | `await waive(["example-org/repo", "labels", "bug", "--reason", "permission wall"], …` |
| 1170 | `waive(` | `await waive(` |
| 1219 | `waive(["example-org/repo", "environments", "prod", "--reason", "reviewers gone"], config, {` | `await waive(["example-org/repo", "environments", "prod", "--reason", "reviewers gone"], config, {` |

**The tests around them:** "a protected env with a 422 is ROOT's to waive: the agent refuses, Actions stays refused, root waives, Actions runs" (1111), "root's waive of a protected env without a recorded failure is refused…" (1137), "root's waive completes the chain…" (1170), "ROOT waives what the agent cannot…" (1219).

**Why:** `sudo gh-broker scrub waive` is a command that takes a moment and says when it's done. These four lines start it and look at the result at once, without waiting. That worked because it happened to finish immediately. Its checks are now one shared function, also used by your approval, and that one always needs a moment. The real command waits for it, before and after. Every other test of this command waits already.

**The run:** without the change three of these tests fail (1137, 1170, 1219; the look comes too early). With it, all 60 tests of the file pass, at f579275e.

Recommended: yes.
