# #504: every path in `withLock` that works without a lock

By reading `src/lock.ts` at `7f3d5fe8eb13a1999525e5669c614fff6fa3eee5`, plus Linux behaviour from knowledge. Nothing was run. No path is patched.

## Count: two, no third

The loop is left in three ways: a `return` with `busy` (no work), a `break` with a lock held, or a `break` with none. The last happens in two places only:

- **A.** `symlinkSync` fails with anything but `EEXIST`.
- **B.** `takeOver` returns false. At this head that is a failed rename (not `ENOENT`) or a failed delete. With must-fix 1 only the failed rename is left.

Everything else in the loop catches its own errors and ends in another try, a `busy` answer or a held lock. Something that throws (`randomBytes`) stops the call before the work.

Not a third path, but close: in a folder that may not be listed (`EACCES`, `EPERM` on the listing) a lock is held and moved locks are not seen. The header already says so.

## Both let two in at once

A caller without a lock leaves nothing behind, so the next one that can make its lock gets in beside it.

## A. The create fails

It leaves before `movedAside` is asked.

**Somebody already in.** With a lock standing in the place, Linux answers `EEXIST` before it looks at space, quota, a read-only disk or the right to write, so those don't reach A. An error from the lookup itself (`ENOMEM`, `EIO`, no right to search the folder) can. With a holder whose lock stands moved aside, the place is empty, the create fails, and A works beside that living holder.

**Somebody getting in.** Whenever the failure passes or hits one caller only: the next caller makes its lock and sees nobody.

| Trigger | Passes? | Hits one of the two users? | Caller's own save can still succeed? |
| --- | --- | --- | --- |
| Disk or inodes full (`ENOSPC`) | when space is freed | no (reserved blocks can favour root) | only if space is freed in between |
| Quota (`EDQUOT`) | when below quota | yes | only if freed in between |
| Read-only disk (`EROFS`) | stays | the service's sandbox could make it so for the daemon alone | no, for the one who sees it |
| No right to write the folder (`EACCES`, `EPERM`) | stays until fixed | yes, root always may | no: the temp file needs the same right |
| A policy or filesystem that refuses links only (`EPERM`) | stays | possibly | **yes: every call runs unlocked and saves** |
| No folder (`ENOENT`, `ENOTDIR`) | until it is made | no | only if the folder appears in between |
| I/O or memory error (`EIO`, `ENOMEM`) | usually passes | yes | yes |
| Name too long (`ENAMETOOLONG`) | stays | no | no: the temp names are longer than `.lock` |

## B. The take-over's rename fails

The dead lock stays in the place. Reached only after a lock was judged stale.

**Somebody already in or getting in.** Yes: another caller can take the same dead lock over between this caller's look and its rename, or afterwards once the failure has passed, and gets a real lock. No living moved lock was there at the listing, but one can appear after it. A failure that stays and hits everyone makes every caller run unlocked, side by side.

| Trigger | Passes? | Hits one of the two users? | Caller's own save can still succeed? |
| --- | --- | --- | --- |
| No room for the longer name (`ENOSPC`, `EDQUOT`) | when space is freed | quota: yes | perhaps: a rename over the state file needs no new entry, the temp file does |
| Read-only disk (`EROFS`) | stays | sandbox only | no |
| No right to write the folder (`EACCES`) | stays | yes | no |
| Sticky folder, the dead lock is the other user's (`EPERM`) | stays | yes, the daemon | **yes: its own temp file and state file**. The state folder is 0700 and not sticky as installed |
| I/O or memory error | usually passes | yes | yes |
| Name too long | stays | no | only for a state file name within a few characters of the limit; not `state.json` |

## What an unlocked save can do

The command line compares the file's signature before its rename, so it overwrites a newer state only in the gap right before the rename. The daemon doesn't: unlocked, it can write over what a command saved meanwhile, an unlock and the spent code step included.

## The model

The four variants (create and rename failing for good, and for one of two callers for a while) are in the uncommitted experiment file. They take the worst case: the unlocked save succeeds. Not run yet.

## With "no lock, no change": what works today and would then be refused

Callers of the lock: the daemon's gate (the main and the scrub seed, only for a decision that writes), `otp unlock`, the mark lowering after `otp rotate` and `otp setup --scrub`, and the entry clearing in `agent remove`. The installer and the scrub store don't call it. Read at head, not run.

| Caller | Refused although it saves nothing today | Refused although its save would succeed today |
| --- | --- | --- |
| Gate | none found: every decision that takes the lock is about to write, and a failed write already refuses | only the cases below |
| `otp unlock` | no state file, or no lock state for that user, while the lock can't be made: today it says "nothing to unlock" or "nothing to clear". This includes a missing state folder (before the service first started) | only the cases below |
| `agent remove` | the same: with no folder or no entry it is quiet today, and would report "lock state not cleared" (it still exits 0) | only the cases below |
| `otp rotate`, `setup --scrub` | none: the state is read without the lock first, and with no mark ahead the lock isn't taken (first setup included) | only the cases below |

The cases where the save could still succeed: a filesystem or policy that refuses links only (every gated write would be refused until it is fixed); a sticky state folder with the other user's dead lock (not so as installed); a full disk or quota with room freed between the two calls, and a passing I/O or memory error (the next try works).

## An undeletable entry in the old format

The process that found it stale remembers its name and never counts it again. Another process (each command is one, and the daemon when a command found it) judges it anew: with no start time it counts as held while any process has that number, and that process doesn't try to delete it. It can block for good if the number stays with a long-lived process. The refusal names that entry's path and says to remove it when the number isn't gh-broker, or to restart the service when it is, which covers it where root can delete it. It doesn't cover a disk or file that root can't delete from either (read-only, immutable): there the cause has to be fixed first, and the text doesn't say so.
