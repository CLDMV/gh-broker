# Review of #383's second PR (steps 3 to 5)

Head `d5d1be292f62b25056df9e02bc5208994109ef8c`, base `dad22681d9829e9af6007792218ecf84e50bd19f`. Issues #383, #408, #435. Done by reading only: no test, script or build was run. Statements about what a test does on the old or new code come from reading it.

**Not accepted.** Left out, as agreed: abort's save after its transfer (waits for #386), `--strand` (#386), tests 29 to 32 (third PR).

## Question 6: is there another case of the same kind? YES, two

### YES 1. A transfer back in the walk gets no answer, then the number is rebuilt

1. `issue_transfer_back` sends the transfer and gets no answer. The entry stays in `transfers`, and the item keeps its claim.
2. `issue_rebuild`, `placeholder`, `preCheckNumber` and `claimInAction` look only at the claim, never at `transfers`.
3. Root's `resolve <chain> claim` clears the claim at once, and the refusal text points there. A takeover after 10 minutes works too. The claim's time is stamped before the wait for a write slot, so that takeover can come less than 10 minutes after the send.
4. `issue_rebuild` then creates the cleaned issue at that number.
5. The late transfer lands. The original, with the text the scrub was meant to remove, is now in the new repo next to the cleaned one.

The next walk step halts on the foreign issue and `holding_delete` refuses, but by then the text is already in the new repo. 383.md names this outcome only for the archive proof. Its table says a transfer back holds up only the delete.

Fix: every action that uses up a number, and `resolve <chain> claim`, refuses while that issue has an open `transfers` entry.

### YES 2. A DELETE taken over from an old chain strikes the new one

1. A DELETE gets no answer and the repo is still there. After 10 minutes root retires the chain.
2. A new open takes over the `deleteSent` entry. `delete.attempted` is null on the new chain.
3. The late DELETE lands and the repo is gone.
4. `abort` skips its "gone" check because `attempted` is null. It refuses and sends people to `resolve <chain> delete`.
5. `resolve <chain> delete` says the delete did finish and to reserve the delete, which confirms it.
6. The reserve refuses: `attempted` is null and there is no repo at that name.

This is a circle. Only `retire` gets out, and no text says so. In phase `snapshotted` it is worse: `abort` names `resolve <chain> delete`, which refuses every phase except moved-out and deleted. No test covers any of this.

Fix: treat "repo gone, taken-over entry open" as its own case in `abort`, the reserve and `resolve`. Either confirm the delete from it or name restore or `retire`. Allow `resolve <chain> delete` in `snapshotted`.

## Must fix

1. **HIGH. The library boundary is broken.** `src/core/verbs/merge-recovery.ts:36` imports `answerStatus` from `../../scrub/narrow.ts`. `tests/core-boundary.test.vitest.mts` forbids imports from outside `src/core/`, so the run should go red. Put `answerStatus` in `src/core` and let scrub import it from there.
2. **MEDIUM. `holdingExtraText` sees only its own chain.** The design says an open DELETE on any chain of the scrub. With one open on another chain, the text tells people to move the issue back by hand into a repo that may be about to go. No test.
3. **MEDIUM. The archive text can be untrue.** `archiveBeforeMoveBack` does not check which repo the node is in. If abort's first transfer got no answer but landed, the next abort says the issue could not be archived, is safe in the holding repo, and to try again. It is not in the holding repo, and trying again never helps. Compare `repoDatabaseId` and say where the issue is.
4. **MEDIUM. `answerStatus` is too wide.** Any `status` other than 500 now counts as an answer, even without a `response`. The reason given is the test doubles. Go back to `response` only and give the doubles one. The new rows in the merge-recovery, scrub-marker and scrub-manual-queue tests also use hand-made errors; `scrub-real-errors.mts` does it right.
5. **MEDIUM. Two existing lines changed in `tests/scrub-batch-harness.mts`:** the `seed` type and the options object with `holdingRepo`. They are not among the agreed ones I know of. Get a sign-off, or use a separate helper. I found no other existing test line changed by this PR.

## Low

6. `abort` writes its manual.md line before `spendBudget`, so also when the budget is zero and nothing moves. It writes it again on each retry until one issue is `returned`. `repo_create` was fixed for this; `abort` was not.
7. Texts that can be untrue:
   - `repo_create` counts every `deleteSent` entry, released ones too, when it says another delete can still arrive.
   - "Got no answer" is also said when the DELETE succeeded but could not be confirmed (retire, the holding text, `repo_create`, the late-delete suffix).
   - A restore item with status 0 says "got no answer from GitHub" for any error without a status, a GraphQL error for example.
