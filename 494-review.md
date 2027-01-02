# Review: #494, a save of what GitHub answered is tried once more

## Round 4

Head `bc5c3ce49b5887ea6583f40cc3083b54b4313f8d`, one commit on `f393fb791f9e7925fff16b4b15f0fafbb2d86e00`. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** The two rows expect `(run 9)`. The grant branch in `haltChain`, its two rows and its mutant are gone, and nothing else changed. The 13 mutants left match their line and each fails a row by reading. `head.sum` and `src.patch` match the head, the commit is signed and neutral, the tree is clean. Still open as a low: `endedGrants` has no comment.

## Round 3

Head `f393fb791f9e7925fff16b4b15f0fafbb2d86e00`, two commits on `dd5f24371317f944c9c457917f91ea62d01c0c3d`. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: not accepted, two must-fixes.** Everything asked for in round 2 is there.

### Must-fix

1. **Two rows are red.** "after a dispatch says not to send it again when …" (root wrote twice, the chain was retired) still expects `The workflow was started: don't send it again …`. The text now reads `The workflow was started (run 9): don't send it again …`. Update the pattern. It is the branch's own new file, so no sign-off is needed.
2. **Take the grant branch out of `haltChain`, with its two rows and the mutant `walk-halt-grants-kept`.** The builder is right: all five callers pass a halt of kind `gone`, `foreign` or `shift`, none with a label. It isn't a useful guard either. A create halt sent through here would name `--accept-shift` as the way out, and that is the wrong command for one; `haltCreate` names `--after-squat` and ends the grants itself. Without the branch, `haltChain` just writes the chain from `state`.

### Checked

- The run id is in the warning, so it is said when the state can't be read too. The disk error row checks the id and that there is one try only.
- The row for the lock brings the file back only when the lock is asked for, so it fails without `lockedState`. The `ENOENT` row takes the right branch: no `.bak` beside the file.
- `revokeScrubGrants` is gone, and nothing calls it.
- All 14 mutants match their line. By reading each fails a row, now that `scrub-state-parser` runs with them; 13 are left after must-fix 2.
- `head.sum` and `src.patch` match the head. Both commits are signed and neutral, and the tree is clean. No existing test line changed outside the branch's own file.

### Low

- `endedGrants` lost its comment. One line is enough: the state's grants with the scrub's live ones revoked, for a write that carries them.

## Round 2

Head `dd5f24371317f944c9c457917f91ea62d01c0c3d`, one commit on `b21cf0e348adcb2b48935971e8418ed36f524090`. By reading, no tests run here, plus `casts.mjs` (exit 0). Lines are `src/scrub/service.ts` unless another file is named.

**Verdict: not accepted, one small must-fix in the code and gaps in the proof.** Both must-fixes of round 1 are right in the code.

### Must-fix

1. **A dispatch's run id is lost from the text when the state can't be read.** `unsavedWords` (225) drops what GitHub did as soon as the message says "result was not saved". For a disk error, a malformed file or a file that stays gone, a dispatch ends in: `scrub: … This call's result was not saved. If it had already sent something to GitHub, that stands; … The workflow was started: don't send it again just for the record.` The run id is in neither the state nor the text, and that id is what the issue is about. Put it into `warn`: `The workflow was started (run 9): don't send it again …`. The transfer's text stays as it is, so `scrub-state-parser` 338 is unaffected. Add a row: a dispatch with a disk error on the read after it, expecting the id and one try only.
2. **The pod run will end red: three mutants survive by reading.** They only run `scrub-save-again`.
   - `any-failure-retried`: no row there has a first failure that must not be retried. `scrub-state-parser` 338 has one.
   - `said-twice`: no row there ends in "result was not saved". The same row 338 has it.
   - `walk-halt-grants-kept`: needs the `haltChain` row the builder is adding.

   Add `scrub-state-parser` to the mutants' files, or let the row from must-fix 1 cover the first two. For `said-twice` it must then also check that "not recorded" isn't said as well.

### Round 1, checked

