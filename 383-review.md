# Review of 383.md

Read against the code at 1c89de5, the partly built #384 at d365ebf and the neighbouring designs. Nothing was run, and nothing was tried on GitHub. Line numbers without a file are `src/scrub/service.ts`.

**Verdict:** the structure is right. Not ready to build until findings 1 and 2 are decided. Both can lose issues for good, and both have a small fix. Steps 1, 2 and 5 can start before that, once the test lines are signed off.

## Open findings

### 1. HIGH: a late first DELETE can hit the new repo

The DELETE goes by name. `383.md` lists this under "Not verified" and does nothing about it.

1. The first DELETE gets no answer.
2. The retry, or a person by hand, deletes the repo. It is confirmed.
3. `repo_create` makes the new repo under the same name, and issues move back into it.
4. The first DELETE finishes and removes the new repo. The issues in it have no archive.

It needs GitHub to look up the name late, which nobody has seen. But the whole design rests on not trusting that.

**Fix:** `repo_create` waits until 10 minutes after `delete.attempted` when more than one delete can have been sent or the answer never came. The simple form: whenever `confirmed` wasn't written by the call that sent the DELETE. A second DELETE overwrites `attempted` with a later time, so counting from it is on the safe side. It needs one small mark on the chain, or `retries >= 1` alone without a new field; that form misses a delete by hand. Test: attempted, retried, confirmed, `repo_create` at 9:59 and at 10:00.

### 2. HIGH: GitHub finishing later than 10 minutes after `abort`

After 10 minutes `abort` clears `attempted` and moves the issues back. If the delete then still finishes, the issues are gone, without an archive. The 10 minutes rest on one thing only: the walk already uses them. No GitHub document or measurement supports them.

**Fix:** when `abort` clears an unconfirmed attempt, it archives each issue before it moves it back, as `holding_delete` does (`issueArchive`, `appendArchive`). Then a wrong 10 minutes costs a repo that was to be deleted anyway, and the texts of the issues survive. The chain has to remember that an unconfirmed delete was sent, because `attempted` is cleared with the first issue. A failed archive refuses the transfer.

A longer wait is the cheaper alternative, but it only moves the limit.

### 3. MEDIUM: a repeated `session_open`, `batch_approve` or `npm_ack` voids the one that is running

`383.md` protects the repeated `repo_delete` with the map. The other three still go through "already spent", which voids. A client that gives up during the long snapshot and calls again ends the open that is still running, and costs one more approval.

**Fix:** remember the ids of reservations being used in memory and refuse a repeated call without voiding. Cost: the test at `scrub-open` 623 expects one refusal to say `already spent` (644) and the reservation to be gone (646), so its lines need a sign-off. If that isn't wanted, leave it: no issue is at risk.

### 4. LOW: root's `retire` forgets an open delete or transfer

`retire` right after an unanswered DELETE, then a new chain for the same repo: the new chain has no `attempted`, so its `abort` doesn't wait. #386 step 6 makes `retire` refuse after an attempted delete, but `--strand` goes past that.

**Fix:** `retire` refuses while an attempt or an entry in `transfers` is younger than 10 minutes, and names the time.

### 5. LOW: `lapse` can take the reservation from a running delete

A reservation that expires during the last reads is cleared by any other call. `sendDelete` then refuses because the reservation isn't its own. Nothing is lost except one approval. **Fix:** `lapse` leaves a reservation alone while the map shows its action running.

### 6. LOW: a false "more than recorded"

`abort` on another chain can take a record off between the holding count and the save. The count then looks too high, after the code was used. **Fix:** compare with the larger of the records before the read and in the save.

### 7. LOW: a clear refusal of the DELETE is treated as unknown

A 403 or 422 is an answer. The text says that GitHub may still finish it, and `abort` waits 10 minutes. **Fix:** for these the attempt can be cleared with the retry kept. Or leave it, since it only costs time.

### 8. LOW: `chainForResult` by scrub and old id

After `retire` and a new open, the same scrub can have a second unfinished chain with the same old id. A late result would land there. **Fix:** compare something that belongs to the one chain as well, for example its nonce.

### 9. LOW: known limits worth a line in `docs/scrub.md`

- Root's `import` of an older copy forgets attempts and transfers.
- A system clock that jumps forward ends the 10 minutes early.
- Retired chains are cleaned up after 30 days, and then their issues in holding count as extra. #386 step 6 keeps the stranded ones.

## What was changed in 383.md

