# Final review: #386 steps 1 to 3

`fix/scrub-phases` at af3b5eecafb5644f416cb11d9c443285970ad1c5 on dad22681d9829e9af6007792218ecf84e50bd19f. Everything here is from reading; nothing was run. Lines without a file are `src/scrub/service.ts`.

## Another case of "a save after a wait overwrites or loses newer data": YES

Three, F1 to F3. F1 and F2 were in the base already and pass the new function as named exceptions. F3 is new in this PR.

**Verdict: not accepted.** F1, F2 and F3 need a decision or a fix first. The known case (`settings_snapshot` after a delete) is fixed and tested.

## Findings

### F1 (high): adopting an issue that already landed turns the walk back, after the delete

`issue_transfer_back` 8622-8648, `issue_rebuild` 8788-8825, `placeholder_create` 9027-9047, and the halt in `haltChain` 8445-8463.

When the pre-check finds its issue already in the new repo, the call saves `nextNumber: landed + 1`, `claim: null` and the issue's record from the state it read **before** the wait. The section doesn't compare `nextNumber`, the claim or the record. The guard in `preCheckNumber` (8504-8510) looks only at the claim in that old state.

1. The chain is in `created`, `nextNumber` 5. Call A, `issue_transfer_back` 5, reads the state. There is no claim yet. Its read of the repo is slow.
2. Call B, the same action (a repeat after a client timeout), moves #5. The next call moves #6. `nextNumber` is 7.
3. A's read returns #5, which is the expected issue. A saves `nextNumber` 6 and clears whatever claim is held.
4. The walk is stuck. #6 isn't in holding any more, `placeholder_create` refuses 6 because it has a record, and #7 is "not next in the walk". There is no halt, so `resume` refuses. Only `retire` is left, with the other issues in holding and the original deleted.

If only the claim for #6 was held at step 3, it is cleared and a second call for #6 can start beside the first. For a rebuild, a record that is `rebuilt` goes back to `rebuilt-pending`.

`haltChain` has the same hole. If A finds an issue it doesn't recognise (B rebuilt #5 while A wanted to transfer it), it halts a healthy chain with `expected: 5`. Root's `--accept-shift` then sets `nextNumber` to 6 and adds one to the offset (`src/cli/scrub.ts`, the `resume` branch), which is wrong for everything after it.

The function lets all of this through: `nextNumber`, `claim`, `movedOut` and `halt` are in `WALK_KEYS`. #383 doesn't cover it; its one-at-a-time rule names `repo_delete`, `abort`, `issue_transfer_out` and `repo_create`.

**Fix:** in those sections, go on only if `nextNumber` is still the number that was checked, the record is still `in-holding` and no fresh claim is held. If the record already shows the landing, answer with it and save nothing. Also enforce it in `afterWait`, see F4. **Tests:** the sequence above for all three actions, and for the halt.

### F2 (high): settling a lost transfer puts an issue back to "in holding" that was returned

`adoptPendingRecords` 4207-4222, and the transfer's own record in `issue_transfer_out` 5141-5164.

The section writes `movedOut[a.to] = a.record` with `in-holding`, even when the `pending:` record is gone and the issue already has a newer record.

1. A transfer of #3 out timed out, so `pending:` is recorded. Other issues are in holding too.
2. Call A, `issue_transfer_out`, looks #3 up. This can page through many issues.
3. Call B, `abort`, settles #3 itself and transfers it back. Its record is `returned`.
4. A saves `in-holding` over `returned`.

`abort` always takes the lowest number, so it now tries #3 every time and fails. The others can't return either (D8 in the design). The record at 5141 does the same when the transfer's answer arrives after `abort` returned the issue.

The other half, `drop`, deletes the `pending:` record of a transfer that is still running. If that transfer lands without an answer, the issue is in holding with no record. #383 has the 10-minute rule for this, and its one-at-a-time rule would also stop the sequence above. This PR is not safe alone until #383 is in.

**Fix:** settle a record only if its `pending:` key is still there, and never replace an existing record of the same node. **Test:** the sequence above.

### F3 (high): `save()` defeats the store's check, so a root command is silently undone

