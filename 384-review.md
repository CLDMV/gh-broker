# Review of 384.md (one place for the holding marker)

Verdict: **NEEDS CHANGES**. The core (one reconcile step, root commands change only the state) is right and its claims about today's code hold. Four things must change first: a delete that can remove a live marker, a `manual.md` loop without end, `lock-clear` in the very case it's for, and build step 1.

Checked by reading `origin/next` (c85cc90), the three issues, S3/C22, §4a, `docs/scrub.md` and GitHub's REST docs. Nothing was run. Line numbers are service.ts unless named.

## Findings

### HIGH

**H1. Reconcile can delete the marker while issues are in holding.** The table says ours + wanted none = delete, and "an older state without `released` counts as ours". Nothing checks holding.
Case: a batch approval writes scrub S with `holdingLock: null` (1895). A copy of the state is kept. S then takes the lock and moves 40 issues. The user imports the copy. At the next check S is in the state, holds no lock, has no `released`: the marker is "ours", none is wanted, and it's deleted. The list of repos goes with it (it stays only in the holding repo's git history). Today start and import never touch the marker.
Same result with a copied state file on a second host: both sides have the same `acquiredAt`, so the time rule separates nothing. One releases, its check deletes the other's marker, and the other puts it back at its next check.
Fix: before any delete of a marker, holding must have zero issues; otherwise leave it and report. One read, only when deleting.

**H2. `manual.md` can grow without end.** `flush` appends, fsyncs, then removes the ids with a state write. If the append works and the state write keeps failing, every action and every 60-second run appends the same lines again. "The line appears twice" is wrong for this case.
Case: the disk is nearly full. A 100-byte append fits, the temporary copy of a state file of some MB doesn't. The loop then also uses up the rest of the disk.
Fix: keep the appended ids in memory and only retry the removal. Then at most one repeat per restart. Test it.

### MEDIUM

**M1. `lock-clear` case B doesn't work when the state file is missing.** `lockClearCommand` refuses unless the read is `ok`, and a lost file reads as `missing`. The broker doesn't write one until its first state write. So the headline case (test 2) still ends in "no readable scrub state". Writing `cleared` there would also create a state file, which then needs a cooldown and an owner.
Simpler: in case B root deletes the marker itself, by sha, after the zero-issue check. S3 proposes exactly that. No `cleared` field, no waiting for the broker, no second check needed later. No conflict with the broker, which never writes a marker that isn't its own. It's the one exception to "root only changes the state file".

**M2. Build step 1 isn't safe alone.**
- It lets an open pass over our own leftover marker of another scrub. The old `writeMarker` is still there and sends no sha when the token differs (3905-3907), so GitHub answers 422 and it only logs. S2 runs while the marker names S1. Today that open is refused.
- The reader now throws on an unreadable marker, and root's `waive` still reads it after saving (cli/scrub.ts:563): saved, then exit 1. That is #363 again.
Move the leftover rule and the throwing reader into step 2. 382.md also lists the throwing reader, so it needs the same care if it lands first: `waive` must catch it.

**M3. Queue writes in the middle of an action can now stop the action.** `manualLine` swallows its errors. The six places that get "a small write of their own" use `store.write`, which throws when the file changed or the disk is full. Case: `settings_restore` has created a webhook, root runs `waive` at that moment, the queue write is refused, and the action ends before recording the webhook as applied. Fix: catch it, append directly as today, log.

**M4. An action can run without a visible lock.** See question 3. Step 5 must read the marker itself, not use the last known status.

**M5. The recovery table leaves out a row.** Today `created` in the marker means the broker proved that the new repo is its own; `deleted` with a repo at the name means unproven or a squatter. Afterwards both look the same, because the create marker in the description is replaced after the create. Fix: add `newId` to the repo's entry once the create is proven. It costs one more write per repo and tells more than today's phase.

### LOW

