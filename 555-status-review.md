# Review: `status` (ORDER row 3c, #555)

Worktree `status`, head `9cb40fc0a785bb0b82e74bf2cd094a532d94473b`, three signed commits on `256a3773`, tree clean. By reading only; the moved code was compared with a diff, nothing was run.

**Result: not accepted yet, two must-fixes, both in `nextCommands`.** The move changes nothing an agent sees, the command writes nothing, and it shows no secret.

## Must fix

- **M1. Most of what gets stuck isn't named, and some of it isn't even shown.** Named are halts, unsettled records and an unreadable snapshot. Not named, though the state knows them and a root command exists:

| Stuck | When | Way on | Existing function |
| --- | --- | --- | --- |
| A delete without an answer | `openDeletes(chain, now)` | `resolve <chain> delete`, after the time in `release` | `openDeletes`, `askRootForDelete` |
| A leftover number claim | `chain.claim` and `claimStale` | `resolve <chain> claim` | `claimStale` |
| A restore item that failed, or a protected environment that waits | recorded failure not waived or restored; restored and waiting | `waive …` | `waiveRefusal(…, "root")`, `waiveWords` |
| A lock taken off an issue and still owed | `chain.unlocked` | `waive <chain> lock <number>` | as in `finish` |
| Actions may still be on | `actionsSwitch(chain)` | by hand, with the link | `switchLeft` |
| A leftover holding lock | `scrub.holdingLock`, all chains over | `lock-clear <scrub id>` | none; one line |

  The holding lock is the worst one. It blocks every new scrub, and it stands on the scrub, not on a chain. The retention sweep removes ended chains after 30 days and leaves the scrub with its lock: `status` then says "No scrub chains and no batch approvals." while nothing can start. So the locks are looked for over `state.scrubs`, not over the agents, and shown also when a chain is named that belongs to that scrub.

  Fix: `nextCommands` takes the chain's record instead of the view and names all of them; about 35 lines. *Rows:* one `it.each` over the six states with the exact line; a scrub without chains that holds the lock; an ended chain with the lock; a fresh claim and a delete younger than a day (the delete names its time, the claim nothing).
- **M2. With a call running it tells root to settle that call's record.** A `pending:` record is normal while an issue moves. `status` then prints "a call is running" and below it `resolve … --not-transferred`. GitHub still shows the issue in the old repo, so the command goes through and drops the record of a move that is under way (what follows is in the second look, below). Fix: with a running call, or when that can't be told, no command is printed for records and claims, only: "A call is running. Look again when it is done; if it hangs, restart the broker." *Row:* a pending record and a mark: no `resolve` in the output; the mark gone: it is there.

## Should fix

- **S1. The lines read as if root had to act now.** For an unsettled record the agent's next `issue_transfer_out` or `abort` is the normal way. One line above the commands: "If the agent can't go on by itself:".
- **S2. A pasted line doesn't run.** `--not-transferred   (or --adopted <node id>)` is a syntax error in the shell. Two lines, one per command.
- **S3. A file of a newer version** reads as `malformed at version`, and the advice is `import` or `reset`. Nothing is written, but `reset` is the wrong advice there: the scrub goes on after an upgrade. For `version` say "written by another version of the broker; install that one". *Row:* a file with `version: 2`.
- **S4. Docs.** "Shows neither the holding marker's state nor the pending slot" isn't exact: a waiting continuation or delete is shown with its chain, as in `session_status`. Better: "it doesn't look at the holding repo, and a first opening that waits for its code isn't shown".

## The questions

**1. The move.** Compared line by line: `chainOutcomes`, `rootShown`, `pendingForChain`, `givenUpItems`, `itemView`, `searchShown` and the body of the view are the same but for `this.` and `caller.user`. `restoreComplete` was a wrapper of `restoreCompleteOf`. The order of the fields is the same, `marker` still last. One thing moved: the marker's status is taken before the state is read, not after. Both happen in one go without a wait, so the answer is the same.