`save()` 3999-4015, `src/scrub/store.ts` `read` and `writeState`.

`writeState` refuses when the file changed since the store last **read** it. `save()` now calls `mustRead()` first, which reads root's new file and makes it the baseline. The write that follows then passes. In the base, `store.write` refused here. `save()` compares only chains, and only those in the new file.

1. The user sends a code. `useApproval` reads the state (4595) and calls `authorizeOnce`, which can wait for the lock on the OTP state.
2. During that wait root runs `scrub reset`, `import`, `lock-clear` or `batch-revoke`.
3. The OTP state is busy (4606), or the code is refused (`voidHere`, 4747). The call saves the state from step 1.

After a `reset` the new file has no chains, so nothing is compared and the whole old state comes back. After `lock-clear` the lock is held again. After `batch-revoke` the grant is live again, and its deletes can be drawn without a new code. A changed chain, for example after `retire`, is refused.

The window also exists, much shorter, between the read and the save of every section. `saves.md` says of grants, reservation and lock that "`save()` enforces it". It checks none of them.

**Fix:** compare with the state the store already holds, without reading the file again, so `writeState` still sees the old signature. **Test:** a reset, a `lock-clear` and a `batch-revoke` during `authorizeOnce`; the file stays as root left it.

### F4 (medium): an exception may replace, not only add (condition 2)

`afterWait` 373-381 checks field **names**. Any value passes: `{ ...chain, movedOut: {} }` is accepted for every walk action, and so are a lower `nextNumber` and a cleared claim. The table test proves exactly that, because it replaces each field with `{ changed: key }` and expects no refusal.

The exceptions can also set a stage: `open` and `batch_draw` (`snapshotted`), `repo_delete` (`deleted`), `abort` (`aborted`). Each only from a stage the action runs in.

Several permissions are used by no save: `moves` for `issue_transfer_out`, `repo_create` and `finish`; the whole exceptions of `npm_ack`, `finish` and `lock_release`; `offset` and `foreign` in the walk; `waivedItems`, `claim`, `halt` and `haltMore` in `settings_restore`; and `destructionSet`, `npmAck`, `delete` and others in `batch_draw`.

**Fix:** for exceptions, check the values: no `movedOut` record disappears except a `pending:` one, none goes from a settled state back to `in-holding`, `nextNumber` never falls, and `secretAccess.done`, `dispatches` and the restore lists only grow. Remove the unused permissions. This would have caught F1 and F2.

### F5 (medium): the table test doesn't meet condition 3

`tests/scrub-after-wait.test.vitest.mts` calls `afterWait` directly with a synthetic chain. It shows what the function does for each name, not that an action uses it correctly. Only `settings_snapshot`, the batch open and the single open have a test through the service. The source check at the end proves only that there is one `store.write` in `service.ts` and one `unchecked`.

By reading, these faults would turn no new test red:

| Fault | Why it survives |
|---|---|
| `{ record: true }` added to `finish`, the `holding_labels` spend, or the spend and stage move of `issue_transfer_out` | No test runs them across a wait |
| The wrong name passed, for example `issue_edit` for `relink` | Same entry; nothing checks the name at the call |
| A result built from the chain read before the wait (F1, F2) | The field names are allowed |
| A spend whose stage moved on (F6) | It is an exception already |
| `save()` reading the file again (F3) | No test has root write in between |

**Fix:** one table over the actions through the service: hold the GitHub call open, move the chain on or record a delete, let it go, compare the file.

### F6 (medium): spends are named as exceptions, although nothing has happened on GitHub yet

`spendInAction` 8368-8378, the second spend of `repo_create` 6338-6346, `claimInAction` 8332 (this one checks the stage itself). The exception is for a save that "records what really happened". A spend comes **before** the write, so it can refuse without losing anything, and it is the last point that can stop the call.

`settings_restore`, `secret_access`, `dispatch`, `comment_rebuild`, `relink`, `issue_edit`, `placeholder_delete` and `holding_delete` therefore write to GitHub although the stage moved on during their reads. Example: `issue_edit` runs only in `walked`; if a restore finishes meanwhile, the edit still goes out in `restored`. I found no loss from it, but it is the rule this round had to build.

