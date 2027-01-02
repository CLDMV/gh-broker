# Review of #440 and #441: one action at a time per repo

Head `bc86da59c86693e6c3806edb05a14b28e75b356a`, base `6db693b960614835d17b0780ccc630b04069b9f6`. By reading only: no test, script or build was run, so every statement about a test's result comes from reading it. Line numbers are `src/scrub/service.ts` at the head unless a file is named.

## Does something get past the rule? YES

**An action that started on repo X can save into repo Y, without holding Y's entry.** This goes to the owner.

`guarded` (603) finds X by the caller's only live session and holds X. After its wait, the action's own save calls `resolveActionScope` again (3847), which again takes "the caller's only live session". Nothing compares it with the repo the action started on. If X's session was closed or ran out during the wait and the agent now has one on Y, the save goes into Y. `session_close` is free by design, and Y is a different repo, so the register stops neither step.

Two chains of one agent are possible: the refusal for two live sessions says "close or finish all but one" (3865). `docs/scrub.md` 174 advises working one repo after another, but nothing enforces it. A batch `open` for Y needs no code at that moment, so the switch takes seconds.

### Sequence 1: Y's settings are lost

1. X is in `snapshotted`. `settings_snapshot` starts and holds X. `readSnapshot` pages through X's issues.
2. `batch_draw` opens Y (or a `session_open` that was already running for Y ends). Then `session_close` with `repo: X`. Y is now the only live session.
3. The read ends. The section at 4806 resolves to Y. It checks neither repo, token, phase nor `delete.attempted`, and at 4897 it writes X's snapshot into Y's chain.
4. The call answers `retaken: true` for X.

Y's snapshot now has X's labels, milestones, environments and other settings, and X's lock and pin states over its own. Collaborators, teams and webhooks are cut down to what both have. If Y's original is already deleted, or is deleted before anyone retakes the snapshot, Y's settings are gone. Another action may be running on Y at the same time, holding Y's entry: that is exactly the overlap the rule forbids.

### Sequence 2: X's issue ends up in Y's chain

1. `issue_transfer_out` on X waits in `allIssues`, the write slot, `issueNode` or the marker read (5043 to 5072).
2. The session moves to Y as above, with the same scrub and token. Y is in `snapshotted`.
3. The section at 5073 writes `pending:<X's issue>` into **Y** and spends Y's budget. X's issue is then transferred to holding.
4. The save at 5120 now uses `resolveSentScope` and records the issue in **X**. Y keeps its `pending:` record.
5. Y's next `issue_transfer_out` or `abort` finds that issue in holding and adopts it as Y's. Y's `abort` or move back then puts X's issue into Y's repo, and X can never move it back.

### Sequence 3: `abort`, worse with this change

Needs a wait before the section at 5282: a lost transfer being looked up, or an earlier delete attempt being checked. After the switch the section takes **Y's** lowest issue, and the transfer goes to **X's** repo (5355 to 5359). The base then recorded "returned" in Y, the chain that owned the issue. Now `resolveSentScope` records it in X. Y still says "in holding", and Y's `abort` tries that issue every time and fails.

### Other saves with the same hole

All 19 sections that still call `resolveActionScope`: 4781, 4808, 4933, 5048, 5075, 5284, 6009, 6190, 6236, 7520, 7814, 8041, 8162, 8210, 8463, 8614, 8839, 8957, 9060. The worst of the rest:

- **`finish` 8041** sets Y to `finished` from any phase, even with issues in holding. There is no phase check in the section.
- **8463, 8614, 8839** (an issue that already landed) set Y's `nextNumber`, records and claim from X.
- **8162, 8210** take Y's claim or budget for a write on X.

The hole is in the base too. It counts here because #440 promises that nobody else saves into a repo while an action holds it, and because #441 now splits one action's saves over two chains.

### Fix

Give `resolveActionScope` the scope the action started with, in every section after the first read. Refuse unless the scrub id, `oldId` and the chain's `nonce` are the same: "the live session is now on another repo; nothing was saved". `resolveSentScope` already goes by the start chain; add the `nonce` there as well.

**Tests:** one row per action with a hold: two chains of one agent; park the call; close X's session and make Y's live; let the call go; Y's chain in the file is unchanged.

## Must fix (ordinary mistakes)

### M1 (medium). `batch_draw` decides on state from before its wait, and halts a healthy chain

