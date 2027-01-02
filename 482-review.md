# Review of #482 at `2f0cb52584f1020c8dbf8c2cde20a08961d0aeb7`

By reading only, nothing of the project was run. Read: `4108186..2f0cb52`.

**Not accepted.** The design is right. Five must-fixes, all small.

## Must-fix

1. **A settling that ran out of time can still switch Actions off later.** `settleSwitch` stops waiting after `createTimeoutMs`, saves the failure and gives the chain's entry back, but `actionsOffById` runs on. It can sit in the owner list, which is two walks of up to ten pages, and send its switch-off afterwards. By then a next call may have settled the note and switched Actions on for good. The late write turns that off, while the state says `actions` is applied and `finish` passes. Fix: once the limit has passed, the old work must not write. A flag that `actionsOffById` checks right before the switch-off is enough. Add a row: the first settling hangs in the list, the second one settles, the list then answers, and no further switch-off is sent.
2. **The line in `manual.md` is false when the repository isn't found.** `actionsOffById` returns `undefined` for "gone" as well as for "off", so the line says "Actions was switched off", though nothing was sent. The two owner walks can't tell a deleted repository from one that was transferred away or that the credential no longer sees. Actions may be on there, and this line says the opposite. Dropping the note is fine, but the line has to say that the new repository was not found, nothing was switched, and Actions has to be checked by hand if it still exists. The row "is dropped when the new repo is gone" should check that line.
3. **The mutant `settles-a-running-call` survives.** Without the check in `settleSwitch`, `enterInFlight` refuses instead, `settleSwitches` only logs that, and no switch-off is sent. The row "is not settled while the call that wrote it still runs" sees the same calls, so the pod run would report a survivor. Let the row also check that nothing was logged as an error.
4. **The settling at the daemon's start has no row.** Without that line every row stays green, and Actions would stay on until somebody calls. The merge with `fix/scrub-start-read` rewrites this very function, so the line could be lost unseen. `createScrub` takes a GitHub stand-in, so a row is cheap: a state file with a note, `settleIds()`, one switch-off, note gone. A mutant for the line belongs with it.
5. **Every call now waits a little longer, also with no note.** `handle` always awaits `settleSwitches()`. On `fix/scrub-start-read` one such extra await changed the order of two calls running side by side, and commit `47128db` had to take it out again. The same is to be expected here; which rows it hits can't be told by reading. Fix: `await` only when some chain in the state just read has a note. `RELATED` should also get the files with calls side by side that it lacks, such as `scrub-reservations`, `scrub-otp-busy`, `scrub-marker` and `scrub-archive-identity`, and `scrub-config`, which calls `createScrub`.

## 1. Stops and errors

| Point | Result |
| --- | --- |
| The note can't be saved | No switch on |
| Stop after the note, before the switch on | Switched off once more, harmless. An earlier applied `actions` is taken back, and the line says to run it again |
| Stop after the switch on, or before the waiver's switch-off | Settled at the next start or call |
| The result can't be saved | The note stays, and the next call settles it |
| A later kind stops the call on a rate limit | The result is saved on that path too, and the note goes with it |
| The chain is halted during the call | The note stays and is settled |
| Root retires the chain during the call | `retire` sees the note and names the switch-off by hand |
| Root waives during the call | As before. The note goes only with the save after the switch-off |

- **A second call at the same moment** doesn't settle: the chain's entry is held.
- **Finished chains** can't have a note, because `finish` is refused while one is there.
- **Actions switched on by hand** while a note is still open is switched off again. That is the safe side, and `manual.md` says so.

## 2. Which repository

- A renamed repository is followed by GitHub's redirect and checked by id. When the name was reused, the owner's list gives the name for the id. Another id is never written to.
- A list that fails, or two walks that differ, keep the note. For a repository that isn't in the list, see must-fix 2.

## 3. GitHub not reachable

- Only the chain with the note is refused, `finish` and `restore_waive` included. `help`, `session_status` and `session_close` work.
- **But every call waits.** Each call except `help`, for any chain and any agent, first waits for the settling, up to the time limit. That is bearable for a rare state.
- The failure is recorded once as `actions:off`, not again with every try.

## 4. One action at a time

The settling takes the chain's entry before its first wait. Two calls can't settle the same note twice, and an action that comes meanwhile is refused with the usual text. The gap is must-fix 1: the entry is given back while the work still runs.

## 5. A refused switch-off, then a read

Right. The note goes only when GitHub answers that Actions is off, and a failed read keeps it. Without this, a chain whose Actions was switched off by hand would stay stuck.

## 6. Parser, downgrade, notes, duplicates

