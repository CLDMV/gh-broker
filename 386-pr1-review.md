# Review: #386, first part (steps 1 to 3), on top of #440

`4d43de085b79fc48dc73a4f8a107b08bb5cd3552` on `4cac8e02ea08eca5b60658b08529daf78e3112fd`, [#386](https://github.com/CLDMV/gh-broker/issues/386). By reading only; nothing was run. Lines without a file are `src/scrub/service.ts`.

## Does anything get past "one action at a time" or "an action keeps its chain"? NO

No sequence found. This does not have to stop and go to the owner.

## Verdict: not accepted at this SHA

I found no wrong behavior that blocks. Two small duplicates that the PR itself leaves have to go (M1, M2), and the pod scripts can't pass as they are (M3, not part of the commit).

## Must fix

### M1: the ack coverage question got a second answer

`src/scrub/reservations.ts:136` works out by hand whether an ack leaves out a live package. `ackCovers` (304-307) is the same decision, added in the same PR. If one changes, the session is sized for a different number of codes than the reserve asks for.

**Fix:** move `ackCovers` to `reservations.ts` (`service.ts` already imports from there; the other way round would be a cycle) and use it: `if (!ackCovers(chain.npmAck, live ?? { provenance: false, packages: [] })) n++`. Same results in all cases.

Older copies of "which packages are left out" stand at 1456, 1898, 2703, 3280 and 4116. They were there before. Folding them into one helper fits here, or can be its own issue.

### M2: root's `resume` still works out the phase itself

`src/cli/scrub.ts:306` uses `walkComplete(...) ? "walked" : chain.phase`. The comment on `advance` (316-323) says it is the one place, and `waive` in the same file was moved over.

There is no wrong result today: `--accept-shift` only lifts halts from the walk, so the chain is in `created`, where both give the same answer. Written this way, a chain in a later phase would go back to `walked`; `advance` can't do that.

**Fix:** `phase: advance({ ...chain, offset, nextNumber, movedOut, rebuilt, foreign, placeholders }).phase`, and drop the `walkComplete` import. The design's list of callers leaves `resume` out, so this goes one line past it.

### M3: `run-386.sh` will report failure on correct code

The script counts a mutant as killed only when the named test fails with an `AssertionError` (line 98). In 12 mutants the test does fail, but with a raw error, because the call isn't wrapped in `expect`. One more can't fail at all.

| Mutants | Why they are reported as SURVIVED |
|---|---|
| all 9 `ack:` mutants | `await reserve(...)` or `await h.call(...)` throws `ScrubRefusal: ... already recorded` |
| `table: holding_delete is not allowed in restored and actions-on` | throws `ScrubRefusal` |
| `snapshot: the checklist is not written`, `batch draw: the snapshot is built without the checklist` | `manual.md` doesn't exist, so `readFileSync` throws `ENOENT` |
| `table: dispatch is not allowed in restored` | **can't die**: `dispatchAction` never reads `ACTIONS.dispatch.phases`, only `dispatchRefusal` |

The red stage has the same problem once: `scrub-advance-batch-open` fails on the old code with `ENOENT`, which is neither an assertion nor in `red-exempt.txt`.

**Fix:** accept the expected raw error per mutant (an `error` pattern in `mutants.json`), or wrap the calls in `expect(...).resolves`. Point the dispatch mutant at `scrub-action-table`, or drop it. Add the `ENOENT` line to `red-exempt.txt`, or check that the file exists first.

## 1. The phase

**Forward after the recreate:** `advance` (324, in `service.ts`, not `phases.ts`) is the only place besides `resume` (M2). The earlier steps are set by the action that does them, as designed.

| Set to | Where |
|---|---|
| `open` | 2888, 3877 (new chain) |
| `snapshotted` | 2977 (draw), 4635 (open), 5058 (`settings_snapshot`) |
| `moved-out` | 5196, 5288 |
| `deleted` | 3217 (sent), 1346, 5389, 5799 (found confirmed) |
| `created` | 6422, passed straight to `advance` |
| `aborted` | 5444, 5513, `src/cli/scrub.ts:591` (`retire`) |
| `finished` | 8183 |

**Each action against the table:**

| Action | Allowed phases right | Phase it writes |
|---|---|---|
| `settings_snapshot` | yes; `open` only without a snapshot (`requirePhase`) | `snapshotted`, from `open` only |
| `holding_labels` | yes | none |
| `issue_transfer_out` | yes | `moved-out` |
| `abort` | yes | `aborted`; also `deleted` when it finds the delete done, missing in `leadsTo` |
| `npm_ack`, `repo_delete` | yes; the sections compare with `moved-out` by hand, as the design leaves it | none; `deleted` |
| `repo_create` | yes | `created` or `walked` |
| `issue_transfer_back`, `issue_rebuild` | yes, checked again at the claim | `walked` |
| `placeholder_create` | yes, checked again at the claim | none: a placeholder is left, so the walk isn't complete |
| `placeholder_delete` | yes | `walked` |
| `comment_rebuild`, `relink`, `issue_edit` | yes | none |
| `holding_delete` | yes | `walked` from `created`; later phases never go back |
| `settings_restore` | yes; its own rules per kind stay | `restored`, `actions-on` |
| `secret_access`, `settings_diff` | yes | none |
| `dispatch` | yes, through `dispatchRefusal`; its row in the table is not read | none |
| `restore_waive` | yes | `restored`, `actions-on` |
| `finish` | yes | `finished` |
| `session_close`, `lock_release` | run in every phase; their rows are not read | none |

- **Further session:** takes a missing snapshot, otherwise `advance` moves it one step. A chain that could move two steps gets the second at its next restore or waive, so nothing gets stuck.
- **Batch:** a draw writes `snapshotted` with the same record and checklist as a single open. If its snapshot read fails, the chain stays `open` with a live session, and `settings_snapshot` or a further session continues.
- **Aborted or finished chain:** no lookup finds it, and `advance` leaves it alone.

## 2. After the rebase

The claim in `saves.md` holds: #440 answers what the old guards answered, apart from the phase during a call (question 3).

| Sequence | Result |
|---|---|
| Delete recorded while `settings_snapshot` reads | can't run beside it: `repo_delete`, the draw and `settings_snapshot` take the same entry by the repo's old id |
| `retire` during a call | the chain is no longer live, `startedChain` refuses |
| `reset` or `import` during a call | the chain is gone or has another nonce, refused |
| `reset`, `lock-clear`, `batch-revoke` while a code is checked (old F3) | closed: the state is read, the code checked and the state written without a wait, and the store refuses when the file changed. The read that hid the change went away with `save()` |
| `waive` during a call | later sections read the file again and keep the waiver |
| `resume` during a call | needs a halt, and a halted chain starts no call. Halts are written by the running action, which then ends, or by a draw, which takes the same entry |
| Session closed during a call | new writes refused, results of sent writes saved |
| Session closed and a new one opened during a call | the open is refused while the call runs; `openedAt` is compared as well |
| Reservation canceled during a call | the open checks `cancelled`; the others find no reservation |
| Crash and restart | the old call is dead; the state on disk decides, as in #440 |
| Item drawn twice | the second draw is refused by the entry, afterwards by the item's status |
| `abort`'s `clearAttempted` | no delete can start beside it, and no root command sets `delete` |

## 3. The builder's open points

**Low. Its own issue, not a must-fix. Neither rule is broken.**

- **`resume`:** not reachable, see above. `saves.md` should drop it.
- **`waive`:** reachable. It moves `walked` to `restored`, or `restored` to `actions-on`, while a call is still reading.

1. The chain is `walked` with one restore item left, which only root may waive. The agent calls `issue_edit`, which reads from GitHub.
2. Root runs `scrub waive` for that item. The chain is `restored`.
3. `spendInAction` (8334) checks chain, halt and session, not the phase. The edit goes out in `restored`.

The same holds for `relink` and `comment_rebuild`, and for a `dispatch` entry tied to one phase. `settings_restore`, `secret_access` and `holding_delete` are allowed in the later phase anyway. The two spends of `repo_create`, the claims, the transfers and the delete can't be affected: `waive` needs a recorded restore failure, which exists only after the recreate.

Damage: one call that was allowed a moment earlier lands one phase later. Nothing is lost or deleted, and `next` does the same.

**Fix, in its own issue:** `requirePhase` in `spendInAction`, and `dispatchRefusal` again for `dispatch`.

Close to it, but already planned as step 4: root waives `actions` while `settings_restore actions` is running, and the call still switches Actions on. A phase check wouldn't stop that, because `actions-on` allows the restore.

## 4. The renewed npm ack

**It can't count for more than what was approved.** The saved list is the list in the reservation or in the approved item (5995, 3310), never the live one. The old list stands until the code is accepted. A package that appears later isn't in the list, and the delete refuses (`provenanceRefusal`, 4112). A narrower list can't replace a wider one that still covers everything.

One low point, L1.

## 5. Low

- **L1, a code used for nothing.** The single `npm_ack` now reads the registry (5928) but doesn't compare it with the reserved list. If a package appears between the reserve and the code, the code is accepted, the ack is short, and the delete asks for another one. The draw refuses that case first (2703). One check before the code fixes it.
- **L2, the new text can point to a refusal.** 2965 says "run settings_snapshot". An approved item whose budgets have no `snapshot` gets "budget at zero" there. Add "or reserve a further session".
- **L3, `actions:off` stays recorded for good.** Once it is there, waiving `actions` never moves the chain on, even after a person switched Actions off. The ways out are a successful `settings_restore actions` or `retire`. On `next` no waiver moves the chain, so nothing gets worse. Step 4 has to cover it.
- **L4, untrue comments.** 2707-2708 ("unconditional ... whatever the live provenance says"). The head of `phases.ts` ("a phase that is allowed or refused is written down once"): the draws and reserves compare by hand, as designed.
- **L5, not used by the service yet:** `budget`, `least`, `leadsTo`, `deletes`, `starts`, and the rows of `dispatch`, `session_close` and `lock_release`. They are for step 10. Until then no test compares `leadsTo` with anything, and it is incomplete for `abort` and `holding_delete`.
- **L6, a third list of the phases in order:** `src/scrub/marker.ts:337`, older than this PR. `PHASE_ORDER` can replace it.

Nothing else is left over from the rebase: no `afterWait`, `held()`, `save()` or write guard in `src`.

**Size:** 483 source lines added and 180 removed; the design estimated 290 added and 125 removed for steps 1 to 3. The table and the replaced checks explain it.

## 6. Tests

By hand the rows match the code. Existing tests are unchanged: 12 new files, no edited one.

- **Red on the old code:** 27 rows pass there, exactly the ones `red-pass-ok.txt` lists. The other rows fail, one of them with `ENOENT` (M3).
- **Mutants:** 37. Every old text occurs exactly once, and every named test exists. Whether they load wasn't run; by reading, all are valid code.
- **`run-all.sh`:** it doesn't compute the sum itself. `run-386.sh`, which it calls, does, with `LC_ALL=C sort -z`. `head.sum` matches the tree, and `src.patch` is exactly the diff of `src`. The targeted stage runs before that check.

**No row for:**

- `settings_snapshot` after a batch open whose snapshot read failed (the new text's promise);
- a further session that moves on a chain stuck by an `actions` waiver, which the comment at 4634 names;
- a package that appears between the reserve and the code (L1);
- an old ack when the registry shows no provenance any more;
- `resume --accept-shift` through `advance` (M2);
- a failed read of the onboarding run in a later phase.

## 7. Wording

Neutral. No real names, hosts or addresses in the diff. No camelCase in anything a user types or reads: `leadsTo` and the budget names in the table are internal or existed before. All eight commit subjects are conventional.

## Second look

Exact SHA `e0ba0bf8b52782432beb04105c909d2cf4d10e3b`, read as `4d43de0..e0ba0bf` plus the pod scripts. **Accepted. No must-fix.** Read only: nothing of the project was run, so the pod run still has to confirm the tests, the red stage and the mutants.

**Past A or B: NO.**

### The fixes

- **M1, done.** `packagesLeftOut` and `ackCovers` are in `reservations.ts`, and the five older places and `remainingReservations` use them. Compared with the old conditions case by case:
  - provenance false: nothing is left out, whatever the list says, as before;
  - provenance true with an empty live list: nothing is left out, as before. The delete still refuses there without a recorded ack, because `provenanceRefusal` keeps its own null check (4111);
  - an empty or missing own list: every live package is left out, as before;
  - no ack: not covered, so one more reservation is counted, as before;
  - no live answer: counts as no provenance, so only a missing ack is counted, as before.
  - The refusal texts are the same. The two draw places now share one function for theirs.
- **M2, done.** `resume --accept-shift` writes `advance(...).phase`. In `created`, where these halts occur, the answer is the same. A `restored` chain no longer falls back to `walked`.
- **M3, done.** See the mutants below.
- **L1, done.** The check is at 5932, after the registry read and before `useApproval`, so no code is used. The refusal voids the reservation, starts the cooldown and says "The reservation is voided." It names the missing package. The way on is a new reserve with the full list.
- **L2 and L4, done.**

### Tests and scripts

- No existing test file is changed since `4cac8e0`. The edits are all in this PR's own new files.
- By hand the new rows match the code.
- **Red:** the `ENOENT` row now fails on an assertion (`existsSync`). Of the new rows two pass on the old code, `--accept-shift` on a `created` chain and the ack with no provenance any more. Both are in `red-pass-ok.txt`. The others fail on an assertion.
- **Mutants:** 43. Every old text occurs exactly once. The 13 from M3 now end in an `AssertionError` (`expect(...).resolves`, `existsSync`, or the action table test), and so do the six new ones (37 to 42), by reading.
- **Order:** `run-all.sh` now checks the sum before anything else, then the targeted files, then `run-386.sh`. `head.sum` matches the tree, and `src.patch` is exactly the diff of `src` from `4cac8e0`.

### Low, none blocks

- **N1:** the L1 refusal doesn't say "reserve again with every package", and "provenance appeared where the reserve rendered none" isn't true when the reserve already showed another package. The wording is older; it is now used in a third place.
- **N2:** `r.packages ?? []` at 5932 has no use: the type and the store's reader both guarantee the list there.
- L3, L5 and L6 stand as before, for later steps or their own issue.

Nothing else is newly broken: no import cycle, no leftover import, both commit subjects conventional, no real names or addresses.

## After the pod run: `0d782ee`, and the six rebased branches

By reading only. Two test commits on `e0ba0bf`; `src` is unchanged.

**I missed both faults.** The missing `expect` import and the wrong `dispatch` row were in the commit I had accepted.

### The `dispatch` row: the code is right, the row was wrong

- `phaseRefusal("dispatch", …)` gives the table's general text, "dispatch runs in the phase its config entry names". The word list in the test helper has no `dispatch`, so the old row expected no refusal at all where the table refuses. The new row expects the general text.
- **The general text can't reach a caller.** `phaseRefusal` is used by `requirePhase`, `repo_delete` and `npm_ack` only, and nothing calls `requirePhase` for `dispatch`. The action uses `dispatchRefusal`, which names the workflow and its phase.
- From #460 on, `spendInAction` checks the phase with `requirePhase` by default. `dispatch` is the one caller that brings its own check, so the text stays out of reach there too. Dropping that check would let it out; a mutant of #460 covers this.
- The other rows are unchanged in meaning. `session_close` and `lock_release` have no words, but they are allowed in every phase, so the row never asks for them.
- The mutant "table: dispatch is not allowed in restored" still dies in this row.

### `red-pass-ok.txt` of #386

The two added lines are right. On `4cac8e0` a recorded ack refused every new one with "already recorded — nothing to ack", in the single and in the batch reserve. Both rows "is refused when the old ack still covers every package" therefore pass there. With "no provenance any more" that makes three, and three are listed.

### Names in the new test files

All 17 new test and helper files of the six branches, checked with a small script of my own that lists names used but neither imported nor declared, and imports the source file doesn't export. **Nothing is missing.** As a control it finds the missing `expect` in the old helper. It doesn't see a name that is declared in the file but used outside its scope.

### The rebase

`range-diff` from `e0ba0bf..44f92a8` to `0d782ee..361fd5a`: all 23 commits are `=`. For all six, `head.sum` matches the tree and every mutant's old text occurs once. `src.patch` is the diff from the base: `4cac8e0` for #386, the branch below for the others. `scrub-crash` is out of all pod lists.

**Accepted, no must-fix:**

| Issue | SHA |
|---|---|
| #386, first part | `0d782eedba3d23e983f0c0275d8e72e9d913352d` |
| #449 | `7d5d63a074b232e9db945853fde325a68cd2d393` |
| #450 | `ce8948e512fe2e7927e9ba5c9a8b9caadd670dfe` |
| #460 | `5d8a4fc56bd6a329c0b251148621b5b0164405d0` |
| #461 | `23a846fa6648aa0b464cefd314d3baa715470020` |
| #462 | `361fd5af1b0057a88b55596bd7c8d8d2fa683965` |
