# Second review of #440 and #441

Commit `d5c38d5e1fddf681976c9be39d4c79fe590466fe`, base `6db693b960614835d17b0780ccc630b04069b9f6`. Done by reading only. No test, script, build or lint was run, so every statement about a test going red or a mutant surviving comes from reading. Line numbers are `src/scrub/service.ts` unless a file is named; "the test file" is `tests/scrub-one-action.test.vitest.mts`.

## Does something still get past A or B? NO

I found no sequence that runs two chain-changing actions at once on one repo, saves into another chain than the start chain, or sends to GitHub for a repo looked up again after a wait. Every later save goes through `resolveStartedScope` (3957), `resolveSentScope` (3997) or `startedChain` (3942), which compare scrub id, `oldId` and nonce. `resolveActionScope` reads the store itself and takes no state, so a later section can't use it by mistake.

Rule C is a different matter: see M1.

**Not accepted.** M1 and M2 have to be fixed. L1 to L7 can go in the same round.

## Must fix

### M1 (medium, rule C). A DELETE can be sent after its session was closed

Rule C: new writes need a live session. `docs/scrub.md` says the same of a closed session: "Anything further is refused."

1. The agent calls `repo_delete` with a valid code. `requireLiveSession` (about 5609) passes on the state read at the start.
2. The call waits in one of its reads, for example the destruction set.
3. The agent calls `session_close`. It is allowed, as it should be, and leaves the reservation pending.
4. The read ends. The `check` in `useApproval` (5757 to 5776) looks at the chain, the phase, the halt and `attempted`, not at the session. The code is used.
5. `sendDelete` reads four times, saves `attempted` (3026 to 3082, no session check either) and sends the DELETE.

The delete draw has the same gap once the item is marked: the last four reads run in `sendDelete`, and a session closed there no longer stops it. Before the mark, `sameGround` sees a closed session, but not one that ran out, because running out changes nothing in the chain.

The save goes to the right chain, so this isn't a YES. It was so before this change. But it is the one write that can't be undone, the rule and the new docs both say it doesn't happen, and the test file fixes it as wanted: `repo_delete: { from: "identity#1" }` in `MOVED` expects a closed session to end in a deleted repo.

**Fix:** pass the start session along. Check in `repo_delete`'s `check` that it is still live (same `openedAt`), so the refusal comes before the code is used, and check it again in the `attempted` save for both modes. After the DELETE nothing changes: `confirmed` is saved without a session. Rows: closed and run out, at each wait before `attempted`, for `repo_delete` and the draw; no DELETE sent, `attempted` still null. Change the two `MOVED` entries. If the owner wants the code alone to be enough, the docs have to say so instead.

`npm_ack` also goes on without a session (check at about 5868). It sends nothing to GitHub, so rule C doesn't cover it, but the docs sentence does. Same check, or name it in the docs.

### M2 (medium). One new test row should go red as written

`%s held in its GitHub call: every other action on the repo is refused`, holder `session_open`:

1. The holder waits in `readSnapshot`. Its reservation is on disk with `spentAt`.
2. The row's own action goes first: the same `session_open` again. It gets "already spent", as the row expects.
3. That refusal goes through `voidAndRefuse` (3524) to `voidReservation` (4804), which saves `reservation: null` and a new cooldown. It doesn't look at `running`.
4. The row then expects the file to be unchanged, and it isn't.

The code is right: `openConsume` (4496 to 4500) is built for this and the open goes on. The expectation is wrong. **Fix:** for this one pair compare the chains, not the whole file, and expect the reservation to be gone. Then let the holder end and check that the open succeeded; that is the part worth testing.

## Low

