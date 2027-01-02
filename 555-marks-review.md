# Review: marks of running calls (ORDER row 3a, #555)

Worktree `marks`, head `600e288bcccbbc32e64e6464c05f895ae1851c68`: tests `9c938447`, fix `60895a79`, merge with `db2c2050`. All signed, tree clean. The merge brings in only 387b's own files. Design: [by-hand-on-server.md](by-hand-on-server.md), part 1. By reading only; nothing was run.

**Result: the code is accepted at that SHA, no must-fix in it. One test row is needed before the piece is ready (T1), and one line in the docs should come with it (S1).**

## Needed: one test row

- **T1. `session_open`, a save that fails after its mark.** Left out by the builder, but nothing else holds this place. The row "has a mark while it runs" looks during `readSnapshot`, long after the save, so it stays green if `openSection` saves first and marks afterwards. The existing row in `scrub-open` ("the code's spend is recorded before the open's write") looks at the text and `spentAt` only. If the entry leaked, its retry would still pass, since a `session_open` of the same reservation is let through, while in the daemon every later reserve of that repo would be refused until a restart. The row: the same spy as for the draw, which fails the first write made while a mark is there. Expect that it fired (that proves the order), the text about the used code, no mark left, no chain saved or changed, and a new reserve of the same repo going through after the cooldown. It fits in as a second case of the draw's row.

**`settleSwitches` can stay without a row.** It takes the same `enterInFlight` as every other action and has no order of its own: the note is read again after the mark (`still`, `startedChain`). Without the lock it logs the reason, keeps the note, and the next call settles it.

## Should fix

- **S1. `docs/scrub.md` 393** lists what is beside the OTP state file and says all of it is 0600. Add the `running/` folder: one link per running call, no content, made at the broker's start.

## Checked against the design

- **Mark before look or save, on every path with an entry.** `guarded`, `byReservation` and `settleSwitch` mark and then look again without a wait between. `batchDraw` and `openSection` mark and save under one hold of the lock; the checks before it are safe because the save refuses a file that changed since it was read. `reserve` is the exception, below.
- **No wait for GitHub under the lock.** All work inside `locked`, `underLock` and `enterAndSave` is synchronous. The pacer's wait and all reads come before, the snapshot after.
- **A failed save** gives back the entry in memory and the mark (`enterAndSave`). A refused mark sets no entry. A mark that can't be removed is tried again with the next one; until then another process counts it, as designed.
- **Which marks count.** A dead process: no. A number in use again: no, the start time differs. The daemon's own number from an earlier run: no, unless this process made it (`marked`). No start time: yes, while the number is in use, and `marks` returns file and process for the refusal. An entry that names no process counts for a minute, as for the lock, and is never removed.
- **A folder that is missing or can't be listed, an entry that can't be looked at:** `marks` throws. For the daemon a missing folder means no call and "Restart the broker". An unlistable one at its start keeps scrub off with the reason.
- **First start after an update:** the store makes the folder, 0700, and drops dead marks. An older broker still running leaves no folder, so a root command will refuse.
- **After a downgrade:** the old broker ignores the folder, and nothing it does breaks on it. See the second note for 3b.
- **`lock_release`** compares the key again in its section, before the save, and has a row for it.
- **`session_open`'s text** says that the code was used, also when the mark was refused ("all the same").
- **No root path makes `running/`.** `new ScrubStore` stands only in `setup.ts`. Root's `ensureStoreDirs` makes the state folder and `archive/`, and the new lines are in the constructor, not there. So no root-owned folder can block the daemon.
- **systemd:** `StateDirectory=gh-broker` makes `/var/lib/gh-broker` writable with everything below it. With another `otp.statePath` the folder needs what `archive/` beside it needs already. Links are allowed, the lock is one.
- **One function per question.** `ownTarget`, `stale`, `look` and `discard` are shared with the lock; `locked` is the one place for the daemon's wait. No second copy found.

## For 3b (`hand-over`)

- **`reserve` looks once before its mark. No hole in 3a:** no root command reads marks yet, and the saves that follow check the chain as before. **In 3b it is one.** Root can hand over between the look and the mark; then the call goes on with the old key. After its mark it finds the scrub by id, not by key, saves the owner's type or a crashed delete as confirmed, and saves a reservation with the old key. That reservation deletes nothing, because `repo_delete` finds the scrub by its key, but it takes the one slot. `refuseClosedSession` stops it only where a session has `closedAt`. Fix: `hold` reads the state again after `enterInFlight` and compares the key; both of its calls are then covered.
- **A folder doesn't prove that the running broker makes marks.** Update, downgrade, and update of the package again: the folder is there, the old broker still runs, and `marks` finds nothing. `hand-over` should refuse while `versionWarning` (`agents.ts`) has something to say. What stays open is a deployed update whose restart failed.
- **Calls without a mark** besides `lock_release`: `reserve` for an opening or a batch, `batch_approve`, `batch_cancel`, `cancel`, `session_close`. The two reserves compare the key again in their section. The others depend on `hand-over` voiding the reservation, revoking the grants and closing the sessions with `closedAt`, in the same save.

## Notes

- `discard`'s warning says "holds no lock" for a mark too. Harmless.
- "Restart the broker" is little help when the disk is full; the error code beside it says so.

## What the pods still have to prove

1. `tests/scrub-running-marks.test.vitest.mts` green at the head and red at `9c938447`, not run as root (two rows skip there). T1 green, and red with mark and save swapped in `openSection`.
2. The neighbours unchanged and green: `scrub-one-action` (its row "a draw whose mark could not be saved holds nothing" above all), `scrub-open`, `scrub-save-again`, `scrub-state-lock`, `scrub-start-link`, `scrub-start-read`, `scrub-actions-restart`, `scrub-store`, and `lock*`.
3. `build:ci`, then the full suite in CI.
