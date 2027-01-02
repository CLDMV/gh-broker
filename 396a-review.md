# #396 step 5, the state parser: first review

Head `8208216344b2d23eb9314daad4ccf7e1f3acb33c` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: not accepted.** The parser is right, and I found no legal file it refuses. Two things around the failed read must change.

## Must fix

1. **"Nothing was run; try again" can be untrue after a failed read.** `mustRead` runs in every section, also in the ones that save what GitHub has just done (a transfer, a rebuild, a created repo, a deleted original). With EIO there, the agent now reads `could not be read just now (EIO). Nothing was run; try again.` although the write on GitHub happened and wasn't recorded. "Nothing was run" was wrong there before too, but then every later call was refused. Now the next call works, and the text tells the agent to repeat the action. In `mustRead`, say for a busy read: `This call's result was not saved. If it had already sent something to GitHub, that stands; look at session_status before trying again.` The refusals before any work (`handle`, the `pre` reads) can keep "Nothing was run; try again". Row: a read that fails once in the section after a transfer.

2. **A failed read is in no log.** `load` returns `busy` before its `console.error`. Before, the log had the reason. An error that stays (a bad disk, a folder at the path: EISDIR) now gives "try again" for ever, and root finds nothing. Log the path and the code once, and again only after a read has worked. Row: two failed reads give one line, and a new failure after a good read gives a second.

## The seven points

**1. Files the broker writes: none refused.** The only new refusals are for a wrong `by`, a wrong `kind`, a `gone` that isn't a boolean, a placeholder that isn't text and a time that isn't text. I compared the writers at v0.20.0, v0.20.2, v0.21.0, v0.21.1 and the head:
- `by` is only ever `"root"` or `"agent"`, or absent. `kind` is `"mapping"`, `"protected-env"` or absent.
- `gone` is always a boolean. The three times are null or an ISO text.
- Placeholders come from `createIssue`, which refuses an answer without a text node id, from an adopted issue (text, `""` at worst, which is accepted), or from `resume --accept-shift`. That one takes the halt's `nodeId`, and all three writers of a shift set it.
- An undefined optional field disappears in JSON and reads as none. An explicit `null` for `by`, `kind` or `gone` is refused; no writer makes one.
- Absent fields, empty lists, a retired chain, `haltMore: []`, dropped grant items and absent `manual` or `grants` load as before. `npmAck` without `packages`, fractional clock values and a missing `reservation` were refused before this branch too, and no writer makes them.
- `import` and root's commands write what the parser returned, plus fields of the right type.

**2. Dropped silently.** Left are the two exceptions the design allows (a claim without a time, the hidden counts), unknown extra keys (documented in the code), and a foreign record without a time, which becomes `""`. The last one isn't in the design's list of exceptions. Harmless, but name it there. The halt's grant and item and the lock's user are kept now.

**3. The message.** It names a place and never a value. Keys are shown only if short and plain, so nothing needs escaping, and text that isn't JSON is no longer quoted. The way out works: correct a copy, then `import` it; a malformed current file doesn't stop that. Low:
- The top level has no place: a wrong `version` or `clockFloorMs`, or `scrubs`, `grants` or `manual` of the wrong type give "It is unexpected shape." Name the field.
- Two scrubs with long ids both show as `scrubs."?"`. Add the position.
- For a file without permission, `import` says "It is EACCES: permission denied, …". Reword.

**4. Can't be read against malformed.**
- No permission (EACCES, EPERM): as before, remembered and with the reset advice. Since only inode, time and size are compared, a corrected owner isn't noticed until a restart. That is older than this branch and belongs to the step with test 29.
- Any other error: refused, not remembered, read again on the next call. A write can't replace such a file: the signature is cleared, so the comparison always fails. A file moved away between the look and the read counts as busy too. Right.
- Root's commands stop with the raw error before they change anything. Right.
- Startup stays unavailable on a busy read: **right for now.** Otherwise the next call would read the file with the grants from before the restart still live. It costs a restart, the text and the docs say so, and the later step replaces it.

**5. One place.** Yes. The daemon now loads through `readScrubFile`, as root's commands and `import` do, and only `parseScrubState` decides. `validScrubState` is used nowhere; it was so before. The three times are checked twice in `parseChain`; a cleaner type would remove the second check.

**6. #383 PR 2 (`5e954a9`).** Alone, this parser accepts a file with `deleteSent`, `deleteCleared` and `transfers`, but drops them as unknown keys, and the next write loses them. That matters only for a downgrade. PR 2 brings its own checks in `parseChain`, and `types.ts` and `store.ts` merge without a conflict. `service.ts` has one conflict. After the merge PR 2's three refusals should name their place too.

**7. Rows, mutants, docs, pod files.**
- All rows are green by reading and reach their point. On the old source the ones for new behaviour fail as assertions. "Loads a file without the optional parts" is a guard and green on both.
- All ten mutants apply and are killed. Missing: one for `item` on the halt, for `gone`, and for the ENOENT case.
- No existing test line changes.
- Docs are right except for must-fix 1: "the call is refused … and the next call reads again" should also say what happens to a call that had already started. The permission case isn't mentioned.
- Pod files: `head.sum` and `src.patch` match the source, and there is no old `dist/`. Commits are signed and neutral.

# Second review: `7816aad`

Head `7816aad4c44e3dfa9f56f696b13bee4c992f503a` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: not accepted, one must-fix.** Both earlier must-fixes are solved for a read that fails once. The new one was there in the first round and I missed it.

## Must-fix

1. **The guard for ordinary writes still advises a reset after a failed read.** `guardWrite` (`service.ts` 7550) looks only at `ok`. With EIO, every guarded write of every agent gets `the scrub's state file is unreadable — writes are refused until root runs "sudo gh-broker scrub reset"`. The file may be fine and the next call reads it again, while a reset moves away the record of running scrubs. That is exactly what this step is meant to stop.
   - Fix: refuse as now (fail closed), but for a busy read say `scrub guard: its state file could not be read just now (EIO). Nothing was run; try again.`, through the shared words. The text for a malformed file stays.
   - Row: EIO, then a guarded write: refused, without `reset`; the next one passes. No existing row pins this text.

