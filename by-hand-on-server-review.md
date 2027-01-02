# Review: by-hand-on-server.md and asked-once.md

By reading only, against 536 (eddacd3a), settle.md, 385.md, 386.md, 414.md, ORDER.md. Line numbers without a file are `src/scrub/service.ts`. **M** = must fix before the build, **S** = should, **N** = note.

**Result: `hand-over` is the right idea but isn't ready to build. Five must-fixes, M1 to M5. The other rows and asked-once are sound, with the points below.**

## The owner's conditions for `hand-over`

| Condition | In the design |
| --- | --- |
| Only root starts it | Yes |
| Approvals and the old key end in the same save | Yes, but see M3: the old key can come back |
| Key file readable only by that user, deleted once taken up | Readable: yes. **Deleted: missing** (M4) |
| Key never on the terminal, in a log, in an argument | Terminal and argument: yes. Log and `manual.md`: not said |
| Refused while a step is running | Said, but **root can't see that today** (M1) |
| An open switch is named and holds nothing | **Missing**, and the new agent couldn't tick it (M5) |

## Must fix

**M1. "While a call of this scrub is running it refuses" can't be done as written.** The running calls are only in the daemon's memory (`createInFlight`, 1345). Root's command is another process and only sees the state file; 386.md:331 says so itself. The file shows some of it: an approval whose code was used, `deleteSent`, open moves, `claim`. A settings restore, a dispatch, a snapshot, a label or a comment leaves no mark.
What happens today if root saves in the middle: the next section of the old call refuses (`resolveStartedScope`, the session is closed), but a loop that is sending runs to its end and still saves, on purpose (`resolveSentScope`, 5141). The record stays right, because it goes by chain and nonce. The condition is still broken.
Fix: the daemon writes its running calls where root can read them, at the one place that has them (`enterInFlight` and its release), under the state's lock, and clears them at its start. `hand-over` checks them under the same lock, in the same step as its save. In addition it refuses on a used approval that hasn't expired and on a delete younger than 10 minutes, as `withoutDeleteApprovals` and 386 do. If that is too much: refuse while the broker's service is active, and let root stop it first. That ends every agent's connection for a moment, and what a stop does to a request on its way has to be read first.

**M2. The marker is looked at in five places, not one.** All compare with the scrub's current hash:
- `MarkerKeeper.look`: the owner is searched by hash. Not found means "another scrub's", and it then **never writes**. So "until the marker is written anew" never comes.
- the same function again, against the holder's hash;
- `requireOurMarker` (12234; called at 5542, 7117, 7371): moves into holding and the delete refuse;
- `markerRefusal` (3721, 3938, 4987);
- `lock-clear` (cli 1165): leaves the marker alone.

"Keep the old hash until rewritten" also breaks when a second hand-over comes before the rewrite, or GitHub can't be reached: then two old hashes are needed.
Smaller and safer: **the marker's mark no longer changes.** The scrub gets an optional `markerHash`, set at the first hand-over to the hash the marker has, and never again. One function, `markerHashOf(scrub)`, gives `markerHash ?? tokenHash`; `wantedMarker` and all five places use it. No rewrite is needed, no window, no list.

**M3. The old key can be used again for something new.** `reserve` refuses a new scrub id only on a key that a scrub holds **now** (`tokenClash`). After a hand-over the old key is free. A new scrub opened with it has the hash that is still on the marker, so `markerRefusal` takes that marker for its own. The state's lock hides this only while the scrub holds it. Fix: a new scrub is refused on a `markerHash` too, single and batch. Test row: old key, new scrub id, marker still there.

**M4. The key file.**
- **Order.** The design doesn't say which comes first. Save first, then a crash: the scrub has a key nobody has. Write the file first, synced, then save. If the save fails, delete the file. A crash in between leaves a file with a worthless key, and the next run replaces it. Running it again with the same user must always work, and the text should say so.
- **Place.** Never in the user's home or another folder they can change: root would write through a path the user controls. A root-owned folder, in it one folder per user (0700, theirs), in it the file (0600). `writeFileAtomic` (`src/write-all.ts`) already does the rest: random temporary name, `O_EXCL`, `O_NOFOLLOW`, owner and mode set on the open file, a rename that replaces a planted link. Use it; don't write a second one.
- **Deletion.** The agent's program reads it, saves it in its own `lock.json` (0600; `actions.ts:50` names that file) and deletes it, which works because the folder is the user's. The next `hand-over` and `retire` delete one that is left. The first call with the new key can say whether it's still there.
- **Where the program looks is known:** `<state>/<scrub-id>/lock.json`. The program has no way to take over a scrub: that folder, with its config and journal, belongs to the old user. So a part of the agent's program is missing in the plan and in the size.
- The printed path, the audit row and `manual.md` name the user and the scrub id, never the key or its hash.