- **Halt:** `haltCreate` and `haltChain` save the halt and the ended grants in one write, from the same state. A refused write leaves neither, and the second try writes both.
- **File gone during `reset` or `import`:** the failed read counts as another writer's doing, and the second try reads and saves under the lock. It waits up to 500 ms for root. The save inside finds the lock already held, so it doesn't block itself.
- **What is tried again:** a changed file, a busy lock, `ENOENT`, and a file that is gone with an earlier one beside it. That last one is how a `reset` in progress usually looks, so it belongs to the decision. `EIO`, `EMFILE` and a malformed file are refused at once.
- **Second start of a workflow:** "retry" is out of the text and the warning ends every failed save after a dispatch.
- **Low 1, 2 and the doubled "not recorded"** are done too.

### `scrub-state-parser` 338, walked

The transfer answers, the file changes, and the next read fails with `EIO`. `mustRead` throws the "result was not saved" text. `unreadRefusal` adds no cause for `EIO`, so `saveRefused` is false and there is no second try. `unsavedWords` sees "result was not saved" and has no warning to add, so the text stays word for word. The row passes. 376 (malformed) passes the same way.

### Other existing rows

None expects another text or no second try. The rows with a failing `write` throw plain errors (disk full, quota), which aren't tried again. `scrub-refund-words` 476 and 484 have an unreadable file, also not tried again. The rows on "changed since it was last read" match only that part, which stayed.

### Still unproven

1. **The second try reads under the lock.** In the row for the moved file, the file is back before the second read, so it also passes without the lock. A row where the lock is held and the file is away until the second try asks for the lock would prove it, with a mutant that drops `lockedState`.
2. **`ENOENT`.** The row leaves a `.bak` beside the file, so it takes the "gone" branch. A read that fails with `ENOENT` has no row and no mutant.

### Low

- `revokeScrubGrants` (2375) has no caller any more. Remove it, and `revoked` from `endedGrants` with it.

`head.sum` and `src.patch` match the head. Outside the branch's own new file no existing test line changed. The commit is signed and neutral, and the tree is clean.

## Round 1

Head `b21cf0e348adcb2b48935971e8418ed36f524090`, one commit on 396f `74a91a06ff3744a9b15546430150494da4f2c762`. By reading, no tests run here, plus `casts.mjs` (exit 0). Lines are `src/scrub/service.ts` unless another file is named.

**Verdict: not accepted, two must-fixes.** One function for these saves is the right shape, and nothing is sent to GitHub twice.

## Must-fix

1. **A recorded halt can be reported as not recorded.** `haltCreate` (6726) and `haltChain` (8603) write twice in their section: `writeChain` saves the halt, then `revokeScrubGrants` (2369) reads again and writes the revoked grants. If the first write lands and the second is refused (file changed or lock busy), the section runs again. It now finds the chain halted, by itself, and `resolveSentScope` refuses. The agent reads `<why> — this is not recorded: the chain is halted …`, although the halt is recorded. The way out (`resume --after-squat` or `--accept-shift`) is missing from the text, and the scrub's grants aren't marked revoked. Before this change the second refusal also left the grants, but nothing claimed that the halt wasn't recorded. **Fix:** save the halt and the revoked grants in one write. Row: a halt with a live grant, with root's write before the section's second write today; the halt and the revocation must both be there and the text must name the command.
2. **The larger part of a `reset` or `import` isn't covered.** Both hold the lock, move the old file aside, then write and sync the new one (`src/cli/scrub.ts` 857). A save that starts in between finds no file. `mustRead` (778) then throws a `ScrubRefusal` for "gone" or "could not be read", which isn't `SaveRefused`, so there is no second try and the result is lost, a dispatch's run id for one. After `import <the state file itself> --clock` the chain is still there and could have taken it. **Fix:** count a read that finds the file gone or busy as refused too, and do the second try's read under the lock (`lockedState(path, 500, …)` around read and section), so that it waits for root's write. A nested write finds the lock already held. Row: the file moved aside at the first read and the new one in place at the second.

