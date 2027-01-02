# Review: `hand-over` (ORDER row 3b, #555)

Worktree `handover`, head `6dc0de905997a05698abed83c60f421077f297d0`, four signed commits on `59f54543`, tree clean. Design: [by-hand-on-server.md](by-hand-on-server.md), part 1 and the notes at its end. By reading only; nothing was run.

**Result: not accepted yet, two must-fixes. Both are small.** The save itself, the marks, the marker and the end of the old key are right.

## Must fix

- **M1. The key passes as its own hash.** The help makes the key with `od -tx1`: 64 lowercase hex digits, exactly the form `--key` accepts. If an agent passes on the key instead of the hash, the command takes it: the key then stands in an argument and as `tokenHash` in the state, and nobody can use the scrub, since the broker compares the hash of what the agent sends. The refusal "never the key" can't fire for a key made by our own recipe. This was in my design. Fix: the recipe makes a key of another form, `head -c 32 /dev/urandom | base64 | tr -d '\n'` (44 characters, ends with `=`). The refusal adds that a key given by mistake is in the shell's history and sudo's log, so a new one is needed. *Row:* run the recipe out of the action's description, take the file's content as `--key`: refused, not repeated, state unchanged; its SHA-256 is accepted.
- **M2. Two scrubs with one key.** An agent has a first opening reserved under a new scrub id with key K. Root then hands scrub-1 over to K's hash; `hand-over` sees only the keys of scrubs, not that of the waiting reservation. `openSection` (4884) compares the key only for a scrub that exists, so `session_open` registers a second scrub with K. `stateLockRefusal` leaves out scrubs of the same key, so both can hold the holding lock, and every search by key finds only the first. `batch_approve` has the check and a row, the single opening has neither. Fix in `openSection`: where no scrub exists, `heldBy(state.scrubs, r2.tokenHash)`, as at 3110. *Row:* the batch row's twin with `session_open`: refused, no code checked, one scrub in the state.

## Should fix

- **S1. The second hand-over hides the first.** After a mistyped hash the command is run again, and each chain then says `Handed over from agent-b to agent-b`; agent-a is gone from every later approval. Keep the earlier `from` while the user stays the same. With a new key for the same user only, the line should say that: `Given a new key by root on …`.
- **S2. An unreadable deployed version counts as fine.** `versionWarning` returns nothing when there is no deployed version to read. Here that has to refuse: it is the case the check is for.
- **S3. Times in the question are UTC in ISO form.** The approval's line uses `pacificStamp`; the question should too ("LIVE until", "Last action").
- **S4. A row for a draw that is reading.** Hand over while a `batch_draw` of the old key waits for GitHub, with an answer that would halt the chain. Nothing is drawn and the new agent's chain has no halt. The code does it (`sameGround`: the item isn't ready any more), but no row holds it, and it is the one old call that could still write to the chain.
- **S5. Docs.** The downgrade text is true, step by step, `lock-clear` twice included. It is too long for something the paragraph calls unsupported. Enough: "It also forgets a hand-over, so the marker on the holding repo no longer matches the scrub." In "After a hand-over" the last two sentences can go. They describe the inside, and "a key that a scrub had before opens nothing new" isn't true for a key in the middle of two hand-overs: only the first and the current one are remembered. Such a key opens nothing of this scrub, but can start a new one like any fresh key.

## The conditions

| Condition | Proof |
| --- | --- |
| Only root starts it | `runCli` checks `isRoot` before it reads the config. No action of the daemon leads to `handOver`; its only caller is `lookAtHandOver` |
| Approvals and old key end in one save | `handOver` builds one state from key, user, lock, sessions, reservation and grants. `saveWithLine` writes it once. The second write only takes the line for `manual.md` out of the queue |
| The key is never shown | No refusal repeats an argument (`quiet`, and own texts for `--agent`, `--key` and the name). Journal and `manual.md` have scrub and users, no hash. **Except M1** |
| Refused while a step runs | `requireNoRunningCall` under the same hold of the lock as the save, after the answer. A call that marks itself later looks again and finds the new key, or no session, reservation or grant |

## What the old key or user can still do

Nothing on this scrub.

- **Reservation:** void for every kind, because it carries the key. A used one that hasn't expired refuses the hand-over. A `session_open`, `repo_delete`, `npm_ack` or `batch_approve` that is still reading finds no reservation, and no code is checked.
- **Batch:** dropping the ready items **and** revoking the grants is right, and complete. Dropping alone isn't enough: a live grant lets a drawn item go back to ready (`putBack`). Revoking alone would do for the draw, but leaves items that look ready. `endGrants` takes expired grants too, so a clock set back revives none. Drawn items stay drawn.
- **Sessions:** all closed with `closedAt`. Every action that needs a session looks by user and live session after its mark. `session_close` finds none.
- **`lock_release` and calls waiting for the lock:** the first compares the key in its section. For the others the save refuses a file that changed, or their look comes after the mark.
- **`reserve`:** `hold` reads the state again after both of its marks. The opening and the batch, which have no mark, compare the key in their section.
- **New scrub id with the old key:** refused by `heldBy`, single and batch, for the first key.

