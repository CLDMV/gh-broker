# Build review: #386 steps 1 to 3

`fix/scrub-phases` at d08671c5e6e7fc0e11db743671b1a720c6bc3016 on 295af6dd12b87d704770e081b6368854e299e9d0. The source diff and the new tests were read; `tsc --noEmit` passes. No test suite was run. H1 and M1 were reproduced with small scripts against the real service and store, with GitHub mocked: `tmp/agents/review-386/race.mts` and `off.mts`, run in that folder with `node --import ./hook.mjs race.mts [delete]`.

**Verdict: findings. H1 and M1 have to be fixed before the merge.**

## H1 (high): an open still reading its snapshot overwrites everything that happened meanwhile

Before this PR nothing could run on a chain in `open`, so the last save of an open could safely set `snapshotted`. Now `settings_snapshot` runs there. A batch draw saves the session **before** it reads the snapshot (service.ts, `return { record, chain, acquired, firstOpen: true }`), so the agent can use that session during the read. On a big repo the read can take long, and an agent whose call timed out may try `settings_snapshot` next.

Reproduced:

1. `batch_draw` for the open, its snapshot read still running. The chain is `open`.
2. `settings_snapshot`: `snapshotted`. `issue_transfer_out` until none is left: `moved-out`.
3. `reserve` and `repo_delete` with its code: `deleted`, confirmed.
4. The draw's read ends. Its save sets the phase to `snapshotted` and replaces the snapshot; the lock and pin state of the moved issue is gone.
5. `repo_create`: "runs in the deleted phase (the chain is snapshotted)". `abort`: "the delete is confirmed". Only root's `retire` is left, with the issues in holding and the repo deleted.

Without step 3 the snapshot is replaced the same way and the phase falls back to `snapshotted`. That needs no further code.

By reading, the same hole is in `openConsume`: `firstOpen` is now also true for a further session of a chain without a snapshot, and such a chain can have a live session.

**Fix:** both last saves (batch draw and `openConsume`) take the snapshot and the phase only if the chain they read inside that section is still `open` with no snapshot. Otherwise they keep what is there. `openConsume` still opens its session. Tests: the sequence above for the draw, and `settings_snapshot` during a further session's read.

## M1 (medium): a waived `actions` leads to `actions-on` while Actions is on

`advance` takes `restored` to `actions-on` once `actions` is waived. If the selected-actions list fails with a 422 and switching Actions back off fails too, `restoreFailures` holds `actions` 422 **and** `actions:off`. The agent may waive the 422. Reproduced: phase `actions-on`, Actions on at GitHub without its restriction, and `finish` gets past its phase check. Before this PR the chain stayed `restored`, so `finish` refused.

The design puts the refusal into step 4 ("the agent also can't waive `actions` while `actions:off` is recorded"), but also says each step is safe to merge alone. It isn't without this.

**Fix:** a waived `actions` doesn't count in `actionsSettled` while `actions:off` is recorded. Step 4 then adds the read of GitHub's setting. Or merge step 4 together with this PR.

## Low

- **L1.** The tool's description of `settings_snapshot` (core/verbs/scrub/actions.ts) still says only "Retake the snapshot", and the draw's "the snapshot read failed … the item stays drawn" names no way on. The new way out can't be found from the texts.
- **L2.** Test 1 of the design wants every action in every phase. `scrub-phases` leaves out `npm_ack`, `repo_delete`, `session_close` and `lock_release`. For the first two its matrix checks only the table, not the service.
- **L3.** The comments in `scrub-phase-matrix.mts` ("as the service enforced them before the table") and the test title "had before the table" are no longer true after step 2.
- **L4.** The doc comment of `customRolesLine` ("The custom roles in a snapshot …") now sits above `recordSnapshot`.
- **L5.** `remainingReservations` counts an ack that no longer covers everything as done, so a further session is sized one approval too short.

## Phases before and after

"Step 1" is 02d3957. Every refusal text was compared; "same" means word for word, both before the reads and inside the locked section where there are two checks.

| Action | Before (295af6d) | Step 1 | Head | Text at step 1 | Text at head |
|---|---|---|---|---|---|
| `settings_snapshot` | snapshotted, moved-out | same | + open, only without a snapshot | same | new |
| `holding_labels` | snapshotted | same | same | same | same |
| `issue_transfer_out` | snapshotted, moved-out | same | same | same | same |
| `abort` | snapshotted, moved-out | same | same | same | same |
| `npm_ack` | moved-out | same | same | same | same |
| `repo_delete` | moved-out | same | same | same | same |
| `repo_create` | deleted | same | same | same, with "nothing was run" only on the first check | same |
| `issue_transfer_back` | created | same | same | same | same |
| `issue_rebuild` | created | same | same | same | same |
| `placeholder_create` | created | same | same | same | same |
| `placeholder_delete` | created | same | same | same | same |
| `comment_rebuild` | created, walked | same | same | same | same |
| `relink` | created, walked | same | same | same | same |
| `holding_delete` | created, walked | same | + restored, actions-on | same | names the new phases |
| `issue_edit` | walked | same | same | same | same |
| `settings_restore` | created (labels, milestones), walked, restored, actions-on | same | same | same | same |
| `secret_access` | walked, restored, actions-on | same | same | same | same |
| `dispatch`, onboarding | its config phase | same | + later ones up to actions-on, until a run succeeded | same | same, plus one for "already succeeded" |
| `dispatch`, others | its config phase | same | same | same | same |
| `restore_waive` | walked, restored, actions-on | same | same | same | same |
| `settings_diff` | restored, actions-on, finished | same | same | same | same |
| `finish` | actions-on | same | same | same | same |
| `session_close`, `lock_release` | not touched | same | same | – | – |

