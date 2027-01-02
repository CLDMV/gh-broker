# #383 PR 2 on the new base: review

Head `e9cde86c167e4d3ab009b80e4764a48909ff3216` on 386l `102b1d3d75f18f348b9fbade36b7d3a12265e7c5`. Read only: nothing was run, so every "would" below comes from reading. The branch moved on during the review (`97a2e6b` and later). Line numbers are those of `e9cde86`.

**Verdict: not accepted at this SHA.** Four small must-fixes. No new case gets past either of the owner's two rules, and no issue can be lost through any of the four.

## Must-fix

**1. An op is lost when the request never went out, and nobody is told.** All three moves: `issue_transfer_out` (6390), `abort` (6699), `issue_transfer_back` (9911).

- `confirmMove` answers `refused` both when GitHub refused the request and when `prepare` failed before it. The callers then ask `isRefundable`, which only knows GitHub's answers. So the entry goes, the op stays spent, and the text doesn't say so.
- Steps: the op is spent and saved. Before the request, one of these happens: the entry can't be saved (root's command holds the lock for longer than half a second, or the disk is full); the chain is halted while the call waits for the pacer; or, for a move back, the read of the destination times out.
- The save of the entry is new in this PR, and so is the loss through it. The timed-out read loses the op on next as well.
- A halted chain gets the wrong text too: "what this call did on GitHub is not recorded in it", although nothing was sent.
- `issue_transfer_back` covers one case only, the replaced chain. Its extra `mustRead` (9915) can throw when the state can't be read just then. The claim and the op are then not dealt with, and the text doesn't name them.
- Fix: an outcome of its own for "never sent" in `confirmMove`. Every caller then gives the op back, or says that it stays counted (halted chain), and says "was not sent". It replaces the special branch in `issue_transfer_back`, and `isRefundable || isForbidden` in `abort` (6694), which decides a second time what `moveRefused` has decided.
- Rows: the entry's save refused, once per move; one halt during the pacer's wait; one timed-out read of the destination.

**2. A move finished through `settleMoves` doesn't say what GitHub did when its save fails.** `saveArrivals` (4960) calls `savingAnswer("", …)`.

- Steps: a move is open from an earlier call. `issue_transfer_out` or `abort` looks, sends it again, and GitHub answers with success. The save fails twice.
- The text is only the reason the save failed. The three direct paths say "issue #4 was transferred to holding — this is not recorded". That is 494's rule.
- The record stays right: the entry stays, and the next call finds the issue.
- Fix: pass the words for a move this call has sent. A look alone has done nothing and keeps the empty words. One row, one mutant.

**3. S1 was lost in the move.** `src/scrub/moves.ts:234` writes out `c.phase === "aborted" || c.phase === "finished"`. 386l's last commit had replaced exactly this comparison in `inOldRepo` with `chainOver`. This PR moves the code to `lookListed` with the older text. One line.

**4. A refused DELETE whose entry can't be taken off is only in the log.** `sendDelete`, 3608 to 3611. It is the other place of the kind asked about in point 3.

- Steps: GitHub refuses the DELETE (422). Taking off the entry fails, because another writer holds the lock. There is no second try, and the answer says nothing.
- What follows: the entry counts as a DELETE without an answer. `abort` refuses until root releases it, a day later at the earliest, although GitHub had refused the DELETE.
- Fix: `savingAfter`, with a note at the end of the answer. One row, one mutant.

## 1. Against the design

- **Sends and looks:** `confirmMove` sends at most twice and looks at most three times. `issue_transfer_back` on an open move can look once more, around the read of the number. That was known, is harmless, and `docs/scrub.md` doesn't mention it.
- **Who sends:** only `issue_transfer_out`, `abort` and `issue_transfer_back`. Reserve, `repo_delete`, the draw, rebuild, placeholder, `repo_create` and `finish` only look. Root's commands pass no sender.
- **`retire --strand`:** a failed read never stops it, the one for the holding repo's id included. Only a DELETE younger than 10 minutes makes it wait, as designed.
- **"Refused":** `moveRefused` is the one function that decides whether an entry may go. See must-fix 1 for the second copy in `abort`.

## 2. Against the rules of the new base

| Rule | State |
|---|---|
| 494, saved again | Whole on the three direct paths, the wrong-number halt and the refunds. Words missing in one place: must-fix 2 |
| State lock | Every write goes through the store. Nothing is read from GitHub inside a section |
| Walk halt and grants | On this base a walk halt ends no grants (`8760aef`), because only a create halt does. The halt in `saveArrivals` is a `shift` halt, so it fits |
| 386, one action per repo | Unchanged. The pauses lie inside the call that holds the entry of the running action |
| #518 | Fixed. The phase is set after the write, and a failed save adds the note. A failed count of the old repo is still only logged, and the phase reported is then the true one |
| Ops | Refunded or named after an answer from GitHub, apart from a missing right (403), which stays spent without a word, as on next. Not before a request: must-fix 1 |

## 3. New since the last look

- `sameChain` is right: scrub, old id and nonce. `openChain` adds "not over". Only the refund of a request that was never sent uses it directly, which is right after `resume --after-squat`.
- The notes on a refused move that isn't refunded are right in all three moves, and in the right order.
- Another place like it, low: a refunded move out whose undo fails says that the refund wasn't saved, but not that the record and the entry are still there. `abort` and `issue_transfer_back` say both. The next call looks first, so nothing goes wrong.
- Low: the #518 note always ends with "The next issue_transfer_out saves it". On a chain halted meanwhile root has to act first; the reason in the brackets says so.

## 4. One function per rule

- Must-fix 3, and the second refusal check in must-fix 1.
- `isLiveChain` is `!chainOver` written again, as on next. The same comparison is written out in `service.ts` 8726 and 10960, in `marker.ts` 319 and five times in `cli/scrub.ts`. All of these are older than this PR and belong in an issue of their own.
- `reportLost` in the CLI compares old id and nonce by hand. It is left for #487 and #497, as reported.

## 5. Rows and mutants

- `head.sum` fits `e9cde86`, `src.patch` equals the source diff, and each of the 90 mutants matches exactly once. The later commits need both files anew.
- The texts expected by the new rows exist in src. Each new row should fail with its mutant, by assertion.
- Two mutants, "a move out is not sent on by abort" and "the number is read before an open move is looked up", name `ScrubRefusal` as the expected error. Their rows fail by the broker's refusal, not by a check. Wrap the call in `expect(…).resolves`, as was done for the other rows.
- The switch to `resolveStartedScope` before `abort`'s archive has no row and no mutant. Low.
- `red-exempt.txt` still has the line for the two dropped rows in `scrub-late-answers`. Harmless.
- By reading, no row in `scrub-save-again` or `scrub-refund-words` turns red through the additional save before a request: both count writes only after GitHub's answer.

## 6. Existing test lines

- **Needed and right.** In `merge-recovery`, `scrub-actions`, `scrub-manual-queue`, `scrub-marker` and `scrub-restore` the changed errors only gain `response`, which a real answer from GitHub always has. Without it the code rightly says that no answer came.
- `scrub-walk` and the two texts in `scrub-actions` are as the design lists them.
- `scrub-actions` 203, the `issueOrigin` stub, is needed.
- `scrub-abort-lookup` and `scrub-resume-kinds` are not on next yet. Their changes follow from the retry inside the call. The first row of `scrub-abort-lookup` no longer shows that a failed issue goes after the others. "takes its turn with the other refused one" still covers the order among refused issues, but not a refused one behind a fresh one. A row for that would be good. Low.
- The lines in files that are on next need the owner's yes. Whether it has been given was not checked.
