# Build review: #384 (`fix/scrub-holding-marker`, d365ebf on 1c89de5)

By reading only. No tests were run; the pod's log was read while its full run was still going (its red run, mutants and `build:ci` were done, `build exit=0`).

**Verdict: NEEDS CHANGES.** The marker part (reconcile, deleting, the transfer check, `lock-clear`) follows the design, apart from two small slips. The `manual.md` queue has two bugs that can lose or misreport real work, and it leaves out one promise of the design.

## High

### H1. A root command can overwrite a state change the broker just saved
`src/cli/scrub.ts:664-688` (`flushManual`). The command reads the state, appends the lines (each with an fsync), then removes them with `d.writeStore(path, next, fileSignature(path))`. The signature is taken at the **end**, so it is the signature of whatever is there now, and the check always passes. A broker write that lands between the read and that line is replaced by the older state: a spent code, a transfer record, a new phase. Every root command that queues a line runs this (`waive`, `retire`, `resume`, `resolve`, `lock-clear`).

Fix: `const seen = fileSignature(path)` **before** `d.readStore(path)`, and pass `seen`. A refused write is already handled (the broker removes the lines later; see L1).
Test: a `readStore` hook, active only from the second read on, that writes a broker change after the read. The broker's change must still be there afterwards. Test 18 only covers the first save.

### H2. With a full disk, an action that worked answers with an error, and the line is lost
`src/scrub/store.ts:298-311` (`commitStaged`). When the small write is refused, the lines are appended directly, and that append isn't guarded. On a full disk both fail, so `commitStaged` throws although `settleManual` says "never thrown". It runs in the `finally` of `handle()` (`service.ts:470-475`), so:

- the error replaces the action's result: a transfer, delete or create that landed is reported as failed;
- the flush and the marker run are skipped;
- the line is gone, and it isn't in the log either (`staged` was already emptied);
- from the timer (`void this.settleManual()`) it would be an unhandled rejection, which ends the process.

Before this change a failed append was logged and nothing else happened.

Fix: guard the direct append. If it fails too, log the line's text and keep the entry for the next flush. Test 22 with an unwritable `manual.md` as well: the action still answers normally, and the line is written once the file is writable.

## Medium

### M1. Lines in the middle of an action wait in memory (difference 1)
The design says these six places "queue in a small write", and append directly when that fails. The build only stages them. They reach the disk with the next state write, which in `settings_restore` and `secret_access` comes after all the remaining GitHub calls.

- **A crash in between** loses all of them. Today they are in the file at once. The rerun doesn't repeat them: the recreated webhook is now found as "a hook with the same config already existed", so "its secret is NOT restored and it stays INACTIVE" is never written.
- **A refused state write drops them** (`this.staged = []` in `write`, both branches), although the GitHub change they describe did happen.
- **The staged list is shared by all actions.** A refused write of one action, or of the retention sweep, drops the lines of another action that is still running.

Fix: in those places call the small write right after staging (`commitStaged`, with H2 fixed). For the lines that belong to a state change, pass them with that write, for example `store.write(state, lines)`, instead of through a shared list. Then a refused write can only drop its own lines, and design test 19 holds as written.

### M2. After one marker write, the timer calls GitHub every minute from then on
`src/scrub/marker.ts:180, 224`. `recheckAt` is set after a write and never cleared. Fifteen minutes later `now >= recheckAt` is true on every tick, also when no lock is held. The design says "once more 15 minutes after a write".

Fix: after a look that went through, set `this.recheckAt = look.wrote ? now + MARKER_CHECK_MS : 0`. Test 17 stops one tick too early: add a second tick a minute after the 15-minute one and expect no read; do the same with no lock held.

### M3. A phase that moves back isn't logged when this process wrote the marker
`src/scrub/marker.ts:336-342` (`logReplaced`). The design logs the old chains when a write moves a phase back, drops a chain, **or** replaces content this process didn't write. The first case is missing. If root imports an older copy with the same chains but earlier phases while the broker runs, the log says nothing, although the import message and the design rely on it. Test 9 passes only because its copy also drops a chain.