**Fix:** use the checked form for spends. `dispatch` needs `dispatchRefusal`, because its stage depends on the config entry.

### F7 (medium, for the `abort` PR): `abort` has a second save with the same problem

5316-5391. `clearAttempted` is worked out before several reads. The section then sets `delete.attempted` to null without comparing it. If a new delete was reserved and sent meanwhile and got no answer, its reservation is gone, `refuseDeleteInFlight` sees nothing, and the newer `attempted` is wiped. `abort` then moves issues into a repo that may still be deleted.

`AFTER_WAIT.abort.delete` is `true`, but every save of `abort` is an exception, so that check never runs. HANDOVER.md names only the save after the transfer. **Fix:** compare `attempted` with the value that was read; add it to HANDOVER.md.

### F8 (low): two overlapping retakes

4815-4907. Two `settings_snapshot` calls in `snapshotted` or `moved-out`: the one that started first can finish last and replace the newer snapshot with older labels, lock and pin states. Access lists only shrink, and before the delete another retake repairs it. Refuse when `takenAt` changed during the read.

### F9 (low): smaller points

- `settings_snapshot` that is refused after its read keeps the spent budget, although nothing was replaced (4902). A failed read is refunded.
- 4902, 5174 and 8200 pass no `context`, so the audit row of a refusal there has no chain. The refusal in `save()` has none either.
- `ACTIONS.repo_create.leadsTo` lacks `walked`. The design's table 1 has it, and the approval text will read it.
- "The one write of the state" (3998) isn't true: the store's `prune` and manual queue and the start in `setup.ts` 189 write too. All are safe, see the table.
- "a lock that was released is recorded" in `phases.ts` describes a save that doesn't exist; `lock_release` changes no chain.
- 4468: "The snapshot names its custom roles in manual.md" now stands above code that doesn't do it.

## Can a refusal lose something?

