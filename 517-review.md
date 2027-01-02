# Review of #517 (locked issues), by reading

Head `467aa7a3e7e914a60978dd4654bcd4ec74180ad0` on `e5fd0a5945629a0caf830a716b707dab90fe12b4`. Nothing was run: every statement below, the failing rows included, comes from reading.

**Verdict: not accepted yet.** One must-fix in the code (1), and existing rows that would fail (2). No new case that gets past rule 1 or 2 of #383 was found. The order of the steps is right.

## 1. Must fix: an issue stays unlocked and nobody is told, when `abort` ends the chain

An aborted chain has no later action, so its debts are never paid. `payLocks` writes a manual.md line only for an issue whose lock it tried in that call.

Case 1, two or more debts:

1. #1, #2 and #3 were locked. `abort` returned #1 and #2; their locks failed (rate limit) and stay owed. The chain is still live, so nothing is written to manual.md.
2. `abort` returns #3. That save ends the chain.
3. `payLocks` tries #1, gets a rate limit or a 403, writes the line for #1 and stops the loop (`break`).
4. #2 and #3 are unlocked on GitHub. They are not in `unlocked` of the answer and not in manual.md.

Case 2, a crash: the broker stops between the save that ends the chain and the lock. The chain is `aborted` with a debt. No action pays it, and no line names it.

Fix: write the manual.md lines for every debt still owed in the same save that ends the chain, and remove or answer a line once its lock is back. At the least, after the `break`, write a line for every debt left, and have the start-up or the next `pending` list debts of ended chains. `unlocked` in the answer should name every debt left, not only the ones tried.

Rows needed: three debts with a rate limit on the first at the end of the chain; a chain found `aborted` with a debt.

## 2. Must fix: existing rows that would fail from the extra read

`prepare` now reads the issue (`issueNodeById`) before every resend and every move back. A first move out has no extra read.

| Row | Why it fails |
| --- | --- |
| `scrub-one-action`, "abort: X's session is closed and Y's made live at every wait" | The table says `abort: { from: "identity#2" }`. The new wait `issueNodeById#1` lies before `identity#2` but after the operation is spent. The call runs to its end there, and the row expects "nothing was saved". The entry has to become `issueNodeById#1`. |
| `scrub-one-action`, "issue_transfer_back: X's session is closed and Y's made live at every wait" | The same with `issueNodeById#2`, which lies after the claim and before `identity#2`. |
| `scrub-move-retry`, "8: after a restart the next call looks first" | It expects the calls `["look", "send"]`; now they are `["look", "look", "send"]`. |

The behaviour in the first two is right: a move under way ends as if the session were still open. Only the tables are out of date. The `issue_transfer_back` entry is the same on `origin/next`, so **changing it needs the owner's yes to the exact line**. The `abort` entry on `origin/next` is `identity#1`; the 383b branch made it `identity#2`, so its change belongs with that one. The `scrub-move-retry` row belongs to the 383b branch.

One row keeps passing but loses its point: `scrub-abort-lookup`, "is sent again only after GitHub says the issue is in holding". It compares the first `issueNodeById` with the second `transferNode`. The first read is now `prepare`'s own, before the first request, so the row passes even without the look. It should compare a read between the two requests.

