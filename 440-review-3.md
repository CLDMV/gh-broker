# Third review of #440 and #441

Commit `57955995812d6325d7210af08dd1ec4491137c95`, base `6db693b960614835d17b0780ccc630b04069b9f6`. Issues [#440](https://github.com/CLDMV/gh-broker/issues/440) and [#441](https://github.com/CLDMV/gh-broker/issues/441). Done by reading only: no test, script, build or lint was run. Every statement about a test going red or a mutant surviving comes from reading. Line numbers are `src/scrub/service.ts` unless a file is named.

## Does something get past A or B? NO

I found no sequence that runs two chain-changing actions at once on one repo, saves into another chain than the start chain, or sends to GitHub for a repo looked up again after a wait. Rule C holds too: the DELETE goes out only after a save that saw the start session live.

**Accepted.** Nothing below blocks the merge. No test of this version has run yet, so the merge still needs a green CI run.

## Findings

All are low, and each can be its own issue.

### L1. A delete or npm_ack draw is used up when its session ran out during its reads

The session is checked only against the first read (`preNow`). The mark at 2720 calls `sameGround`, which compares the chain's JSON. A closed session changes that JSON, a session that ran out does not.

1. A `delete` item is ready and the session has a few seconds left. A draw has no reservation, so nothing keeps the session alive.
2. `batch_draw` passes its live-session check, then reads the issues, npm, the owner list and the destruction set, and waits for a write slot (2681).
3. The session runs out.
4. The mark passes and the item is saved as `drawn`.
5. `sendDelete` reads four times, and its save refuses: "closed or ran out". No DELETE is sent, which is right.
6. The item is used up. The repo now needs a reservation and a code of its own.

The refusal could have come before the mark, with the item still ready. The `npm_ack` draw has the same gap.

**Fix:** for `delete` and `npm_ack`, call `startSessionLive` in the section at 2720, before the save. **Test:** in the "run out" rows for the two draws, at each wait before the mark, expect the item to be `ready`. The rows accept a used-up item today.

### L2. After a closed session the user can be asked for a code that can't be used, and no text says how to go on

1. The session on X is closed while the chain is in `moved-out`.
2. `reserve` of kind `delete` succeeds, because it doesn't look at the session. The user reads the list and gives a code.
3. `repo_delete` refuses at 5541: "the chain has no live session — a delete or ack consumes against one; the pending reservation keeps it alive". The second half is not true for a closed session (`sessionLiveUntil` returns 0 for it).
4. The code was not checked, but the reservation stays pending and holds the one slot for every agent until it expires or is cancelled.

The same happens after the refusals in `sendDelete`: "reserve the delete again" is not enough when the session is closed. This isn't a dead end. `cancel`, wait for the slot and the cooldown, reserve a continuation, `session_open`, then reserve the delete. The gap was there before this change, but closing a session during a delete now leads into it.

**Fix:** refuse the `delete` and `npm_ack` reserve when the last session is closed. In the refusals at 5541, 3075, 3255, 5807 and 5929, say that a continuation session has to be opened first.

### L3. A code given shortly before the expiry can be lost

A pending delete reservation keeps an expired session live, but only until the reservation's own expiry (`keepAliveUntil`).

1. The session's own time is over and the pending reservation keeps it live.
2. The code is accepted seconds before the reservation expires.
3. The four last reads pass the expiry. The call keeps its reservation (`running`), but the session is over.
4. The save refuses. The code is used and nothing was deleted.

It fails on the safe side. But `docs/scrub.md` line 210 says a call whose code was accepted keeps its reservation past the expiry, which reads as if the delete still goes through.

**Fix:** either let a reservation in `running` keep the session live until the call ends, or say in line 210 that the session doesn't last past the expiry. The first is a rule for the owner.

### L4. One check has no test: the nonce in the reserve's last section

Removing `chain2.nonce !== chain.nonce` at 1459 turns no row red. In the "replaced under its name" row for `reserve`, the save then writes `npmProvenance: false` over `false` and the same `delete`, so the chain stays byte for byte the same, and the row doesn't look at the outcome. The builder's table names that row as the proof.

**Fix:** expect `/vanished while the reserve ran/` and no reservation for the waits after `identity#1`.

### L5. Docs and comments

- `docs/scrub.md` line 216, "How a delete is sent", lists what the last save checks. The start session is missing.
- 5525 to 5528: the comment of `requireLiveSession` now stands above `startSessionLive`, in front of that function's own comment.

## The earlier review's points

| Point | State |
|---|---|
| M1, DELETE after a closed session | Closed. Checked before the code, again after it, and in the save of `attempted`, for `repo_delete` and the draw. `npm_ack` and its draw too. `confirmed` is saved without a session |
| M2, row that would go red | Closed. The pair is skipped in the table and has its own test, which also lets the open finish |
| L1 docs, `reserve` of kind `open` | Closed in the docs, with a table entry and a test |
| L2 docs, "Anything further is refused" | Closed. Counted writes and started loops are named |
| L3, `guarded` without an entry | Closed. The refusal of the first look is repeated by the action |
| L4, continuation without a chain | Closed. Refused before any read. The lookup by `oldId` is right after a recreate too, because the reserve stores the chain's old id |
| L5, saved by the approval's id | Closed in all three places, one test each |
| L6, L7 | Unchanged, by decision |
| Surviving mutants | All closed: a row each for the `npm_ack` draw, `undoTransferRecord`, `session_close`, `releaseClaim`, `haltChain`, `haltCreate`, the halt in `resolveSentScope`, the failing mark, the refused look and the missing chain |

## Paths (question 1)

"Start chain" means scrub id, `oldId` and nonce are compared in the section that saves.

| Path | Entry held | Chain it saves to | Session | Verdict |
|---|---|---|---|---|
| The 19 actions in a session | `guarded`, whole call | start chain | live before new work; not needed for a result | right |
| Their refunds and `undoTransferRecord` | in the action | start chain and its own session | not needed | right |
| `repo_delete` | by the reservation's repo id, whole call | start chain | first look, before the code, after it, and in the save of `attempted` | right; L3 |
| `npm_ack` | same | start chain | first look, before and after the code | right |
| `batch_draw` up to the mark | looked at before the reads, before both halts and at the mark | grant and halt, only on unchanged ground | closed is seen, run out is not | L1 |
| `batch_draw`: `delete`, `npm_ack` | from the mark to the end | start chain | in the save | right |
| `batch_draw`: `open` | from the mark to the end | the chain it made | none exists yet | right |
| `session_open` | from its first save to the end | start chain by nonce, or a new one | opens it | right |
| `reserve` of `delete`, `npm_ack` | by name, then by id | start chain as read after GitHub's answer | not looked at | L2, L4 |
| `reserve` of `open`, `batch` | none; the batch looks once | the reservation; the batch also an empty owner type | none | by decision |
| `batch_approve`, `batch_cancel`, `cancel` | never | no chain | none | right |
| `session_close` | never | start chain, the session it read | that one | right |
| `lock_release` | never | the lock, after a second look for unfinished chains | none | right |
| Root's commands | outside the daemon | file signature; the daemon's next save compares the nonce | none | right |

- **Closed, run out, reopened, moved to another repo:** `openedAt` and the start chain tell them apart. A run-out session is judged by the store's clock floor, so a clock set back doesn't revive it.
- **Reset, retired, replaced, gone to another scrub:** refused with a text, except the owner type (by decision).
- **Imported:** an older copy of the same chain has the same nonce and takes the result. It is the same chain.
- **Two calls in one tick:** look and entry are one synchronous step.

## The delete (question 2)

- **After the last session check** there is no GitHub read, write slot or sleep. The crash point resolves at once in production, and the request is built directly.
- **A code used and then refused:** only for changes during the four last reads, which have to come after the code. L3 is the one case that could be avoided.
- **After the request:** every outcome is recorded. Confirmed, or left as `attempted` with a text that gives the next step. If the chain was replaced by root meanwhile, the text says nothing was recorded.

## Held entries and the way out (question 3)

Every entry is given back in a `finally`, by the call that took it, and a restart clears them all. All 19 `guarded` actions are async and look before their first wait, so `refusedLook` can't stay set. A chain whose session ended can always be continued with a new session, or aborted from one. The texts don't say so: L2.

## Too strict (question 4)

No. An ordinary scrub, one repo after another and an approved list all work as before. The new refusals need a second call on the same repo, or a session that ended.

## Tests (question 5)

- **Red as written:** none found. I followed the new rows, the changed lines, and the existing delete, open and batch tests that move the clock or change the state during a call.
- **Surviving mutants:** L4, and a missing session check at the mark (L1). The nonce check on the owner type also has no test; it is harmless.

## Lines, texts, commits (question 6)

- Of the files on `origin/next` (as last fetched), only `tests/scrub-walk.test.vitest.mts` line 1642 changes. `tests/scrub-delete-send.test.vitest.mts` also has one changed line, and it isn't on `origin/next`.
- The docs are plain. What isn't complete is in L3 and L5.
- The six commits are conventional. No private repo names, hosts or addresses in the diff.

## The next two PRs

Nothing from F3 to F6, F9 or the late answers from GitHub gets worse.