**Smaller, for the owner's side to decide:** no key file at all. The new agent's program makes its key itself, as it does for every scrub, and prints the command with the key's **hash**: `hand-over <scrub id> --agent <user> --key <hash>`. The broker keeps only the hash anyway. Nothing to write, own, sync, pick up or delete, the key never leaves the agent, and M4 falls away but for the program's part. The hash isn't secret; `--agent` binds the user.

**M5. "Every unfinished chain" is wrong in both directions.**
- **Finished chains stay with the old user.** `session_status` shows only the caller's chains, and `publish` and `switch_done` also run after `finish`. The new agent could neither see nor tick an open switch there. All chains of the scrub have to change hands.
- **A scrub can have chains of several agents.** A new repo in an existing scrub checks the key, not the user (reserve, 1900; open, 4940). With a new key every other agent of this scrub is locked out as well, and its healthy chain is taken. The question has to name each chain with its present agent, its live session and until when, and say `<user> loses access`.
- The end then lists the open switches. They hold nothing.

## Should fix

- **S1. The user check is too weak.** `config.scrub.agents` is a list of names. The user must also be a registered agent, or there is no socket to connect to, and exist on the machine, or the file has no owner. The running broker read its list at its start: a user added since has no scrub tool until a restart. Say so.
- **S2. A scrub that isn't stuck.** It can be taken; only root and the `[y/N]` stand before it. That is enough if the question shows a live session, a waiting approval and the last action. Today it shows chains and phases only.
- **S3. The slot.** Dropping the reservation must keep the wait: set `cooldownUntilMs` as `withoutDeleteApprovals` does. Otherwise hand-over is a way around it. Drawn items stay drawn, and only this scrub's grants end (`endGrants` ends all).
- **S4. The next approval** has to say `Handed over from <user> to <user> by root on <date>`, once per chain, inside the digest. `holdingLock.user` changes too, or the marker names the old user.
- **S5. A halted chain** stays halted. Say that, because the new agent's first call is refused then.
- **S6. No row in ORDER.md** has `hand-over` or rows 2 to 7. It has to come after M1's record and before 420, which touches the same marker code.

## Do the root commands weaken a rule?

- **`--rebuild`, `--moved`, `--elsewhere`:** root skips the code, as `resume`, `resolve` and `waive` do today. No new kind of right. Each must void a waiting approval of the chain and refuse on a used one, through `saveRootRecord`, not `saveChain`. The next approval prints what root did, with the date.
- **`--rebuild`** skips the wait of an hour only if somebody writes it so. The same function must refuse with the same time. Test row.
- **`words`: must keep two rules** (536 part 1). It can never shorten an approved list, and an addition through root is an approval, so the next one marks the added words as root's. The file is an agent's: open it with `O_NOFOLLOW`, regular file only, with a size limit, and print the words and ask before saving. Otherwise a link makes root read any file, and the next approval prints it to the agent.
- **`accept`** skips nothing, because the next approval prints it. It must be in the digest and void a waiting approval. The table says `accept` **and** `unread`, but the command has no way to tell them apart. It ends with the delete, so a second try doesn't inherit it.
- **`status`:** showing exactly what `session_status` shows is right. `docs/scrub.md:375` says there are no such root commands; that sentence changes.

## Claims about today's code

- **"The user is gone: nobody."** True for the calls, not for root. The broker knows an agent only by its user **name**. Root can add a user of the same name again (`agent add`) and go on with a continuation, if the key is still there. That is the way today, and it belongs in the table.
- **"Every call answers `the chain belongs to agent …`"** is wrong. Only a continuation's reserve does. A step answers `no live session in any of your chains`, `session_status` shows an empty list, and `lock_release` asks for the key only. With the key another agent can also open a **new** repo in the same scrub.
- **"The key is gone: every call needs it."** Every step does. `session_status` and `pending` don't. The key may still be in the old `lock.json`: look there first.
- The guard on other tools needs nothing new: it goes by repo name, not by agent. The chain's nonce stays, so comments and records already made stay valid. 385's saved copies belong to the broker's account and need nothing either.

## Can the old agent still do anything?

After the save: no step, no approval, no draw, since each checks the user, the session or the key again in its last section. What is left is a loop already sending (M1), a new scrub with the old key (M3), and, with the same user (lost key), `session_status`. Whoever has the user has the new file as well; that can't be helped and should be said.

## Sizes

- `hand-over` 130 / 200 is too small with a key file: M1 to M5 come to about 200 / 300, plus the agent's program. With the hash instead of the file, about 150 / 230.
- Rows 3, 6 and 7 are plausible, because `settle` brings the function. Row 4 is nearer 65 / 90 with the file rules.
- Smaller with the same result: rows 3, 6, 7 as **one** pull request with settle 2 and 3, not a commit each on `resolve`. Row 5 after 385 brings the argument.
- The sums are right: 340 / 545 and two times 5 / 15.

## asked-once.md