| Refused save | What GitHub did | What the operator sees, and the next call |
|---|---|---|
| `repo_delete`, `confirmed` | Repo deleted | The record stays `attempted`. Reserving the delete again confirms it. If `abort` ended the chain meanwhile, nothing confirms it (#383) |
| `repo_create`, final `created` | Repo created and proven | "retry repo_create", which adopts it |
| `issue_transfer_out`, stage to `moved-out` | Nothing new | The next call moves the stage |
| `settings_snapshot`, `holding_labels`, `finish`, `npm_ack` | Nothing | For `npm_ack` the code is used; the text says so |

The function itself loses nothing GitHub did. The older risk stays: a result save first looks for a live session (`resolveActionScope`), so an expired session or a halt refuses it. Transfers out, the walk, creates and `holding_delete` are found again by the next call. `abort`'s returned issue is not, until step 7 of the design. A started workflow run is lost and has to be dispatched again.

## Steps 1 to 3 against the design

- **Right:** the action table and the refusal words; `advance` at all its places; the phase in the answer is the one written; `holding_delete` and onboarding in later phases; the snapshot in `open`; the renewed npm ack at every check; the waived `actions` with `actions:off`; root's `waive`.
- **Behaviour elsewhere:** F3 is the only unwanted change I found.
- **Earlier findings:** H1, M1 and M2 are fixed in the code. M2's test would fail without the fix, for the single delete and the draw: the old code answered `retaken: true` and replaced the snapshot.
- **Existing tests:** this PR changes no existing test line; under `tests/` it only adds 14 files. The changed lines against `origin/next` come from the base.
- **Style:** commit subjects are conventional. No real names, hosts or addresses in the diff. No camelCase in a name a caller types.

## All saves

"Wait" means GitHub, npm or another process between the read the decision rests on and the write. Every section reads the state again; the question is what it does with older values.

| Save | Lines | Wait | Through `afterWait` | In `saves.md` | Result |
|---|---|---|---|---|---|
| Reserve: owner type (single, batch) | 1239, 1901 | yes | record | yes | fine |
| Reserve: delete found confirmed | 1282 | yes | record | yes | fine |
| Reserve: provenance, reservation | 1503 | yes | record | yes | fine |
| Reservation, lapse, cancel, void | 735, 1079, 1976, 3253, 4721, 4747 | OTP lock | no chain change | yes | **F3** |
| Approval used, taken back | 4590, 4606 | OTP lock | no chain change | yes | **F3** |
| Grants: approve, revoke, cancel, expire, drawn, failed | 2202, 2254, 2281, 2347, 2405, 2417, 2708, 2739 | some | no chain change | yes | **F3** |
| Batch halts | 2458, 2529 | yes | record | yes | fine |
| Batch open: new chain, snapshot | 2863, 2892 | yes | new; record | yes | fine |
| Single open: chain and lock, session and snapshot | 3804, 4478 | yes | record | yes | fine |
| Delete: `attempted`, `confirmed` | 3029, 3111 | yes | checked | yes | fine |
| Delete found confirmed (`repo_delete`, `abort`) | 5697, 5274 | yes | record | yes | fine |
| npm ack (single, draw) | 5897, 3207 | yes | checked | yes | fine |
| Refund | 4116 | yes | record | yes | fine |
| Transfer out: settle old records | 4207 | yes | record | yes | **F2** |
| Transfer out: undo | 4236 | yes | record | yes | fine |
| Transfer out: spend, stage (twice) | 5055, 5090, 5169 | yes | checked | yes | fine |
| Transfer out: record | 5141 | yes | record | yes | **F2** |
| `settings_snapshot`: spend | 4784 | no | checked | yes | fine |
| `settings_snapshot`: retake | 4815 | yes | checked | yes | delete fixed; F8 |
| `holding_labels`: spend | 4939 | no | checked | yes | fine |
| `abort`: before the transfer | 5316, 5367 | yes | record | yes | **F7** |
| `abort`: after the transfer | 5419 | yes | none | yes | known, #383 |
| `session_close` | 5988 | no | record | yes | fine |
| `repo_create`: attempt, final | 6098, 6360 | yes | checked | yes | fine |
| `repo_create`: proven, halt | 6249, 6500 | yes | record | yes | fine, compared with the attempt or the proof |
| `repo_create`: second spend | 6338 | yes | record | yes | F6 |
| `settings_restore`: result | 6779, 6796 | yes | record | yes | fine, merged |
| `restore_waive` | 7630 | no | record | yes | fine |
| `secret_access`: result | 7717, 7744 | yes | record | yes | fine, added |
| `dispatch`: result | 7885 | yes | record | yes | fine; of two runs the last answer counts as the onboarding run |
| `settings_diff` | 7956 | yes | record | yes | fine |
| `finish` | 8189 | yes | checked | yes | fine |
| Walk: claim | 8310 | yes | record | yes | fine, compares the number |
| Walk: release of a claim | 8350 | yes | record | yes | clears any claim; only a problem after 10 minutes |
| Spends of eight actions | 8368 | yes | record | yes | F6 |
| Walk: halt | 8445 | yes | record | yes | **F1** |
| Walk: adoption (three actions) | 8627, 8793, 9032 | yes | record | yes | **F1** |
| Walk: result (three actions) | 8723, 8868, 9103 | yes | record | yes | fine, the claim protects it |
| `placeholder_delete` (twice) | 9163, 9212 | yes | record | yes | fine |
| `holding_delete` (twice) | 9281, 9379 | yes | record | yes | fine |
| `lock_release` | 9789 | yes | no chain change | yes | F3 |
| Store: clean-up after 30 days | `store.ts` 513 | no | no | **missing** | safe, reads and writes at once |
| Store: manual.md queue | `store.ts` 345 and `flush` | append to the file | no | **missing** | safe, own field only |
| Start: grants revoked | `setup.ts` 189 | no | no | **missing** | safe |
| Root's commands, eight places | `src/cli/scrub.ts` | some | no | yes | safe on their side: refused when the file changed. F3 is the other direction |

The three missing places are harmless. `saves.md` is wrong about F1, F2 and F7 ("record", with no word that they replace older values) and about F3.
