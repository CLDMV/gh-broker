# Review of #405, the approval text for a further session

Commit 19d32093c68fbf600f98afe023393cb9e547ac59 (rows 45b274d7f3468be341be5ffbfc9ae0f067a01180), worktree 405, on a0a2119. Against the issue and `386.md` step 10. By reading only.

**Not accepted: four must-fixes.** All four block the merge, because this is the text the owner decides by. Nothing gets past rules A or B: NO. No action does more than it could before; only the text about it is wrong.

Line numbers are of this worktree. "ST" is `src/scrub/session-text.ts`, "SV" is `src/scrub/service.ts`.

## Must fix

### M1. After a delete that got no answer, "nothing without a separate code" is false

`has()` in ST drops `abort` and `issue_transfer_out` once `delete.attempted` is set. The calls don't:

- `abort` runs then (SV 5817 to 5890). If the repo is still there with no issues, it returns issues. If the repo is gone, **it confirms the delete itself, without a code and before any budget is asked for**, and the chain is `deleted`.
- `issue_transfer_out` doesn't look at `delete.attempted` at all.
- Reserving a `delete` confirms a landed one too, also without a code (SV 1544).

Sequence: chain at `moved-out`, the DELETE was sent, no answer, the repo is gone. A further session with `create: 2, rebuilds: 10, holdingDeletes: 10`. The text says `Deletes: nothing without a separate code. After it: up to 10 rebuilt originals…`. The owner gives one code. The agent calls `abort` (delete confirmed), `repo_create`, `issue_rebuild`, `holding_delete`. Ten originals are deleted, and no second code was asked for.

The text has to say: the delete may already have gone through; this session can find that out without a code and then go on to everything after it, those deletes included. `abort` and the move belong in `Now`. The row "says a delete that was sent is not confirmed, and offers no abort" pins the wrong thing and has to change (it is new, so no sign-off is needed).

The other direction: a batch approval still `ready` is shown as `This session can … Now: delete the repo … with no further code`, although a draw refuses once the delete was attempted (SV 2947). `386.md` says "and the delete hasn't been attempted". The condition is missing where `covered` is built or used.

### M2. Three ways on that need less budget than the text assumes

The text takes "budget below its least" as "can't run", and everything behind it disappears, deletes included.

1. **`open`.** The open itself takes the missing snapshot (`firstOpen`, SV 4234 and 3998; `openConsume`) and leaves the chain at `snapshotted`, or it fails. No `snapshot` budget is needed. The comment "As the open leaves it" isn't true here: `advance` doesn't know this step. With `transfersOut: 40, abortTransfers: 40` and no `snapshot`, the text names no move, no abort and nothing after the delete. The example in `386.md` has the same mistake (`now at "open"`, `Now: read the repo's settings again`), so the design needs correcting as well.
2. **`snapshotted` with no issues left.** `issue_transfer_out` then moves the chain to `moved-out` without budget (SV 5675 to 5686, and table 1 says so). With `transfersOut: 0` and a live batch approval for the delete, the text says `Deleting the repo needs its own [code]`, but the session can delete it without one. This hits every repo that never had issues.
3. **`deleted`, with the new repo there already** (create unproven, or proven and only the quieting or description missing, as after `resume --after-squat`). Finishing costs one `create`, not two (SV 6863, 6915). With `create: 1, holdingDeletes: 10` the text says `Deletes: nothing`, and for a proven one also `This session can't recreate it`. Both are false.

Smaller, same cause: `abort` with nothing left to return ends the scrub without budget; `holding_delete` and `placeholder_delete` record an issue that is already gone without budget, and the second can finish the walk that way; an issue that already landed is adopted without budget.

Fix: in the reach, a step counts when some path of its call allows it. Only the words with a number depend on the budget. Where the text can't know (are there issues left?), it includes the step.

### M3. A workflow that can run at once is said to be blocked

`once Actions is on` and `It needs Actions on, and the broker doesn't switch it on` are added whatever repo the workflow runs in. They are true for `<session>` entries only. The onboarding workflow runs in another repo and doesn't need Actions in this one.

- `restored`, only `org-onboarding.yml` configured, `settings: 1, dispatches: 2`: the text says `org-onboarding.yml in example-org/tools, up to 2 runs, once Actions is on`. It can run at once.
- Actions waived, at `walked`, `restored` or `actions-on`: the text says it can't run, but it can.

Fix: put the condition on the `<session>` entries, one by one. All rows for this use the notes workflow alone, so none sees it.

### M4. The text claims things that weren't read or aren't recorded that way

