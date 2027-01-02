# Row 1, commit (b1): two existing test lines

Found by the run (10:18 PM), not by reading. A lone `npm_ack` now also compares the repo's id and name before the code counts, as the design says; a repo that is gone or another one ends the approval.

1. `tests/scrub-one-action.test.vitest.mts`, "a save goes to the chain found, whatever id the approval carries (#440) > npm_ack" (**on next: needs the user's yes**). The approval names id 99, GitHub's stand-in answered 11. One added line, the same as in its two sister tests:
   `+		elsewhere(h);`
2. The same file, table CONTROL (383b, not on next yet): an acknowledgement for a repo that is gone was accepted, now it's refused:
   `+	npm_ack: { "taken-over delete, repo gone": /the repo at example-org\/repo is gone \(404\) since the reserve/ },`
