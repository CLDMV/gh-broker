# Review: row 1, commit (a)

Base `eddacd3a`, `948c848e` (moves), `3cbf0ae0`. By reading only; nothing was run. Line numbers are those of `3cbf0ae0`.

**Not accepted yet: three must-fixes, all small.** M1 is a change of behavior, M2 a wrong answer nobody sees yet, M3 a test row that is red.

## Must-fix

**M1. An npm ack on its own is now voided when the stops can't be read.** `approval.ts:80` reports `stops` as unread for every kind whose approved set has them. `npmAck` reads with plain `destructionSet` (`service.ts:8160`), not `readForUse`, so nothing throws before. One failed `hash-algorithm` request is enough: the set comes back with `gap` and without `stops`, every count known.
- Before: `destructionGrown` ignored it, and the ack was recorded.
- Now: "the destruction set grew since the reserve", reservation voided, cooldown started. The sentence is also untrue.
- The brief says unread only for `open` and `delete`. Fix: add the `stops` name only for those two kinds. A new unchangeable tag that *was* read still counts for an ack, as before.
- Row to add: `npm_ack` with `READ_SET({ stops: undefined, gap: "…" })` is recorded. Green on the base, red now. `scrub-stops` covers only `repo_delete` and the two draws.

**M2. A real destruction set with an unknown field isn't compared at all.** `isUnread` in `approval.ts:54` asks only whether the value has a key `unread`. `DestructionSet` has one itself (`destruction.ts:97`): the reader sets it whenever any field is unknown (`destruction.ts:478`). So such a set is taken for a failed read:
- growth beside the unknown field is lost (`unread`, not `changed`), against "a change that was seen always wins";
- `names` is `["set"]` instead of the field, and `why` holds the map of reasons, not an `Unread`.

Nothing shows in (a), because every caller asks `unknownDestructionText` first and voids. In (b2) it would **keep** an approval whose set has grown. The tests miss it because `READ_SET({ forks: null })` has no `unread`.
- Fix: one exported `isUnread` beside the type in `rest.ts`, true only when `unread` is an object whose `why` is a string. `approval.ts` and `compare.ts` both use it; today each has its own, with different answers.
- Row to add: `set({ forks: null, releases: 2, unread: { forks: "hit the walk cap" } })` is `changed` with `releases`, and `forks` beside it.

**M3. The `open` row in `scrub-approval-reads` is red, also on the base.** It expects `holdingIssues: 1`. The harness always seeds `scrub-1` with a `holdingLock`, also with `chains: []`, so `lockHeld` is true (`service.ts:4693`) and neither the holding repo's issues nor its marker is read. The marker keeper doesn't read the count either while a scrub holds the lock. By reading, the row is `{ identity: 1, destructionSet: 1, maxIssueNumber: 1 }`.
- Better: set `holdingLock: null` in the saved state before the reserve and keep `holdingIssues: 1`, so the two holding reads are counted too. `holdingMarker` is not in `READS`; its count then includes the keeper's own look after the open.
- Run this file on the base first. That is what makes it proof.

## 1. `948c848e`

Only moves. What isn't a moved line: imports, `export`, `iso` now in `narrow.ts`, and `sameKind`/`projectKind` from methods to functions. Nothing else.

## 2. Behavior in `3cbf0ae0`, caller by caller

| Caller | Result |
| --- | --- |
| `session_open`, first and further | Same reads, order, texts and voids. Name before id, a further session without the id, as before |
| `openConsume` | Same save. The chain and the one replaced come from the same state, and `advance` changes only the phase |
| `repo_delete`, `sendDelete` | Same. After the code the id only, as the brief wants |
| `npm_ack` alone | **M1**; otherwise the same |
| `batch_approve` | Same: the id only, no set for an ack |
| `batch_draw` | Same: id before name, both revoke; grown drops and halts |
| Crash checks in the reserve, `repo_delete`, `abort`; after the DELETE | Same verdict: `gone` is exactly "complete and absent" |
| `settings_diff`, `requireOffOwnerList` | Same |
| Refunds | `isRefundable` answers the same for every error |

Harmless differences:
- The plain refusals (`actionRead`) no longer open a state section. If the state can't be read at that moment, the extra log line "could not be voided" is gone too.
- `openConsume` returns the whole chain, with the snapshot. Nobody reads that field.
- `isForbidden`: a 403 that is no limit but carries a GraphQL `RATE_LIMITED`, or a 401 with `FORBIDDEN`, was "forbidden" and isn't now. GitHub sends neither.
- `ownerList` no longer catches a missing `this.gh`. Every caller has checked it before.