**2. What it shows.** The view comes from `sessionView` alone, once per agent, so nothing is in it that the agent itself doesn't get. No key, hash, nonce, connection id or code. The word list isn't in it: `standing` gives issue numbers and places. With a chain named, a grant is shown whole, with the other repos in it; that is root's to see.

**What it writes.** Nothing: no lock, no mark, no journal, no folder made. `readScrubFile` and `marks` only read; dead marks are passed over, not removed. Beside a writing daemon it sees the old file or the new one, because a save is a rename. During `reset` or `import` the file can be missing for a moment; it then says so and exits 1. Not JSON, malformed or missing with an older one beside it: a message and exit 1. Any other read error ends in the general error message.

**3. Where to name them.** In `status`, from one function, not in `session_status`. An agent that runs into one of these gets the command in the refusal; a person has only `status`. A pointer to the docs isn't enough, since the output shows neither the claim, the lock, the open delete nor which item failed. `session_status` keeps its shape, and no existing test changes.

**4. The two files that import each other.** Acceptable. Every import is used only inside a function, so the order of loading doesn't matter, and the comment says so. It is the only such loop through `service.ts` (the one with `setup.ts` is a type only). Ending it means moving the rules about restored items (`unrestoredItems`, `requireReadableKinds`, `waitingEnvironments`, `lastFailure` and what they need) into a file of their own. That is the right cut, but a move of its own: file it as an issue, not here.

**5. What could go.** Little: the changed type of `chainOver` once `nextCommands` takes the record; the wrapper `restoreComplete` in `service.ts`, which has one caller left (3 lines); the flag `unfinished`, if the line about `hand-over` always comes when a chain is shown. About 8 lines.

## What the pods have to prove

1. `tests/scrub-status.test.vitest.mts` green, the rows of M1 and M2 red first.
2. Unchanged and green: the tests of `session_status`, `otp_status`, `pending`, `finish`, waive, resolve, lock-clear, hand-over and cli help.
3. `build:ci`, then the full suite in CI.

## Second look, `3ecb98d8ff0ea08a6a775f8e37a7790c0c5b4dc0`

`c5b95b46` (rows) and `3ecb98d8` (fix) on `9cb40fc0`, both signed, tree clean. By reading only.

**Result: not accepted yet, two must-fixes.** S1 to S4 are done, and so are all six states of M1 but for the lock on an issue. M2 is done for records and claims only.

- **M3. It tells root to waive locks that are owed as a matter of course.** `chain.unlocked` isn't only a lock that couldn't be set. A locked issue is unlocked for its move and stays in that list as long as it is in the holding repo (`lockDue` returns nothing for it). So for every locked issue `status` prints `waive <chain> lock <number>` during the whole walk. Root who follows it makes the broker forget the lock: the issue comes back unlocked. Fix: leave out a number whose issue is recorded as in holding, with the first test of `lockDue` as the one function for it. *Row:* an issue in holding with its lock owed: no line; the same one back: the line.
- **M4. While a call runs, the other commands are still printed.** Two of them are wrong then, for the same reason as the records: the lock (a move saves the debt before it sends) and "Actions may still be on … switch it off by hand" (`noteActionsSwitch` saves the note before the switch on, and the save after it removes it). The broker itself passes over that note while a call holds the chain. `retire` and `waive` over a running restore are no better. Fix: with `busy` no command at all, only the line to look again; that is also shorter. *Row:* a running call with a lock owed, the note, a halt and a leftover holding lock: the view and the one line, nothing else; the mark gone: all of them.
- **S5.** When it can't be told whether a call runs, the line still says "A call is running." Say "A call may be running."
- **S6.** The waive of a restored environment that waits is right only if the repo stays private; until then waiting is normal. Say so on that line: "only if the repo is to stay private".