- **Parser:** a wrong shape refuses the file. Any text passes as the time, and an empty one makes the note count as absent. `isIso` closes that, as for the other times.
- **Downgrade:** an older version drops the note on reading. The docs already say a downgrade isn't supported during a scrub; their reason could name the note too.
- **`482-pr-notes.md`:** right about the strict parser. It says nothing about `fix/scrub-start-read`. There the end of `settleIds` is rewritten, a failed id check is tried again, and grants from before the start are ended first. The settling has to stay in the branch where the ids are settled.
- **One function:** there is one "switch Actions off", `switchActionsOff`, and one reader of the note, `actionsSwitch`.

## Rows, mutants, docs, files

- **Rows:** the others are green by hand.
- **Mutants:** all fourteen change something. All but `settles-a-running-call` have a row that fails.
- **Docs:** true.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral. `Resolves #482` is right.

## Small, not required

- The switch-off is a write the broker makes on its own, and it leaves no audit row. The retention sweep writes one.
- `reset` drops an open note with the rest of the state and doesn't name it, as `retire` does.
- `limit.then((status) => status)` is just `limit`.

---

# Second look: `e57a136c82fde75c98cdbfa7ecb67f51203b6985`

By reading only, nothing of the project was run. Read: `2f0cb52..e57a136`.

**Accepted.** All five must-fixes are done.

## A late switch-off

- **Not sent yet:** it never goes out. The limit aborts the settling's requests, and `still()` is asked right before the write, with nothing awaited in between. It checks the limit, the chain and the note.
- **Already at GitHub when the limit passes:** an abort can't call it back. What stands between it and a deliberate switch-on: the note stays, so no action on the chain runs until a later settling got GitHub's own answer that Actions is off. Then the restore reads the repository, saves its new note and switches on. The old request would have to be handled after all of that. GitHub promises no order, so it isn't impossible, only very unlikely. The result would be Actions off, which is the safe side, and `settings_diff` would show it as a mismatch.

## The endings

"off", "gone" and a failing status come from one function, and one place turns them into what is saved and said. All are true. "Gone" no longer claims a switch-off and gives the link. A refused switch-off that then reads off says "was switched off", which holds whoever did it. "Stale" saves and says nothing, and a note that is still there keeps refusing.

## The conditional await

- With no open note no `await` is added, so the order of calls side by side is as before.
- The look is taken before the retention sweep. A note that loses its call during that sweep isn't settled by this call, but `guarded` looks again at the current state and refuses. No action slips past it, and the next call settles it.

## No audit row

Not a must-fix, because it isn't the only write without one. Writes made for an agent's call are covered by that call's row. The upkeep of `SCRUB-LOCK.json` writes and deletes on its own timer and has no row either. The switch-off is in `manual.md` and in the state. One issue for both kinds of write would be right.

## `reset`

Yes, something is lost without a word. If the broker stopped and root resets before the next start, only the file moved aside still has the note, and nobody is told that Actions may be on. If a settling had already failed, the line in `manual.md` stays. `reset` treats every unfinished step this way and says that all chains are gone, so this isn't a must-fix here. It can print `switchLeft` for each open note, as its own issue.

## Rows, mutants, files

- **Rows:** green by hand, the start included. The order of the late answer is controlled by the test.
- **Mutants:** all 21 change one line each, and each has a row that fails, `settles-a-running-call` too.
- **Parser:** `isIso` is in. No row has a text that isn't a time.
- **PR notes:** both merges are described.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral.

## Found on the way, its own issue

Six requests in `src/scrub/github.ts` (lines 499, 510, 518, 521, 550 and 805) spread `signal()` straight into the parameters instead of through `withSignal`. Octokit reads only `request.signal`, so these have no time limit and can't be aborted. The repository delete is one of them. This is older than this branch, and it doesn't weaken the fix, because `still()` guards the write.

# Third look: `d094207b7ba7a3fac194fe81a9c9fc1d59761ef0`

By reading only; `casts.mjs` was run and finds nothing. Only the last commit.

**Accepted.**

- **A repo listed without a name, 0:** the note stays, `manual.md` says `the restore of actions "actions:off" failed with 0 — switch Actions off by hand`, and the chain's next action is refused with "Actions may still be on in …" and the link. All true: nothing was written, and nobody knows whether Actions is on. 0 already means "no answer from GitHub" for a list that isn't complete. `ownerListHas` always gives the name together with `present: true`, so this can't happen today.
- `[owner = ""]` and `[refused]` change nothing: a chain's name always has an owner, and an empty list was "stale" before too.
- **Pod files:** sum and patch match (base `0b8eaca`), all 21 mutants change exactly one line, `no-read-after-refusal` with its new text.
- Signed, conventional, neutral.