Fix: also log when an entry's phase in the new content is earlier than in the old. That needs the phase order again, for the log only. Test: an imported copy with the same chain at an earlier phase.

### M4. The kept failure lines of `settings_restore` have no test (difference 2)
See the table. The change is right, but nothing fails if it is removed.

## Low

- **L1. A line can appear twice when a root command and the broker append at the same time.** The design accepts this. But the comment at `scrub.ts:686` ("without appending them again") is wrong: the broker doesn't know that root appended them. Correct the comment and the matching sentence in `docs/scrub.md`.
- **L2. `flushManual` doesn't start a new line after a cut-off one;** only the broker's append does. `docs/scrub.md` promises it for every append.
- **L3. `lock-clear` treats a 404 on the delete as "still there" and exits 1.** Between its save and its delete the broker may delete the marker itself. The rerun then says "holds no lock". Count a 404 as deleted.
- **L4. A mutant really survived:** "store: a refused write keeps its staged lines" (exit 0). Test 19 covers the changed-file branch, not the failed-save branch. Settled by M1's fix plus a test with a failing save. The other three survivors aren't gaps: "another broker's marker is taken as ours" is still stopped by the next check, with other words; the last two did fail (exit 1), only not on an assertion in the named test.
- **L5. `docs/scrub.md` doesn't have the two open cases the design promises there:** a broker whose create timed out may start moving issues before the other's create lands, and two brokers on the same copy of a state file can't be told apart.
- **L6.** The docs sentence "a line never describes a change that wasn't saved" is true, but it hides that a line for a saved change can be lost. Correct it with M1.

## The five differences

| # | Judgement |
| --- | --- |
| 1 | **Needs a fix (M1).** For lines staged right after their change's write, a crash loses the line in a window of milliseconds, about as today. For lines in the middle of an action the loss is larger than today, and the design's promise isn't kept. |
| 2 | **The code is right; add the test (M4).** Let one webhook apply, then let a later kind fail with a 500. Expect the applied item in the state, the line in `manual.md`, and the refund as before. Test 23 as built stages a line by hand and calls `session_status`, so it doesn't check the failure path. |
| 3 | **Acceptable.** The method is new, so the old code can't reach an assertion. The mutants show that the tests hold. After M1 some of these tests change anyway. |
| 4 | **The wording is acceptable; the missing case isn't (M3).** |
| 5 | **Right to change them.** See below. |

### The five tests in `tests/scrub-unknown-counts.test.vitest.mts`

They check a warning and a failure that can't happen any more.

- **Turn one into "waive needs no marker":** take "a missing credential". Make both marker calls throw, and expect exit 0, phase `restored`, the waived item, one audit row, nothing on stderr, and **neither the marker read nor the delete called**. Drop `holdingMarkerWrite` from its stubs; that dependency is gone.
- **Remove the other three rows** ("a marker that isn't a marker", 401, 500). Without a read they are the same test.
- **Remove "a marker write that fails still exits non-zero".** Root writes no marker. That a failing marker write is still seen is checked by `scrub-marker` test 11.
- Rename the block, for example "root's waive needs no marker (#384)".

## The existing test lines

`tmp/pod/lines-384.patch` and `384-test-lines.md` **match word for word**: every old and new line in the document is in the patch, and the patch adds no line the document doesn't have. The patch removes 257 lines: the 37 edited, the 217 in the three blocks, and three blank lines beside them. It applies after `lines-382.patch`. The document should also mention the five tests above; they are in a file from #382, so they need no sign-off.

## Tried, and it holds

