# Review of #396 step 8: codes spent while the clock was ahead

Head `7e95b79a411f3ab3717b664ab3f940d22412b958`, rows `43fb9dc507a716fff85ccd95af05ac98f9aae4fd`, base `dc339cc`. By reading only: no test, build or script of the branch was run.

**Verdict: accepted, no must-fix.** The pod run and CI still have to be green.

## 1. Can a code count twice, or a mark go down while the old key still works?

Not on a standard install (one broker, run by `gh-broker.service`).

- **The restart.** It is `systemctl restart gh-broker.service`, without `--no-block`. It waits until the old process has stopped (killed after the stop timeout if needed) and the new one was started. The service reads its keys once per start, so the new process can't hold the old key.
- **A restart that fails** gives an exit code other than 0, or none after Ctrl-C. Both throw, and the mark stays. The same in a container without systemd, and when there is no such unit.
- **Two rotates at once.** Each lowers only after its own restart, and that process was started after its own key was stored. So it holds this key or the other new one, never the old one. The second look under the lock then finds nothing to lower, or lowers to the current time again.
- **Interruptions.** Before the store: nothing changed. After the store or during the restart: the mark stays. After the restart: the mark stays ahead, codes are refused, and running the command again finishes it. The write is a rename, so it is there whole or not at all.
- **The same key again:** can't happen through the commands, each makes 20 random bytes.
- **The clock between look and write:** the time is read again under the lock. The new mark covers the current step and the next, which is all the gate accepts, so a new code used just before the lowering stays spent. Only a clock put right in the moment between restart and write, with a code of the new key used in that moment, could give one back. Negligible.

**Cases outside the standard install (low, one follow-up issue).** The command takes "systemctl returned 0" as proof that the old key is gone. That isn't true when:

- systemctl runs in a chroot or offline (`SYSTEMD_OFFLINE=1`): it ignores `restart` and returns 0;
- the real broker is another unit, a container or a process started by hand with the same state file, while `gh-broker.service` exists too;
- only the service has `GH_BROKER_SECRETS` or another `--config`, so the command stores the key where the service doesn't look;
- with the file store, `otp rotate` and `otp setup --scrub` write the secrets file in the same instant, and the later write puts the other key's old value back. Nothing compares the file's content before the rename.

Then the old key stays in use with a lowered mark, and a code used in the wrong time counts once more when its time comes. It needs an unusual setup by root and a clock that was ahead; an agent can't cause it. "The old authenticator entry no longer works" is already wrong in the same cases today. A cheap check: compare the unit's `InvocationID` before and after the restart, which covers the first two in most cases. Until then one sentence in TOOLS.md is enough: this holds for one broker run by `gh-broker.service`.

## 2. The other key, locks and counters

Never touched. `loweredStep` replaces one number in a copy; users, locks, counters and the other half are taken over as read under the lock.

## 3. The refusal

- Only after a right code at both gates. A wrong code still counts, and the hard lock, the short lockout and the unsaved check come first.
- It tells someone guessing that a code was right, as "is spent" already does. The code can't be used while the mark is ahead, and the key is replaced after. No help.
- It writes nothing and spends nothing. A scrub reservation is used up by it, as by every other refused code.
- Up to and including five minutes the old text and order stay.

**Found next to it, older than this branch (own issue): a window opened while the clock was ahead stays open.** Its end is a wall-clock time in the memory of the process. With the clock put back by an hour, the window lasts an hour longer, and with a year, a year, for that user and that code. The window check comes before this refusal, so that code keeps working until the restart. The way back closes it, because `otp rotate` restarts. Someone who only puts the clock right doesn't close it. TOOLS.md says "both gates refuse each right code until then"; add "a window opened in the wrong time stays open until the service restarts".

## 4. One function, and the texts

- `spentAhead` decides "ahead" for both gates, `status` and `unlock`. `loweredStep` answers another question (is the mark further than an unlock would set it) and uses the package's `spendThrough` for it. Not a duplicate.
- `unlock <user>`, `unlock --all`, a user without a lock state: true. A corrupt or missing file, no scrub key, no OTP: no line, right. `status --json` is unchanged.
- "until" is the start of the last spent step. The next code works 30 seconds later. Harmless.
- Low: `deploy/README.md` still says without exception that unlock names the seconds to wait. One half sentence there would do.

## 5. A normal rotate with no mark ahead

Same output, no write and no lock, also with a missing, corrupt or locked state file.

Low: a state file that can't be read at all (EIO, say) now ends the command with exit code 1 and "the new key is in use, but …". That is honest, but "run it again" doesn't help while the file can't be read, and each try makes another key. Better there: name the error and `otp status` first.

## 6. Rows, mutants, docs, pod files

- All 20 rows are green by reading and reach their point. All 17 mutants fit the source and each has a row that kills it.
- "Refuses a code used in the wrong time when its time comes" is green because the new gate has another key. It would also be green with the mark lowered too early; the restart rows are what protect the order. Fine together.
- Not covered (low): `unlock <user>` for a user who has a lock state while the mark is ahead, and a rotate with a corrupt file.
- No existing test line changes; the only test file is new. The old rotate rows still hold, because their state has no mark ahead.
- TOOLS.md matches the code apart from the two sentences above. Tests 37 to 39 of 400.md have their rows.
- `head.sum` and `src.patch` match, there is no `dist/`, and it is removed after the red stage. Both commits are signed and neutral.
