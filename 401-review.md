# #401 archive and state writes: first review

## The option keeps its name

Head `d02db21042e25629934be31560ec78fc942bd14b`, one commit on `d90adbe`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh` (still only the two approved counts).

**Verdict: accepted.** The must-fix below is settled: `syncDir: true` reports, `"must"` throws, unset doesn't sync, and no `folder` option is left. All five callers keep what they did; only the archive uses `"must"`. Both rows of `warn-output.test` hold on this branch: the folder can't be opened, and one `console.warn` comes out. `run.sh` runs that file, its three renamed mutants each match one line, and `head.sum` and `src.patch` fit.

## Rebase onto `a691a15e`, and two new commits

Head `d90adbe6206058481d36ab87127c47c78771d4f7` on `origin/next` `a691a15eeebd5c3ac256edfa88ee70c894294d77`; old head `360ce29afaad9dafefc851352f0c2cd7b6418fa4`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh` (only the two approved counts in `only-missing`).

**Verdict: not accepted at this SHA.** One must-fix, one line. The code in `src` is right.

### Must-fix

**A row of #512 fails on this branch.** `tests/warn-output.test.vitest.mts` line 46 calls `writeFileAtomic(…, { syncDir: true })`. This branch replaced `syncDir` with `folder: "must" | "try"`, so the option is ignored, the folder is never synced, no warning is printed, and the row (expects one `console.warn`) is red. It is the only use of `syncDir` left in `src` and `tests`. The file isn't in `run.sh`'s list, so the pod run wouldn't show it either.

Two ways: change that line to `folder: "try"`, which is an existing line and needs the owner's yes; or keep the old option name in `src` (`syncDir?: boolean | "must"`), which changes no existing line. Either way, add `warn-output` to the pod run.

### 1. Next's changes survive

The change from the old head to the new one, in `src` and `docs`, is line for line next's own change, except for the lines of `d90adbe` and the two `writeFileAtomic` lines where `folder` and `printWarning` meet. The range-diff shows only context changes besides that. `head.sum` fits.

### 2. One place for the reason

`unreadReason` is the only place that words the reason for an unsaved save; `savingAfter` (all five callers) and `ScrubStore.save` use it. The order gone, busy, unreadable matches `unusableState`. That one stays separate: it makes a whole refusal with advice, and shares `busyReading`.

### 3. A refund after a timed out request

As before: there is none. A timeout carries no refusing status, `isRefundable` is unchanged and says no, so the op stays spent and the error goes out with #507's text. A refund after a real refusal doesn't depend on the request's time limit.

### 4. The new rows

The `gone` row holds to its end and fails without `d90adbe`. The `console.warn` expectations changed only in this branch's own `scrub-archive-writes`. `warnOnce` keeps its "gh-broker: " prefix and still reports once.

## Merge onto #499's branch

Head `360ce29afaad9dafefc851352f0c2cd7b6418fa4` on `022b93ed9c7bb77d7ded5249129985c61f8b13e3`; old head `5dfbbcfe35b3a094cc42b310aac072b9cff4d1be` on `6096d95b4743198dfc85f9b1e818198c1e449721`. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** No must-fix. One thing to add to the pod run first (Low 1).

### 1. Both sides kept

- The change from the old head to the new one, in all of `src`, is line for line #499's side of the base change. The only other line is the new one in `savingAfter`. The range-diff says the same for #401's commits.
- `store.ts`, a write after a read that just failed: the read drops the signature, so `requireUnchanged` refuses before anything is written. The second comparison before the rename uses the same function. A failed write restores the old cache and keeps the old signature, so a file that landed meanwhile is read again.
- `settleStart` writes through the one atomic writer. A folder that can't be synced no longer makes it fail; a write that fails leaves `oldGrants` set, the call is refused, and the next call tries again.
- The refusals after a call has started come from `mustRead` with "started", also in the sections #401 touched.
- The fixtures of #401's two new test files pass #499's stricter parser, and none of their actions reaches the new check for the repo's kind.

### 2. The new branch in `savingAfter`