8. In `sendDelete`'s catch, if the save after a refusal fails, its raw error replaces GitHub's answer. The reservation is not voided and the audit row lacks the result.
9. When `issue_transfer_back` adopts an issue that already arrived, it leaves the `transfers` entry. `retire` then waits up to 10 minutes for nothing. Old entries are never dropped, though the design says they are.
10. `scrub reset` forgets open DELETEs without a wait or a warning. The docs name only the import. They also lack the clock jumping forward and the steps for a repo that disappears.
11. `releasePages` can ask for the wrong audit-log count on a chain with taken-over entries.

## The other questions

**1. Requests without an answer, or with a late one.** Apart from the two cases above:

- Each DELETE is written in the same save as `attempted`. Its entry goes only on 404, 422, 429, a rate-limit 403, or together with `confirmed`.
- A 404 on a retry keeps the first entry, and the lone-DELETE rule is right.
- Transfers are marked directly before sending, after the write slot. A refused one gets its earlier time back.
- The in-flight map covers the delete, abort, transfer out, create and draw, also after a cancel. After a restart the disk decides.
- `retire` and `--not-transferred` wait. Each move back is archived first, with a node id check.
- Parsing fails closed.
- No other chain gets stuck without a named way out.

**2. `answerStatus`.** Not yet right: finding 4.

**3. The two late source changes.** Both right. `abort`'s "gone" text names the late delete, and `repo_create` writes its line after the budget check.

**4. Messages.** #435's text is right: "the delete landed" only after a DELETE that succeeded, otherwise the answer, the name and the retry. The rest: YES 2 and findings 2, 3 and 7.

**5. Tests.** Most new rows should fail on the old code. These pass on it and only guard: fewer in holding, reserve after 10 minutes, 39 and 42 without `deleteSent`, "never sent hands over nothing", day 30, 33e.

What would survive a change to the code:

- 9a: the order of the last reads (holding between the issue count and the highest number) has no test.
- Test 35 deletes nothing; its chain has no DELETE.
- The second count (`Math.max`) in the reserve's save is untested.
- `takenOverDeletes` is mostly tested through the private function. Nothing tests abort or resolve on the chain that took over.
- The "deleteCleared covers" row passes through its `.catch` whatever happens.
- The "cancel" row for late answers checks only that the note is absent.
- The 90-day audit text is untested, as the builder said.

The commit messages are right.

## Proposal: one running action per repo, for every action that changes a chain

By reading only. Line numbers are `src/scrub/service.ts` at d5d1be2 unless a file is named. F1 to F8 are from `386-final-review.md`.

**Result: the idea holds, but not as "every action", and it does not replace all checks.** It closes the cases where two calls run at once in the daemon. It does not close root's commands, late answers from GitHub, or a session that ends during a call. Three actions must stay outside it, and one existing test line has to change.

### a) Which paths have to take it

The key is the chain's `oldId`, never the id of the repo now at the name. After the create those differ.

| Path | Take it? | Where |
|---|---|---|
| All actions through `resolveActionScope`: `settings_snapshot`, `holding_labels`, `settings_restore`, `restore_waive`, `secret_access`, `dispatch`, `settings_diff`, `finish`, the walk, `placeholder_delete`, `holding_delete`, `relink`, `issue_edit` | Yes | At the start, with `guarded` (5115). It must be before the pre-check, or F1 stays open |
| `issue_transfer_out`, `abort`, `repo_create`, `repo_delete` | Have it | 5141, 5145, 6202, 5643 |
| `npm_ack` | Yes | At the start, by the reservation's `repoId`, as `repo_delete` does |
| `session_open` | Yes, with care | Look before the code is used, and refuse without voiding the reservation. Take it in the store section (3587), where the chain is written. A second `session_open` must still get today's "already spent" path. The key fits: a continuation's `repoId` is the chain's `oldId` (969) |
| `batch_draw`, all three steps | Yes | Today only the delete step (2625, 2642). Take it inside the compare-and-set, as now. The two halts before it (2407, 2462) also change the chain: look before saving them, and leave the item ready if something runs |
| `reserve` for delete and npm_ack | Yes | It changes the chain in three places: owner type (about 1143), confirmed delete (about 1185), provenance and retries (1414). Take it once the chain is found, for the length of the call. Never hold it until the code arrives |
| `reserve` for a batch | Only a look | It writes just a missing owner type (1819), on fresh data. Safe without |
| `reserve` for an open | No | It writes only the reservation |
| Refunds, `patchChain`, `releaseClaim`, `adoptPendingRecords` | No | They run inside an action that already has it. Taking it again would refuse the action's own refund |
| `session_close`, `cancel`, `batch_cancel`, `batch_approve`, a closed connection (2172) | **No** | See b |
| `lock_release` | Doesn't fit | It has no chain. See c |
| Root's CLI | Can't | Another process. See c |

### b) Can it deadlock, stay held, or block the way out?