It reads the state at 2361, only *looks* at the register at 2438, then waits for GitHub. It takes the entry at 2705. The two halts (2439, 2509) check the register again, but not whether the item or the chain changed. An action that started **and ended** during the wait isn't noticed.

1. Draw 1 deletes repo A. The client times out and repeats the call: draw 2 reads "ready" before draw 1 has marked the item.
2. Draw 2's `identity` read is slow. Draw 1 finishes: A is deleted and confirmed, its entry given back.
3. Draw 2 gets a 404. `bucket3` finds the register free, **revokes the whole grant**, drops every other ready repo, and halts A's chain as `batch-identity`.

The user needs a new code for the rest, and root has to resume A. The same happens with `bucket4`: a draw that read `snapshotted` halts the chain with "not moved-out" although `issue_transfer_out` has just moved it on. No data is lost, because the step itself checks again before it sends.

**Fix:** in both halts, and before the item is marked, go on only if the item is still `ready` and the chain is unchanged since the first read. Otherwise refuse, save nothing and leave the item as it is. Taking the entry at 2438 would also work, but it changes the text that `scrub-batch` 925 pins.

### M2 (low to medium). `session_open` can lose a code to its own register

`refuseOtherThanOpen` (3624) lets any running `session_open` pass, not just one with the same reservation. The entry is taken at 3831, **after** the code was used and the chain written. If another open holds it, the call fails there with "Nothing was run", which is untrue.

It needs a first open whose snapshot takes longer than the slot is held after a `cancel` (900 s + 120 s by default), then a new reserve and a second `session_open`. Rare, but this is the case the rule names.

**Fix:** keep the reservation id in the entry and let only the same reservation pass, both before the reads and in the section before the code.

### M3 (low). `reserve` for a renamed repo takes the entry too late

The state is read at 1156. A chain found only by its id is held at 1192, after the `identity` read, and the old copy is used on. An action that ran in between isn't seen: `delete.attempted` can be stale, so the crash path and its texts are skipped, and unresolved transfers aren't noticed. The save checks the phase again and `sendDelete` checks the rest, so nothing is lost. A code can be used for a delete that then refuses.

**Fix:** after `hold(chainByName)`, read the state again and take the chain from it.

### M4 (low). Tests: mutants that would survive

- **Session moves to another repo:** no test at all (the YES above).
- **`batch_draw`:** the looks at 2442, 2512 and 2690 can be removed. Without 2690 the entry is refused after the item was marked, so the item is used up. Only the `delete` step is held, not `open` or `npm_ack`.
- **`session_open`:** the look at 3660 can be removed; the code is then lost at 3831. Only the first look is tested.
- **`npm_ack`:** has no `hold`, though it does wait for `destructionSet`. A version that only looks and never takes the entry passes. The table's comment says such rows make no GitHub call, which is wrong here.
- **`reserve`:** holding by id (1192) and holding for `npm_ack` are untested.
- **Free actions:** `cancel`, `batch_cancel` and `batch_approve` are called with ids that don't exist. A version that finds the real one and then looks at the register passes. Use a real reservation and a real grant.

## Low

- **L1.** `docs/scrub.md` says nothing about the new refusal, about closing the session not stopping a running action, or about a result being saved after the session ended.
- **L2.** The comment on `resolveSentScope` says the next write still needs a live session. That holds between calls, not inside one: `settings_restore`, `secret_access`, `holding_labels` and the four quieting writes go on after `session_close`. This was so before.
- **L3.** `reserve` keeps the entry while it waits for the code's time step (1504), up to 30 s after its last save. Harmless, but it can be given back before the wait.
- **L4.** `resolveSentScope`'s refusal for a halted chain doesn't say that GitHub did something. The one for a closed chain does. I found no way to reach it in the daemon, because every halt comes from an action that would need the entry.

## All paths that save a chain

"Late" and "early" mean relative to the state it relies on and its last save.