1. **One entry per issue instead of one `transfer` per chain.** With one, an issue could be lost: a second `abort` that is refused cleared the record of the first, which could still be running. After #386 step 7 the next issue would have overwritten it. Refunded refusals now put the earlier time back.
2. The entry is saved after the wait for the write slot and after `abort`'s read of the destination, not before.
3. The clock for the 10 minutes is named, and a time in the future counts as open.
4. The order of the last reads is given, with the count in holding between the old repo's count and the highest number.
5. A draw enters the map only when it marks the item. Entering earlier would have changed a 34th line (`scrub-batch` 927).
6. A draw with an open transfer or an extra issue in holding refuses without a halt and keeps the item.
7. `createInFlight` keeps its name, because 10 test lines use it. The key is the old repo id alone.
8. The crash table: `cancel` doesn't free the slot sooner, and a transfer back that landed without a record leaves `abort` stuck until #386 step 7.
9. The text for extra issues no longer claims that they came from the repo being deleted.
10. The order section: what #386 steps 7 and 9 must keep, what #400's `--clock` must reset, and the links to `397.md` and #365.
11. Tests 9a and 24a to 24e, additions to 5, 6, 12 and 26, and the sizes.

## The four issues

All points are covered. The claims in the table are true in the code. The count of 26 sections that record a result was checked by listing all 37 calls of `resolveActionScope` on a saved state: 11 compare the token and 26 don't.

## Walking the interleavings

| Case | Result |
| --- | --- |
| Crash before or after any save, or during a request | Nothing lost. At most one approval, once |
| DELETE unanswered, then `abort` | Waits. After 10 minutes: finding 2 |
| DELETE unanswered, retry, `repo_create` | Finding 1 |
| Transfer out late, up to 10 minutes | The delete waits, then the issue is found in holding |
| Transfer out later than that | The old repo still has the issue, so the delete is refused until it lands. Then the count in holding refuses. After `abort` has ended the chain, the issue can sit in holding without a record, and `lock_release` reports it |
| Transfer back late, up to 10 minutes | The delete waits. **This was open before change 1** |
| Transfer back later than that | Seen by the issue count or the highest number. What is left is the moment between that read and the DELETE |
| Create late | The id check and #382's rules cover it. Nothing is deleted there by repo |
| After a restart | The saved entries hold. The map is empty, and rightly |
| After `abort` ended the chain | Finding 2 for the delete |
| Reservation expires before the code | Refused, no code used |
| Reservation expires after the code | The save of `attempted` refuses. Once that is saved, the expiry no longer matters |
| Two sessions of one user | The token picks the session |
| Two users with one token | Each sees only its own sessions. Map and entries go by repo, so they protect both |
| Root commands in between | The save checks again. `retire`: finding 4 |
| One code or approval twice | No. The code check records used codes itself, `spentAt` is saved first, and there is no await between |
| Stuck with no way out | None found once #386 step 7 is in. Until then `retire` |

## "Mark first"

A yes costs at most one approval per crash. In practice it costs no more than a no: after a restart the connection has changed, so the reservation couldn't be used anyway. Recommended: yes.

## Order

Before #386 works, with change 1. Without it, #386 step 7 would have broken the protection. #384 step 3 is already built. Its queue of `manual.md` lines goes into the same saves and doesn't conflict.

## Test lines

All 33 have to change, and no 34th was found in the delete, batch, actions, open and crash tests. That is from reading, not from a run. Lost guarantees and their new tests:

| Place | New test |
| --- | --- |
| 1, 4, 5, 6 | 12 |
| 2, 8 | 6, now also for a delete and a batch |
| 3, 9 | 17, 18 |
| 7 | only a comment |
| 10 | 4 |
| 11, 12 | 8 |

Test 12 now ends with a second delete that is sent, so the count itself is checked too.

## Simpler?

- Marking a draw's item and writing `attempted` in one save would remove a row of the crash table and save an approval. It would change three more tests (`scrub-batch` 1810 to 1882) and #386's test 27. Not worth it.
- The rest is about as small as it can be.

# Second review: the parts that changed

Only the changed parts of `383.md`, against the code at 1c89de5 and #389 at 9c62ab6. Nothing was run. The sections above describe the earlier version; their findings 1 to 9 are worked in, and the test lines are 31 now.

**Verdict:** all steps are ready to build, once the owner has accepted what stays unprotected (steps 3 to 5) and signed off the 31 lines (steps 1 and 2). Step 5 also needs #382, #389 and #384 step 3 on its branch. Step 6 is independent.

## Changed in 383.md

1. **An `abort` right after a successful DELETE could lose issues (was HIGH).** `deleteSent` was taken back as soon as GitHub said yes. When the repo is still visible at that moment, the call ends without `confirmed`, and `abort` would have moved issues in at once, without a wait or an archive. It is now taken back only together with `confirmed`. Test 18b.
2. **The message about an extra issue could lose that issue (was HIGH).** It told a person to move it back by hand, possibly a minute after an unanswered DELETE. It now names the time to wait for.
3. **An archive made before a move back is no proof for `holding_delete` (was MEDIUM).** Otherwise an original with the removed text could sit in the new repo while the scrub says it was deleted. Such entries are marked. Test 37a.
4. A new open takes `deleteSent` over by name too, not only by the old id.
5. The recovery steps: which archive entries must not be published again, what happens to issues still in holding, and where a personal account finds deleted repos.
6. "What stays unprotected" is rewritten. It lacked issues moved by hand, the cleaned text of rebuilt issues, and that the archive has no author of the issue, no assignees and no milestone.
7. What #386 has to say in its table and its steps by hand, and that step 5 needs #382.

