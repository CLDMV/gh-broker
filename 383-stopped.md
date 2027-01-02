# #383 PR 2: where it stopped on Dec 27

Branch fix/scrub-unanswered-delete, worktree tmp/worktree/383b, head 625c2d1b2cde0c00c83ea38e8c20817abce9fa8a, local only. Bundle: 383-pr2.bundle (needs dc339cc; contains the nine #386 branches). Pod scripts: 383-pod/, logs: 383-logs/.
Source accepted by review at 587bab08d (383b-build-review-4.md); after that only one test config line. The review was by reading: the rows under 1 may still show faults in the code.

Pod run at 625c2d1: targeted1 706 of 707, targeted2 444 of 444 (script says bad, see 3), new files 516 of 525. Not run: red, mutants1-4, crash and e2e (CI).

## 1. Red, possibly the CODE (rows that exist on next)
- scrub-one-action "an action's saves go to the chain it started on (#440)", abort (replaced at identity#1) and issue_transfer_back (replaced at identity#2): the chain that took the place has a `transfers: { "node-1": … }` entry the row doesn't expect. Either the note "about to send" is written to a chain the call didn't start on, or the row takes its snapshot before the call's own legitimate note. Find out first; the first would be a real fault.
- scrub-one-action "each save after a wait … > the release of a claim": the other way round, the entry is GONE after a 404 although the chain was replaced. Same question for the take-back of the entry.
- scrub-one-action M3 "a reserve takes the chain from the state after its first answer": the reserve succeeds, the row expects "transfer record(s) are still unresolved". Does the delete reserve still refuse a pending record that is written while it waits?
## 2. Red, probably the ROW or its setup (new rows of our branch)
- scrub-late-walk 37b (2), 38, 39: "the holding repo's name is not resolved": the setup calls issue_transfer_back without anything having resolved the holding name. Check that the real service always has the name at archiveBeforeMoveBack (after a restart too) before changing the setup.
- scrub-late-transfers 24c: no entry left after the refusal; plan and row disagree since the resend design.
- scrub-manual-queue 22c: text says "only root can waive it", row expects "waivable with restore_waive" (changed by #386 step 4).
## 3. Script
- counts.sh per_file finds no summary for 5 of 18 files in targeted2 although all 444 passed: "NO SUMMARY" for resume-kinds, abort-lookup, abort-listing and two more. Parallel output, header line and summary apart. Fix before the next turn, otherwise it's red for nothing.
## 4. Afterwards
Fix, short review, then targeted3, targeted1, targeted2, red, mutants1-4 in a turn (fix-0212/slot-383.sh), test lines to the user, rebase with the #386 branches (383-rebase-later.md).