## Do in the same round (small)

- **A malformed file after GitHub did the work still says "Nothing was run".** `becameUnreadable` now knows that the call had started, but uses it only for a busy read. For "started", the malformed case should also say that the result was not saved and that what was sent stands, then give the reset advice.
- **The log line can go missing after a reset.** `toldBusy` is cleared only when a file was read. If the file is gone (moved aside), `load` returns a good fresh state without clearing it, so a later failure is not logged. Clear it in the `missing` branch too.
- **`drawOpenStep` (2936) has its own words,** "the store became unreadable while the draw ran". Use `becameUnreadable(pre, "started")`: the item is already marked as drawn there.
- **Docs, one sentence is in the wrong place.** "At start it leaves scrub unavailable until the broker restarts" now follows the sentence about permissions, so "it" means the wrong file. Move it behind the failed read.

## The five points

**1. Which text where.**
- Every section reads through `mustRead`, which always says "not saved, look at session_status". The first reads of an action, before any work, say "Nothing was run; try again" (`handle`, `resolveActionScope` and the seven other first reads). I found none of those after a GitHub write.
- `mustRead` also runs before any work in some places (the reserves, `pending`, `session_status` itself). The text there is cautious ("If it had already sent something"), so it isn't wrong.
- One place: yes for the calls, through `becameUnreadable`. `handle`, `drawOpenStep` and the guard have their own words, and the guard's are the must-fix.
- **Does session_status help? Mostly.** It shows what was saved: phase, next number, budgets, open transfers, the new repo. Comparing that with GitHub shows what is missing. Transfers, rebuilds, placeholders, the create and `holding_delete` also find finished work by themselves on a retry. **It can't help after a `dispatch`:** nothing in it shows that a run was started, and a repeat starts a second one. The text says that what was sent stands, so this is low.
- The log: once per failure that lasts, and again after a good read, apart from the case above. Only the first code is logged if it changes meanwhile. Fine.