- **S7. A repo that is private now and public later.** It isn't asked about `archive`, so nobody ever is. The approval of `publish` must print a switch that became relevant as `You weren't asked`. One sentence and one test row.
- **S8. `switch_done` takes the key.** After a lost key only root's `switch-done` can tick, or a hand-over (M5). `tickSwitch` must find finished chains, and with two finished chains of one repo take the newest or refuse. Not said.
- **S9. The delete's own `switches`:** what it changes for the owner ("not in use") is saved with the delete's code. Say so; part 5 names only the opening and the batch.
- **N1.** `ask` in the answer and in the help from one function: right. An open entry that holds nothing: as decided. The sum of 265 / 330 is right.

## Second look: the changes only

By reading only (536 at eddacd3a), nothing run. **Not accepted yet: M6 and M7.** M1 to M5 and S1 to S9 are otherwise answered. `markerHash` fixed at the first hand-over, `heldBy` for single and batch, the key's hash instead of a file, and all chains together are right.

- **M6 (must). "Every action goes through a section after `enterInFlight` and before its first change on GitHub" is not true.** These send without looking at the user, session or key in a section first:
  - `issue_transfer_out` and `abort` with an open move: `settle` (7313, 7577) goes through `moveRequest`, which uses `resolveSentScope` (scrub and chain only, on purpose). It unlocks and moves the issue. `again` is asked only before a second request (`moves.ts` 544).
  - `issue_transfer_back` with an open move: `claimInAction` is skipped (`if (!open)`), then the same `moveRequest`.
  - `finish`: `payLocks` (10598) locks issues before the section at the end.

  The others are fine: `spendInAction`, `claimInAction` or a section of their own comes first (`repo_create`, `provenCreate`, `holding_labels`, a new `issue_transfer_out`, abort's own move back, `issue_rebuild`, `placeholder_create`), and `repo_delete` looks at the session in its last save.

  Their own first look after the mark (`resolveActionScope`) doesn't close it: `store.read` takes no lock, so it can read the old state while root holds the lock and is about to save. Only a section that writes is safe, through the compare-and-swap.

  **One fix for all, in one place:** `enterInFlight` makes the mark while it holds the state's lock, the one `hand-over` holds for its look and save. Then either root sees the mark, or root has already saved and the action's first look, which comes after the mark, refuses. No action needs a check of its own. Lock not free: the call refuses before it starts.

  **The order must be: mark, then look or save.** Two places do it the other way round and must change: `batch_draw` saves `drawn` and then enters (3790), and `session_open` saves the chain and then enters (5017). For the draw it matters: `drawOpenStep`'s section (3879) checks neither the grant nor the key, so it would add a chain of the old agent to the scrub just handed over. A save that fails removes the mark.

  Rows: root's save held between look and save, for an open move in `issue_transfer_out`, `abort` and `issue_transfer_back`, for `finish` with a lock owed, and for a draw of an opening. Nothing is sent, and no chain is added.

- **M7 (must). What can't be read must refuse.** Say that `marks(folder)` refuses when the folder is missing, can't be listed, or an entry can't be read. `asideOf` in `lock.ts` takes a missing folder as empty, so reusing it as it is would pass. The daemon makes the folder at its start, so a missing one means a broker from before this change is still running, with calls nobody can see. The refusal says: restart the broker, then run it again.

- **Marks of a dead daemon, or a reused number: right.** `gone()` compares the start time, so a reused number counts as gone, also after a reboot. Two things to write down:
  - A mark without a start time counts for as long as its number is in use, as in `lock.ts`. Then the refusal names the file and the process, as `heldText` does.
  - At its start the daemon also removes marks with its own number that it didn't make (the rule in `stale`). Mark names are random, so an old one never blocks a new one.

- **S10 (should).** `lock_release` has no mark, and its section (12286) doesn't look at the key again. An old key's call that is reading while root saves still releases the lock. Compare the key in that section.
- **N2.** "Any scrub has or had" is a little too much: after two hand-overs the middle key is kept nowhere. That does no harm, since the marker carries only the first. Say "has, or had before its first hand-over".
- **asked-once.md:** S7, S8 and S9 are answered. **Accepted.**

## Third look: M6, M7, S10, N2

By reading only (536 at eddacd3a), nothing run. **Accepted.** Every gap named above is closed.

- **A draw that enters and can't save:** no new gap. Mark and save stand under one hold of the lock, and a failed save leaves the item `ready`. The way back must be the function `enterInFlight` returns, so that the entry in memory goes with the mark. Otherwise the repo stays "in flight" until a restart. Add that to the row "a failed save leaves no mark": the next draw runs.
- **A session that enters and is refused:** no new gap. All refusals of `useApproval` come before the lock is taken, and no wait lies between them and the save. If root saves in between, the reservation is gone or the save refuses. Taking the lock must stay inside the `try` around today's save: its text says the code is used, `Nothing was run` would be wrong there.
- **No deadlock: right.** `lockedState` lets a holder through (`held`), and `withLock`'s work has no `await`.
- **Half a second: right.** `withLock` stops at its deadline, and tries once for a holder it has already waited for in vain (`gaveUp`). `lockedState`'s default text speaks of a save that failed, so `enterInFlight` passes its own `refused`, as planned.