- **L1. Clock.** After a lost state file the clock floor is gone too. If the old marker's `acquiredAt` is ahead of the clock, the open accepts it as its own, and the first reconcile then calls it someone else's; step 5 would refuse every transfer. Fix: the new `acquiredAt` is at least the marker's.
- **L2. Retries.** Three tries per run and a run every minute, for as long as it fails. A permission error or a secondary rate limit gets up to 180 writes an hour, all taking pacer slots (the default is 500). GitHub's guidance is at least a minute after a limit, then growing waits, and it warns of a ban. Fix: re-read and retry only for 409/422/404 and timeouts; wait longer after each failed run.
- **L3. Unreadable state file.** The design doesn't say what reconcile does. It must do nothing.
- **L4. Partial append.** A line cut off by a full disk leaves no newline, so the next line is glued to it. Start with a newline if the file doesn't end in one.
- **L5. Test names that become untrue:** scrub-actions 548, 951, 958 and scrub-restore 349-350, 1533. Those tests would pass only because the fixture's marker is out of date, not because of the phase change.

## 1. Is the recovery condition met?

For the code: yes. It reads `tokenHash` and `scrubId` only, and no phase lets it continue. For a person, in each phase:

| Phase | Today, with the marker | Afterwards |
| --- | --- | --- |
| open, snapshotted | repo untouched, phase says so | old id at the name, nothing in holding. Same step |
| moved out | issues are in holding; not which repo they came from | same |
| deleted | name and old id | same, from `repos` |
| created | a proven repo of ours | **unclear, ours or a squatter's** (M5) |
| walked, restored, actions-on (half restored) | how far it got | compare with the archive by hand, as today; whether Actions is on can be read on GitHub |
| aborted | phase says so | **looks untouched**, but its issues have new numbers |
| finished | listed as finished | not listed; the git history shows when it left |

`aborted` is the row the design plays down. A fresh scrub of that repo would keep the wrong numbers. The old-to-new numbers are only in `manual.md` ("issue #4 returned as #9", 4845) and in the state, today as well. The marker only gave the warning.

What nothing else holds, if the whole folder is lost: the current phase and the dates of each phase. The holding repo's git history keeps the phases written before the upgrade. If only the state file is lost, `manual.md` and the archives still hold the useful part.

So: **met for what a person can do, once `newId` is added. Not met word for word**, because hints are lost. Test 1 as planned doesn't prove the condition. It asserts the lost rows as lost. It should compare the next step a person can take, per phase, before and after, and fail when one gets worse.

## 2. Can reconcile touch the wrong marker?

- **Overwrite someone else's:** no, except two brokers with a copied state (same token and time). A sha is only sent for a marker classified as ours, and a create over a file is refused by GitHub.
- **Delete ours with issues in holding:** yes, H1.
- **Two brokers, different tokens:** safe for the marker. The issues can still mix, see 3.
- **Crash between two writes:** covered. Every start compares.
- **409, 422, timeout:** covered by reading again. GitHub documents 200, 201, 404, 409 and 422 for the PUT, and 200, 404, 409, 422 and 503 for the DELETE; it doesn't say which code goes with which cause. Because every failure reads again, that doesn't matter. The live check isn't a condition for step 2.
- **Late write:** a create that lands after a release leaves a marker of ours. The check 15 minutes later removes it.
- **Older marker:** fine. The new key `repos` is needed; `chains` without a phase would read as "no marker" in an older broker.
- **Timer during an action:** fine. Runs are serial, state is read again after a write, and a release queues its own run behind the timer's.

## 3. Can an action run without the lock?

Inside one broker, no. The lock is `holdingLock` in the state, written before anything else and checked under the store's lock.

Between two brokers, yes, as today. A and B both read "no marker" with an empty holding. A's create times out (`behind`), A starts moving issues, B's create lands. Both now move issues into one holding repo. Bringing the marker up to date later doesn't cause this, but doesn't stop it either.

Refusing on `other` closes most of it, if it uses a fresh read right before the first transfer of a lock. A status up to 15 minutes old isn't enough. Refusing on `behind` as well would close the rest, but contradicts §4a ("a failed marker write never blocks the scrub"). I would leave that open and say so in `docs/scrub.md`.

## 4. The manual.md queue

- **Lost:** not once it's in the state file, except through `reset` of a corrupt file (stays in the `.bak`) and a downgrade; both are stated. A crash between a GitHub call and one of the six separate queue writes still loses the line, as today. The design should say so.
- **Without end:** yes, H2.
- It shares no code with the marker and changes no existing test line. Ship it as its own PR.

## 5. Size

The counts are right: the table adds up to 74 lines, and the blocks to 80 + 150 + 123 + 14 = 367.

