# #386 step 6B: 06d4c98c1d46688a3ab85b7f577988b790fec8bb

**Not accepted: two small must-fix.** By reading only; no pod result was seen. Only what is on top of 87c1609 was reviewed. Nothing gets past A or B.

## Must-fix

**M1. One new row fails at green.** `tests/scrub-hand-steps.test.vitest.mts`, "names the config key when the holding repo isn't known", calls `steps(notDeleted, 2, undefined)`. The helper declares `holding: string | undefined = "example-org/holding"`, and passing `undefined` takes the default. So the config has a holding repo and the link is printed, not `(scrub.holdingRepo in the config)`. Pass `""` or `null`, or take the config as an argument. The source is right here.

**M2. The steps tell root to move an original that is already rebuilt.** `handSteps` lists every issue of `issuesInHolding` except those a transfer back landed elsewhere. That includes `rebuilt-pending` ones and one with a standing rebuild `shift` halt. The list above the steps says "Rebuilt in NAME, with the original still in the holding repo", and step 2 then says to move that original, which makes a second copy. In the broker the original's way out is `holding_delete`, not a transfer.
Fix: leave both kinds out of the numbers to move, and add a line for them, for example `Already rebuilt: #2. Compare it with its copy, then delete the original in the holding repo.` Without that line holding never becomes empty and the last step can't be done. An open rebuild claim needs "check for a copy first". One row with both kinds. The first step's condition (`numbers.length > 0`) then counts only the issues to move.

## Checked

1. **`lock-clear`.** It can't free a lock while GitHub shows an issue in holding. The count covers open and closed issues, throws on a failed or malformed page, and throws when it is capped with only pull requests; it runs for every chain state. An unfinished chain's records still refuse, now `rebuilt-pending` too. Another scrub's marker, or one with another token, is left alone as before. The save still compares the file signature taken before the read. For the one opening left, see S1.
2. **`show-snapshot`.** An unfinished chain wins. Otherwise every stranded chain of that name is printed, each under its retire time and old repo id when there are several. The fields are the same as before (no secret values), and the output still goes through the escaping wrapper line by line. A chain needs a snapshot before a move or a delete, so a stranded one always has it.
3. **Hand steps.** The order is right (repo, issues, settings, lock). A plain retired or an aborted chain prints none, which is right. `show-snapshot` works after `retire`; `lock-clear` works while the lock or marker is there (S2, S3). The names in the new commands are quoted.
4. **The rebuilt copy's number** is listed; closes the small point of 6A.
5. No existing test line changes, and none found that goes red. 13 mutants: each old text occurs once, each title exists. `src.patch` and `head.sum` match. The three red-pass guards are true before and after. Both commits are signed and neutral, with `Refs #386`, and add nothing beyond the step's own subject. The table in `docs/scrub.md` is only re-aligned, apart from the three changed rows.

## Small, none blocks

- **S1.** A `pending:` record of a retired chain no longer holds `lock-clear` back. A transfer sent just before `retire` could still land after the count said zero. The 10-minute wait planned with #383's second PR should cover `lock-clear` as well as `retire`.
- **S2.** With other repos of the same scrub unfinished, the last step tells root to clear a lock that scrub still uses. Its next move out is refused until a session open takes the lock again, and another scrub can start in between. Say "when no other repo of this scrub is unfinished".
- **S3.** If the lock was already released, the printed `lock-clear` ends in "holds no lock on holding". Print the step only while the scrub holds the lock, or say it may already be free.
- **S4.** After a create with no answer (`create.attempted` set, no `newId`) step 1 says "Create" although the repo may exist. The "If … shows not found" form fits there too. With a `newId` whose repo is gone, the step says it "must be private" and doesn't say to create it.
- **S5.** `lock-clear` run again after a failed marker delete writes the passed-over records to `manual.md` a second time.

## Second round: 64d6bbc7182c0bcc9fd2c4f18edd738a88d8e35c

**Not accepted: one must-fix sentence.** By reading only; no pod result was seen. M1, M2 and S2 to S4 are closed.

**M3. Rebuilt originals when the recreated repo is gone.** The broker itself sends root here: `restartRefusal` says for a gone recreated repo with rebuilt issues "restore the repo on GitHub, or retire the chain". Then `retire` prints "Already rebuilt: #2 (as #2). Never move these originals: compare each with its copy, then delete it in the holding repo by hand." The copy went with the repo, so the original is the only one left. The text forbids moving it and leaves only deleting it, or a holding repo that never empties. If only rebuilt issues are left, the private or create-again step isn't printed either.
Fix: end that step with "If the copy is gone, move the original instead", say "while the copy exists" in place of "never" (the same in `docs/scrub.md`), and count `copied` in the condition of the first step. One row: only a rebuilt issue left, `newId` set.

The other mixes work through to an empty holding repo and a released lock:

| Issue | Step |
|---|---|
| held, or sent with no outcome | moved, when it is in holding |
| transfer back with no answer | moved, when it is still there |
| transfer back landed elsewhere | nothing to do |
| rebuilt, or rebuilt on another number | compared and deleted, as long as the copy exists (M3) |
| rebuild with no answer | the copy looked for first, then deleted or moved |

Each issue gets exactly one state from `standing`, which the list and the steps now share. The list texts are the same as in 6A, plus the copy's number for a rebuilt issue.

Rows read to the last line: they match the source, and the earlier failing row now passes `null`. 18 mutants: each old text occurs once, each title exists. `src.patch` and `head.sum` match. Commits signed and neutral.