| Path | Takes the entry | Key | Verdict |
|---|---|---|---|
| `settings_snapshot`, `holding_labels`, `issue_transfer_out`, `abort`, `repo_create`, `settings_restore`, `issue_transfer_back`, `issue_rebuild`, `placeholder_create`, `placeholder_delete`, `holding_delete`, `settings_diff`, `secret_access`, `dispatch`, `restore_waive`, `finish` | `guarded`, same tick as the action's own read | `oldId` | Taken and given back at the right time. **Saves can go to another chain: YES** |
| `comment_rebuild`, `relink`, `issue_edit` | same | `oldId` | They save only the budget (8210). **Same hole** |
| `repo_delete`, `npm_ack` | `byReservation`, before the first read | the reservation's `repoId`, which the reserve checked against `oldId` | Right. They go by the reservation, not the session |
| `session_open` | looks before the reads and in the section, takes it at 3831 | `oldId`, also after a recreate | Right, except M2 |
| `batch_draw`, all steps | looks at 2438, takes it at 2705 | the chain's `oldId`, else the item's id | Late: M1. Given back after the last chain save |
| `reserve` delete, npm_ack | 1178, or 1192 when found by id | `oldId` | By name right, by id late: M3 |
| `reserve` batch (owner type) | looks only | name | Right: fills an empty field on fresh state |
| `reserve` open | no | | Right: saves only the reservation |
| `session_close` | no | | Right: changes only `closedAt`, on fresh state |
| `cancel`, `batch_cancel`, `batch_approve`, closed connection, `revokeScrubGrants` | no | | Right: no chain is changed |
| `refundBudget`, `undoTransferRecord`, `adoptPendingRecords`, `releaseClaim`, `haltChain`, `haltCreate` | no, the caller has it | `oldId` | Right: they go by the start chain |
| `lock_release` | no | | Right: saves the lock, and now checks the chains again |
| Retention sweep | no | | Right: only ended chains |
| Root's commands | can't | | Known, outside this change |

## The questions

**2. Can it stay held, or block the way out?** No.

- Every use has a `finally`. Between taking and the `try` nothing can throw: `store.run` doesn't fail after its section has succeeded.
- Requests have a timeout, so a call ends. A restart clears the register.
- No action refuses itself or a helper.
- `session_close`, `cancel` and `batch_cancel` stay possible. A long restore keeps the repo busy after its session is closed, so a further `session_open` waits for it. That is right.

**3. Anything used or changed before the refusal?** For the calls in the table the first look comes before the code, the budget, GitHub and any save. `repo_delete`, `npm_ack` and `session_open` leave the reservation pending. Exceptions: M2 (the code), and a `reserve` under a new name, which has to read GitHub to find the chain. A draw refused at 2690 has used a write slot, but the item stays ready.

**4. The builder's differences.**

- **"Since" at the end:** right. `scrub-actions` 1484 pins the text before it.
- **`batch_draw` and `reserve` look before GitHub:** right, but for the draw not enough (M1).
- **Saves that come from reading GitHub need a live session:** right. A landed issue, a deleted placeholder and a deleted original are read again by the next session, so nothing is lost for good. Two paths already save without one: `haltChain` after the pre-check, and `repo_create` adopting its own repo. Both record only what is there.

**5. #441.** I found nothing new that can be done without a session: after each such save the next section asks for one, or the call ends. A chain that was reset or retired is refused, and a replacement can't be opened while the entry is held. An imported older state of the same chain is accepted; the `nonce` would separate a different one. With the YES above it can record an issue in the wrong chain.

**6. Tests.** The table goes over `SCRUB_ACTIONS` through `service.handle`, and an action without a row fails. A new action marked `free` passes unseen, so a reviewer has to look at that word. The #441 rows cover the writes that are recorded. Existing lines: of the files on `origin/next`, only `scrub-walk` 1642 changes. `scrub-delete-send` 466 also changes, but that file isn't on `origin/next`.

**7. Texts.** Apart from M2 and L1, true and plain. No private repo names or real hosts. Both commit subjects are conventional.

## Against the page and the proposal

- The page says one action per repo closes A. It doesn't while a save can land in another repo's chain. The proposal didn't name this either; it assumed an action stays on its chain.
- The proposal's place for `batch_draw` (taken in the save that marks the item, with a look before the two halts) leaves M1 open. The look catches an action that is running, not one that has finished.
- The rest is built as proposed. F1, F2 and F8 are closed for two calls on the same repo. Of the findings the next PRs own, only `abort`'s record gets worse, and only through the YES (sequence 3).

## Verdict

**Not accepted.** Before the next review: the YES with its tests, M1 and M2. M3, M4 and L1 belong in the same round.