**What the bugs need:**
- 137 of the 367 (scrub-store 1057-1179, 1205-1218) test root's own marker write. They go once root stops writing it.
- 80 (`mergeMarkerContent`) must go in any version with one writer: "the later phase wins" never lets a retired chain replace `deleted`, so a reconcile would never settle.
- 150 (scrub-actions 3285-3434) hold one marker read open until a second action has finished. With serial runs that waits forever, so they need rewriting, with or without phases.
- About 26 of the 74 also follow from this (scrub-store, scrub-root-credential).

**What only follows from dropping phases:** about 45 of the 74 lines, in scrub-open, scrub-actions, scrub-delete and scrub-restore. No bug in #363, #380 or S3 needs it: one reconcile that writes the phases from the state fixes them too. It does make the marker simpler and saves a write per phase. It's settled, so I would keep it.

**Smallest version that fixes the same marker bugs:** keep the present writes and the phases, and add:
- no marker is written when no lock is held;
- `restore_waive` updates it;
- a check at start and on a timer, which writes the state's phases without the merge;
- `waive` warns and exits 0 when its marker write fails;
- `lock_release` says when the delete failed;
- the reader throws on a wrong shape;
- `lock-clear` for an unknown marker, deleting by sha.

About 90 lines. Existing test lines: about 9 for the failing write (scrub-store 1181-1198), plus the shared `waivedState` fixture, which holds no lock and so expects the very marker write that is a bug, and the expected content at 1050-1054. About 15 lines, nothing removed. (Estimate from reading.)

It leaves open: several writers and two merge rules on one file, root needing the credential for a marker, and the `manual.md` lines. That is the patching S3 warns about.

**Which I would build: the design, trimmed.** Reconcile with `repos`, without:
- `cleared` (root deletes by sha, M1);
- `ScrubRecord.released` and the time rule. Instead: never replace a marker that is later than our own lock, and never delete one while holding has issues (H1);
- four status values. Two are enough: `behind` with the reason, and `other`;
- the queue, which gets its own PR.

That saves about 60 to 80 lines of product code and two state fields. The test lines stay at 74 and 367, and they're justified: 367 by "one writer", 45 by the settled decision.

## 6. The design's questions

1. **Repo list without phases.** Already settled. The repo list is needed for the condition, and `newId` belongs with it. Not a new question. The user should only be told plainly that `aborted` and the dates of the phases are no longer visible in the marker.
2. **Refuse `issue_transfer_out` and `holding_labels` while another scrub's marker stands.** The approved design answers it: "Only chains of the lock's scrub may touch holding" (§4a). It's a safety fix, not new behaviour. No user needed. Moving issues back and `abort` must stay allowed, so a stopped scrub can empty holding.
3. **`lock-clear` for an unknown marker.** #384 lists it as a bug, S3 has the same rule, and the broker's own refusal already tells people to run that command. §4a's condition (holding empty) stays. No user needed.
4. **60 seconds and 15 minutes:** fine as constants, with L2's longer waits.

**Only the user can answer:** the sign-off for the existing test lines.

## 7. Build steps, test list, coverage

- **Step 1:** not safe alone (M2). **Step 2:** right to do in one go. **Step 3:** safe. **Step 4:** safe after H2 and M3. **Step 5:** must come with step 2 or right after it, because step 2 is what makes `other` visible.
- **Test list:** I found no missing line that would fail. scrub-verbs 693 and 698 still pass a marker with `chains`; that runs, because the tests aren't type-checked (`tsconfig` includes only `src`), but it shows a form that no longer exists. Add the names in L5.
- **Coverage of the 367 lines:** kept by new tests 4, 5, 6 and 10, with two gaps:
  - scrub-store 1088-1143 proves that a state change by the broker during a root command isn't rolled back. For the marker that's moot. A root save against a changed file must still have its own test; check before removing.
  - scrub-actions 3285-3434 is the only test with two real overlapping actions. Test 10 should run two actions at once, not two calls of the reconcile.

## Conflicts with the other designs