## Does every path archive first?

| Path | Result |
| --- | --- |
| `abort` | Yes, nothing is sent when it fails |
| `issue_transfer_back` | Yes, same. Today it goes on when the node can't be found; with a `deleteSent` it refuses |
| `issue_rebuild`, `comment_rebuild` | Not needed for the original. The cleaned text can be lost |
| `placeholder_create` | Not needed, no content |
| Root's commands | None moves an issue |
| A person on GitHub | No archive. Named as unprotected |

## Can the waiting get stuck?

No. Every wait ends 10 minutes after the saved time. The exception is a time far in the future after a clock error; #400's `--clock` has to cover it, so #400 should ship in the same release. A wait can outlast a session and then costs one more approval.

## Open findings

### 10. MEDIUM: 30 days for the archive, 90 days for the restore

A repo that disappears after a finished scrub may be noticed weeks later. Between day 30 and day 90 GitHub may still restore the repo, but if that fails the texts are already gone. **Fix:** keep a chain with a `deleteSent` and its archive for 90 days. That is one condition in `prune` and one test. Against it: the archive also holds the originals of rebuilt issues, with the text that was to be removed, for longer.

### 11. LOW: the archive doesn't record who wrote an issue

Comments have their author, the issue itself doesn't. **Fix:** an optional `author` in the archive, from the read that is made anyway.

### 12. LOW: a broken archive file blocks `abort` and the walk

Every later try fails the same way, and "Try again" doesn't help. The issues stay safe in holding. **Fix:** the text names the file and says that root has to look at it. The way out is `retire --strand`.

### 13. LOW: an `abort` whose repo disappears half way

`attempted` is already cleared, so `abort` doesn't confirm the delete. It only says that the repo is gone. **Fix:** with a `deleteSent`, that text points to `manual.md` and the restore.

# Third review: the stop after an unanswered delete

Only the stop, `resolve <chain> delete` and the 90 days. Read, not run.

**Verdict:** the design holds and can be built, once the owner accepts what stays unprotected. Findings 10 to 13 are worked in.

## Changed in 383.md

1. **The test for case 1 was wrong after a `retire` (was HIGH).** A new chain takes over an open DELETE. If its own DELETE was answered, exactly one entry was left, the old one, and the rule would have dropped it and gone on without root. The entry must now be this chain's own. Test 33f.
2. **Root's list of what to look at was wrong and came too late (was MEDIUM).** "At most once, and not after you last saw it" can't be checked. Now: exactly once since the first of these deletes, or not at all before an `abort`. A missing entry means that the repo was moved or hidden. The list was printed only when root came too early; now also with the release.
3. The section for the owner named only a delete by hand. Added: transfers, other tools, a repo created by hand during the wait, an imported older state, and that there may be no archive in those cases.
4. Two brokers: the marker helps only when both use the same holding repo.
5. The way out when root can't confirm: leave it, or `retire` and bring the issues into a repo with another name.
6. How `delete` fits into #386's `resolve`.

## Case 1: is it always so?

| What could be wrong | Result |
| --- | --- |
| Old answer, repo still shown | Safe, only slower |
| Lost access, 404 | Safe: the old repo still has the name, so the create is refused |
| Rename | Safe: followed, or the list shows the id |
| Transfer to an owner the token can't see | **Wrong**, the DELETE can still come |
| Deleted by a person, a tool, or a broker with another holding repo | **Wrong**, same |
| Repeated by the client | Not by the broker: `@octokit/core` only, no retry plugin |
| Repeated by something in between | Not known. It would make case 1 wrong |

## The other questions

- **Case 2:** safe. The second DELETE goes to the same repo, and every way on from there needs the release.
- **Too early or for the wrong delete:** no. The day counts from the last open entry, a later DELETE is open again, and the chain is found by name with two matches refused. A system clock that jumped forward is the exception; both times are printed.
- **What is blocked:** this chain and all other scrubs, because of the holding lock. #384's marker stays in place and needs no change. A further session opens in both phases; the code has the case of a repo that is gone (742, 3210).

## Open finding

### 14. MEDIUM: no archive in case 1

If case 1 is wrong, issues go back with neither a wait nor an archive. **Fix:** when a DELETE without an answer is settled by case 1, keep a mark on the chain, so that `issue_transfer_back` archives and the 90 days apply. No wait, no root and no extra approval, only a few more reads per issue. Test 33 would then expect the archive. Without it, the owner accepts way 2 as described.
