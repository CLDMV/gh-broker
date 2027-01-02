# Rebasing #383 PR 2 (and the #386 branches under it) onto next: later, once

Decided Dec 27: no rebase now. `fix/scrub-unanswered-delete` stands on the nine unpushed #386 branches (386d … 386l), all on dc339cc. The rebase is done once, for the whole stack, when gh-broker is worked on again.

Checked with `git merge-tree` against next 1943ffc8b (after #501 and #513), files in conflict:
- src/cli/scrub.ts
- src/escape-text.ts
- src/scrub/github.ts
- src/scrub/reservations.ts
- src/scrub/service.ts
- src/scrub/types.ts

Known from earlier: 386d with #381 keep `cleanHaltText` and `shellQuote` (#513 moved shellQuote to src/shell-quote.ts: one copy only); 386e with #381 keep 386e's side and use `cleanHaltText`; #449 at the draw's mark: keep `requireSession` and the move check; `limitedClient` (#395) notes for 386h in 386.md; #401's `savingAfter`/`unreadReason`; the scrub store's lock must use #513's refusal (no lock, no change).
After the rebase: own diff identical, types, casts, existing-lines.sh, src.patch and head.sum anew.

## Open, for when work resumes
- Two pending moves out in one chain from the same second (only possible in a state file with two pending records; today's code keeps one): if the read of B in the old repo is stale both before and after the search, B's issue can be credited to A. Same behaviour as the 386l row "takes it when the other record's issue never left the old repo". Closing it means never crediting there (root resolves it) and changing that row: decide then. Review: 383b-build-review-4.md.
- The 5 scrub-resume-kinds rows (386e) are fixed in a commit of their own on 383b; move it to 386e at the rebase.
- Existing line for the user's yes: scrub-actions.test.vitest.mts ~204, `issueOrigin` stub.

## To do on 383b at the rebase (Dec 27, after the green run of 03f80a7: targeted1-3 ok, red ok apart from the point below)
- tests/scrub-late-answers "one running action per repo" (2 rows): they pass on the base, the rule came with #440, and scrub-one-action's table covers it. Remove the two rows.
- Low, from 383b-build-review-4.md: `abort` before its archive uses `resolveStartedScope`; `issue_transfer_back` gives its op back, and says "not sent", when its chain was replaced; an own mutant for the refused delete's own call of `patchStartedChain`.
- tmp/pod/head.sum is over src AND tests.
- Counter-tests of 03f80a7, parts 1-3: 62 of 68 caught as named (logs fix-0212/slot16-383-mutants*.log). Five more fail the run, but not with a failed assertion in the named row (exit 1): "no archive before a move back", "only unfinished chains' records are counted", "only the later of the two holding counts decides", "release needs more than a day", "a record saved during the last count is not counted". For each, look at which row fails and with what error (add the way it failed to the log), then name the right row or the expected error. If the named row does NOT fail, the row is too weak: fix the row.
- One really gets past (exit 0): "transfers need not be an object" (src/scrub/types.ts). Give the row values that only this check catches (e.g. an empty list), or drop the check if nothing can get past the rest.
- run.sh: when a mutant isn't caught as named, print the failing rows with their errors.
- #518 (low), in a commit of its own on 383b with "Resolves #518": `movedOutWhenEmpty` sets `phase` before the write. Set it from what the finished save returns, and when the save failed, the answer gets a note that the issue is moved, the phase change wasn't saved, and the next `issue_transfer_out` saves it. Failing row first (a store whose write is refused at that save), plus a mutant.
