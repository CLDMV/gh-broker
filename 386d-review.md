# Review: #386 step 4, restore and org secret failures

Commit 09124ab5d6a3518914a9ea5fe3e1c84c1b9c193f on origin/next dc339cc. By reading only, nothing was run.

**Not accepted.** Two must-fix points, both in what happens when root waives `actions` while a call is running. Nothing gets past A or B.

## Must fix (both block the merge)

### M1. Root's waive during a call whose switch-on timed out leaves Actions on

`saveRestore` switches Actions off again only when `applied.actions` is not empty (service.ts, `if (applied.actions?.length && actionsWaived(scope2.chain))`). A switch-on that lands on GitHub but answers with a timeout or a 5xx is not in `applied`; it is in `failed`.

1. `actions` failed earlier with 403, the chain is `restored`. The agent calls `settings_restore actions`; the op is spent.
2. Root runs `scrub waive … actions actions`. GitHub still says off, the waiver is saved and the chain moves to `actions-on`.
3. The switch-on lands, but the answer is lost. `restoreActions` records `actions` with 500 and returns false.
4. `saveRestore` sees nothing applied, records the failure and keeps the waiver.

Actions is on, the state says the broker leaves it off, manual.md says "Actions stays OFF", and `finish` passes. The design wants the last save to switch it off whenever the waiver landed during the call.

Fix: switch off whenever this call tried `actions` and the chain is now waived, applied or failed. A row: the `racing` harness with a switch-on that throws 500 after root's waive, expecting the calls `[true, false]`. A mutant that goes back to `applied` only.

### M2. When that switch-off fails, the waiver is dropped but the chain can still finish

Root's waive already moved the chain to `actions-on`. `recordRestoreResult` then drops the waiver and records `actions:off`, but `advance` never moves a phase back, so it stays `actions-on`. `finish` runs in `actions-on`, and `restoreComplete` leaves `actions` out. The chain finishes with Actions on, `actions` neither applied nor waived, and only a manual.md line about it. docs/scrub.md step 7 says the opposite.

Fix: put the phase back to `restored` in the same save that drops the waiver. The existing row "by root during the call, when the switch off fails" does not look at the phase; add `restored` and a refused `finish`.

## Should be fixed in the same round, doesn't block

- **S1. Two answers to "which failure counts".** `waiveRefusal` takes the first recorded failure of an item, `staysUndone` the last. An item that failed with 404 and later with 403 can be waived by the agent, and the new manual.md line then says "failed with 403 — waivable with restore_waive". The other way round (403, then 404) the agent stays refused. The first-failure rule is older than this branch, the wrong line is new. One helper should pick the failure for both; the design doesn't say which one counts, so that is a question for the owner.
- **S2. Texts that still answer "who may waive" themselves.** `restoreActions` writes "retry settings_restore actions or waive it" for any status, also a 403 or a failed switch-off. `src/cli/cli.ts:64` still says root waives "a 403, a mapping failure or a protected environment".
- **S3.** `isRateLimit` and `listRead` were put between `isRefundable` and its comment, so the refund comment now sits on `isRateLimit`.

## Own issues, not this PR

- A failed read of the default branch (`defaultBranch`) still throws out of the whole call and records nothing, so nobody can waive it. The design only covers lists; the changed row 22 relies on it.
- The daemon stopping between the switch-on and the last save, with root's waive in between, leaves the waiver with Actions on. The same goes for a stop between the first save and the switch-off. It needs a record written before the switch-on.
- An item whose name starts with `-` can't be given to `scrub waive`: the parser takes it for a flag. The printed command doesn't help there.

## The questions

1. **One function.** `waiveRefusal` decides for the agent (before and inside the save), for root and for the manual.md line. Both waives are written by `waived`. Still deciding on their own: the `by === "root"` filter for protected environments before Actions goes on (harmless, an extra guard), the choice of failure in `staysUndone` (S1) and the texts in S2. `finish` only reads what is applied or waived.
2. **Actions after a waive.** `settings_restore` is refused before the spend and in the spending save, alone or with other kinds, in a further session and after a restart, because it reads the stored waiver. `repo_create` only ever switches off, and root has no command that switches on. Open: M1 and the restart case above. A waiver can't be recorded while GitHub says on or can't be read; root's save is refused if the state changed after its read. An agent's waive can't overlap a restore (one action per repo). A failed switch-off records `actions:off` and drops the waiver, but see M2.
3. **Failed list read.** Labels, milestones, variables and webhooks all go through `listRead`; the other kinds go on. A real failure is kept, a real 404 replaces a read failure and the agent can then waive it. The call's answer carries it under `failed`. A rate limit stops and refunds.
4. **`secret_access`.** 404 is done. Another 4xx is recorded and the rest is tried. A rate limit stops, saves what landed and refunds. A 5xx or a lost connection (made-up 500 or no status) is recorded, stops and throws. A repeat skips what is granted, gone or waived. `finish` lists every name that is neither, so nothing goes missing silently. No row covers an error without a status, or a repeat after a waive.
5. **Parser and writer.** "read" is in the type, the parser and the writer in the same commit. Older files load unchanged.
6. **The five existing places.** All needed: three add the new read to fakes, row 22 needs a failure that still throws, and the waive-length row describes a waive that is now refused. The titles are still true. Its old protection is kept: the state-file row covers `actionsSettled` with `actions:off`, the other row the refusal. The changed lines need the owner's yes.
7. **`shellQuote`.** One function; escape-text.ts imports nothing, so there is no cycle. upgrade.ts only passes it on. The command quotes the chain, the kind and the item.
8. **The rest.** All three commits say "Refs #386" and none closes anything. The rows and the 16 mutants hold up by hand, each old text occurs once, and the pod files match the tree. Not covered: M1, the phase in M2. The commits are neutral.