## 1. Which saves go through it

**Through `savingAnswer`:**
- transfer out and its phase change (5404, 5424), pending transfers adopted (4528)
- the delete's confirm, single and batch (3299), and abort's (5523)
- create, both stages (6472, 6587), and the halt of a failed create (6726)
- dispatch (8069)
- restore result (7018), snapshot retake (5112), settings diff (8130), secret access (7937)
- transfer back (8867, and abort's 5643), rebuild (8998), placeholder created and deleted (9211, 9306), original deleted from holding (9462)
- finish (8350), halts (8603)
- through `savingAfter`: op refunds, an undone transfer record, claim releases, partial restore and partial secret access

There is no rename or visibility action. A failed create isn't cleaned up on GitHub; it is halted.

**Not through it, after a GitHub answer that was only a read:**
- the owner type (1365), the crash check's confirm in `reserve` (1407) and `repo_delete` (5954)
- the batch's bucket halts (2622, 2693), its snapshot (3074) and its npm ack (3390)
- the opening of the session after the approval (4731), the check for no open issues (5334), the npm ack (6120)
- "already landed" and "already gone" (8772, 8924, 9144, 9258, 9362), the archive before a delete (9401)

This call did nothing on GitHub in any of them, and a later call finds the same answer again. So no result is lost. See low 1.

## 2. The second try

- **Checked again, on the fresh state:** same scrub, old id and nonce, unfinished, not halted, the create gate. Create also checks its attempt or proof, the delete its phase. A chain that was retired, reset, finished, replaced or halted meanwhile is refused.
- **Nothing twice**, apart from must-fix 1. Every other section writes once, and a refused write has written nothing. Lines for `manual.md` go with the refused write and are queued again.
- **Root's write stays.** The section builds on the state it just read, and the compare before the rename still holds.
- **Nothing is sent again.** All sections are synchronous work on the state; the request is outside.

## 3. What is said when it still fails

- What GitHub did is said, and it's true for transfer, create, delete, dispatch, rebuild, placeholder and holding delete. See low 2 and 3 for restore and the end of the text.
- It fits 396f's texts: `… — this is not recorded: the scrub state could not be saved: another gh-broker process (<pid>) is writing it (<lock>)`. A lost lock is not tried again. Nothing was written then, and it only happens after the process slept for a minute. Fine.

## 4. Busy lock

The first try waits up to 500 ms. The second doesn't wait for the same holder, because `src/lock.ts` remembers it. Only a new holder can cost another 500 ms, so about one second at most. The wait stops the whole daemon, other calls too; `docs/scrub.md` says so. So for the same holder the second try only helps if it let go just then. The main gain is the other case: root finished during the wait and the file changed.

## 5. Refunds

A code is never refunded here, only a budget op. The op is added to the freshly read state, and a second time only when the first write was refused, so it counts once. A session that is gone gets nothing, and that is checked again.

## 6. Left out by the builder

Right. Before a request nothing has happened on GitHub, and a refusal is safe. The save of an approval must not run twice either, since it uses up a code.

## 7. Rows, mutants, pod

- Eleven rows: four recorded all the same, four retired meanwhile, one busy lock, one "once more only", one refund. Each reaches the save it names. Missing are the two rows above.
- All six mutants match their line, and by reading each fails a row.
- The files are the harness's own, under the repo's `tmp/`. `head.sum` and `src.patch` match the head.
- No existing test line changed. The commit is signed and neutral, and the tree is clean.

## Low

1. The same confirm of a crashed delete goes through `savingAnswer` in abort (5523) but not in `reserve` (1407) and `repo_delete` (5954). Nothing is lost, but treat them alike.
2. `the restore wrote its settings to …` is also said when every item failed. Say it only when something was applied, or "the restore ran".
3. After a dispatch the text can end in "nothing was written, re-read and retry". Retrying starts the workflow a second time. Say that the workflow must not be sent again just for the record. For a chain that is gone or halted, the text says "not recorded" twice.
4. The log says a line for `manual.md` was dropped although the second try queues it again.