- **Crashes:** lock saved but no marker, marker written but the state not re-read, lock released but the marker still there: the next start compares and corrects each.
- **A root save during a run:** the state is read after the marker and again after the look, so the same run picks it up; the next tick does otherwise.
- **Two brokers:** the second create gets a 422, reads again and reports `other`. A delete goes by sha, so it can't hit someone else's marker.
- **A lock taken while a delete is in progress:** the call marks the run dirty and waits; the run goes round again and creates the marker.
- **`lock-clear`:** signature first, save before delete, no state file created. A transfer during the count makes the save refuse.
- **A stale marker:** one that is newer than the lock, belongs to another scrub, or names an unknown chain is left alone, with the reason.
- **401, 403, 429:** no second attempt, and actions wait too.
- **`reset` and `import`** keep the queue, each entry once. A malformed queue rejects the file.

---

# Second round: d365ebf..7705a9c

By reading only. Nothing has run on this head.

**Verdict: NEEDS CHANGES, and yes: there are new broken cases in the queue.** Two are in the append function and one is in `flush`. The first two were already in d365ebf and I missed them then. The new way of saving a line with its change is sound: I found no broken case in it that can be reached today. So what needs rethinking is how lines are appended and retried, not how they are saved.

## Broken cases in the queue

### Q1 (medium). A write that stops short counts as done, and the rest of the lines is lost
`store.ts`, `appendLines`: `writeSync(fd, …)` returns how many bytes it wrote, and that is ignored. On a disk that is nearly full it can write part of the text without an error. `flush` then marks every line as appended and removes them from the state. Before #384 the daemon used `appendFileSync`, which goes on until all is written or throws, so this is a step back. Root's `appendFileOwned` has had the same gap all along.

### Q2 (medium). An append that fails after writing is repeated at every flush
If the text is written and `fsyncSync` then throws (or part is written and the next write throws), the lines are in the file but count as not appended. The next flush appends them all again, and so on every minute while the fault lasts. **So yes, the retry of a failed append can write a line twice, and more than twice.** That is what the design's "no growth without end" rules out; it covers only a failed removal, not this. The direct append in `saveLines` has the same fault: the lines become `stranded` although they are in the file.

One fix for both: a single append function that notes the file's size, writes until everything is written, syncs, and on any error cuts the file back to that size before it throws. Tests: a write that stops short, and a sync that fails three times in a row; each line is in the file exactly once.

### Q3 (low). `flush` can save an old state after it retried stranded lines
It reads the state, then `saveLines(stranded)` reads it **again** and saves, and at the end `flush` writes the state from the first read. A root save between the two reads is overwritten, because the signature is the new one by then. The window is microseconds and only exists with stranded lines. Fix: read the state after `saveLines`, not before.

### Q4 (low). Lines left over when a section throws
`run` saves them in its `finally`, so a line can be saved for a change that wasn't. Its errors go to an empty function, although the docs say the text is logged. Every current call queues just before its write, so nothing normal gets here; the one way in is a snapshot whose webhooks can't be read, where `manualItemsLines` throws after the custom-roles line was queued. Fix: drop the lines when the section throws, and pass a real logger otherwise.

## The findings of the first round

| Finding | Fixed? |
| --- | --- |
| H1 | Yes. The signature is taken before the read. |
| H2 | Yes. The append is guarded, the line is kept and its text is logged, and `settleManual` can't throw. Q1 and Q2 are left in the append itself. |
| M1 | Yes, except one call site (below). |
| M2 | Yes. `recheckAt` is cleared after a look that wrote nothing. |
| M3 | Yes. |
| M4 | **Partly.** The new test has no item that fails before the 500, so `emit` is never called in the failure path. Taking the lines out there again would pass. My own suggestion missed this as well. Let one item fail with a 422 first and expect "failed with 422 — waivable" in `manual.md`. |
| L1, L2, L3, L5, L6 | Yes. |
| L4 | No, see the mutants. |

## The call sites