- **Deadlock: no.** It refuses, it never waits. It also doesn't touch the store's lock. No action calls another one through `handle`, so none can refuse itself, as long as the helpers above don't take it.
- **Held after an error: no.** Every use has a `finally`. In the draw it is taken after the write, so a failed write leaves nothing. A restart clears it. Requests have a timeout (10 s by default), so a call ends.
- **Held for long: yes, possible.** Writes are paced at 500 an hour, one every 7.2 s. One `settings_restore` of 100 labels holds it about 12 minutes. That is right for other writers, but the refusal should say since when it runs.
- **The way out:** `session_close`, `cancel` and `batch_cancel` must stay free. `cancel` has to reach a running `session_open`, and a closed connection has to revoke grants at once. Root's `resolve`, `retire` and `resume` are not affected.
- **The price of a free `session_close`:** a save after a wait looks for a live session first. If the session is closed or runs out while `abort` waits for its transfer, the save at 5555 refuses and the returned issue is not recorded. The marker does not help here. The result of a write that was already sent must be saved without needing a live session.

### c) What it does not close

| Case | Closed? |
|---|---|
| F1 | Yes, for two calls at once. **Not** YES 1 above: there the first call has ended and the transfer lands late |
| F2 | Yes, for two calls at once. A transfer that lands after its call ended still needs `transfers` and the 10 minutes |
| **F3** | **No.** It is root against the daemon, and it is about grants, reservation and lock, not one repo. `save()` must be fixed by itself |
| F4 | The danger is mostly gone, the finding isn't: the exceptions still allow any value. With the marker they can be dropped |
| **F5** | **No.** It is about missing tests. The one test over all actions would answer it |
| F6 | Yes inside the daemon |
| F7 | Already closed by this PR's four actions. A reserve that confirms the delete meanwhile is caught by abort's stage check |
| F8 | Yes |

Also not closed:

- **Root's commands during a wait.** `386-page.md` says the store refuses a save when root changed the file. That is true only for a change inside a store section. After a wait, a section reads the file again (`mustRead`, 584; `store.ts` `read`), and that makes root's version the new baseline. The save then goes through, with whatever the action worked out before. I found no harmful sequence of this besides F3, but the page can't rely on it. The small second check has to stay.
- **`lock_release` against `session_open`.** It checks for unfinished chains only before its reads. If a new chain of the same scrub opens during them, the section (9821 to 9830) still clears the lock. The new chain then can't move issues out ("the holding lock is not held") until a continuation takes the lock again. No data is lost. The marker is per repo and the lock per scrub, so repeat the check in the section.

### d) Existing tests on origin/next that run two actions on one chain at once

**One line changes in any version.** `tests/scrub-walk.test.vitest.mts`, "a transfer and a rebuild of the same number run in parallel" (1627 to 1644). The second call is now refused before it reaches the claim:

```ts
1641:		expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
1642:			message: expect.stringMatching(/already claimed by a/)
1643:		});
```

Line 1642 would become `/a issue_transfer_back is already in flight/`. This needs a sign-off. The claim itself then has no test with two calls; the rows with a claim on disk (1577, 1604) stay.

**These change only if the marker is put in the wrong place.** With the placement in a) they stay as they are:

| Test | Lines that would fail | When |
|---|---|---|
| `scrub-actions` 3194 to 3260: two `session_close` during a `repo_delete` | 3251 `await expect(pa).resolves.toBeTruthy();`, 3255 `expect(stamped).toBe(iso(atClose));`, 3256 `await expect(pb).rejects.toThrow(/the session was already closed or replaced while the close ran — nothing was closed/);` | `session_close` takes it |
| `scrub-open` 619 to 652: two interleaved opens | 644 `expect(messages.some((m) => m.includes("already spent"))).toBe(true);`, 646 `expect(h.readState().reservation).toBeNull();` | `session_open` takes it at the start |
| `scrub-batch` 898 to 930: two draws of one item | 925 `expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/a concurrent draw ran the step/);` | `batch_draw` takes it at the start |
| `scrub-reservations` 1228 to 1238: two open reserves | 1237 `expect((losers[0] as PromiseRejectedResult).reason).toMatchObject({ message: expect.stringMatching(/already pending/) });` | An open reserve takes it |

**These stay, but fix the field and the text:**

- `scrub-actions` empties the marker by hand at 1451, 1551, 1615, 1654, 1726, 1729, 1798, 1868, 1978 and 2067: `(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();`. So the field keeps the name `createInFlight` and a `clear()`.
- `scrub-actions` 1485 pins the refusal: `/a repo_create is already in flight for example-org\/repo in this daemon — its earlier call is still running; retry when it finishes\. Nothing was run\./`.

No change: `scrub-actions` 3315 and 3374 (two different chains), `scrub-batch` 1163 (a closed connection during a draw), `scrub-crash` 523 (the daemon is killed during the call).

### Recommendation

Build it, with these conditions: `session_close`, `cancel`, `batch_cancel`, `batch_approve` and the closed connection stay free; F3 and `lock_release` get their own fix; the small second check stays; results already sent are saved without a live session; YES 1 and YES 2 are fixed separately.