Right for all five callers: the two refunds, the claim release and the two partial saves. It throws before the section runs, so nothing is written or queued, and the catch turns it into the end of the message. Since a failed read isn't remembered, the save after it reads again: a claim that wasn't released can be followed by a refund that was saved, and the message then says exactly that.

### 3. The row and the mutants

- The row holds to its last line: `read` fails only from GitHub's refusal on, the refund comes before the claim in the message, and both carry the code.
- `busy-read-called-unreadable` and `save-reads-and-refuses` each match only that one line, and the row kills both.
- `head.sum` and `src.patch` fit the head and the base. Existing test lines: only the two counts in `only-missing`, as the note says.

### 4. One function for the words

Yes for every refusal: all of them go through `unusableState`. The reason in brackets is not a refusal and stands in two places: `savingAfter`, and `save` in `store.ts` (Low 2).

### Low

1. `run.sh` runs none of #499's own files. Add `scrub-start-read`, `scrub-state-parser` and `scrub-open`: they are the rows that test #499's reads and start on #401's writer.
2. `ScrubStore.save` (`store.ts` 329) still logs "the state file is unreadable" for a read that just failed. It was so before this branch. One small function for the bracket's reason, used by both, would settle it, and #396c needs a third case there anyway.
3. `holding_delete`, when the read before the archive's save fails (`service.ts` 9424): the refusal is passed on without a refund, and says neither that the original was not deleted nor that the op stays counted. The old head did the same, but a read that fails once is now a normal case. Its own issue.
4. The bracket reads "the refund could not be saved (its state file could not be read just now (EIO))": "its" has nothing to point at.


## First review: `db38cf7`

Head `db38cf73cb84a3e19517033b927300c0c42f0404` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: not accepted.** The archive part and the one writer are right. Must-fix 1 to 5 are about the state's write and what callers do with its errors. Line numbers are at the head.

## Must fix

1. **A write that succeeds can still replace a `reset` or `import`.** `writeState` compares the signature only at its start (`store.ts`), then writes and syncs the temp file, then renames. A root file that lands in between is overwritten without a word. The gap is older than this branch, but `docs/scrub.md` now says a file that landed meanwhile is "never written over", and the CLI's writer does compare again just before the rename. `beforeRename` is there now: compare `signature(this.path)` with `this.sig` in it and throw the "changed since it was last read" text. Row: the last "failed state write" row, without the ENOSPC. If you'd rather keep that out of #401, limit the docs sentence to failed writes and file an issue.

2. **In three of the 19 refund callers a full disk still hides GitHub's error.** `issue_transfer_back` (8784), the rebuild (8916) and the placeholder (9133) call `releaseClaim` before the refund. It writes the same state file, so on a full disk it throws first: the agent gets only "scrub state could not be saved", the refund is never tried, and nothing says that the op stays counted or that the claim is still held. The partial-result saves before the refund in `settings_restore` (6958) and `secret_access` (7872) do the same, also when GitHub's error is not refundable. Row: a rate limit plus a failing write, for one claim action and for `settings_restore`.

3. **`repo_create` on a 422 drops the refund's words** (6334). `refundBudget` no longer throws, and this caller ignores what it returns. A failed refund is now in no message and no log. Before, it at least threw. Put the words in the messages that follow, or log them.

4. **`cancel` with a failed folder sync takes effect only halfway** (3421). The state has no reservation any more, but the throw skips `running.cancelled = true`. An open that is running then sees "cleared by a repeated call" (`clearedByRepeat`) and opens the session, although it was cancelled. A second `cancel` answers "nothing to cancel". Set the mark when the error is a `FolderSyncError` too. Row: cancel with EIO on the folder during a running open.

5. **Sections that say "not saved" about something that is saved.** Each has its own `catch` around the write and treats a `FolderSyncError` like any failure. Before this branch these cases went through as saved.
   - `batch_approve` (2296): "the grant could not be recorded … reserve again". The grant is live and can be drawn. Reserving the same items is refused because a live grant holds them.
   - `session_open`, second section (4769): "the open's write failed … reserve again". The session is live with its budgets.
   - The delete's `attempted` record (3203): "could not be saved. Nothing was sent. … reserve the delete again". The record is there, so the next delete counts as the one retry although none was ever sent. A second failed sync at that point uses the retry up, and the reserve then says the recovery needs root.
   - The delete's `confirmed` record (3291) and `npm_ack` (6133): "reserve again", but both are recorded.

   One shared function should turn a write's error into its words: for a `FolderSyncError` "is recorded, but may not survive a power cut", plus the right next step. For the delete, nothing was sent, so the retry must not be counted. Rows: the grant, the open and the delete with EIO.

