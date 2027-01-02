# Row 14 (#536, piece 5), the search right before a move back: review of 9b7029bc

Verdict: **the logic is right, one must, in a text.** No way was found by which an issue with a hit, an unreadable one or one searched for another list is sent into the recreated repo. Read only, nothing was run. Lines without a file name are `src/scrub/service.ts` at 9b7029bc.

## Must

**M1. "Write it again" is also said where the issue may not be in the holding repo any more, and after two failed reads.** `search.ts` 166 (`keptBack`), from 114 to 116 (`entryAfter`).
- `unreadable` covers four things: something in the text can't be read (right), GitHub shows no issue there, the issue is in another repo, and a read that failed twice.
- After a move GitHub answers the old id with NOT_FOUND. An issue somebody moved by hand therefore gets "Write it again with issue_rebuild". The check at 11638 lets a missing node through. `issue_rebuild` doesn't look whether the original is still in holding, so the result is a copy beside the original with its old versions. That is what #536 is there to prevent.
- For the failed read, one failure can come from an earlier `issue_search`: `failed.calls` is shared. The first 502 in this call then already leads to the advice, and a rebuild can't be undone.
- Smallest fix, text only: the rebuild sentence stands only where the read was complete and something in it can't be read (`read.is === "unreadable"`). For the other three: `Run issue_transfer_back again. If this stays, look where the issue is before you write it again.` `clearance` knows `read.is`, so `Clearance` needs one more flag, or `again` as the answer.

## Shoulds

**S1. Ask for the chain once more after the look** (question 1). At 5974, behind `destination = dest.fullName`, for both directions: call `current()`, inside the same `try`. Details below.

**S2. An open move that can't be read whole gets no way on.** `search.ts` 166: for an open move the text ends after the reason. Add "Run issue_transfer_back again."

**S3. The way by hand for an open move doesn't fit a hit that is only in an earlier version.** `search.ts` 175: "takes it out … and deletes the earlier version that the edit leaves behind". Nothing has to be edited there. Use the sentence of the other branch: "A person deletes that version in the holding repo".

**S4. A failed take-back can be told twice, or wrongly.** 5978 takes the entry back and adds the failure to the error. The callers then take it back again (11668, 8208) and add their own result. If the first save fails and the second works, the text still says that the entry couldn't be taken back. Fix: add nothing at 5978 for a first request, whose caller does it anyway, or let the callers skip it for `unsent`.

**S5. Known gap, no change here: a crash during the search.** The claim is saved, no entry is, and nothing was sent. Once the claim is stale, `openMoves` counts the move as open. With a hit the text says "got no answer", and `issue_rebuild` refuses until row 25. Row 25 should cover a claim without an entry too, and its hour can't count from a request there.

## The questions

**1. Which order is right?** The design's: the save as step 4, then unlock, look, send. The entry has to stand before anything about the issue changes, and with one order for all moves there is one place that takes it back.

What was lost is smaller than it looks:
- **Halt:** the old save after the look didn't ask for a halt either (`changeStartedChain` asks only whether the chain is open). So nothing changes.
- **A chain that has ended or was replaced:** the old save stopped the request for an unlocked issue, the new order doesn't.
- **Who can do that during the look?** Every action of the session holds the chain's entry (`guarded`), `abort` included, and root's commands refuse while a call runs. Only `session_close` takes no entry. I found no way today to halt or end the chain in that moment.

It is still worth one line: the protection then doesn't hang on every later caller taking the entry. `current()` is a synchronous read, so nothing waits between it and the send. It asks for halt, end and replacement. It doesn't ask for the session, and the old code didn't either.

Given back when it throws: the entry (or its earlier time) at 5978, then claim and op by the caller. On a halted chain the op stays counted, as everywhere. The lock's debt stays. The slot is gone.

**2. Can one be sent anyway?** No.
- `transferNode` is called in one place (5981), behind `prepare`. First request, repeat and later call all go through it, and each reads and searches afresh.
- Only a result this read made clears (`result !== was.result`). A saved "clear" never does.
- The list is the approved one, its file is checked against the approved print, and its id is compared again in the save.
- `abort` moves only into the original, before a confirmed delete. `intoRecreated` and `backRepoId` ask the same field, so destination and search can't disagree.
- A list sent after the move was opened is taken, because the chain is read after the slots.
- **Edits:** between search and send stand one save, the unlock of a locked issue and one read of the repo. No slot, no wait. The look at the repo is needed for the send, so the window can't get smaller without giving up the design's order.

