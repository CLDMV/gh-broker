# Second review of #383's second part

Head `5e954a908bd6637416a8dacfa5a9c2bc52a9b54f`, base `e0ba0bf8b52782432beb04105c909d2cf4d10e3b`. Done by reading. No test, build or script of the PR was run. Statements about what a row does come from following it through the code by hand.

**1: YES, one case. Not accepted.**

## 1. Does anything get past the rules?

### YES: `issue_transfer_out` while a move back is open

`issueTransferOut` (service.ts 5442) asks only `adoptPendingRecords`, and that looks only at `pending:` records, which are moves out. It never asks `moveWaits` about a move back. But what it finds in the old repo is exactly what the open move decides.

1. `abort` sends issue #1 back and gets no answer. #1 stays `in-holding` under `node-1`, with an entry in `transfers`.
2. The move arrives. #1 is in the old repo again.
3. `issue_transfer_out` runs (it is allowed in `moved-out`). It finds #1 as the lowest issue, records it and moves it to holding a second time. Nothing checks that #1 already has a record.
4. If GitHub gave the issue a new node id (the code's own comment at 5535 says it can), the chain now has two `in-holding` records for #1 and holding has one issue.

What follows:

- `recordedInHolding` is one too high, so the count of #408 misses one late issue.
- After 10 minutes the delete goes through. Then the walk takes the first record of #1, the dead one. `issue_transfer_back` is refused by GitHub each time. `issue_rebuild` marks the dead record `rebuilt-pending`, and `holding_delete` then says there is nothing to delete.
- `finish` refuses for good. Only `retire` is left, after the repo was already deleted. No text is lost, it is in holding.

Fix: `issue_transfer_out` asks `moveWaits(chain, "repo", ...)` first. Waiting alone is not enough, because the same happens after the 10 minutes when the move arrived and only its answer was lost. So it must also refuse to take an issue whose original number already has an `in-holding` record, and say so. If #386 settles that record (its step 7), the refusal can point there.

The table calls this pair allowed. Its row has an old repo with no issues, so nothing is ever moved and it can't see this.

### For the owner: the 10 minutes

A move counts as unanswered for 10 minutes only. After that dependent steps run although GitHub never answered. That is what 383.md says, but it is not the literal rule 2. See question 2 for the cost.

### Known limit, not written down: a clock that was ahead

`unanswered` treats every DELETE up to `deleteCleared` as released. If root releases while the clock is ahead and the clock is then set right, a DELETE sent afterwards has an earlier time and counts as released at once. `abort` and `repo_create` would then run with it open. 383.md leaves this to #400. The docs name the clock only for entries that look younger and for waits that end early. Either write it down, or drop a `deleteCleared` that is not before the new DELETE's time when that DELETE is saved.

### What was checked and holds

| Pair | Result |
| --- | --- |
| Walk actions, `settings_restore`, `dispatch`, `finish` with an open DELETE | Hold. They need a proven create. The only way there is `repo_create`, which asks before it adopts or creates |
| `npm_ack` and `reserve npm_ack` with an open move | Independent. They save an acknowledgement about packages |
| `finish` with an open move | Refuses by itself: every record must be `transferred-back` or `rebuilt` |
| `holding_delete` with an open move back of that issue | Not reachable. It needs `rebuilt-pending`, and the rebuild waits. It also reads which repo the issue is in |
| `issue_transfer_out` with an open DELETE | Fine: it takes issues out of the repo at risk |
| `abort` again with its own move back open | Depends on it, but sends the same issue to the same place. Harmless. If the first one arrived, GitHub refuses the second, and #386 settles it |
| `placeholder_create` with an open move | Refuses a number that has a record |
| A new chain in the same scrub, or a new scrub, for the same repo | Takes over open DELETEs by id and by name. Moves are not taken over, but `retire` waits for them |
| `retire`, then `lock_release` or `lock-clear` | Holding must be empty. A move that lands later counts as extra in the next scrub |
| Restart | All entries are on disk |
| `reset`, `import` | `reset` warns. `import` can't know. Both are in the docs |
| Two actions at once | Every action goes through #440's register. Nothing in this PR goes around it |

## 2. The builder's open points

**A move back that lands after 10 minutes.** The two nets named do not cover this one. The count of holding is only read before a delete of the repo, and it lets "fewer" pass. The archive is written only for a chain with a `deleteSent`. What does catch it:

- `holding_delete` reads where the original is and refuses when it is not in holding. If it ran before the move landed, the original is gone and the move can no longer land.
- The next number is checked before it is used, and a foreign issue there halts the chain.

So it is noticed, but not prevented. The cost when GitHub takes longer: the uncleaned original is in the new repo beside the cleaned one, until a person deletes it. The numbers behind it shift by one. `holding_delete` for that issue then can't succeed, so the chain can't finish.

In `abort` the cost is different. A move back that lands between the last reads and the DELETE goes with the repo, and without a `deleteSent` there is no archive. The window is seconds, and a repo can be restored for 90 days.

**Is the operator told? No.** "What stays unprotected" in docs/scrub.md speaks of DELETEs only. The refusal says "Run this again after ...", which reads as if it were safe then. Must be added, with what to do: look for the original in the new repo before making it public, and delete it by hand.

**Walk actions ignore open DELETEs because `repo_create` waits.** True on every path in this version. A chain written by an older version has no entries, which 383.md states.

## 3. The earlier findings

| Finding | State |
| --- | --- |
| YES 1, rebuild over an open move back | Done, for 10 minutes. `resolve claim` waits too |
| YES 2, taken-over DELETE | Half done. `abort` and the reserve are right. `resolve <chain> delete` is not, see must-fix 2 |
| Must-fix 1, library boundary | Done |
| 2, holding text over all chains | Done |
| 3, where the issue is | Done, only for a chain with a `deleteSent`. The rest is #386 |
| 4, `answerStatus` | Done |
| 5, harness lines | Done, the helper is a file of its own |
| 6, `abort`'s manual.md line | Done. After a refused and refunded move the line can come twice. Harmless |
| 7, texts | Done |
| 8, failed save after a refusal | Done |
| 9, entry left after an adoption | Done through the record: a `transferred-back` issue no longer counts. Old entries go with the next move |
| 10, `reset` and docs | Done |
| 11, audit log count | Done |
| F7, `abort`'s save | Done. The result goes to the chain it started on, and the entry goes in the same save |

## 4. One function per rule

"What is still open" is decided only in `unanswered`, in the CLI too. Two leftovers:

- **"This chain is kept 90 days" is decided twice:** `store.ts` 503 decides it, and `service.ts` 729 decides it again for the audit line, matched by name. Let `prune` return the days it used. Must fix under the new rule, a few lines.
- `(deleteSent ?? []).length > 0` as "a DELETE was once unanswered" stands in seven more places. It is one question (archive first, write the late line). A small named function would do. Low.

`claimStale` is a different question and can stay.

## 5. Ways out

No circle found. Not right:

- `resolve <chain> delete` with the repo gone through an earlier scrub's DELETE: see must-fix 2.
- `repo_delete` with an open move says "Run this again after ...", but the refusal has voided the reservation. It must say to reserve the delete again. The table hides this: its way out quietly makes a new reservation.

## 6. Changed existing lines

14 lines, all of them only add `response` to a hand-made error. Each is needed: without it the text under test would say that GitHub did not answer. The builder is right. Accepting a bare status would bring back #435, because Octokit's own network error also carries a bare status, 500.

## 7. Rows, mutants, scripts

**A red row at this head:** `resolve delete with an open taken-over delete, repo gone`. The table expects the "earlier scrub" text one minute after the DELETE. `resolveDelete` checks the day before it reads the repo, so it answers "The last delete without an answer was sent at ...". The row is right and the code is wrong. The separate test for this uses an entry 48 hours old and does not see it.

**Rows that prove nothing.** An allowed row only compares with the same chain without the entry. It never checks that this control succeeds.

- `session_open`, all five: its state has no chain, so no open request is ever set.
- `finish` with either move: the control refuses because of the unsettled record.
- `issue_transfer_out` with a move back: the old repo is empty (see the YES).

The table should state for each allowed pair how the control ends, "ok" or which refusal.

**"Every one of root's commands" is not true.** Missing: `lock-clear`, `reset`, `import`, `batch-revoke`, `resolve --adopted`, `resume --after-squat` and `--after-batch`. The test's name says they are covered, but it only compares the agent's actions with the code's list.

**Mutants:** 65. Each old text occurs exactly once, and none was found that can't load or can't die. A mutant is missing for `resolveDelete`'s order.

**Scripts:** the source sum matches this tree, `src.patch` equals the source diff, the halves are 0 to 31 and 32 to 64, and the targeted files run first. With the red row the full run ends "bad".

## 8. Texts and docs

- **Untrue:** "Only one of `repo_delete`, `abort`, `issue_transfer_out`, `repo_create` and a delete draw runs per repo at a time". Since #440 it is every action, and the same page says so further up. Delete the sentence and keep the one about `cancel`.
- Missing: the late move back, and the clock that was ahead (questions 1 and 2).
- `deleteSent`, `deleteCleared` and `movedBack` are camelCase names an operator reads in docs/scrub.md. They are fields of the state file, not something to type. The page can say "the DELETEs it sent" and "the release" instead. Low.
- Otherwise neutral and true. No real names or addresses found.

**"Resolves #383, #408, #435"** holds without #394, which is about sessions and has its own PR. It holds only once the must-fix list is done.

## Must fix

1. `issue_transfer_out` with an open move back, and an issue that already has an `in-holding` record (the YES). With a row whose old repo has that issue.
2. `resolve <chain> delete`: read the repo before the day check, so that a repo gone through an earlier scrub's DELETE is named at once. Today root is told to wait a day and to check that the page shows the repo.
3. The table: controls stated, `session_open` with a chain, root's other commands or an honest name.
4. The docs: the stale sentence, the late move back, the clock.
5. The 90 days decided in one place.
6. `repo_delete`'s text: reserve again.