1. **"the original (id 99) was found."** Before the delete, any repo at the name is called the original (`!gone` prints `liveId` without comparing). The chain is also found by name (SV 1034), so another repo there gets this far. It has to be compared with `oldId`, and then read "a different repo … The code would be refused", which is true (SV 4132).
2. **"not the recreated one (id null)"** at `deleted`, when a repo is at the name and no create was sent. Say that no recreated repo is recorded.
3. **"The original's issues are in the holding repo"** after an abort that has returned some of them. The phase stays `moved-out` (`writeReturned`), and those issues are in the original again. Say how many are in holding and how many went back.
4. **Issues on `chain.retry`** (abort sent them back and got no answer) count as in holding without a word. Where they are is unknown. Count them under "not confirmed", like the `pending:` ones.

## Should fix, in this round

- **S1. `failed` is a second place that decides what may be skipped.** `waiveRefusal(chain, kind, item, "agent")` decides it for the call. The copy in ST offers a skip that the call refuses: a protected environment, a list that couldn't be read, an org secret. Ask `waiveRefusal`. Likewise `waived` (`actionsWaived` in the service). Move them to a file both can import.
- **S2. A setting that fails during this session can be skipped in it.** The text names skipping only for failures already recorded. With a `settings` budget: `skip a setting that fails with 404 or 422`. The all-phases row hides this, because it puts a failure into every chain.
- **S3. A new snapshot can change whether Actions was on.** With a `snapshot` budget before the delete, "Actions was off" from the old snapshot isn't certain. Treat it as unknown then.
- **S4. `Actions included`** at `restored` and `actions-on` also appears when Actions was off at the snapshot. The first lines then say nothing gets switched on. Leave it out there.
- **S5. "numbers shifted by 1" is missing at `created`,** the phase a `resume --accept-shift` leads back to.
- **S6. More than three workflows:** the owner can't see the others anywhere in the result. Put the full list into `detail`.

## The questions

1. **Phases and calls.** M1 to M3. The all-phases row does leave a gap. It gives every budget 9 and compares the text with the table the text is built from, so conditions inside the calls never show. The gaps are in `abort`, `issue_transfer_out`, `repo_create`, the open, `dispatch` and `restore_waive`. Rows with the smallest budgets that call the action itself would close it: one per way in M1 and M2, asserting both that the call goes through and that the text names it. `tests/helpers/scrub-phase-matrix.mts` already calls each action per phase.
2. **Claims.** M4. Nothing is recorded as "lost" yet (step 9), so leaving that out is right.
3. **A second place that decides.** Halts: none, a halted chain is refused before this. Holding: `issuesInHolding` is used. Phases: from the table. The conditions in `has()` and in the reach loop are new decisions beside the calls, and M1 and M2 are where they already differ. S1 is a real copy.
4. **Onboarding after it succeeded.** Harmless. In its own phase it can be run again anyway. Later, whether it succeeded isn't recorded, only its run id. Naming it errs on the safe side. When a run is recorded, `unless it already succeeded` would be exact.
5. **Length and order.** The order is right: where the scrub stands, the code, then the rest. The names are safe: the repo name comes from GitHub, the workflows from root's config. What could go, about 30 to 40 lines: the `finished` and `aborted` texts (no further session opens there; one shared line does), the special case for `comment_rebuild`, the three lists `now`, `later` and `afterDelete` with their two ways of joining them, and `advance(chain)` computed twice in the service. I wouldn't cut further before M1 and M2 are in.
6. **Rows and files.** The twelve examples match `386.md`, apart from the parts that need step 9. The 9 mutants' old texts each occur once and their titles exist. `src.patch` equals the diff, `head.sum` matches the tree. The three `red-*.txt` are empty, and as far as I can read every row fails on the old code. No mutant covers the workflow conditions, the unproven create or an expired or revoked approval. `casts.mjs` isn't in the pod folder (it is in `tmp/agents/fix-0212`) and I didn't run it; by grep there is no cast or non-null assertion in the new file. No existing test line changed. Both commits are signed, with proper subjects and no attribution. `docs/scrub.md` says "never leave out one that can", which is only true after M1 and M2.

