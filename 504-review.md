# Review: #504, a live lock that was moved aside still counts as held

## Round 8: rebased onto 388da121

Head `36d939558e001f1ae6e2c49d68593e4da832452c`, base `388da121d1356e9ecaaf29606102c7a817be09a8`. By reading (`git range-diff` against `7447d2f`), no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh`.

**Verdict: accepted at exactly this SHA.** Only the two conflicts and the two new test commits differ.

- `src/otp/state.ts`: the lock is checked in `beforeRename`, right before the rename, as before. A failure there removes the temp file and leaves the old file.
- The folder sync comes after the rename, still under the lock. With `syncDir: true` it only warns and never throws, so a saved state isn't reported as failed.
- `full-disk.mts` fits the shared writer's temp name, and `only-missing` has `lock.ts` at 1.
- The run's results for this SHA weren't seen here.

## Round 7: the colon

Head `7447d2f3b9749b38091367c9b61dd20db896ebc8`, one commit on `f437992`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh`.

**Verdict: accepted at exactly this SHA.** The text now asks for `still starts with "4242:"`, so a lock of 42421 no longer fits. Nothing else in `src` changed.

- The new row takes the prefix out of the text and tries it on both numbers; it fails without the colon. The mutants `no-colon` and `no-readlink` both match the line.
- Against `existing-lines.sh origin/next HEAD`, only entry 5 of `504-final-lines.md` changed since round 6, and it is word for word.
- Still open before the merge: the `only-missing` line (7 to 1 for `lock.ts`) isn't in the branch, so that test stays red until it is added.
- The run's results for this SHA weren't seen here.

## Round 6: the points of round 5

Head `f437992c983c0a44918b09e2a65bb32075b0afa5`, two commits on `4ced0d9`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh`.

**Verdict: not accepted at this SHA.** One must-fix, one character in the text. Everything else is right.

### Must-fix

**"still starts with 4242" also fits a lock of process 42421 (`src/lock.ts`, `heldText`).** The step is there for the case that a new holder has taken the place meanwhile. If its number begins with the old one, root follows the text word for word and removes the lock of a running gh-broker process. It is unlikely, but this line is the whole safety of the advice, and the comment above says it never happens. The number ends with a colon in the link in every version, so: `still starts with "4242:"`. That also changes the end of the pattern in `otp-gate-lock.test` line 36 (one of the open lines, so before the owner's yes), line 5 in `504-final-lines.md`, and the text rows. Add a mutant that drops the colon.

### Checked

- **The look without the lock:** `saveLocked` runs one and the same decision in both cases, and only the lock lets the save run. With something to save the refusal goes out, also when the entry appears after the failed lock. If it appears after the look, that is the same as a command that ran a moment earlier. A held lock is always refused. When no lock can be made the decision hasn't run before, so nothing is said twice. A corrupt file gives its own message in both commands, as on next.
- **The text otherwise:** root acts, the path is quoted, a suspended command is continued first. A gone, defunct or unrelated process leads to removal, rightly. With nobody named, everything is stopped first.
- **Low 2:** the gate says "once that is fixed" when no lock can be made, for right and wrong codes alike.
- **Low 3:** a look at the own lock that fails is tried again within the same ten passes. "Gone" and "not a link" still count as not ours. `still()` says no when it can't be sure, which is the safe side.
- **`shellQuote`:** one copy, unchanged. `upgrade.ts` imports it and passes it on, so its test stays as it is; `lock.ts` is the only other user.
- **Rows and mutants:** the rows prove their titles. All 47 mutants match their lines, and by reading each fails a row. The ten rows named for the red stage are ten, and all are red on `4ced0d9`.
- **The scripts:** no test, a skipped test, a run that breaks before a test fails, and a model variant without orders all fail now. The runner's last summary line adds up all files, so `tail -1` reads the right one. `head.sum`, `src.patch` (now from `origin/next`) and `round5.patch` fit.
- **`504-final-lines.md`** fits `existing-lines.sh` word for word, together with the three tests in `504-rule-lines.md`. `only-missing` isn't changed yet; 1 is the right number for `lock.ts` at this head.

## Round 5: no lock, no change

Head `4ced0d9a8ae1e98829670889789d6d24b0ba49a5`, 13 commits on `origin/next` `a691a15eeebd5c3ac256edfa88ee70c894294d77`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh`. Line numbers are of `src/lock.ts` unless named.