## The six points

**1. Archive before delete: holds.** The temp file is synced and read back, renamed, the folder is synced, the file is read again, and only then `deleteIssue` runs. Any error on the way refuses.
- A crash before the rename leaves the old archive and the original. A crash after it leaves both, and the retry replaces the entry by node id.
- An archive that can't be read is an error, never a fresh one.
- Two calls at once: the chain's in-flight entry stops the second, and the store's lock covers the file.
- A newly made `archive/` folder is covered by the state write just before, which syncs its parent.
- Limit: on a file system without folder sync (EINVAL, ENOTSUP) the original is deleted without that last proof. Nothing better is possible there, but the docs should say it.

**2. State.**
- A failed write keeps the old signature. An unchanged file can be written again at once, and a changed one is refused once and then read. No refusal for ever. Open: must-fix 1.
- After a failed folder sync the signature and the lines are right. Callers: must-fix 4 and 5. The others are fine: revoking at a closed connection logs "could not be revoked" although it is done, and the approval mark is voided although the log says it wasn't. Both err on the safe side.
- `spendInAction` passes the raw error on. It doesn't say that the op is counted and that nothing was sent. Low.
- `prune` leaves the archive files of the pruned chains behind for good after a failed sync. Harmless, low.
- `readBack`: needed, or scrub stops for good in a folder with write but no read permission. It can't prove the rename: it syncs the file, not the folder. The common journaling file systems write the rename along with it, but that isn't promised. Fine for the state, and the archive rightly doesn't use it. The docs should not present it as equal.

**3. Refunds.** Must-fix 2 and 3. Also:
- **Chain gone:** GitHub's error should not be lost, and the log isn't needed for it. Let `refunding` return words here too: `the op is not refunded and nothing was saved: the chain this call started on at <name> is no longer open`. The caller's message then has GitHub's error first, and the audit gets it as well. Both pinned rows look for `the op is not refunded and nothing was saved` and stay as they are. It also removes "Nothing was written on GitHub", which isn't true after a partial `settings_restore` or `secret_access`. I'd do it in this round.
- **"Refunded" without a refund:** when the session is no longer in the chain, both sections `return` early and the words are still "the op is refunded". For a transfer-out the pending record stays as well. Rare (an import), older than this branch, but the function now owns the words. Low.

**4. One writer.** Same guarantees: the lock check sits after the sync and before the rename, the mode is 0600 (now set on the descriptor, whatever the umask), the owner is the writing user, the temp file is exclusive and never follows a link, and it is removed on a full disk. The temp name changes to `.<file>.<hex>.tmp`. Nothing looks for the old pattern, and nothing cleaned it before.
- The warning on every OTP write is noise when the folder can't be read. The scrub store says it once for the same folder. Once per process is enough here too. Low.
- EINVAL and ENOTSUP as fine: right.