The public repo line (#424, step 12) and the way out of a failure (step 11) are rightly not here yet.

---

# Second round: 0043fecf85f627cc9f9714487d8d51bae442ec5c (on d99bb05b9118e16d56eecdee241f60e26f98dc36)

By reading only. **Not accepted yet: M1 and M2, both small.** No way past rule A or B.

## The builder's correction to my M1: not right as written, and nothing follows from it

- The reserve of a further session (`kind: "open"`) confirms nothing. It reads the repo, finds the chain by name when the repo is gone, and saves only the reservation. `session_open` confirms nothing either.
- The reserve that does confirm is `kind: "delete"` or `"npm_ack"` (`reserveConsuming`). `abort` and `repo_delete` do too.
- So "sent and is not confirmed" also appears when the repo is gone, next to "none was found at the name. It is gone, or the scrub credential can't see it." Both are true, the text needs no change. A row with `live: null` and a sent delete is missing.

**May a reserve confirm without a code? Yes, that is the design** (#291 section 5, N9, and the owner's rule C). It sends no delete. It records one that was sent with a code, and only when the name is free and the old id is missing from the complete owner list. The text already says what matters: "can find that out without a code and, if it has, go on".

## Must fix

**M1. One way to start workflows is still left out.** `free()` knows adoption for `issue_transfer_back` and `issue_rebuild`, not for `placeholder_create`.
1. Phase `created`, the last number is a placeholder. Its create got no answer, so the claim (`intent: "placeholder"`) stays and `placeholders` is empty.
2. Further session with `placeholderDeletes: 1, settings: 1`, no `placeholders`.
3. `placeholder_create` finds the issue by its marker and records it, no budget needed. `placeholder_delete` deletes it, the walk is complete, the chain is `walked`.
4. `settings_restore` can then switch Actions on.

The text skips `placeholder_delete` (`placeholders.length === 0 && !has("placeholder_create")`), so `walked` isn't reached and neither Actions nor the later workflows are named. The delete itself is named. The same happens for all three calls when root has cleared the claim (`resolve <chain> claim`) of a write that had landed: the adoption doesn't need the claim. Simplest: in `created`, count the three walk calls as free whether or not there is a claim. Naming too much is allowed. The row "nothing in the session can finish it" is new in this PR and changes with it. No row covers the `claim` part of `free()` today, so add one per call.

**M2. `run-all.sh` can't pass.** `run-stages.sh` was copied from 386l. It requires `src-7b.patch`, which isn't in `tmp/pod`, and has a red stage for 7B's rows. It stops with `RESULT bad (invalid)` before red and mutants, so neither can have run with these files.

## Should fix, can go along

- **S1.** After a sent delete, `abort` that finds the original still there and brings an issue back clears the attempt. `settings_snapshot` then runs again in the same session. The text leaves it out, and the row "may have gone through" pins that. It only reads, and everything after it needs a new delete code.
- **S2.** A sent delete with nothing in holding: `abort` ends the scrub when the original is still there. The text only says it finds out.

## M1 to M4 and S1 to S6 of the first round

All done, apart from the rest of M1 above. Checked against the calls: the open's own snapshot, the empty repo, the recreate with one `create`, the gone placeholder, the Actions condition per workflow, the ids, partial abort, `retry`, `waiveRefusal` as the only decision, the full workflow list in `detail`. No further delete or recreate is left out. `secret_access` moves no phase, and a waived `actions` can't be dropped by a call that starts after the waive.

## Are the rows against the table enough?

- `holding_delete`: yes. The call only narrows what the table says (rebuilt originals, in holding), so the text can only name too much.
- `settings_restore`: yes for deletes and phases. The condition the table doesn't have, `actions` waived, has a row for the text. One call that is refused there would tie the two together. Optional.
- The open: one row should really open the session with the snapshot missing and then find `snapshotted`. The text rests on that, and the table says otherwise (`settings_snapshot` needs a budget).

## Files

17 mutants, each old text once, titles exist. None for `free()`'s claim, the unproven create, or an expired or revoked approval. `head.sum` and `src.patch` match. No cast or `!` in the new source by grep; `casts.mjs` not run. No existing test line changed. Four signed commits, proper subjects, no attribution.

---

# Third round: c9848461301310cab268df4055cb7a1540c06838 (since 0043fecf85f627cc9f9714487d8d51bae442ec5c)

By reading only. M1 and M2 of the second round are done. **One thing left, M1 below. I had it as S1 and rated it too low.** No way past rule A or B.

## Must fix, by the text's own rule (rare, a small change)

**M1. A sent delete that didn't go through: the text can leave out that Actions gets switched on.** I wrote that this only reads. It doesn't end there:
1. The snapshot says Actions was off. The delete was sent and got no answer, and the original is still there. Someone has switched Actions on in it since.
2. Further session with `abortTransfers`, `snapshot`, `transfersOut`, `create`, a walk budget and `settings`.
3. `abort` brings one of several issues back and clears the attempt. The chain stays `moved-out`.
4. `settings_snapshot` is allowed again. It takes `actions` as it is now, without comparing it with the old reading. Now it is on.
5. The issue moves out again, a new code deletes the repo, then recreate and walk.
6. `settings_restore` switches Actions on, and workflows can start.

The text says only "restore settings", because `has()` drops `settings_snapshot` for every sent delete, so the old "off" counts as certain. It needs a new delete code first, but this approval is the one that names what follows.

Fix: with a `snapshot` budget, treat the old "off" as unknown after a sent delete too. Name the reading as `if the original is still there`. The row "may have gone through" and the mutant "a sent delete still offers a snapshot" pin the opposite and change with it. Both are new in this PR.

## Should fix, can go along

- **S1.** Still open from the last round: a sent delete with nothing in holding. `abort` ends the scrub when the original is still there, and the text only says it finds out.
- **S2. Three lines in the reach loop no longer do anything:** the `continue` for `holding_delete`, the one for `placeholder_delete`, and `from === "created" && to !== "walked"`. `walked` is now always reached with `created`: by the new line, or by the recreate, which leads to both. Take them out, with their comments.

## The questions

- **The two removed mutants: true for both.** "A gone placeholder isn't recorded" changed a line that no longer exists. "Settings past an unfinished walk" replaced `reach.has("walked")` with `true`, and in `created` that is always true now. Two new mutants cover the new lines. All 17 old texts occur once and their titles exist.
- **The rewritten row: right to rewrite, but not because its case can't happen.** It has two issues in holding and no walk budget. At most one write can have landed unrecorded, because the next number starts only after the last is recorded. So that session can't finish the walk, and the text now names something that won't happen. The design allows that.
- **Names too much:** only in `created`, the steps after the walk when the budgets can't finish it. Allowed.
- **Leaves something out**, by phase:

| Phase | Unanswered write | Result |
|---|---|---|
| `open`, `snapshotted` | transfer out | complete, counted as not confirmed |
| `moved-out` | delete | M1 and S1, otherwise complete |
| `moved-out` | abort's transfer | complete, counted as not confirmed |
| `deleted` | recreate | complete |
| `created` | transfer back, rebuild, placeholder, placeholder's delete | complete, with or without the claim |
| `walked` to `actions-on` | restore, dispatch, original's delete | complete |

- **The open row** calls `session_open` and checks `snapshotted`. The row for a repo that is gone checks that the reserve confirms nothing. Six adoption rows and the placeholder row call the action itself. Good.

## Files

The 7B stage and its patch are out of `run-stages.sh`, and all files it needs are there. `head.sum` and `src.patch` (from d99bb05b9118e16d56eecdee241f60e26f98dc36) match. No existing test line changed. Two signed commits, proper subjects, no attribution. The pod result is not mine to confirm.

# Fourth round: 1a933140c106bfccf56ccef08017e060392022fe (since c9848461301310cab268df4055cb7a1540c06838)

**No must-fix. M1, S1 and S2 are done.** Nothing gets past rule A or B; only the text changes.

- **M1:** a `snapshot` budget now counts after a sent delete too, so an old "Actions off" is no longer taken as certain. The text says "switch Actions on if a new reading of the settings finds it on", and names the reading as "if the original is still there".
- **S1:** with nothing in holding the text says "that ends this scrub". That is what `abort` does there.
- **S2:** the three dead lines are gone. The reachable phases stay the same.

## The question: "bring up to N back" with nothing in holding

**Change it. It doesn't block the merge.**

- By the design's rule the text may name too much, but not leave out something that can happen. Here it leaves out that `abort` ends the scrub.
- With no `abortTransfers` budget the same chain says "end this scrub with abort". With one, that disappears. A bigger budget shouldn't hide it.
- When the session has no `transfersOut` either, bringing issues back is wrong altogether: there will be none.

Proposal, in `abortWords()` for a delete that wasn't sent and nothing in holding:

- moving out isn't possible, or no `abortTransfers`: `end this scrub with abort`
- otherwise: `end this scrub with abort, or once issues are out, bring up to N back with it`

The expected lines at 141, 155 and 611 of `tests/scrub-session-text.test.vitest.mts` may change with it; each has to be checked against its chain. That file is new, so no sign-off is needed.

## Files

17 mutants, each old text once, titles exist (one is a `describe` title). `red-pass-ok.txt` is right. `head.sum` and `src.patch` (from d99bb05b9118e16d56eecdee241f60e26f98dc36) match. No new cast or `!` in the source by grep; `casts.mjs` not run. No mutant for the new "that ends this scrub" branch, but its row compares the whole line. Two signed commits, proper subjects, no attribution. Nothing was run by me.

# Final head: 903370722c4856bee14c6b5c3a88336b2049907e (since 1a933140c106bfccf56ccef08017e060392022fe)

**Confirmed.** With nothing in holding the text says `abort` ends the scrub, and names bringing issues back only when the session can move some out. True in `open`, `snapshotted` and `moved-out`. In `moved-out` the second half may name something that won't happen, which the design allows. With issues in holding, and after a sent delete, nothing changed. 18 mutants, the new one has its own row. `head.sum` and `src.patch` match. Nothing was run by me.