**Verdict: not accepted at this SHA.** The lock itself is right: I found no order that lets two in, and no wired path that saves without a lock. Two must-fix are left in the callers and the text.

### Must-fix

1. **Two root commands that save nothing are refused.** The owner's rule says that calls that don't change the file go on as before. `otp unlock` takes the lock before it reads (`src/cli/otp-cli.ts` 222), and so does the clearing in `agent remove` (`src/cli/agent-cli.ts` 328).
   - `otp unlock <user>` with no state file or no entry said "nothing to unlock" or "nothing to clear" and ended with 0. When no lock can be made (the folder isn't there yet, for example) it now fails with an error.
   - `agent remove` was quiet with nothing to clear. It now says "lock state not cleared: the lock … can't be made", and names a command that fails the same way. It still ends with 0.

   Fix: look without the lock first, and only take it when there is something to save, as `lowerMark` already does. The decision is then made again under the lock. The new row "otp unlock says why and changes nothing" uses exactly the missing folder, so it pins the wrong side: it needs a state with an entry and a lock that can't be made, plus a row each for the two quiet cases. If the owner wants these refused after all, that needs their word.

2. **The busy text doesn't say who is to act (282–288).** It is safe for root (see 3), but an agent gets the same text, and it tells the reader to remove a lock file, restart a service with sudo or end a process. The gate's other refusals say "Ask the user to run … on <host>". One text can still serve all: "If this goes on, root looks at …". The open line in `otp-gate-lock` still fits such a text.

### 1. Without a lock, and two at once

- **`withLock`** has one way to the work: the lock was made, the folder was listed, nobody else was found, and the own lock was seen after that. A failed create, a failed move, a folder that may not be listed and used-up tries all return `busy`.
- **Failures for one of two callers, for a while or for good:** the one they hit is refused and leaves at most its own lock behind, which counts as held. The other one is safe. A failed delete holds nobody up, and the taker makes a real lock.
- **Wiring:** the daemon's store always has `exclusive`, and `real-deps` always passes it. The fallbacks (`gate.ts` 308, `d.exclusive ? … : …` in three places) are only reached by stores in tests. They still work without a lock instead of refusing, see low 1.
- Every write in the gate comes after `NeedLock`, so only under the lock. Both writers ask `still()` right before the rename.

### 2. The undeletable dead entry

- Said once per process through `printWarning`, and tried again by every later caller that finds it dead.
- **It never counts again only for the process that found it.** Another process, and the daemon after a restart, judges it anew. With a start time it stays dead. In the old format it counts as held there while its number is in use. That blocks, it never lets two in, and the text names that entry and how to remove it. The header says this correctly. A delete that fails right after a rename in the same folder worked is very rare.

### 3. The advice

**Followed word for word, it doesn't remove the lock of a gh-broker process that is still running.**

- The daemon and every command have "gh-broker" in their arguments (`/opt/gh-broker/…`, `gh-broker.mjs`), so `ps` shows them as such, a suspended one too.
- `ps` shows nothing (gone, or the number is a thread's) or `<defunct>`: not a running owner, removing is right.
- A process that ended after the refusal, with a new holder in the place: "while it still names N" catches it. But the text doesn't say how to see that. Name `readlink <file>`, since the safety rests on it.
- What stays is the moment between that look and the removal. If the unrelated process ends just then, a new holder can take the place. Milliseconds, and not closable by a text.
- **Nobody named:** only with the service stopped and no command running or suspended. Safe.
- **Can't be made:** no advice to remove anything. Safe.

One function for all callers. It is long, but each part is needed.

### 4. Right and wrong codes

- A right and a wrong new code get the identical text, audit fields and `busy` mark, in both gates. Nothing is counted, no security row is written, and nothing is spent in memory: all of that comes after `NeedLock`.
- **A user marked unsaved** needs the lock before the code is looked at, so it is the same for every code, and also for none.
- **Three right codes still get their own answer without a lock**, because they save nothing: an already spent one, one while the mark is ahead of the clock, and in the scrub gate one from before the reservation. Wrong guesses aren't counted meanwhile, so guessing could tell these apart. None of them can be used, and it was the same with a held lock before. No change needed, but it should be known.
- In the scrub the used mark is taken back and the reservation stays, as for a held lock.

### 5. Calls that save nothing

- Fine: no code, an open window, a locked user, `otp_status`, first setup without a state file, `otp rotate` with no mark ahead. `rotate`'s last step says the new key is in use and why, without "Nothing was changed".
- Not fine: must-fix 1.

### 6. Changed existing lines

The five setups and three tests are what the two files say. Beyond those: the import line of `otp-gate-nolock` (`existsSync` for `readFileSync`), which the approved text needs but neither file lists. The eight open lines are the seven from round 4 and `only-missing`, which expects 7 for `lock.ts` and must say **2** now.

### 7. Comments, rows, mutants, model

- The old reasoning is gone from `src` and `docs`. The header is true, with its exceptions named (an earlier version beside it, the undeletable entry).
- All 38 mutants match their lines, and by reading each fails a row. `head.sum` fits. `src.patch` starts at `866cbcf`, not at `origin/next`, so the red stage only takes back the later commits; the rows of the first five aren't shown red by it.
- The model's `built` follows the code: create and take-over rename failing in three ways, deletes that fail, the entry judged dead per caller, and an old lock excuses nothing any more. It doesn't model failed listings or looks, and says so. No result of this version was read here, the run was still going.

### Low

1. The gate's and the commands' fallbacks for a missing `exclusive` run without a lock. Refusing there would leave no such path at all, but touches test stores.
2. When no lock can be made, the gate still says "send it again". The commands say "once that is fixed"; the agent's text should too, or it repeats the call in vain.
3. A look at the own lock that fails just once (`readlinkOrUndefined`) ends `release` as if nothing were there. The lock stays until its process takes it again or ends. It only blocks, but a failed move is tried again and this isn't.
4. `LockHandle.held` is always true now and nothing in `src` reads it.

## Round 4: variant b, read anew

Head `7f3d5fe8eb13a1999525e5669c614fff6fa3eee5`, six commits on `origin/next` `afaba00e027d758cd1b1eed60d21bc0573b68082`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh`. Line numbers are of `src/lock.ts` unless named.

**Verdict: not accepted at this SHA.** Two must-fix, both small. The rule itself (taken only from a process that is no longer running) is built as the owner chose it, and I found no order that breaks it while every file call works.

### Must-fix

1. **Two inside when the moved lock can't be deleted (225–230, 317–322).** `takeOver` also returns false when the rename worked and only the `rmSync` failed. `withLock` takes that as "can't be moved", breaks, and works without a lock, although the place is free.
   1. A dead lock D stands in the place. A finds it stale and renames it aside. The removal fails (an I/O error, or D is a folder with contents A may not delete).
   2. A goes on with `NONE`: `held` is false and `still()` is always true.
   3. B makes its lock in the free place, finds D aside, stale; its removal fails too, which is ignored (186). B is in, with a lock.
   4. A and B are both inside. If A is the daemon, nothing checks its save, and the older state goes over the newer one. (A command is still stopped by the file's signature, except in the gap before the rename.)

   It needs a rare error, and `origin/next` has it too (`"stuck"`). But this function is rewritten here, and the header says no order gives two holders. Fix: once the rename worked, return true whatever the removal does. The entry is stale, so it blocks nobody, and the next try makes a real lock. The comment "False when it can't be moved or deleted" becomes "can't be moved". Needs a row (removal of a `.stale-` name fails, `held` must be true) and a mutant; none covers it now.

2. **Blocked for good, with no way out in the text (129–138, 263–266).** A lock of an earlier version has no start time. If its process is gone and the number is in use by any other process, it counts as running for as long as that process lives. That can be for ever: the lock survives a crash or a reboot, and low numbers belong to system processes. Before, it ended after a minute. Every OTP call that writes the state, and every command, is then refused. The text makes it worse:
   - it calls that process "another gh-broker process", which it isn't;
   - restarting the service doesn't help, and "end it" may end a system process;
   - it doesn't name the lock file or say that it can be removed.

   Counting it as running is the owner's rule and right. The text needs the way out: name the lock file and say that it can be removed when the process with that number isn't gh-broker. `LockResult.lockFile` is already there and nothing in `src` uses it. The header should state the case. (Comparing the lock's own time with the process's start could tell some of these, but that is a new rule and depends on the clock; the text is enough.)

   The same text is used when nobody is known (`holder` undefined: a folder that can't be listed, an entry that can't be read, a plain file, the tries used up). There it claims a process that may not exist, and an entry that stays unreadable also blocks for good. That case should say that the lock file can't be judged just now, and name it.

### 1. Orders of steps

Followed, two to five callers, without a fault: several taking the same dead lock; a newcomer in the free place before and after the listing; two moved locks that see each other (both let go, nobody gets in); letting go overtaken by a take-over; letting go that fails for a while or for good; a moved entry that can't be read (it stays and counts as held); a folder that can't be listed just now (let go, try again, busy).

- **The look being two calls** no longer matters. A target that names a process is judged by the process alone, and the time read from another lock is only used when no process is named. A link that can't be read is "unread", never aged. If the place changed after the look, `same` catches it after the move, and the entry stays as held.
- **A dead entry found aside as living, which dies before the second `stale` (316):** `takeOver` then moves whatever is in the place. That can be a living lock, but it stays held under its new name. Harmless.
- **Our own number** without the start time is right. The work is synchronous, `withLock` isn't nested for one path anywhere in `src`, and no worker uses it. So another lock with our number is always a leftover or a reused number.
- **A rename that fails while taking over** (not `ENOENT`) means working without a lock at once, also for an error that passes. Another caller can take the lock meanwhile, so two are inside. The header allows it on purpose ("can't be created or removed"), and for a missing permission it is needed. But a failed listing and a failed letting go are tried again, and this isn't. Low 1.

### 2. `gone()`

- `ESRCH`: gone. `EPERM`: exists, then the start times decide. Any other error counts as running. Right.
- `/proc` entry missing, `hidepid`, or nonsense in it: running. The unit sets neither `ProtectProc` nor its own process ids, so the daemon sees root's processes, and `kill` is in its allowed calls.
- Field 22 is right: counted after the last ")", index 19, digits only.
- **Own process ids:** the header asks for one namespace, rightly. With a `/proc` that belongs to another namespace the start times are read from the wrong process, and a living lock could be judged gone. The same sentence should ask for the matching `/proc`.
- The start counts from boot. After a reboot the same number with the same tick would pass for the same process. Very unlikely, and it then only blocks (must-fix 2's text covers it).

### 3. Old and new side by side

- **Old meets new:** it reads the process id from the new format. It takes the lock after a minute even from a living holder, it doesn't look for moved locks, so it can get in beside one at once, and it lets go by name. The comment at 296–297 names only the first and the putting back. The header says nothing. This lasts only while an install swaps the files. Say it in one place.
- **New meets old:** a living old holder is never taken, a gone one at once. Right.
- **Left behind by an old version:** gone at once, unless the number is in use (must-fix 2).

### 4. Other ways to be blocked

- **A failed letting go in the daemon:** others are refused until it takes the lock again or is restarted. The advice is right.
- **A stopped command:** "continue it or end it" is right.
- **A finished process that isn't collected:** ending it does nothing; its parent has to go. Rare.

### 5. `heldText`

One function, and all three callers use it. The service's name is right: the installer always writes `gh-broker.service`. It speaks only of the lock.

For an agent it isn't quite fit. The gate's other refusals say "Ask the user to run … on <host>"; this one tells the agent itself to restart a service with sudo or end a process. In the gate the speaker is the broker, and its own number is never held against it, so "if it is the broker" can only mean a second one. Since must-fix 2 changes the text anyway: write the way out as something for root ("root can …"), so that one text fits both.

### 6. Comments, docs, dead code

- No comment or doc in `src` or `docs` still gives a minute to a lock that names a process. `lock.test.vitest.mts` still has "as after a minute's sleep" in a comment on an existing line; leave it.
- "The lock is never a new reason for the broker to refuse" (31) isn't true any more: a living holder that stands still now refuses without end, by the owner's choice.
- `lockFile` has no user in `src` (see must-fix 2).
- `still()` only asks whether the lock is there, right for b. When the folder can't be listed after a move it says no, which is the safe side. Without a lock it always says yes.
- The gate when it can't lock: no code checked, none counted, the call refused. Right.

### 7. Rows, mutants, experiment

- The rows prove their titles. The 24 mutants each match their line and by reading fail a row. Missing: must-fix 1, and both texts of must-fix 2.
- **The experiment's variant `built` has not been run in the log.** The log is of 22:20 and has seven variants, without `built`; the file is newer (22:39) and the commit newer still (22:42). The zero there is `b`'s.
- As written, `built` is this code for what it models: the two-call look, "nothing" when the link vanished, judging by the process, `still()` without age, moving on letting go, the order in the main loop. Limits:
  - removals and renames never fail while taking over, so its zero says nothing about must-fix 1;
  - a refusal by `still()` and two inside are not counted when the caller's lock is over a minute old (`!c.lockOld`). For `built` age means nothing, so they should count. Only a save over a newer one is seen there now;
  - `started` is taken from the lock of the first call, the target from the second. The code reads both from the target. It only shifts how often a caller is turned away.
- `head.sum` and `src.patch` match the head. `run.sh` has no `build:ci`, so types and lint rest on CI.

### 8. Changed existing lines

- `lock.test` 73 (the format) and the two age rows: needed by the decision.
- The four wording lines (`otp-cli-lock-order` 99, `otp-gate-lock` 36, `otp-state-overlap` 145 and 185): needed, because the refusal has to say what to do. The new text of must-fix 2 should still fit them, or they need another yes.
- **`only-missing` is still red:** it expects 7 for `lock.ts` (line 246), the file has 4. It isn't changed in this branch, so CI fails until the owner says yes to that line. The number must be counted again after must-fix 1.

### Low

1. Try a failed take-over rename again within the wait, unless the error is a missing permission or a read-only disk.
2. `otp rotate` puts the whole busy text in brackets inside "the new key is in use, but …" (`src/cli/otp-cli.ts` 308). It now holds "Nothing was changed, run the command again." next to "Run … again; that makes another new key." It was so before, but it is longer now.
3. A process number too large for the system makes `kill` throw something other than `ESRCH`, so such a link counts as running for ever. No version wrote one, and the header promises a minute for those.

## Round 3: low 1 of round 2

Head `a28cd490189b780c1f3dfc97e5aea43973cf1503`, one commit on `d6485a2e5af631c332761f7bc01b38c136987e5b`. By reading, plus `casts.mjs` (exit 0).

**Verdict: accepted, ready to test.** The release is right there. The own lock is no longer in the place at that point and can't come back to it, so only an entry with exactly this call's target can be removed, never anyone else's. When the listing keeps failing it gives up after about 50 ms and the entry ages out. The adapted mutants `no-check` and `check-before-look` each change their line, and by reading both still fail the row that removes the lock during the listing. The leftover entry itself has no row. `head.sum` and `src.patch` match the head, the commit is signed and neutral, the tree is clean.

## Round 2: the lows

Head `d6485a2e5af631c332761f7bc01b38c136987e5b`, two commits on `68c7c09c9cf393d3a113d3673827fb0d940058f3`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh` (nothing). Line numbers are of the new `src/lock.ts`.

**Verdict: accepted, ready to test.** No must-fix.

### 1. A listing that keeps failing

- **Bounded.** The call ends after its wait plus at most one round of letting go, about 50 ms. That is roughly 0.55 s for the daemon and 5 s for a command. It leaves no lock in the place.
- **Not permanent.** Nothing is remembered: `gaveUp` isn't set, so the next call tries afresh. It lasts only as long as the error does. With no file handles left the state file couldn't be written either, so nothing is refused that would have worked. Only a folder that can be written but never listed (a disk error, say) would refuse for good.
- **The OTP gate** refuses with "The code was not used; send it again". Right: no code is checked or counted. Calls that don't write the state never take the lock.
- **Commands:** `otp unlock` says that nothing was changed and to run it again. `otp rotate` and `otp setup --scrub` say that the new key is in use and what to run; they only take the lock when a mark is ahead of the clock. `agent remove` finishes and names the command that clears the entry later. The installer doesn't take this lock.
- A missing permission or folder (`EACCES`, `EPERM`, `ENOENT`, `ENOTDIR`) still means "no entries".

### 2. `release` stops after 10 passes

- **Own locks.** The one in the place goes in the first pass. An entry can only stay when all listings fail. It is dated from its creation, so it blocks others for a minute at most, and this process not at all. See low 1 for a second way to leave one.
- **Others' locks.** Nothing new. An entry is only removed when its target is `mine`. A newcomer's lock in the place can still be removed in that one step, and the newcomer notices it, as in round 1.

### 3. `still()`

Safe. When the own lock was moved and the folder can't be listed, it says false, and both callers then refuse the write before the rename. It never says true without having seen the lock.

### 4. The row for the order

It pins it. The lock is removed at the first listing. With the look first, the check after it notices, and the lock is made again. With the mutant `check-before-look` the check has already read the place, the call goes in without a lock file, and the row counts 0 instead of 1. The header is right about what a failed listing does.

### 5. `lockFile`

Right, and it's the file the reader should look at. No text on this branch shows it. The text of the scrub branches, `another gh-broker process (<pid>) is writing it (<lock file>)`, fits an entry too.

### 6. The pod script

All 13 mutants match their line, and by reading each fails a row. `head.sum` and `src.patch` match the head. It still has no `build:ci`, so types and lint rest on CI. Both commits are signed and neutral, and the tree is clean.

### Low

1. At 248 (`if (!holds(file, mine)) continue;`) an own entry can be left over: the lock was moved, and the listing in `holds` failed. If the next tries then find somebody else in the place, the call answers busy and its own entry stays, which blocks the others until it is a minute old. `release(file, mine)` before the `continue` closes it. It needs a take-over and a failed listing in the same moment.
2. With `unlisted`, both callers say that another process is writing the state, which may not be so. The advice to try again is right.
3. The header still says "The lock is never a new reason for the broker to refuse". A listing that keeps failing is one now.

## Round 1

Head `68c7c09c9cf393d3a113d3673827fb0d940058f3`, rows `b9cf2b0`, on `origin/next` `6096d95`. By reading, no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh` (nothing). Lines are `src/lock.ts`.

**The full SHA in the request (`68c7c097b4a5…`) isn't the one in the worktree.** This review is of the worktree's head.

**Verdict: accepted.** No must-fix. I found no order of steps that lets two in, apart from the cases listed under "What stays open", which are not new or need a folder that can't be listed.

## 1. Trying to break it

**Why it holds.** From its creation to its release a holder's lock is always somewhere: in the place, or as an entry. A newcomer can only create its own when the place is empty, so at that moment every other holder's lock is an entry. The newcomer lists the entries after creating, and an entry that is there during the whole listing is always found. So it backs off.

- **Several takers.** Each moves away whatever is in the place. A live lock stays as an entry. Entries never move again, since only the place is renamed.
- **Two newcomers whose locks were both moved before either looked.** Both see the other and back off. Nobody is in, and both try again.
- **Release, the hard step.** R reads its lock in the place, a taker moves it, X creates its own there, and R removes X's lock. X is still safe. R's entry goes only after that removal. So X either sees the entry and backs off, or it sees none, and then its own lock is already gone and the check at 221 catches it. This works because the look comes first and the check second, and because release takes the place first. Neither order may change.
- **A backing-off newcomer** releases the same way, so the same argument covers it.
- **Dying at any step.** A lock in the place or an entry of a dead process is stale and is removed by the next caller. A taker that dies between the move and the look leaves the live lock as an entry, and its holder removes it.
- **Reading the folder while entries come and go.** An entry that vanishes between listing and reading was let go by its owner, which had already cleared the place.
- **Names that share a beginning.** The entries start with the full lock name and `.stale-`, so `a.json` and `a.json2` or `x-a.json` don't mix.
- **Two calls in one process.** The work is synchronous, so a second call can only be nested or come later. An entry with our process id that isn't ours is left over, and removing it is right. A nested call on the same file takes the outer one's lock, as before; the outer one sees that through `still()`.
- **An entry that becomes stale between 129 and 229.** `takeOver` then renames whatever is in the place. It isn't the one judged, so it stays as an entry. Safe.

**What stays open, as before the change:**

- A holder slower than a minute loses its lock. `still()` says so before the write.
- A process stopped for more than a minute between two calls in `release` can remove the next holder's lock.
- A wall clock that jumps by more than a minute makes live locks look stale.
- A reused process id blocks for a minute at most.

## 2. Blocking, and `wait` 0

- **Not for good.** An entry of a live process blocks for a minute at most. The loops end: 1000 tries, and each pass of `release` removes something or stops.
- **Busy without a holder** needs a taker at the same moment: two newcomers that name each other, or one that names a newcomer about to back off. With a wait it is gone at the next try, 5 ms later.
- **Nobody in `src` waits 0.** The daemon waits 500 ms, a command 5 s. After a wait in vain the daemon tries once without waiting, but only for the same lock's target, and every newcomer has its own. So a user sees no busy that wasn't there before.

## 3. The two callers

- `held` is as before. `still()` is now true for a moved lock, so its holder can save instead of failing. That is what the issue asks for.
- `busy` and `holder` name the oldest live entry before the lock in the place, which is the one that works.
- Entries are removed by their holder, or by the next caller once stale. The state folder belongs to the service user, so the daemon can remove root's links there, and root can remove the daemon's.

## 4. A folder that can't be listed

Acceptable. The state folder belongs to the service user and both sides can list it. In one that can't be listed, the holder of a moved lock gets `false` from `still()` and refuses its write, so two callers in don't mean two writes. See low 1.

## 5. One function

`stale()` is the one place that decides whether a lock still counts. `movedAside` asks it for the others' locks and `holds` for the own one. Putting the lock back and the three results of `takeOver` are gone. Nothing left over.

## 6. Rows, mutants, pod

- On the old source these fail by assertion: the two that keep a caller out, the name in `busy`, "still the holder's", "made again", and the three leftovers. "No longer the holder's once a minute old" and the unreadable folder pass there too. They guard the new code.
- The model has the steps that matter, the removal in the place without looking again among them. It leaves out dying, the minute and a second take-over by the same caller. Those are covered by the argument above.
- All nine mutants match their line, and by reading each fails a row.
- `head.sum` and `src.patch` match the head. No existing test line changed, and the rows of `tests/lock.test.vitest.mts` still hold.
- Both commits are signed, neutral and only about the lock. The tree is clean.

## Low

1. `asideOf` (118) treats every error as "no entries". When the process has no file handles left (`EMFILE`), the folder can't be listed for a moment but a link can still be made, so the race is open for that moment. Say it in the header, or back off for anything but a missing permission.
2. No row or mutant pins the order "look first, then check". Swapped, all rows of the code pass; only the model knows the order. One comment that the order matters is there; a row that removes the lock during the listing would prove it.
3. When the holder's lock is an entry, `lockFile` still names the place, where there may be no file. A caller that shows it sends the reader to the wrong name.
4. The pod script has no `build:ci`. Types and lint then rest on CI.