**3. Does the saved entry replace a better result?** No. A hit or "clear" comes only from a whole read. An unreadable or failed read stands beside the old result, and lower counts wait in `lower`. After a new list nothing is saved. A stop at GitHub's limit (`smallest: false`) leaves the entry as it was.

**4. What is given back**

| Fails at | Entry | Claim, op | Lock's debt | Slot |
|---|---|---|---|---|
| lock read, slots | never saved | back, by `neverSent` | as before | none, or used |
| search, new list, lock that shows up | never saved; the search result is | back | as before | used |
| the save's own check (halt, session) | never saved, no result either | back; the op stays counted on a halt | as before | used |
| unlock, look | back to the earlier one, at 5978 | back | stays owed | used |
| request refused | back, by the caller | back | stays owed | used |
| open move, any step before the send | the earlier time | nothing spent, nothing back | as before, or owed | used |

Right in every row, apart from the text in S4.

**5. Listed words.** None in the new texts. They hold the number, the count, the kind of place and `why`. All of `why` comes from fixed sentences in `history.ts` and `rest.ts` with field names, never a value or a text of GitHub's. The state holds positions and counts. `printable` isn't needed for this piece. GitHub's own text can still come in through the unlock, the look and the transfer, as before this branch. That belongs to row 16, for all calls at once.

**6. One function per question.** `usableList`, `whichRepo` and `intoRecreated` are right. Still answered twice: "when is the second read due" (cut 3), and what the places are called (cut 1).

## Cuts, about 20 lines, which brings it under 160

1. **`PLACE_NAMES`** (`search.ts` 151, about 10 lines). `issue_search` and the lines for `manual.md` print the kinds as they are ("in: earlier comment, title"). Do the same here. One wording, and the reader finds the same words in both answers.
2. **`NotClear`, its branch in `neverSent` and half of `keptBack`'s heads** (320, 6830, 5948, about 8 lines). `neverSent` already says "the transfer back of #1 was not sent: … — the op is refunded". Let `keptBack` give only the reason and the way, throw a plain `ScrubRefusal`, and keep the message of any `ScrubRefusal` for `held`. A halt during a repeat is then named too, and the repeat's text no longer says three times that there was no answer.
3. **When the second read is due** (`search.ts` 145 and 234, 2 to 3 lines): one `dueAt(was, target, lower)` for both.
4. The default value of `judge` in `markTransfer`: make it optional and call it with `?.`.

`move.at !== undefined ||` at 6005 looks superfluous and isn't: a move that is open only through a stale claim has no entry.

## The rows

`red-table.txt` is empty, so there is no record of a red run. What follows is from reading.

- **The four that pass on the old source are right as guards.** Three say "not searched". "keeps its earlier time when the last look fails" guards the new taking back, because the old code saved only after the look. The three have mutants. The one for the taking back ("the earlier time is not put back") is aimed at the unlock row only, so aim it at this row too.
- **"refuses a second call for the same issue" doesn't prove anything of this piece.** It is red without the source only because the search is never called there. With it, the second call is stopped by the chain's entry, which was there before. Drop it, or name it as a guard.
- **"sends and saves nothing on a chain halted meanwhile"** and the one with the session are red because the old source moves without a search. Their reason is proven only by the mutants. The session has one; the halt needs one of its own, as the check for both is one call.
- All others fail for their reason.

**Missing:**
- First move, **unlocked**, last look fails: no entry left, claim and op back. This is new at stake, because the entry is now saved before the look.
- First move, locked, last look fails: entry gone, debt stays, claim and op back.
- After S1: the chain ends during the look, nothing is sent, once out and once back.
- M1: GitHub shows no issue, the issue is in another repo, and a failed read after a failure saved by `issue_search`: none says "issue_rebuild".
- GitHub's limit during the search: nothing sent, the saved entry is unchanged, op back.
- The save itself fails: nothing sent, op back or named as counted.