## 3. One function per question

- **`isUnread` twice**, with different answers: M2.
- **Should-fix:** `x.is === "changed" ? x.changes.flatMap((c) => c.names) : []` stands six times in `service.ts` (3497, 3651, 4313, 4680, 7870, 8154). One `changedNames(still)` in `approval.ts`.
- **Should-fix:** `where.list ?? { present: false, complete: false }` four times. With `free` or `notread` the list was always read, so the fallback never runs.
- "The list shows the id" (`complete && present`) three times in `service.ts` (2133, 2758, 3634). It was there before and the brief leaves it; a sibling of `goneFromList` would end it.
- `history.ts:277` looks for `RATE_LIMITED` itself. Old, and not in the brief's list of what stays: name it there or use `whyUnread`.

Without a caller:
- `destructionGrown`: tests only, see 4.
- `actionRead`'s fourth parameter `otpAudit`: no call passes it. Remove it.
- `approval.ts:78`, `approved.kind !== "npm_ack" || "provenance" in approved.facts`, is always true. Remove it.
- On purpose, for later rows: `limit` and `signal` of `readNow`, `stays`, `until`, `blocks`, `under`.

**`digestOf` is missing,** and so is row 10. The brief has both in (a). Leaving out a function nobody calls is reasonable, but then the brief has to move it to row 6.

For the row that first fills `blocks`: `blockLines` runs inside `reserveResult`, which all three reserves call **after** the reservation is saved. Its "Nothing was reserved" would be untrue there. It has to run before the save.

## 4. `destructionGrown`

The tests still guard the live path. It and `stillApproved` both compare through `grownFields`, and that holds every rule: counts, flags, secrets, identities, bare names, tags. Break one and the old lines go red.

What they don't guard is the layer above: which unknown field counts, and the missing `stops`. That is where M1 and M2 are. The `known` part of `destructionGrown` now serves only tests; live, `unknownDestructionText` answers first.

Smallest way, without touching an existing line: in `scrub-approval-facts` one table of pairs (each count, flag, secret, identity list, a tag, a bare name, an unknown field with its `unread`) put through both functions, expecting that whatever `destructionGrown` calls grown is never `same` for an open or a delete.

## 5. The new tests

- **Read counts**, checked against the code: `npm_ack`, `batch`, `delete` and the delete draw fit. `open` doesn't: M3.
- **Refusal thrown inside a read:** the three rows fit, green before and after.
- **"An open saves the chain"** checks the phase, one session and a snapshot. Row 9 asks that the saved chain has every field `approvedChange` returns; a save that drops a field would still pass. Compare the saved chain with the expected one as a whole.
- **`scrub-approval-facts`, `scrub-reads`, `scrub-compare`:** each row fits the code and is red for the right reason on the base (the function doesn't exist). Missing are the rows from M1 and M2.
- No existing test file changed.

# Second look: `c4ca4489d18ed9527d30a876d60402acd9a39941`

Only the difference to `3cbf0ae0`, by reading; nothing was run.

**Accepted for this exact SHA, provided the pod run is green.**

- **M1 closed.** Missing stops count for an open and a delete only; a tag that was read still counts for an ack. Rows in both files.
- **M2 closed.** One `isUnread` in `rest.ts`, used by `approval.ts` and `compare.ts`; a real set with its own `unread` is compared. Rows in both files.
- **M3 closed.** The lock is free before the reserve, so `holdingIssues: 1` fits. The marker keeper still doesn't count while the open holds the lock.
- `changedNames`, `shownByList`, the typed `where.list` and the removed `otpAudit` change nothing a caller sees.

**One small thing, not blocking:** `NotRead` in `compare.ts` still allows `{ unread: undefined }`, but `isUnread` no longer recognises it. Two such sides would count as equal, so the row would be left out. Nobody returns one today. Drop `| undefined` from the exported type (a side without a reason is plain `undefined`), at the latest before row 8 uses it.

**Left on purpose, all right to leave:**
- `digestOf`: comes with its first caller. Move it and row 10 in the brief to that row.
- `history.ts:277`: it reads the errors inside an answer, not a thrown error, so it isn't `whyUnread`'s question.
- The table and the whole-chain compare: optional. The second is worth having once a row adds a field to `approvedChange`.