**Each line against its rule.** *Halt:* `resumeCommand` by kind, each flag takes its own kinds. *Record:* `resolve` finds it by the node after `pending:`; both ways ask GitHub first. *Claim:* only from `claimStale` on, as the agent's own takeover; `resolve … claim` looks at the moves first. *Delete:* the time is `release`, the same as the command checks. If the repo is gone meanwhile it refuses and names the next step, a new reserve of the delete. *Restore item:* `waiveRefusal(…, "root")` is the command's own test, and the words come from `waiveWords`. A public repo or Actions still on is refused by the command with its reason. *Unreadable snapshot:* `retire`; the waives are left out, rightly, since `waive` refuses there. `waive … lock` still works there, as it runs before that test. *Holding lock:* found on the scrub, with no chain left too, and by the name of an ended chain; `lock-clear` refuses only while holding has issues, and says so. An id that starts with a dash gets its `--`. The view and the records are matched by position; both walk the state in the same order.

## Root's commands and a running call

No command but `hand-over` looks at the marks. What protects the state today: a root command saves only if the file is unchanged since it read it, and the call reads the state again before it saves. So nothing is overwritten. The gap is between the call's record and its answer, while the request is at GitHub.

| Command | What happens to the running call | How bad |
| --- | --- | --- |
| `resolve … --not-transferred` | The record goes. A first move that gets its answer writes the record again (`writeArrival`, `??=`). A repeated one refuses to save, and so does nothing after a crash: the issue is in holding without a record | Found: the count before a delete finds one issue too many and stops. No loss, but a search by hand |
| `resolve … --adopted` | Works only once the issue is in holding. The answer writes the same node | None |
| `resolve … claim` | The claim goes; the call saves its landing all the same, and no second call starts on the chain | None, unless the broker dies too; then the check of the number finds the issue by its marker |
| `resolve … --gone`, `delete` | Refuse open moves, fresh claims, and deletes younger than a day | None |
| `retire` | The chain is ended, so the answer isn't saved. An issue under way is in the list of what is left. A repo just made by `repo_create` is in no list, and its Actions aren't switched off | The worst for people: a new repo nobody has on record |
| `resume` | A halted chain runs no call, so there is nothing to disturb. `--after-squat` without a halt can start over while a restore still runs in the repo that is gone; its results are dropped, as the docs say | None |
| `waive` | A restore item: both results are kept, and a waived `actions` is switched off again. A `lock`: the debt goes, the move goes on, and `manual.md` can name the wrong place | Small |
| `lock-clear` | Refuses while a record of an unfinished chain is in holding; a move that starts later finds no lock and refuses | None |
| `reset` | The state is empty, so no answer is saved. Open moves and deletes are named in the output, a new repo isn't | Like `retire`; the old file is kept |
| `import` | The older file has the same chain with the same nonce, so the call saves its answer into it: a landing on top of records that may lack the ones before | The worst for the state |

**A bug of its own in what ships: yes, a small one, for `retire`, `reset`, `import`, `resolve … --not-transferred` and `waive … lock`.** In v0.21.1 no command of root looks for a running call either, and `--not-transferred` does not even ask GitHub; the rest of the table was read in this worktree only. No issue is lost by it alone. It is an issue and a pull request of its own after the marks, not part of 3c.

**Is `hand-over`'s check the whole fix?** Nearly.

- It goes into `saveChain`, `saveRootRecord` and `swapState`, under the same hold of the lock as the save, and once before the reads so that nobody waits for nothing. That covers all of them with one function. About 20 source lines, one row for each command.
- **A missing folder must not refuse here.** `import` and `reset` have to work on a host where the broker has never run, and no broker with marks runs without the folder. An unreadable folder or entry refuses, as for `hand-over`. The existing tests of these commands have no such folder either.
- A hanging call blocks them until the broker is restarted. The refusal says so already, and a dead process's marks don't count.
- **It doesn't cover a request that outlives its call.** After a timeout the mark is gone and the move can still arrive. `--not-transferred` says that today, and the count before a delete catches it. Whether it should refuse for a while after the last request is a question for the design of settle 3.

## #558: root's commands during a call, `9847af5c670f91b67920441b2bd016a295226a1b`