## Merging with the others

- **#396 (5692b32).** Its parser refuses the whole file on a failure kind it doesn't know, and at that commit it knows only `mapping` and `protected-env`, **not "read"**. The merge must add "read" to that check in `parseRestoreFailures` and keep #396's spread, which passes on every accepted kind. Without it, one failed list read makes the whole state file unusable. Keep the `RestoreFailure` type and #396's `unusableState`. A parser row with "read" should come with it.
- **#381 (85e9e78).** Keep both additions to escape-text.ts (`cleanHaltText` with its cut, and `shellQuote`), both names in service.ts's import, `itemView`, and #381's removal of `maskTokens` from service.ts. In docs/scrub.md take the `waive` row from this branch and the status paragraph from #381.

# Second round: 4d33ad3c3976eb3c77dbaaf10f534f6281609992

By reading only. **Accepted, no must-fix.** Nothing gets past A or B. Changed since 09124ab: service.ts, one help line in cli.ts, and the new test file. No other existing test line changed.

## The first round's points

- **M1 solved.** `saveRestore` counts a try of `actions` that succeeded or failed. If the chain is waived at the save, Actions is switched off before the result is saved. A call that never reached `actions`, or a chain that isn't waived, is never switched off here.
- **M2 solved.** `dropActionsWaiver` drops the waiver and moves `actions-on` to `restored` in one save. `finish` then refuses on the phase.
- **S1 solved.** `lastFailure` picks for the waive rule, the "stays undone" line and the manual.md lines. 404 then 403: the agent is refused. 403 then 404: it may waive. A repeated failure moves to the end, so 404, 403, 404 counts as 404. A mapping failure counts as a real one. A read failure never replaces either.
- **S2 solved.** The two manual.md lines of `restoreActions` ask `waiveRefusal`; the help line in cli.ts is corrected.
- **S3 solved.** The refund comment is back on `isRefundable`.

## The phase that goes back

- **Who reaches it:** only the last save of a `settings_restore` that tried `actions`, on a chain root waived during that call, when switching off failed. The agent can't bring it about alone, because its own waive can't overlap the call.
- **`advance`** runs right after it and leaves `restored` alone, because `actions:off` is recorded and the waiver is gone. One exception is L1 below.
- **A further session** saves from the state as it is then and calls `advance`, which gives the same answer. The call's save goes through `resolveSentScope` and works on the stored chain, so a session opened or ended meanwhile is kept.
- **Approvals already given** (delete, npm acknowledgement, batch) belong to the moved-out phase or earlier, so none depends on `restored` or `actions-on`.
- **The way on:** `settings_restore actions` again, or root switches Actions off by hand and waives. Both reach `actions-on`. `secret_access`, `restore_waive`, `holding_delete` and `settings_diff` run in both phases.

## Small, doesn't block

- **L1.** If `actions` had been applied earlier, `restoreKinds.actions` still says so. Then a rerun that failed, root's waive during a further rerun and a failed switch-off end with `advance` moving the chain straight back to `actions-on`, and `finish` passes with Actions on. An applied record that outlives a later failed rerun is older than this branch. Dropping "actions" from `restoreKinds` in `dropActionsWaiver` closes this path. Here or as its own issue.
- **L2.** After 404, 403, 404 no new manual.md line is written, so the last one still says only root can waive it. The refusal itself is right.
- **L3.** When the call's own switch-off fails and the second one works, manual.md keeps the line "putting Actions back OFF FAILED; set them off by hand". It errs on the safe side.
- **L4.** 386.md has the rule for the failure that counts, but not that the phase goes back to `restored`. One sentence there would do.

## Rows, mutants, pod files, docs

- The new rows cover M1, M2 with `finish` refused, the three orders of failures, and the second switch-off that works. They fail by assertion at the base, except "404, 403, then 404 again", which is listed as a guard.
- 21 mutants, five of them new. By hand each is killed by its named row.
- docs/scrub.md is still right without a change. #481, #482 and #483 cover the earlier "own issues". The merge notes for #381 and #396 stand.

# Third round: bb4e35985a3544ab4875fcfa317be2dd9ea5b95a

Only the change since 4d33ad3, by reading. **Accepted, no findings.** L1 is closed.

- `actions` leaves `restoreKinds` only in `dropActionsWaiver`, which has one caller: a chain that is waived and whose switch-off just failed. The other kinds stay, protected environments included.
- Both ways out still work. A `settings_restore actions` that succeeds records it as applied again and reaches `actions-on`. Or root switches Actions off by hand and waives: the failure recorded for `actions` is still there, so the waive is allowed, clears `actions:off` and reaches `actions-on`. `finish` runs from there.
- The new row fails by assertion at the base and without the fix (the phase stays `actions-on`), and its mutant is killed by it. 22 mutants, each old text occurs once. The source patch and the sum match the tree.