- **L1. The docs' list of calls that are never refused is not complete.** `reserve` of kind `open` never looks at the register (798 to 1080). That was decided earlier, because it saves only the reservation. But a continuation reserve made during a running action gives the user a code request whose `session_open` is then refused. Nothing is lost. Name it in the docs, or look by name there as the batch reserve does (1609).
- **L2. "Anything further is refused" is too broad in the docs.** A write whose op is already spent still goes out after `session_close`: a transfer back after its claim, any write waiting for its write slot. Say that a write already counted against the budget still goes out.
- **L3. `guarded` drops the error of its own look and runs the action without an entry** (606 to 614). The action then looks again for itself. If the first look refuses for two live sessions and one runs out before the second look, the action runs unheld. Both looks are in the same tick, so only the clock can do it. Fix: hand the found scope to the action, or refuse if the second look succeeds where the first didn't.
- **L4. A continuation that finds no chain at its first read skips the nonce check** (3543 to 3547 and about 3769), because `startNonce` is then undefined. A chain that appears during the reads would be opened. Fix: refuse at the first read when a continuation has no chain.
- **L5. `drawNpmAckStep` finds the chain by the start chain but saves by `item.id`** (3232 and 3245). If the two ids differ, nothing is saved and the call still answers "acked". The batch reserve makes them equal today. Same pattern in `npmAck` and `sendDelete`. Fix: compare with the found chain's `oldId`.
- **L6. The batch reserve looks at the register only at its start.** An action that starts during its reads isn't seen. It saves only a missing owner type, by nonce, so nothing is lost.
- **L7. The owner type save is skipped silently when the chain was replaced** (single reserve 1236, batch about 1885). The builder's table says so. Harmless.

## The earlier review's points

| Point | State |
|---|---|
| YES, sequences 1 to 3 | Closed in the code, one row each |
| M1, draw decides on old state | Closed: `sameGround` in both halts and in the compare-and-set |
| M2, `session_open` loses its code | Closed: looked at before the reads and again before the code; only the same reservation passes |
| M3, renamed repo held too late | Closed: state read again after the identity answer, then held by id |
| M4, tests | Mostly closed; what is left is under question 6 |
| L1 docs, L2 comment, L3 entry during the wait, L4 halted text | Closed, but see L1 and L2 above for the new docs text |

## Paths (question 1)

"Start chain" means scrub id, `oldId` and nonce are compared in the section that saves.

| Path | Entry held | Chain it saves to | Session needed | Verdict |
|---|---|---|---|---|
| `settings_snapshot`, `settings_diff`, `finish`, `restore_waive` | `guarded`, whole call | start chain | yes, at every save | right |
| `holding_labels`, `relink`, `issue_edit`, `comment_rebuild` | `guarded` | start chain: the spend is the last chain save | at the spend | right |
| `issue_transfer_out` | `guarded` | start chain | before sending yes, result no | right |
| `abort` | `guarded` | start chain, adoption and crash check included | before sending yes, result no | right |
| `repo_create` | `guarded` | start chain, halts included | before the POST, the quieting and the description yes, results no | right |
| `settings_restore`, `secret_access`, `dispatch` | `guarded` | start chain | at the spend; results no | right |
| transfer back, rebuild, placeholder create | `guarded` | start chain: claim, release, halt, adoption, result | at the claim and an adoption; result no | right |
| `placeholder_delete`, `holding_delete` | `guarded` | start chain | at the spend, the archive and a recovery; result no | right |
| Refunds, `undoTransferRecord` | in the action | start chain and its own session | no | right |
| `repo_delete` | `byReservation`, before the first read | start chain | only at the first read | **M1** |
| `npm_ack` | `byReservation` | start chain | only at the first read | M1, last paragraph |
| `reserve` delete, npm_ack | by name, then by id | start chain as read after the identity answer | no | right |
| `reserve` batch | look only | owner type, by nonce | no | L6 |
| `reserve` open | none | no chain | no | L1 |
| `session_open` | from its first save to the end; looked at twice before | start chain by nonce, or a new one | opens it | right, L4 |
| `batch_draw` up to the mark | looked at before the reads, before each halt and in the compare-and-set | grant and halt, only on unchanged ground | closed yes, run out no | right, M1 for the delete |
| `batch_draw` open step | from the mark to the end | the chain it made | none yet | right |
| `batch_draw` delete step | same | start chain | no | **M1** |
| `batch_draw` npm_ack step | same | start chain found, saved by item id | no | L5 |
| `batch_approve`, `batch_cancel`, `cancel` | never | no chain | no | right |
| `session_close` | never | start chain, the session it read | that one | right |
| `lock_release` | never | the lock only; looks again for unfinished chains | no | right |
| Root's commands | outside the daemon | file signature; the daemon's next save compares the nonce | no | right |

- **Moved, reopened:** `openedAt` tells sessions apart. In the daemon a new session on X can't start while the entry is held.
- **Reset, retired, replaced, gone to another scrub:** refused, and the text says nothing was saved or recorded.
- **Imported state:** an older copy of the same chain has the same nonce, so a sent result is saved into it. That is right: it is the same chain.
- **Repo recreated with a new id:** the key is `oldId`, and each write compares the live id first.
- **Between calls:** a reservation or grant holds no nonce, so a chain replaced between the reserve and the code is used. Only root can do that, and the builder's table names it.