**Several scrubs and agents.** Everything goes by the key, so a second scrub of the same user keeps its approvals and sessions. All chains get the new user, whoever had them, and each remembers its own earlier one. Finished chains go along, so their open switches can still be ticked. A halt stays and is named afterwards.

**The marker.** `markerHashOf` is in every comparison: `wantedMarker`, `markerSignature`, both in `look`, both in `markerRefusal`, `requireOurMarker`, `lock-clear`. `stateLockRefusal` compares keys of the state with each other and is right without it. The remembered hash is never compared with a key an agent sends, except to refuse it.

**The approval's line** comes from `recordedFor` for all kinds. A batch opening has none, and that is right, for a continuation too: an unfinished chain is refused at the batch's reserve and again at the draw, so a continuation is always a single opening, which has the line. A first opening of another repo under a handed-over scrub has none either; its chain was never handed over.

**The question.** No lock is held while it waits. After the answer the file's signature is compared under the lock; if it changed, it asks anew with a new look. Without a terminal it refuses before it reads the state.

**Printed text.** All output and every thrown text goes through `escapedOutput`. The one path in a refusal is quoted with `shellQuote`. No command with a name from the state is printed.

## What could go, about 40 of 415

- `ownApprovals` with its return shape: the question can compare the state with `next` (a reservation that is gone, grants that are newly revoked). About 12.
- `line` and `detail` say the same twice: one text for `manual.md` and the journal. About 4.
- S5: about 3 long lines.
- `HandOverLook` can carry the few values instead of finished texts; the text after the save moves behind the save. About 10.
- Comments that repeat the design. About 10.

`recordedForDelete` stays exported: an existing test imports it. `lastTime` (20) stays: without it the owner can't tell a dead agent from a slow one. `quiet` stays: a condition depends on it.

## Note for the merge

536's word list changes `withoutDeleteApprovals` too (a reason as its last argument). With `EndedApprovals` that reason is `why`; the texts of both sides have to survive.

## What the pods have to prove

1. `tests/scrub-hand-over.test.vitest.mts` green, with the rows of M1, M2 and S4 red first. Not as root (one row skips).
2. Neighbours unchanged and green: running marks, marker and lock-clear, reservations, batch, one-action, open, state parser, resolve (`withoutDeleteApprovals`), cli help.
3. `build:ci`, then the full suite in CI.

## Second look, `9bc486ebc6a078fe9a7d1754e21d7759af2a6ceb`

`81152d9f` (rows) and `9bc486eb` (fix) on `6dc0de90`, both signed, tree clean. By reading; only the pipe of the recipe was tried, with zero bytes in place of a key.

**Result: one point is missing, M3. M1, M2, S1, S2, S4 and S5 are done as asked. S3 stays ISO, like root's other commands.**

- **M3. An empty key has a valid hash.** The recipe is a pipe, so its exit code is that of `tr`. When `head` or `base64` fails, `tr` succeeds and the file is empty; with a full disk it is empty too. `sha256sum` then gives `e3b0c442…b855`, the hash of nothing, and `--key` takes it. The scrub is handed to a key that can't be used, since the broker refuses an empty `scrubToken`. Nobody gets in, and a second hand-over repairs it, but the old key and its approvals are gone. Fix in the command, where it holds however the key was made: `hash === hashToken("")` is refused with "This is the hash of an empty key: the file is empty. Make the key again. Nothing was changed." *Row:* `--key` with `hashToken("")`: refused, state unchanged. A partly written key isn't a case: the 44 bytes are one write.
- **S6. The recipe overwrites a key in use.** An agent that takes over a second scrub, or runs the recipe again, loses the key of the first one: `>` empties the file. The file mode of an existing file isn't changed by `umask` either. `set -C` after `umask 077;` refuses an existing file. The design has it now. The existing recipe row runs it in a fresh folder and stays as it is; one more line there: a second run fails and the file is unchanged.

**The key byte for byte.** `base64` of 32 bytes is 44 characters, below its line width of 76; `tr` takes the final newline. The file has no newline, so `sha256sum` of the file and `hashToken` (SHA-256 of the UTF-8 text) hash the same bytes: compared, equal. The broker neither trims nor changes `scrubToken` (`str` only looks whether it is a non-empty text), and `+`, `/` and `=` need no escape in JSON. A newline added by the agent gives another hash and is refused. The new row goes the whole way, from the recipe to a reservation.

**M2.** The check stands in `openSection`'s `check`, which runs before and again after the code, on the state read anew. A hand-over in between is found, and the save after it is of that state.

**Only the key changed.** Same user from the start: `from` equals `to`, and the approval says "Given a new key by root on …". Handed from A to B and then to B again: "Handed over from A to B" with the time of the last one. Handed back to A: from B to A. The time is that of the last change in every case, which is enough for the owner.

**The smaller source.** The question compares the state with `next`: `endGrants` and `withoutApprovals` keep the order of the grants, so the comparison by position is right, and a grant revoked earlier isn't counted. The line for `manual.md` comes from the look before the question, and the save goes through only when the file is unchanged, so both speak of the same state.