Four commits on `ce60edad`, all signed, tree clean. By reading only, nothing was run.

**Result: not accepted yet, one must-fix, one line of source.** The rule itself is right: one function, under the same hold of the lock as the save.

- **M5. `lock-clear` refuses when the state's folder is gone.** It is documented to work with no state file, "an empty folder, or none yet", for a marker whose state was lost. `ce60edad` deletes the marker there. Now the look needs the lock, no lock can be made in a folder that isn't there, and the command ends with "the lock … can't be made (ENOENT …)". It is rare, since a started broker has the folder, but it is a step back from what is documented, and the look has nothing to find there. Fix: no state folder means no call, so that look is skipped; keep the look when only the state file is missing. *Row:* no state folder, the marker of the scrub on holding: exit 0, the marker is deleted by its sha, and no folder is made.
- **S7. "Restart the broker" doesn't help when the marks can't be read for good.** With a file named `running` the broker keeps scrub off after a restart, and every command goes on refusing, `reset` too. The error names the path already; add "if that doesn't help, remove what is at that path". *Row:* the text of the row "when the marks can't be read".
- **S8. Wording in `docs/scrub.md`.** "Refuses while a call of the broker is running or that can't be told" doesn't read; better "refuses while a call of the broker is running, or when that can't be told". The row of `hand-over` has the same words.

**Not from this change: `reset` and `import` have the same fault, already on `next`.** Since `6513d888` they take the lock before the write that makes the folder, so with no state folder they refuse. v0.21.1 made the folder. An issue of its own: make the folder, owned by the service user, before the lock.

**1. The paths.** `saveChain`, `saveRootRecord`, `lock-clear` and `hand-over` save through `saveWithLine`; `reset` and `import` through `swapState`. Two writes are outside: `batch-revoke`, as decided, and the second write of `flushManual`, which only takes lines out of the queue that are in `manual.md` already and gives way to any other write. A call makes its mark under the same lock, so none starts between the look and the save. A missing or damaged state changes nothing about the look: it reads the folder of marks only.

**2. No folder of marks.** A current broker without the folder keeps scrub off, in the base because the store isn't built, in `fbaad180` because the start stops at `runningProblem`. If the folder goes later, the next call can't make its mark and doesn't run. So only an older broker runs calls unseen. `hand-over` stays safe with its version check. The version file is written right before the restart, so the old process runs under the new version for those seconds only. A failed `systemctl restart` ends `install` with an error. The other commands don't see an older broker's calls, as before.

**3. `lock-clear`.** With something to save, the save has looked. With nothing to save, the look comes right before the delete, and "Nothing was changed" is true: nothing was written and the marker stands. Where the marker isn't deleted anyway (none, another scrub's, another token) there is no look and no refusal, rightly. A call can start between the look and the delete; the delete goes by the marker's sha, so a marker written meanwhile stays.

**4. Getting stuck.** A dead or stopped broker's marks don't count. A number used again by another process doesn't either, as the start time is compared; only a mark made without a start time could, and that takes an unreadable `/proc`. A hung or suspended broker counts until it is restarted. A stray file in the folder counts for a minute. What is left is S7.

**5. The refusal.** It names the way out, and "Nothing was changed" is true everywhere: `resolve`, `retire`, `resume` and `waive` only read GitHub before the save, and log and journal after it. The question about a look before those reads is closed: it would save a wait, no more.

**The rows.** Each command refuses with state and folder unchanged and runs once the call is done; a call that begins during the reads; a held lock; a dead mark; no folder; a folder that can't be read; `batch-revoke`. Missing is only M5's. The changed rows for `hand-over` and `status` are in files that aren't on `next` yet.

**What the pods have to prove.** `tests/scrub-root-during-call.test.vitest.mts` red at `0535a25c`, green at the head; M5's row red first; `scrub-lock-clear`, `scrub-hand-over`, `scrub-status`, `scrub-cli`, `scrub-marker`, `scrub-restore` and `scrub-root-credential` green; `build:ci`; then the full suite in CI.