## The register (question 2)

Always keyed by `oldId`. Every entry is given back in a `finally`, and each caller gives back only its own. `session_open` and the draw take theirs right after a successful save, with nothing in between that can fail in practice. The way out never takes it. A restart clears it. I found no entry that stays held.

## Start scope (question 3)

It can't be left out: `start` and `done` are required arguments, and `resolveActionScope` no longer accepts a state. It can be stale only in fields nobody decides on: the sections take phase, claim, `nextNumber`, budget and records from the fresh chain. `startNonce` is the one place where "undefined" compiles and switches a check off (L4).

## The builder's four differences (question 4)

1. **The archive in `holding_delete` needs the live session: right.** The archive is saved before the DELETE (9146), so a refusal there means nothing was deleted. The issue stays in holding and the record stays `rebuilt-pending`; the next session repeats it. The spent op is lost with the closed session. Once the DELETE is sent, the archive already exists.
2. **Closing the session during a draw's reads refuses the draw: right.** A draw has no code, and the item stays ready until the grant ends. A delete draw then needs a new session on the chain.
3. **Actions on a reservation or grant go on after `session_close`:** right for a reserve, which only reserves. Right for an open draw, which has no session yet. Acceptable for `npm_ack` if the docs say so. **Not right for the DELETE: M1.**
4. **Some replaced-chain rows by reading only:** acceptable for the adoptions and recoveries, because they go through the same function as tested rows. Not enough for the `npm_ack` draw and `undoTransferRecord`, which have their own code. Add those two rows.

## Too strict? (question 5)

- **GitHub did something and nothing is recorded:** only if the chain was replaced or halted from outside the daemon meanwhile. The text says it isn't recorded. Inside the daemon nothing can halt a held chain.
- **`repo_create` after `session_close`:** the new repo is recorded and the quieting is refused. A continuation and another `repo_create` finish it. Until then Actions is on in an empty private repo.
- **Stuck states:** none found. A long restore keeps the repo busy after `session_close`, and a new `session_open` waits for it with its code unused.

## Tests (question 6)

- **All actions from the code's list:** yes, the table is compared with `SCRUB_ACTIONS`. But `reserve` has no call of kind `open` and gives no reason. Add it with its reason (L1).
- **Every wait:** yes for the actions with a holder. The waits come from an undisturbed run, so a new GitHub call is picked up by itself. Waits for a write slot are not covered.
- **Byte for byte:** yes for Y in every row. X is compared without its sessions, nonce and accepted steps, so a refund or spend that goes wrong in X's budget is not seen there.
- **Red by reading:** the `session_open` holder row (M2). I found no other. The rows that park at the last wait depend on the order of GitHub calls, which I followed for the walk, `repo_create`, `abort` and the deletes, not for every restore kind.

Mutants that survive:

- the nonce check removed in `drawNpmAckStep`, `undoTransferRecord`, `session_close`, `releaseClaim`, `haltChain` or `haltCreate`
- the halt check removed in `resolveSentScope`
- a session check added to or left out of `repo_delete` (the table expects it to be missing, M1)
- the entry in the draw taken before the save instead of after it, with a failing save
- `guarded` running without an entry when its own look fails (L3)
- a continuation without a chain at its first read (L4)

These are caught: `resolveStartedScope` without the session, `openedAt`, halt or nonce check; a look left out before either halt or the mark; `npm_ack` or an open draw that only looks; the entry kept during the wait for the code's time step; `lock_release` without its second look.

## Test lines, texts, commits (question 7)

- Of the files on `origin/next` (as last fetched), this change touches only `tests/scrub-walk.test.vitest.mts` line 1642, as agreed. The other changed line, in `tests/scrub-delete-send.test.vitest.mts`, is in a file that isn't on `origin/next`.
- No existing test looks for one of the replaced texts, as far as a search shows.
- Texts and docs are plain. Not true as they stand: "Anything further is refused" (M1, L2) and the list of calls never refused (L1).
- No private repo names or hosts in the diff. The four commits are conventional and signed.

## The next two PRs

Nothing from F3 to F6, F9 or the late-answer findings gets worse. Results saved without a session go only to the start chain, and the register makes overlapping calls in the daemon rarer. M1 is separate from them.