**5. The two lines in `only-missing.test`.** True and necessary. `otp/state.ts` had two dropped errors (temp file, folder sync) and has none. `scrub/store.ts` had five and has two (the parse in `readScrubFile`, the lock's `chain.catch`). The test compares exactly, so without the change it is red. It loses nothing: both files stay in its list, and a new dropped error in either makes it red again. The change needs the user's yes to these exact lines. `existing-lines.sh` shows no other changed line.

**6. Rows, mutants, docs, pod files.**
- By reading, all 14 new rows are green, reach their point, and the assertions fit the code. The reds are assertions, not setup errors.
- Not covered: the words of the other refund callers (only `holding_delete` is tested, so must-fix 3 went unseen), `undoTransferRecord` with a failed write, EPERM and ENOTSUP. A small table over the callers would do.
- The pod list lacks `otp-gate-lock.test` (it has the rows for a lost lock before the rename), `scrub-walk.test` and `scrub-batch.test`. All three go through the changed code.
- Pod files: `head.sum` matches the source, `src.patch` matches the diff, there is no old `dist/`, and it is removed after the red stage.
- Docs: "the message ends with why" isn't true for the callers in must-fix 2 and 3, and see must-fix 1. The wording is neutral and the commits are clean.

# Second review: `c421ce2`

Head `c421ce2682b4b5962280b7672260cfdc5368145d` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: not accepted, two small must-fixes.** Both are words and one catch in `service.ts`. The state write, the archive and the one writer are right.

## Must-fix

1. **A state file that can't be read still hides GitHub's error in five callers.** `savingFirst` (4384) throws every `ScrubRefusal` on, and `mustRead` (727) throws one for an unreadable file. So transfer back, rebuild, placeholder, and the partial saves of `settings_restore` and `secret_access` answer only "scrub's state file became unreadable … Nothing was run", after GitHub was called. The refund is never tried and its words are missing. Test 24 in 400.md asks for "whose state can't be read … for each refund caller".
   - Fix: these sections read through `stateToRefund()`, which throws a plain error.
   - Better, in addition: drop the `instanceof ScrubRefusal` line. Then a chain that is gone or halted also keeps GitHub's error first. The refusal's text lands in the brackets, so the pinned `/not recorded in it/` still matches. The doc comment and the "stays held" words then need to fit a chain that is gone.
   - Row: a rate limit plus an unreadable file, for one claim action and for `secret_access`.
2. **"Nothing was saved" for something that is saved.** `notRefunded` (203) says "the op is not refunded and nothing was saved: its session is no longer in the chain". The partial save before it doesn't need the session, so it went through. `secret_access` then says "the re-grants so far are recorded, and the op is not refunded and nothing was saved". `settings_restore` and a released claim have the same contradiction. Rare (an import that drops the session), but wrong. Fix: for the session case only "the op is not refunded: its session is no longer in the chain". No existing row pins it, only the new one at `scrub-refund-words` line 453. The words for a chain that is gone stay.

## The seven points

**1. Earlier must-fixes.** 1 and 3 are solved. 2 is solved for a full disk, open for an unreadable file (above). 4 and 5 are gone: with `folder: "try"` nothing after the rename can throw, so an error from the state's write always means that this state wasn't saved. Left over: must-fix 2 above.

**2. The comparison before the rename: right.**
- Writes in a row: the signature is taken from the open temp file, and the rename keeps inode, time and size.
- A missing file: `missing` on both sides, so the first write goes through. A new store takes its baseline in the constructor.
- After a refusal the old signature stays, so the next read loads the file that is there. No refusal for ever. The cache put back in the catch is never served for a changed file.
- What remains is the gap between the comparison and the rename itself. "Never written over" in the docs is a little more than the code can promise. Low.

**3. Full disk.** GitHub's error comes first, then the refund, then what stays held or unrecorded. That is right for the three claim callers and both partial saves, also when the error is not refundable. Chain gone: the words come after GitHub's error and hold the pinned text. By reading, the pinned rows (snapshot, transfer-out, release of a claim) stay green, and their files are unchanged.
- `repo_create` on 422: the note reaches every refusal. If the adoption then fails on the same full disk, the message is "scrub state could not be saved …; the refund could not be saved …" without the 422; only the log has it. If the adoption succeeds, only the log says that the op stays counted. Low: start the note with "the create was refused (the name exists)".
- With the chain gone the 422 path now goes on instead of stopping. It only reads GitHub: `provenCreate` and `haltCreate` both look for the chain before they write anything.

**4. "Refunded" only when refunded: yes.** Both sections return those words only after the write. All callers wait for the words and use them.

**5. Archive: still certain before the delete.** Temp file synced and read back, renamed, folder synced ("must"), read again, then the delete. A failed folder sync refuses and refunds, and the retry writes the archive again and syncs again. The limit for file systems without folder sync is in the docs now.

**6. The two lines in `only-missing`: still true.** `otp/state.ts` has none, `scrub/store.ts` has two (83 and 218). They are the only changed existing test lines, and they need the user's yes to exactly these lines.
- **There are 21 refund callers, not 19.** I counted wrong in the first round.
- The table covers 13. Four more have a row elsewhere in the two new files: `settings_restore`, `repo_create` on 422, the archive write, and the refundable `holding_delete`.
- Four have no new row: the read of the holding labels, `repo_create` on a rate limit, `holding_delete` with the original still on holding (its success words are pinned in `scrub-walk`), and `issue_edit`. All four use the shared function in the same way, so it doesn't matter much. `issue_edit` and `repo_create` are cheap to add to the table.

**7. The rest.**
- New rows: by reading, green on the new source, and they reach their point. All 12 mutants apply and each is killed by a row. None covers must-fix 1 or 2.
- 400.md matches the new plan, apart from test 24, which must-fix 1 doesn't meet yet.
- Docs: right, apart from the small point under 2.
- Pod files: `head.sum` and `src.patch` match, no `dist/`, and the three missing test files are in the list.
- Commits: neutral, signed, conventional. The tree is clean, and the branch still sits on the current `origin/next`.

# Third review: `d63a8e6`

Head `d63a8e612a778e9be5e6a54514965395e1174e4e` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: accepted, no must-fix.** The pod run and CI still have to be green, and the two lines in `only-missing` still need the user's yes.

**1. One function, and it never throws.** `savingAfter` (4374) reads the state itself, runs the section and turns every error into words: a full disk, an unreadable file, a chain that is gone or halted. The claim release, both partial saves, `refundBudget` and `undoTransferRecord` all go through it. Both must-fixes are solved.
- **Two sections for the save and the refund: right.** On a halted chain the op goes back, but the claim and the partial record are refused, as before. In one section the refusal would take the refund with it.
- **The two sentences can't contradict each other.** Each speaks only about its own save, and the text for a session that is gone no longer says "nothing was saved". That text is left only for a chain that is gone, and there the other save fails too.
- A crash between the two leaves the op counted. That is the safe side.

**2. All 21 callers: right.** Each waits for the words and puts them after GitHub's error.
- Halted: "the op is refunded", then what was not released or recorded, with the halt's reason. The claim stays until it is stale, as before.
- Gone: "not refunded and nothing was saved", and the second part agrees.
- Without its session: "not refunded: its session is no longer in the chain". What the call recorded stays recorded, and `secret_access` says so.
- `repo_create` on 422 now names the refusal in every later error.
- Wording only, low: for a gone or halted chain the brackets after a claim say "what this call did on GitHub is not recorded in it", right after "nothing was written". The pinned row wants these words. In one 422 path "the create was refused (the name exists)" comes twice, and the log line starts with "repo_create; the create was refused".

**3. The rest is unchanged since `c421ce2`.** Only `service.ts`, one docs line and the new test file changed. The pinned rows' files are untouched. "The release of a claim" still finds `not recorded in it`, now in the brackets after GitHub's error, and the two refund rows still find their text. The two `only-missing` lines are still true: none in `otp/state.ts`, two in `scrub/store.ts` (83 and 218).

**4. Rows and the rest.**
- The new rows are green by reading and reach their point. `issue_edit` and `repo_create` are in the table now, which covers 15 of the 21 callers. Four more have a row elsewhere in the two new files. Without a new row are the read of the holding labels and `holding_delete` with the original still on holding (pinned in `scrub-walk`). Fine.
- Optional: a row for a halted chain with a claim ("refunded", claim not released). No new row covers that mix.
- All 13 mutants fit the source, and each has a row that kills it.
- 400.md test 24 is met. The docs now name the small gap before the rename. `head.sum` and `src.patch` match, there is no `dist/`, commits are signed and neutral, and the tree is clean.

**For the merge with #396 step 5:** still one conflict, in `service.ts`. Keep both sides' functions and `refundUnsaved`. `savingAfter` should then give the code for a busy read (`busyReading(read.busy)`) instead of "the state file is unreadable", and must not use `mustRead`. This replaces what I wrote about `stateToRefund` in the #396 review.