- **In the same write as their change (15 calls):** the batch draw's webhook line, `session_open` (2), the snapshot retake (2), `abort`'s returned issue, both ends of `settings_restore`, `restore_waive`, `settings_diff`, `finish`, and the four landed/rebuilt lines (transfer and rebuild, each normal and adopted).
- **Not in the same write, although it has one (1 call):** the npm provenance line at the delete reserve (`service.ts:1386`). `npmProvenance` is saved in the section that ends just above it; the line follows in its own write. Little is lost, because the next delete reserve writes the line again, but the docs now say every line goes with its change. Queue it before that section's `store.write`.
- **No state change of their own (6 calls):** unmapped reviewers, the existing hook, the recreated hook, the two Actions lines, and the 404 in `secret_access`. Each is saved at once in a small write of the current state, which changes nothing but the queue and the clock floor. If that is refused, it is appended directly; if that fails too, it is kept for the next flush.
- **`settings_restore`:** lines for items it applied are saved as they happen; lines for recorded failures go with the record, in the success path and in the failure path.
- **Order:** no call moved across a GitHub request or before a check. One small change: in `session_open` and the batch draw the lines are now computed **before** the save. If computing them throws (webhooks that can't be read), the open isn't saved, while before it was saved and then reported an error. The code is spent either way and a new reserve recovers it. The snapshot reader already refuses such lists, so this is only worth a guard if it's cheap.
- **One line can still be lost, as before #384:** `recordRestoreResult` adds to the recorded failure list in place (`known.push`). After a refused save the failure looks known in memory, so the retry records it without its line. Copy the list first: `[...(restoreFailures[kind] ?? [])]`.

## The tests

**On d365ebf, as far as reading shows:**

| Test | On d365ebf |
| --- | --- |
| lock-clear 404; root's removal and the broker's save (19); root's cut-off line (21); phase moved back (9); one recheck (17) | fails by assertion |
| 19 "takes only its own lines", 19 "in one write", 20, 21, 22 "both fail", 23 | fails with a TypeError (`queue` is new) |
| 19 "a daemon action saves its line with its change", 22 "an append that fails", the restore failure, `waive` needs no marker | **passes** |

- **"A daemon action saves its line with its change" doesn't check that.** The old code saved the line in a second write and ends with the same file. So no test notices when a call site is moved out of its section again. Record the states passed to `store.write` and expect the **first** one with the new phase to have the line. Do that for `restore_waive`, `finish`, `session_open`, a transfer back, and the reserve above.
- **The restore failure will also pass on the pod's red base (1c89de5)**, where the line was appended at once. If that file is in the red run, it needs its line in `red-pass-ok.txt`; it has none now.

**`tests/scrub-restore-failure.test.vitest.mts` isn't justified.** About 330 of its 362 lines are the setup of `scrub-restore.test.vitest.mts`, header comment included ("Slice 5: the restore kinds…"), for one test. Put the test in `scrub-manual-queue.test.vitest.mts`, on the shared `scrub-batch-harness`, and add the three mocks it needs (`listWebhooks`, `createWebhook`, `listVariables`) to `h.github` in the test. No existing line changes.

## The four mutants

| Mutant | Now |
| --- | --- |
| marker: another broker's marker is taken as ours | Removed from the list. Right: the next check gives the same result with other words. |
| marker: the state's order is not kept | Now looks at test 26, which fails by assertion. Good. But the mutant drops the comparison of chains with the same count; it doesn't test the order. Rename it. |
| cli: the line is saved apart from the change | `?.map` turns the TypeError into a failed assertion. Good. |
| **store: a refused write keeps its staged lines** | **Not accounted for: its replacement will survive again.** "M1 store: a refused write keeps its section's lines" removes the `splice(0)` in the refused branch. But the lines were already taken out by the default parameter of `write` (`…lines.splice(0)`), so that line does nothing and removing it changes nothing. Delete the line, and let the mutant change the default parameter from `.splice(0)` to `.slice()`: test 19 then fails by assertion. Add the case where the save itself fails (full disk), not only the changed file. |

## Outside #384, for an issue of their own

Both are in `ScrubStore.write` since before this branch: `writeSync` can stop short there too, and the cut-off file is then renamed into place as the state; and a root save that lands between the signature check and the rename is overwritten.

# Third round: afb18bb547335d17f70ce60633897a7146675be1

Read: 52f7418..afb18bb in full, then the branch on 1292672. No tests were run, apart from one line of `node` comparing a string and a buffer.

**Verdict: one finding to fix (R1). It is a new broken case in the same mechanism, the append to `manual.md`.** It is one comparison inside the append function and leaves the design as it is, so this is a small fix and not a reason to rethink the queue again.

## R1 (MEDIUM): a line with half an emoji is appended for good

`src/append-owned.ts`, the read-back: `tail.subarray(0, got).toString("utf8").includes(text)`.

A string can hold a lone surrogate (half of an emoji, `\ud800`). Written as UTF-8 it becomes U+FFFD, so the text read back never equals `text`. Checked: the string comparison gives `false`, a comparison of the bytes gives `true`. JSON keeps the lone surrogate, so it survives the state file and a restart.

- **How it gets in:** the `reason` of `restore_waive` goes from the agent into the line unchanged; root's `--reason` is decoded by Node and can't hold one.
- **What happens:** the append is always "not in one piece", although the text is there. All lines go out in one call, so **every queued line** is appended again at each attempt: after 1, 3, 7… minutes, then every hour, without end. Each root command that queues a line adds another copy and prints the warning. The queue never empties, and `reset` and `import` carry it over.
- **Fix:** `const bytes = Buffer.from(text, "utf8")`, write that, and check `tail.subarray(0, got).includes(bytes)`.
- **Test:** queue a line with `\ud800` and one normal line, flush twice with the clock moved on: each is there once and the queue is empty. The mutant "append: the read-back is dropped" quotes the old line and needs the new text.

## Low, optional

- **R2:** the design says a dropped line's text is logged. When a `write` is refused, its default parameter has already taken the lines, so `run` has nothing left to log. Only lines queued after the last `write` are logged. Either log them in `write` when it refuses, or say so in the design. Nothing wrong reaches the file either way.
- **R3:** importing an older copy whose queue still holds lines appends them again. Harmless, but `docs/scrub.md` names only failures and a root command at the same moment as causes of a double line.

## The earlier findings

| Finding | Now |
| --- | --- |
| Root's flush overwrites the state | Gone. The signature is taken before the read, and the removal is refused if the file changed (test 19) |
| A full disk turns success into an error | Gone. `flush` and `save` don't throw, and `settleManual` is guarded (test 22) |
| Short writes (Q1) | Gone: `writeAllSync` plus the read-back (tests 31, 32) |
| Failing sync (Q2) | Bounded by the growing wait, up to one hour (test 33) |
| A flush saves an old state (Q3) | Gone: `save` reads directly before it writes (test 34, two cases) |
| A section that throws saves its lines (Q4) | Gone (test 35) |
| Provenance line, failure list, dead `splice(0)`, copied test file, the 422 before the 500 | All done |

## Checked, and it holds

- Crash before and after the state write, and between append and removal: as in the design's table.
- FIFO, directory, symlink and hard link are refused without blocking. Test 37 covers root's path.
- Two writers: a line in two pieces is found and written again whole.
- The wait covers only the append; removals and saves are tried at every flush.
- `reset` and `import` keep the queue.
- **The test-line commit** changes three files, 257 lines out and 19 in, and equals `384-test-lines.md` exactly, with nothing extra.
- The edits in `scrub-unknown-counts` are in a0c9519, as agreed in the first round. The file comes from #382 and is not on `origin/next` yet, so they need no sign-off as long as both merge together or #382 is still open.
- Messages: conventional and neutral, all signed, no attribution, no private names. The branch is stacked on #382 (1292672), which contains the current `origin/next` (ed8e304); #382 merges first.

## `Resolves #384`

Still right. The issue's purpose is one place that updates the marker, and that is done. The sentence "The marker no longer holds phases" is no longer true, so post a short comment before the merge: the marker still holds each repo's phase, because recovery needs it, and only the one step writes it.

# Fourth round: 52508ead796060b0a4204bfe4e66eeb9d1d6c2eb

**ACCEPT, on condition of a green run.** By reading only.

- **Range-diff:** commits 1 to 12 and 14 are unchanged, 13 has only its message reworded, and two are new (test 1f13876, fix 52508ea). The new source changes are the byte comparison and the log in `write`.
- **R1 is gone.** Written and searched bytes come from the same encoding. The text starts with `- ` and ends in a line break, so the prefix can't change its bytes. Test 38 fails with the string comparison.
- **R2 is gone.** `write` logs only the section's own lines; lines handed in by `save` stay with `save`, so nothing is logged twice. Test 39 fails without the log.
- R3 (importing an older copy) stays open as an optional note.

## Other ways "written" and "read back" could differ

| Case | Result |
| --- | --- |
| Cut-off last line | A line break goes first; the search is for the text alone, so it matches |
| The last line is completed by the other side after the check | One empty line, nothing lost |
| Line breaks inside a reason | The same bytes, so it matches. The reason then takes several lines in the file; only its look suffers |
| File shortened in place during the append | The tail may miss the text: error, and it is appended once more later. No endless repeat, because the next attempt takes a new size |
| File replaced by hand (an editor's rename) between open and read-back | The text goes to the old file and reads back fine, so the line leaves the queue and **is missing from the new file**. The window is milliseconds. The same loss happens whenever an editor saves a copy it loaded before the append, which the broker can't prevent. Not a blocker; `docs/scrub.md` could advise against editing `manual.md` while a scrub runs |

# Fifth round, after the rebase: 80b01f8d29be4ffec71c647dc5ae64132f501d9d on 9c06b20

**ACCEPT, on condition of a green run.** By reading only.

## The rebase

- **Range-diff:** 16 commits match. Five are changed (2, 4, 6, 8, 11), and only in import lines, neighbouring lines and the `show-archive` row of the docs. The new text of that row ("archives (one per scrub)") is kept.
- The added and removed lines of `service.ts`, `types.ts`, `index.ts` and all tests are identical to those before the rebase. The agreed test lines are the same commit content.
- All mutants still find their source text exactly once.
- `src/cli/scrub.ts` and `src/scrub/store.ts` keep both sides: `archiveFileName`, the identity and `isChainArchive` from #389, and the queue, `append-owned` and the signature order from #384.

## #418's lock beside #384

- The lock guards the **OTP state file** only (`src/otp/state.ts`, `src/cli/otp.ts`). The scrub state is never under it, on either side. So nothing is locked twice, and no scrub write was meant to take it and doesn't.
- **Deadlock:** the only nesting is an open that checks the code inside the store's section: section first, then the OTP lock. Nothing takes them the other way round, and no root command holds the OTP lock while it touches the scrub state. The lock's work is synchronous and waits half a second at most.
- **A busy lock** throws before anything is written. In an open this ends the section without a write and before a line is queued, so the reservation, the queue and the marker stay as they are.
- **Signatures:** each file has its own. An OTP write can't make the scrub signature stale, nor the reverse. `fileSignature`, which both use, is unchanged. #418's `sig ??=` is in the OTP store only.
- `appendFileOwned` left `cli/otp.ts` cleanly; #418's `exclusive` and its check before the rename are untouched.

## #389's archive names beside #384

- #384 names no archive itself. The writing, reading, listing and pruning are all #389's code, with the identity passed everywhere.
- `prune` removes archives only after its state write. That write now also carries the queue; when it is refused, no archive is removed.
- `reset` and `import` don't touch archives, and `show-archive` works without a state file.

## The extra commit

80b01f8 is better folded into f737440, where `lstatSync` becomes unused, so that "the merge" isn't named in a commit that has no merge. The tree stays the same, so this review holds for the folded head too if `git diff 80b01f8` is empty. Not required.

# Sixth round: be3d5e408484b049e4a13efe65a22d0fc57a1e39

**ACCEPT, on condition of a green run.** By reading only.

- `src` and `docs` are identical to 80b01f8. The unused import is folded into 9b6b56e. The only difference is the setup of one row in `scrub-manual-queue`.
- **Test 22 now reaches its case:** the onboarding run is bound and has an id, and the harness reports success, so the access check passes. Labels come first and record the 422. `listVariables` then throws the 500 outside any per-item catch, so the failure path saves the line and the 500 comes back. If the 500 were not reached, the call would succeed and the row would fail.

# Seventh round: 0343428e5ff5b459914b036c63a66cc994ea2074, and #363 / #380

- **Rebase:** all 17 commits are the same in the range-diff, and the whole diff against the base is identical. The base adds one line in `scrub-otp-busy-delete`. The acceptance holds, on condition of a green run.
- **#363 is fixed.** Root's `waive` only saves the state and makes no marker call, so it can't fail halfway. The broker brings the marker in line at its next check, or at start. Tests: `scrub-marker` "7: restored after a root waive, …" and `scrub-unknown-counts` "waive needs no marker …".
- **#380 is fixed.** The same test 7 goes through `restore_waive` and `retire` and checks the marker after each. It calls the sync itself; that a changed state is picked up without that is test 17, "a state that moved is looked at on the next tick".
- The title of test 7 says "a second root waive", but that step is the agent's `restore_waive`. Wording only.
- Neither issue is named in a commit, so neither would be marked or closed. Add `Resolves #363` and `Resolves #380` to a commit message.

# Eighth round, rebased on 8b0b401: 71bc2a3b45cee427c2639c6b90b141a7b6f1e4eb

**ACCEPT, on condition of a green run.** By reading only; checked is what the rebase can break.

- **Range-diff:** 16 of 17 commits are the same. 0a35352 differs only in `src/cli/otp.ts`. Every other file's added and removed lines are identical to those of 11ab008.
- **`src/cli/otp.ts`:** `writeFileAtomic` and its folder sync live in `write-all.ts` (#433), `appendFileOwned` in `append-owned.ts`. Both are re-exported, with `AtomicWriteIo`. No import is left over, and nothing of #433 is undone.
- **No scrub block:** `createScrub` returns `service: undefined` and an empty `settleIds`, so `service?.start()` does nothing. Nothing in that line reads `config.scrub`. #430's own daemon test covers the start.
- **`real-deps.ts`:** both sides are there: #433's `writeFileFollowingLink`, `fsyncPath` and `renameSynced`, and this branch's marker delete and single client.
- **Write rules:** the append writes everything, syncs and refuses links. Root's state write still goes through `writeFileAtomic` with the folder sync. A newly created `manual.md` is in the same folder as the state, so the state write that empties the queue syncs that folder too.
- **Helpers:** none added twice by this branch. The private `syncDir` in the two stores is older.

# Ninth round: 466e24a89f8a4867347bb7d95286daa40545b438

**ACCEPT, on condition of a green run.** By reading only. Against 71bc2a3 one file differs, `tests/scrub-manual-queue.test.vitest.mts`; `src` is identical.

- **34:** a flush that saves the state it read at the start has its write refused after root's save, and then rejects, although it must never throw. The old row failed on that error too, but not as an assertion. The row now asserts it; the check itself is no weaker.
- **36:** the old row could not catch the fault: without an earlier failure list there is no shared array. With one list entry already there, the refused save leaves the new failure in memory, the retry takes it as known and the line is lost. That is the real fault from the second round.
- **22, corrected mutant:** a real fault. The failure is recorded in the state but its line is dropped, so no retry ever writes it. The row fails because `manual.md` lacks the line.
- **37:** on the old code the row now fails because the file doesn't exist, as an assertion. That proves little by itself; the FIFO fault is proven by its own mutant (root reads the file by its path first), which was killed.
- **`lock-clear` "3: a 404 on the delete"** is fairly listed. The old command never deleted the marker, so it ends with exit 0 and the lock cleared. Mutant L3 guards the new branch and was killed.