- **382.md:** both change `readHoldingMarker` and `holding-lock.ts`. Whoever lands first must also make `waive` catch the throw (M2). Its stricter `holdingIssueCount` is what H1's check should use.
- **386.md (with #405):**
  - Both rewrite `retire`, `waive` and the phase changes in service.ts. #386's `advance()` should land after step 2, or it adds marker calls that step 2 removes.
  - Its `unretire` changes a phase, which no longer matters for the marker. It must also handle a scrub whose lock was cleared: issues can't move without the lock.
  - It keeps retired chains past 30 days, so they stay in `repos` too. That's right, and 384.md should say it.
  - Its new `manual.md` lines, `recordSnapshot` included, should use the queue. Land the queue first.
  - Its test lines in scrub-store and scrub-restore need comparing with the table here, so no line is signed off twice with different text.

---

# Second review: the revised 384.md, phases kept

Verdict: **SOUND**. Everything below is "fix while building", but F1 to F4 have to be in the brief. By reading only; nothing was run.

## 1. The earlier findings

| Finding | Result |
| --- | --- |
| H1 marker deleted while issues are in holding | Closed in `reconcile`: the four conditions stop every state copy I tried (only approved, older finished cycle, same repo id in a second cycle, issues in holding). One small case is left in `lock-clear`, F1 |
| H2 endless lines | Closed. Ids kept in memory; at most one repeat per restart or next to a root command. An imported queue is covered too |
| M1 state file missing | Closed |
| M2 step 1 | Closed. The leftover rule is gone; the throwing reader is #382's, see F4 |
| M3 queue write stops an action | Closed |
| M4 two brokers | Closed as far as §4a allows. The rest is stated |

**Can a marker become impossible to delete?** Pruned chains, an unknown scrub, no token hash, another token under the same id: `lock-clear` handles all of them once holding is empty. An unreadable file needs a person, and is named. One case blocks itself, F2.

**F1. `lock-clear` deletes before it saves.** The count says 0, an agent's transfer then lands, root deletes the marker, and the save is refused because the state changed. The marker is gone with an issue in holding. The broker still believes its last check, so it can take 15 minutes to come back. Another broker is still refused, because holding isn't empty, so nothing breaks. Turning steps 6 and 7 round closes it: save first, then delete. A transfer records itself before it moves anything, so the save is refused and the marker stays. After the save no transfer can start. If the delete then fails, the command says so and exits 1; the same command run again deletes the marker (step 6 allows a scrub without a lock). Test 3 changes to match for a failed delete.

**F2. The transfer refusal needs its "ours" defined.** If it means the lock holder's token only, a late marker of our own scrub S1 stops S2 once S2 has issues in holding: `lock-clear S1` refuses because holding isn't empty, and only `abort` is left. "Ours" there should be the same as in `reconcile`: the token of any scrub in our state.
For a marker of another broker, the refusal should name the ways on: `abort`, or `lock-clear <id>` when holding is empty.

## 2. Importing an older copy

Acceptable. Let the state win. Refusing a step backwards would bring the merge back, with its ranking, and would never settle for a retired or un-retired chain. Nothing acts on the phases in the marker, and today's merge also drops chains the state doesn't know.

**F3. The log line must not depend on a start.** The design logs the replaced chains on "the first write after a start". `import` doesn't restart the broker; the timer sees the new state and overwrites within a minute, without the line. Log the old chains whenever a write replaces content this process didn't write itself, or drops a chain or moves a phase back. `docs/scrub.md` should say that the former content is in the file's history.

## 3. Does anything still need the merge?

No. `mergeMarkerContent` and `PHASE_RANK` are used only by `writeMarker` and `waive`, and both go. What the merge gave is replaced:
- later phases of a second action: one run at a time, marker read first, state second, and the state read again after a write;
- the user: kept from the marker. `acquiredAt` comes from the lock.

A chain retired after its delete is the case where the merge was wrong: it kept `deleted` for good. Now it shows `aborted`. Two chains with the same old id are each written as the state has them.

While building: compare fields, not bytes, and leave a `user` that only the marker has out of the comparison. Otherwise every check writes.

## 4. An open refused over our own leftover

There is a way on, and it works: `lock-clear <id>` deletes it when holding is empty, also for a scrub without a lock. Usually the timer has done it before.

The message has it only in `session_open` (3354, 3364). It's missing in:
- the batch draw's four refusals (2308, 2314, 2536, 2543), although the design says "as today";
- the refusal for a marker without a token hash (3360): "root removes it", with no command. Adding the command after the pinned text changes no test (scrub-open 616 matches only the start).

For our own scrub, "another scrub holds the holding lock" is wrong too. Better: "the marker of scrub S1, which no longer holds the lock, is still there". In `session_open` this refusal still comes after the code is spent, as today; #383 moves it.

## 5. Steps and test lines

- **Steps:** each is safe alone, in this order, after #382. Between 1 and 2, a phase change can still bring a cleared marker back, as today, and the sentence "the broker writes the marker again at its next check" isn't true yet.
- **Count:** right. 35 edited, 80 + 123 + 14 = 217 removed. All are needed: they test the merge, or root's own write.
- **Complete:** I walked through scrub-open 279-291, 457-466, 597-616, 695-732, scrub-actions 548-565, 951-959, 1088-1106, 1272-1285 and 3314-3433, and scrub-restore 922. They hold, on two conditions: "changed" compares before and after the action, not with the last confirmed marker (else scrub-restore 922 and scrub-actions 1281 fail), and an action doesn't wait for a run in progress (else 3314-3371 hangs).
- **Coverage:** nothing lost. Test 18 replaces scrub-store 1088-1143, test 14 the overlapping actions, tests 9 and 11 the rest.

## 6. The other designs

- **F4, #382, now:** `382.md` still doesn't mention that `waive` reads the marker after saving (cli/scrub.ts:563). With the throwing reader, an unreadable marker makes a saved `waive` exit 1. The builder of #382 has to catch that read, warn and exit 0, with one new test. No existing line changes.
- **#386:** consistent. Its line 547 ("until #384 drops phases") must go. Its `unretire` can bring back a chain whose lock was cleared; the next continuation takes the lock again, so nothing is missing. Its phase function must make no marker call. Retired chains it keeps past 30 days stay in the marker.

---

# Third review: what the 8 removed tests guard

Checked against the tests at `origin/next` (c85cc90), not against the table. By reading only.

**CONFIRMED**, with two things to put right in the new tests and three small notes. No row is wrong, and every "nothing needed" is true: root's `waive` makes no GitHub call any more, so there is nothing of root's left to guard.

## To put right

- **Tests 26 and 27 must use an old marker with a LATER phase than the state's** (for example `finished` in the marker, `created` in the state). With an earlier or equal phase they would still pass if somebody brought the merge back, and so guard nothing. scrub-actions 2950 and 2973 use later phases for this reason. "Whatever phases the old marker had" leaves it open.
- **Test 28 must count: exactly one write.** scrub-store 1057 checks that too.

## Small notes on the rows

- scrub-store 1057, 1088, 1145: they also check that a `waive` that doesn't complete the restore writes no marker. scrub-store 1039 stays and covers it.
- scrub-actions 2973: it also shows that a chain the state no longer has isn't listed again. Test 27 covers it ("replaced by the state's chains").
- scrub-store 1145: its fake always returns the same sha, so today it doesn't prove that the sha is read again. Test 11 is stricter.

Tests 9, 11, 14, 15, 18 and 29 would fail if their guard broke. Test 29 does so because the change lands after the marker read: a run that read the state first would miss it.

## The two guarantees dropped on purpose

**1. A second action's phase may reach the marker a moment after the action has returned.** Normally seconds; up to an hour while GitHub refuses the writes. If the state file is lost in that gap, the marker is one step behind for that repo. The worst case is a repo shown as "moved out" that is already deleted. Its name and old id are still in the marker, and a look at GitHub shows that it's gone. A failed write has the same effect today. If only the broker stops, its next start corrects it. **Acceptable.**

**2. After importing an older copy of the state, the marker follows that copy.** Within about a minute it can show an earlier phase, and repos added since the copy disappear from it, even one that has been deleted. Today later phases stay, but the missing repos disappear too, at the next phase change. The earlier content is in the file's history in the holding repo, and the replaced chains are in the service log. If the state file is lost and nothing is imported, the marker isn't touched. **Acceptable**, with one small addition: the person importing isn't told. `import` should print one line: "If this copy holds the lock, SCRUB-LOCK.json in the holding repo will now follow it; compare with the file's history there."

One comment is missing from the list of edits: scrub-root-credential 17-18 lists `waive` among the root commands that read GitHub. After #384 it doesn't. It checks nothing, but it needs the same sign-off.
