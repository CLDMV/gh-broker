# Review: the #386 chain on 506

Base 506 = b8111f88e4256311c6f392e9597b327764197b4a. Read only: nothing was run, so every "passes" and "fails" below comes from reading. Compared with `git range-diff` pair by pair against `backup/<name>-r1`.

## Verdicts

| Branch | Head | Verdict |
|---|---|---|
| 386d | 37638df6fdce5a18777909b9d8dc78ed64760242 | accepted |
| 386e | 751caf604c8b1726ad1228a3456df020d0698333 | **not accepted**: M1 |
| 386f | 4b93095727561174f70a8edbfe0d54f2d5fb18df | own changes accepted, carries M1 |
| 386g | d312dfb30f4f20d0bfc1b376f4eae97664302284 | own changes accepted, carries M1 |
| 386h | 8653a7eeeed7380ab55629aaf6a6d5accbe74ae5 | own changes accepted, carries M1 |
| 386i | bfd1ff8a74abcf17810e72f36075ce37a3c3053b | own changes accepted, carries M1 |
| 386j | 872ce741c451828793eff42497af733e565184ca | own changes accepted, carries M1 |
| 386k | eea70a86b5b4b44871834cbfc075a56150a1b8d9 | own changes accepted, carries M1 |
| 386l | 7041920b0c60426e2d7d2daae619858c6cde0dae | own changes accepted, carries M1; S1 |
| 397e | 8857d17f7624f1908e995ad0a9db29b9d6e4dea9 | own changes accepted, carries M1; S1 |

"Carries M1": the branch adds no fault of its own, but its full suite is red until 386e is fixed. The fix changes every head from 386e on, so those heads need a short check, not a new review.

No way past the owner's rules A or B was found.

## Must-fix

**M1 (386e, blocks the merge): one row of next fails.** `tests/scrub-halt-text.test.vitest.mts:194`, "in root's resume".

- Line 210 expects `is still standing`. 386e's `resume` (src/cli/scrub.ts) no longer prints that. It prints `resumed ...`, `lifted squat: ...` and `still halted: <reason> — <command>`.
- Line 211 calls `expectClean(printed)`, which refuses a line break (line 55). `printed` is all output lines joined, and there are now three.
- The product is right: both reasons go through `cleanHaltText`. Only the row is out of date.
- No stand-in is missing. The fixture's issue was already moved back, so `restartRefusal` answers before `ownerListHas` is needed.
- Fix: look at the one output line that starts with `still halted: ` and check that one with the same expectations. That keeps the row as strict as before.
- It is an existing test on next, so **the owner has to agree to the changed lines first**.
- No pod script of 386d to 386l runs this file, and 397e's doesn't either. Add it to the targeted files of 386e and of each later branch.

## Should-fix (none blocks the merge)

**S1 (386l and 397e): "is this chain over" is written out again.** `inOldRepo` in 386l (src/scrub/service.ts:4964) and `cameBackAs` in 397e compare the two phases themselves. next has `chainOver` in reservations.ts, and 386g already uses it. As 386l's head changes anyway, fix it in the same round.

**S2 (386k): the text "the op is refunded" is compared in one more place** (the by-hand steps of `abort`). next does it once in `saveOrRefund`. If the words change, one of the two will quietly be wrong. One shared constant is enough.

**S3 (386k, 397e): `retry`, `movedOut[].landedNode` and 397e's `halt.landedNode` don't name their place** when they are malformed; 386f's `stranded` does (`refuse(place, "stranded")`). The file is still refused, and the neighbouring older checks on next don't name theirs either, so this is consistency only.

## 1. next's rules in the chain

- **Refund and save words:** every result of `refundBudget`, `savingAfter`, `releaseClaim` and `undoTransferRecord` in 386l is assigned and reaches a message. `saveRestore` returns the phase, which reaches the result; in the error path its throw becomes `what this call restored could not be recorded (...)` and reaches both messages. Nothing is thrown away.
- **Clean text:** 386e uses `cleanHaltText` wherever a halt is shown. The source check in scrub-halt-text finds nothing on any of the ten heads.
- **Time limit:** all new GitHub calls go through the limited client (`octokit()`, `req`, `gql`).
- **Lock:** `resume`, `resolve` and `waive` read GitHub without the lock and save with the signature they saw.
- **State parser:** see S3.
- **One function per decision:** S1 and S2 are the exceptions. In 386d `saveRestore`'s error path words its own failure instead of calling `savingAfter`; it needs two saves with a GitHub call between them, and the reading is shared (`readOrReason`), so that is fine.