**2. Low points: done.** The top level fields have names, two long ids are told apart by position, the permission text is short, and the foreign record is in the design's list. All 16 mutants fit the source and each has a row that kills it. In 400.md the failed-read line still gives only the "Nothing was run" text; add the one for a call that had started.

**3. Legal files: no new refusal.** The top level checks are the same as before in the same order, only with a name each. The scrub's position is used only for the text.

**4. Together with #401 (`c421ce2`).** They fit. One conflict, in `service.ts`: `becameUnreadable` and `notRefunded` were added at the same place. The merge has to keep:
- both functions, each with its own closing brace (the conflict shares one);
- the refund sections on `stateToRefund()`, never `mustRead()`: its text would claim that the call's result was not saved, in the middle of a message that starts with GitHub's error. The same goes for the builder's one function for saves after a failed call;
- the error code in `stateToRefund`: for a busy read use `busyReading(read.busy)`, not "the state file is unreadable";
- in `store.ts` (merges by itself) the cleared signature after a busy read together with `requireUnchanged`. With no signature every write is refused, so nothing is written over a file that wasn't read. Right;
- `"scrub/store.ts": 2` in `only-missing`. In the merged source I count two, so it stays true. On this branch alone it is still five, also true.

After the merge, one row for a refund with a busy read: GitHub's error first, then "the refund could not be saved (… (EIO))".

**5. Rows, existing lines, pod files.**
- All new rows are green by reading and reach their point. The row after a transfer fails in the save that follows it, not earlier.
- No existing test line changes; the only test file is new.
- `head.sum` and `src.patch` match, there is no `dist/`, and it is removed after the red stage. Commits are signed and neutral, and the tree is clean.

# Third review: `5692b32`

Head `5692b32dbe4c158b0fc19eab5cc3410ae8167491` on `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: accepted, no must-fix.** The pod run and CI still have to be green.

- **One function: right.** `unusableState` gives the text in `handle`, the guard, all the first reads, the draw, `mustRead` and the open step. Every other read of the state in `service.ts` is a quiet one (the in-flight entry, the marker check, `otp_status`) and tells nobody anything. The startup revocation, the log lines and root's CLI speak to root or say something else, so their own words are fine.
- **No advice to reset after a failed read.** The busy branch comes first and never names it, the guard's included. The start says "fix the store, then restart". A file without permission still gets the reset advice, as the design wants.
- **Malformed after the call had started:** "not saved, what was sent stands" plus the reset advice, and no "Nothing was run". The texts for `handle`, the guard and the first reads are word for word the old ones.
- **The log** is told again after the file was moved away.
- **Legal files:** `types.ts` is unchanged since `7816aad`, so nothing new is refused.
- **Rows:** the three new ones are green by reading and reach their point. The guarded write passes the second time although the chain is unfinished, because its name isn't reserved, so the row really goes through the guard.
- **Mutants:** all 19 fit the source and each has a row that kills it.
- **Docs and 400.md:** right, and the sentence about the start is in its place.
- **Existing lines:** none changed; the only test file is new. The count for `scrub/store.ts` in `only-missing` is still five on this branch.
- **Pod files and commits:** `head.sum` and `src.patch` match, there is no `dist/`, commits are signed and neutral, and the tree is clean.

**Merge with #401 (`d63a8e6`):** one conflict, in `service.ts`. Keep `unusableState`, `refundUnsaved` and `notRefunded`. In `savingAfter`, give the code for a busy read (`busyReading(read.busy)`) and don't use `mustRead`. `"scrub/store.ts": 2` is the right count after the merge.