Rows with queued answers that were checked and should still pass: `scrub-move-retry` "1: back to the new repo, no answer, arrived" (the first answer goes to the action's own read, `prepare` then gets the default, which has no lock), and `scrub-actions` 640, 676, 693, 829 and 911 (an extra read gets the default, `undefined`, which means no lock). The other files use constant answers.

## 3. Should fix

**A. An unknown reason word blocks every reader, not only the move.** `lockIn` throws inside `issueNodeById`. So a word GitHub adds later also stops the looks for an open move, `issue_rebuild`, `holding_delete`, the check against recording twice, and root's `resolve`. Those need no lock. Let the read return the unknown word and refuse in `lockBeforeMove` and at the first read. The refusal should name the way out: unlock the issue or change its reason by hand, then run the action again.

**B. Root can be told the wrong number to lock.** `waiveLock` uses `debt.number ?? item`, and `owedLocks` prints the original number when `debt.number` is missing. A moved-back issue or a rebuilt copy has its number in the record (`landedNumber`), not in the debt. If the two differ, the text names another issue. `lockDue(chain, number, { rebuilt: true })` already decides where the issue is; both texts should use it (one function per decision).

**C. `relink lock` can undo "the newest reason wins".** Once the lock is back, its debt is gone. A later `relink lock` falls back to the snapshot's reason and overwrites the newer one.

## 4. Low

- `issue_transfer_back`, path "the issue had already landed" returns without `andLock`. The lock waits for the next move action or `finish`. `finish` does notice it.
- `session_status` and the refusals of a halted chain don't name owed locks. `finish` and `retire` do.
- docs/scrub.md says the session's length allows for issues the snapshot shows as locked. That holds only for a single open of a chain that already has a snapshot, so not for the usual first open and not for a batch draw. Say so.
- If the lock succeeds but removing the debt can't be saved, it is paid again later. That changes nothing unless a person unlocked the issue in between.

## 5. The builder's decisions

| Decision | Judgement |
| --- | --- |
| Failed lock read or unknown reason: nothing is sent | Right. The unknown word should be refused only by the move (3A). |
| Locked, but shown in an unexpected repo: refused | Right. The unlock goes by number, and there the number is another issue's. |
| Several returned with different reasons: none locked, manual.md, root waives | Right. A mix of locked and unlocked counts as different, so no issue that was never locked gets a lock. On an ended chain a waive isn't possible, but the line is there. |
| No lock on a halted chain or in another repo at the name | Right. |
| Both slots before the `pending:` save | Right. Nothing waits between the save and the request. If the save refuses, two slots are lost and nothing else. |
| Session length only at a single open | Acceptable. Correct the doc sentence. |

## 6. A crash or refusal between two steps

| Between | What is left | Paid? |
| --- | --- | --- |
| slots and the save | nothing | nothing owed |
| `pending:` save and entry | a pending record with the debt | the next call reads again and unlocks |
| entry and unlock | entry and debt, the issue still locked | the next call unlocks; locking a locked issue changes nothing |
| unlock and privacy look or send | an open move, the issue unlocked | the look finds it, and it is sent again without a new operation |
| send and answer | an open move | nothing is locked while the move is open |
| arrival saved and lock | the debt | the next move action or `finish`; **not if `abort` ended the chain (1)** |
| lock and removal of the debt | the debt | paid twice, harmless |

A refused or unsent first move out is undone and locked again in the same call. The chain is read again after the wait, so a halted chain gets neither an unlock nor a request.

## 7. Other points asked about

- **Never locked, then locked:** not found. A debt comes only from a lock that was read. `relink` follows the snapshot, as before.
- **Rules of #383:** the lock and unlock run inside the action, under its in-flight guard. `lockDue` gives nothing while a record is in holding or pending.
- **Rebuilt issues:** the copy is locked by `relink lock` or by `finish`, not earlier, as it is still written to. Right.
- **Write budget:** lock and unlock take slots of the pacer and no session operation. Right.
- **#536:** its search fits between the slots and the second read of the chain in `prepare`. Nothing has to move. For a locked issue the entry's time is already new when the unlock or the privacy look fails, so #536 has to put the earlier time back, as 536.md says.

## 8. Pod files

- `red-exempt.txt` exempts `^(TypeError|Error|ScrubRefusal)` for the whole new file. A row that is red for a wrong reason goes unnoticed. Name the rows and their exact errors.
- `red-pass-ok.txt`: the second row (halted during the wait) has no mutant. Add one that uses the chain read before the wait.
- No mutant for: unlock before the privacy look, save before unlock, both slots before the `pending:` save, the `break` in `payLocks`, the halt check in `payLocks`, root's `waive lock`.
- No targeted part has `scrub-never-sent`, `scrub-late-walk`, `scrub-late-transfers`, `scrub-late-abort`, `scrub-late-answers`, `scrub-late-delete-chain`, `scrub-session-text` or `scrub-graphql-schema`. The last one matters most, as the queries have new fields.

# Second reading, head `4242435b67909ff9b0256c3f2024c118c4ef0495`

Nothing was run. **The code, docs and existing rows are accepted. The pod files need two mutants fixed first.** No new case gets past rule 1 or 2 of #383.

## The findings

| Finding | Now |
| --- | --- |
| 1. Silent unlocked issues when `abort` ends the chain | Fixed. `writeChain` queues a line for every debt in the section that saves `aborted`, and the queued lines are saved in the state file with it. A rate limit or a crash after that leaves every issue named. A later line says which ones the broker locked after all. The answer's `unlocked` names every debt left. |
| 2. Existing rows | Fixed as described. **The `issue_transfer_back` line in `scrub-one-action` (`identity#2` to `issueNodeById#2`) still needs the owner's yes**; `existing-lines.txt` shows it correctly. |
| 3A. Unknown reason | Fixed. The read marks it, and only the move refuses, before anything is saved, spent or unlocked on a first move out. The text names the way out, also for a move that is open. |
| 3B. Wrong numbers | Fixed. `owedLock` takes the place from `lockDue`, for `waive`, `retire` and manual.md. |
| 3C. Newest reason | Fixed with `locks`. It is written by `paid`, checked by the parser and read by `lockOf` before the snapshot. |

## Must fix in the pod files: two mutants would survive

Both would turn the mutant parts red although the code is right.

1. **"the chain is read before the wait"** only replaces a comment with `const early = current();`. The code still uses the `chain` read after the wait, so nothing changes. It has to move `const chain = current();` to before the slots.
2. **"a halted chain is locked"**, and its row "locks nothing on a chain halted while the transfer ran". On a halted chain `abort` already fails when it saves the arrival, so `payLocks` is never called and the row passes with or without its halt check. A row that reaches the check: a first `issue_transfer_out` of a locked issue, where `transferIssueToHolding` halts the chain and then answers 422. The record is undone, `payLocks` runs and the lock is due.

The rest of the pod files is in order by reading: `src.patch` equals the diff of `src`, every mutant's old text occurs exactly once, `targeted6` has the eight missing files, and `red-exempt.txt` is narrow enough.

## Low

- `locks` is not cleared when a later move reads the issue as unlocked. If a person unlocked it after the broker locked it again, `relink lock` would lock it once more. The snapshot already behaves that way.
- In `service.ts` the comment of `LocksPaid` ("What a call put back…") now stands above `lockToTakeOff`.