## 2. The DECIDED in 386k

Right. The by-hand steps say nothing of the refund, so a refund that didn't happen has to be added, and it is. `retry` is put back in the same save as the refund. When that save fails, the issue stays marked: the next `abort` takes it last and reads where it is before sending it again. That costs one read and can't send anything twice.

## 3. Rows of next on the chain

Fails: only `tests/scrub-halt-text.test.vitest.mts:210` and `:211` (M1).

Read against the chain and passing:

- **scrub-refund-words:** the stand-in lacks `issuesAt`, `issueOrigin` and `actionsEnabled`, but no row reaches them.
- **scrub-halt-text:** the other rows.
- **scrub-gone-state, scrub-clock, scrub-start-read:** they use `reset`, `import`, `batch-revoke`, `lock-clear`, `reserve`, `session_open` and `session_status`; none needs a new call.
- **scrub-state-parser:** the new fields are optional and are left out when absent, so "what is written is read back" still holds.
- **scrub-archive-writes, scrub-holding-delete-refund, scrub-snapshot-refund, scrub-repo-kind, scrub-identity, scrub-request-limit:** no row reaches a new call.
- **scrub-holding-protected, scrub-holding-issues-off, scrub-request-client:** checked only by the actions and functions they call; none is one the chain changed.

The lock, OTP and warn-output files don't touch scrub chains and were not read row by row.

## 4. Meeting with 494 (6ae8ecfcacf476056536e10db5a85258bf4f5ae3)

Trial merge of 386l: four conflicts, all in src/scrub/service.ts. docs/scrub.md, src/cli/scrub.ts and src/scrub/store.ts merge without one. 397e also gives four.

494's rule: a save of what GitHub answered goes through `savingAnswer`. It tries once more when another writer got in the way, and it says what GitHub did if it still can't save. Taking the chain's side in a conflict loses that rule without any error. What each needs:

1. **`savingAfter`:** use `savingAnswer("", section, { read: () => this.readOrReason() })`, and make `readOrReason` throw `unreadRefusal(read, new Error(unreadReason(read)))`. Without that, a file that is gone for a moment isn't tried again. 386d's `saveRestore` uses the same function.
2. **`abort`, the save after the transfer back:** `savingAnswer` with "the issue was transferred back as #N", around the chain's `writeReturned`. 494's side declares `phaseChanged` there; the chain declares it earlier, so drop 494's line.
3. **`settings_restore`:** 494 puts `savingAnswer` where the chain calls `saveRestore`, so it belongs **inside** `saveRestore`, for both of its saves. On the normal path it says "the restore ran on ...". On the error path it says nothing itself, or the message doubles. If Actions was switched off in between, the second save's words should say that too.
4. **`secret_access`:** the chain's `save()` becomes `savingAnswer(..., record)`. 494's words "were granted" are no longer always true, because on the chain a call can end normally with some grants refused. Word it by what was done.

Merged without a conflict and right by reading:

- The save of adopted transfers gets `savingAnswer`; the chain's checks in it run again on the second try, as they should.
- 494 removes `revokeScrubGrants`; the chain adds no call to it. The chain adds no `haltChain` caller either, so 494's reason for ending no grants there still holds.
- `restore_waive` keeps its plain save. It sends nothing to GitHub, so the rule doesn't apply.

Worth a new row at the merge: a `settings_restore` and a `secret_access` whose first save is refused because the file changed. 494's own rows cover transfer, create, delete and dispatch only, so a rule lost in 3 or 4 would not show.

## Also checked