The reserve's own phase check and the batch draws' are unchanged, as the design wants. **Step 1 changes no behaviour.**

## The other questions

- **Older approvals.** I found no new way to use one. Deletes and creates keep their own checks on phase, snapshot and transfers.
- **Two calls, crashes, older state.** `advance` always runs on the chain read inside the section and is saved in the same write, so there is no half step. A chain stuck by an older version moves on at its next open. H1 is the exception.
- **`repo_create` answering `walked`.** Only when the highest number is 0 and nothing was moved out. The delete's last read refuses if the number has grown.
- **The try/catch in `advance`.** It swallows every error of `restoreCompleteOf`, in practice an unreadable snapshot kind. The phase stays, which is the safe side. The call itself says nothing, but `session_status` shows `unreadable`, and `settings_restore`, `restore_waive`, `finish` and root's `waive` refuse with the reason. Fine.
- **`settings_snapshot` in `open` with a snapshot: refused.** Right by table 1. No code writes that state: snapshot and phase are saved together. Somebody who has it through an edited file has only root's `retire`.
- **npm ack.** All seven checks use `ackCovers` (two at the single reserve, one at the batch reserve, two at the draw, two at the consume). An ack belongs to the chain and holds the names given at the reserve. The delete compares them with the registry itself, so an old ack stops counting as soon as a new package is attested. It stays recorded until the new code is accepted, then is replaced as a whole.
- **Root's `waive`.** Two things more than before: `restored` to `actions-on` (wanted, C14; root needs a recorded 403 or mapping failure) and `created` to `walked` when the walk is already complete (harmless, the next open does the same). A waive with an unreadable snapshot is still refused first.
- **Tests.** Red for the right reason, by reading: the renewal tests fail on "already recorded", the open and walk tests on the phase. I found no list of mutants, so I can't judge the author's. By reading, these faults would each turn a test red: an ack check back to `!== null`, `firstOpen` back to the session count, `advance` without the catch, a phase going back in `holding_delete`. H1 and M1 turn none red.
- **Existing test lines.** None changed: under `tests/` the PR only adds ten files.

# Second round: c2362c69005336bec3399f45fe4a62bd55e1e2e4

**One finding to fix (M2), in the same mechanism as H1. H1, M1 and L1 to L5 are fixed.** Two other rows of `saves.md` are wrong; they need no change in this PR.

## M2 (medium): `settings_snapshot` replaces the snapshot after the delete

The first section checks `delete.attempted` and the phase. The last section (service.ts, `settingsSnapshot`, after `readSnapshot`) checks neither. A delete that lands during the read doesn't stop the save, and by then the snapshot is the only copy of the settings.

What gets lost, by reading `src/core/verbs/scrub/snapshot.ts`:

1. The agent runs `settings_snapshot` in `moved-out`. The repo's own lists are read first, the org secrets and variables last, with one or more calls per secret.
2. During that last part the delete goes out and is confirmed (a batch draw, or `repo_delete` with its code).
3. The org reads still succeed, but the deleted repo's id should no longer be in any list. No call fails, so the read ends with empty or shorter `orgSecretAccess` lists.
4. The save keeps the intersection of old and new, so the names are gone from the snapshot. `secret_access` then has nothing to re-grant for them, and `finish` doesn't miss them, because it compares with the same snapshot.

If the repo is also recreated before the read ends, lists from the new repo can be saved as well; `readSnapshot` doesn't compare the repo's id.

Run at this SHA with `tmp/agents/review-386/retake2.mts none` (the read is a stub that waits): the delete is confirmed, then `settings_snapshot` answers `retaken: true`, the phase is `deleted`, and the labels from before the delete are replaced. The org secret case above is from reading, not run.

The missing check is older than this PR (the base has the same section). It belongs here because it is the save this round was about, and `saves.md` calls it fine: "refused once a delete is recorded" holds only before the read.

**Fix:** in the last section, before anything is built, the same two checks as in the first: `delete.attempted !== null` refuses, then `requirePhase("settings_snapshot", …)`. The second also refuses a retake in `open` when another call has saved a snapshot meanwhile. The text should say that the old snapshot stays. **Test:** a delete during the read, single and draw; the snapshot is unchanged. **Mutant:** the check removed from the last section.

## `saves.md`, other rows

- **`abort`: wrong, but #383's work.** "Phase checked again in the section" is true for the first section, not for the save after the transfer. Run with `abort.mts`: `abort` waits on its transfer, `repo_delete` goes through and is confirmed, then `abort` saves `aborted` over `deleted`. The base has the same save. 383.md closes it: `abort` and the delete exclude each other, and the transfer is recorded before it is sent. Until #383 is in, it stays open.
- **`finish`: wrong, but harmless.** Its section has no phase check. A second `finish` finds no live session, a halt is caught by `resolveActionScope`, no action moves the chain back from `actions-on`, and `dispatch` refuses another onboarding run once one succeeded.
- **Not listed:** `secret_access` (two saves), `settings_diff`, the owner type at the reserve. All only add their own field to the chain read in the section. Fine.
- **The rest is right:** walk actions, `repo_create`, `settings_restore`, `restore_waive`, `recordRestoreResult`, `dispatch`, both ack saves, `issue_transfer_out`, the confirmed delete, the batch draw and `openConsume`.

## Fixes and mutants

- `race.mts` and `race.mts delete`: the first snapshot and the phase stay. `off.mts`: a waive with `actions:off` leaves the phase `restored`, and `finish` refuses. `openConsume` has the same condition, by reading.
- Mutants 33 to 38 are real faults, each with a test that should catch it. I haven't seen a run.
- `tsc` is clean at this SHA. I ran no test suite.