- All ten heads equal the given SHAs, worktrees clean, every commit signed, no attribution lines.
- `head.sum` matches on all ten (397e's covers `src` only, as its script expects). `src.patch` matches the diff to the branch below on all ten, 386l's two patches included.
- 386d to 386l: every mutant's text occurs exactly once in its file. 397e's mutants are `sed` lines and were not tried.

# Pass 2: 386d on 494

386d 1af5553378a8c1ef52299d59b36cf530b4a128b6 on 7809840088ec8ea7906c1162f636f8bb57c0a07d: **accepted**, with one should-fix (P1). Read only, nothing run. No must-fix, and no way past rules A or B.

## 494's rules

- **They survived in every place 386d touches:** `savingAfter`, both saves of `saveRestore` (normal and error path) and `secret_access` (normal and error path). `readOrReason` throws `unreadRefusal`, so a file that is gone for a moment is tried again.
- **`abort`'s last save** is 494's own here and unchanged. The chain first rewrites it in 386k; check it there.
- **One decision for the second try:** `saveRefused` is asked only in `savingAnswer`. Everything else calls that.
- **Nothing is counted twice:** the section works on a fresh read each time, and `manual.md` lines of a refused write go with that write.

## Rows and mutants

The four rows in tests/scrub-restore-save-again.test.vitest.mts match the real texts. With one other writer the second try lands; with two, the message starts with what GitHub did. Both new mutants occur once in the source, and each makes its named row fail on an assertion (`said` is no longer "ran"). `head.sum` and `src.patch` match.

Not proven by any row:

- the second save after Actions was switched off, with either ending of its text;
- the second try on the error path of `settings_restore`;
- `grantWords` when some or all grants were refused.

## Are the texts true?

What they say is true, with one small exception (P2). In two cases they leave something out (P1).

**P1, should-fix, doesn't block: what happened to Actions can go unsaid.** Root waives `actions` during the call, the broker switches Actions off again, and the save after that fails. The message then doesn't mention Actions:

- on the error path, because `did` is empty there;
- on the normal path when the state file can't be read or is malformed, because `unsavedWords` drops `did` when the message already says "result was not saved".

It matters when switching off failed: Actions may be on, the state still says "waived", and the record of the failed switch is lost with the save. It takes three things at once, and the error path was silent before this pass too.

Fix: give the second save the Actions words as `warn` instead of adding them to `did`. `savingAnswer` always appends `warn`, so all cases are covered by one change. Add a row for each ending. Best done before the pod run, as it changes the head; otherwise as its own issue.

**P2, low: a secret that is gone (404).** With one granted and one gone, the message says "the org secrets and variables were granted". The record and `manual.md` have it right. "some ... were granted, others are gone" would be exact.

## For the pod run

`tmp/pod/run-all.sh` was changed at 17:14 local time, during this review: scrub-crash and scrub-e2e are no longer in the green stage, though the builder's report still lists them. CI runs them. Correct the report, or put them back if that wasn't meant.

## P1 fixed: 386d a2690906151235fa3b39cd25cc7b53e8ddb0a4d6

**Accepted.** Two commits on 1af5553, read only, nothing run.

- The second save of `saveRestore` gets the Actions words as `warn`, so every failure of it says them, once, on both paths. That includes the unreadable state file. When switching off failed, the text now says that Actions may be on. When the save lands, nothing is said; the record has it.
- The 12 rows (call ends or fails, switched off or not, three kinds of save) and the 2 rows for refused grants match the real texts.
- All 28 mutants occur exactly once. The four new ones each have a row that fails on an assertion.
- `head.sum` and `src.patch` match.
- P2 (a grant that is gone is counted as granted in the words) is still open and stays low.
- Taking scrub-crash and scrub-e2e out of the pod script was the coordinator's choice; CI runs them.

# Pass 2: 386e to 386i on 386d a269090

Read only, nothing run. Only what this pass changed.

| Branch | Head | Verdict |
|---|---|---|
| 386e | df0d6bf427db30b0c6b5c9ee2f902fe98d7d9cd7 | accepted; M1 solved, if the owner has agreed to its lines |
| 386f | 1183d4ba051a76fe2d3bea494333b34622e9b897 | accepted |
| 386g | f0048cb8aa4a70c68abdbb87c752066b8cc239d5 | **not accepted**: M2, a test row only |
| 386h | 7bec59c22c3f8a4534a2214e940a47f366f0e84f | own changes accepted, carries M2 |
| 386i | 79e04b338c0501198e7b1a2816d168d026e8ba71 | own changes accepted, carries M2 |

**M2 (386g, d48d93a, blocks the merge): the new row fails on the fixed code.** tests/scrub-restore-save-again.test.vitest.mts, "says some were granted and others are gone".

1. GitHub answers 404 for `ORG_VAR`. `secretAccess` calls `manualLine` outside a section, so `ScrubStore.queue` saves that line at once, through the same `store.write` the row counts.
2. That write uses up the first of the row's two disturbances (`left` 2 to 1). It is refused, and the line waits for the next flush.
3. The first try of the real save uses up the second one. The second try lands, the call ends normally, and `rejects.toThrow` fails.

So the red stage is red for the wrong reason, and the mutant "a gone secret is said as granted" would count as killed without proving anything.

Fix: count only writes without lines of their own (`lines === undefined`), which leaves the queued line alone. `left = 3` would work too, but depends on the number of gone secrets. The product code of P2 is right, in every mix of granted, refused and gone.

**M1:** the row now takes the one line starting with `still halted: ` and checks it as strictly as before. The builder's notes say it still waits for the owner's yes; it is a commit of its own and can be taken out.

**The rest:** the range-diffs show only neighbouring lines and imports of 494, and in 386i the adoption's save going through `savingAnswer`, as it should. `head.sum`, `src.patch` and all mutant texts match on the five heads; every commit is signed.

# Pass 2: 386g to 386j and 486 (after the M2 fix)

Read only, nothing run. Only the differences from the heads checked before.

| Branch | Head | Verdict |
|---|---|---|
| 386g | 42655df4eab560aded7d6e4a9345c547cd4c4acd | accepted; M2 solved |
| 386h | a428d3c1e961264e9aefeb4faf36d8290905b6e2 | accepted |
| 386i | a172dcd852e0eb701738d00646ccc3916a950461 | accepted |
| 386j | a00db6ad9b4e7453b640107d1c9b919403862818 | accepted |
| 486 | 4ef95b593eba77f3431883748f28d4da5e8cc5be | accepted |

- **386g:** the only change is two lines in the M2 row: it refuses only writes with `lines === undefined`. The 404's manual.md line is left alone, so both tries of the record's save are refused and the text under test is reached. Without P2, or with the mutant "a gone secret is said as granted", the row fails on that text.
- **386h, 386i, 386j, 486:** every commit's patch is the same as before in the range-diff. 386j and 486 were compared with their old r2 heads.
- **On 494's rule:** 386j's new check for a record settled meanwhile sits inside the adoption's `savingAnswer`, so it also runs on the second try. Its refusal isn't a refused save, so it isn't tried again. The new reads of `resolve` and of the start over (486) only read GitHub, so they need no `savingAnswer`.
- `head.sum`, `src.patch` (each against its own base) and all mutant texts match on the five heads; worktrees clean, every commit signed.
- No way past rule A or B found.

# Pass 2: 386k and 386l

Read only, nothing run. Only the differences from `backup/386k-r2` and `backup/386l-r2`.

| Branch | Head | Verdict |
|---|---|---|
| 386k | af3f2d389e650ca5c58f59851c6aca7fc6c22d94 | accepted |
| 386l | 102b1d3d75f18f348b9fbade36b7d3a12265e7c5 | accepted |

- **`abort`'s last save (386k, kept in 386l):** goes through `savingAnswer` with "the issue was transferred back as #N" around `writeReturned`; 494's own `phaseChanged` line is gone. `phaseChanged` is set only by a save that landed. If both tries fail, the node is still in `retry`, so the next call reads where the issue is before it sends anything.
- **S2:** `REFUNDED` is the text both refunds return, `wasRefunded` the only comparison; all three readers use it. No other copy of the text in src.
- **S3:** a malformed `retry` and `movedOut.<node>.landedNode` name their place, with the node's name cleaned by `keyName`. Both rows match the real text, and each has a mutant. `scrub-state-places` is in the green stage only, not in the red one; the mutants prove the rows.
- **S1:** `inOldRepo` asks `chainOver`; same meaning as before.
- Every other commit's patch is unchanged. `head.sum`, `src.patch`, `src-7b.patch` and all mutant texts match; worktrees clean, commits signed.
- No way past rule A or B found.
- For later, not from this pass: the same "finished or aborted" test is still written out in several places (cli/scrub.ts, marker.ts, service.ts) instead of `chainOver`.
