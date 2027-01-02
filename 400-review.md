# Review of 400.md (#400, #401, #396)

Read against 1c89de5, bd957db (#388), 9c62ab6 (#389) and the designs 384, 386, 387 and 414. No tests were run. Clear errors were fixed in `400.md` directly; they are listed at the end.

**Result:** step 1 (#400) can be built once finding 3 is decided. Steps 2, 3 and 6 are ready with the notes below. Steps 4 and 5 need findings 1 and 2 first.

The claims in the table and in "Found on the way" are true in the code. All points of the three issues have a place in the design.

## High

### 1. After a forward clock jump, `--clock` may not be enough: the OTP state is stuck too

`otp unlock` and `agent remove` mark every code up to the current clock as spent, for both seeds (`spendRecentCodes`, `src/otp/state.ts` 246). With a wrong clock every code fails, so users get locked and root unlocks them. The last step is then as far ahead as the clock was. After the clock is put right, every code is "spent". No command lowers it: `otp unlock` keeps the highest step.

So `scrub import <itself> --clock` succeeds and `session_open` still can't work. The normal gate is stuck as well, in every install.

**Fix, at least:** `--clock` checks the OTP state and says so if either last step is more than two steps ahead of the clock. **Better:** an `otp unlock --all --clock` that sets both last steps to the clock's current step plus one. That can't make a recently used code valid again, since everything up to now stays spent. If it isn't part of #396, it needs its own issue, and the design should say that #396's third point is only repaired for the scrub state. Add a test: unlock a year ahead, put the clock right, repair, use a fresh code.

### 2. A state file that can't be used at start: after `reset`, scrub could stay off for up to an hour

"If the state file can't be read at start … scrub stays unavailable, and `start()` does that first on the next attempt." Attempts are up to an hour apart. Today a `reset` or `import` works on the next call, without a restart. With this text a malformed file at start would make the way back slower than now. It isn't clear whether malformed files are meant.

**Fix:** don't tie it to the timer. Keep a flag "the old grants aren't ended yet". The first call that can read the state ends them, in the same section, before anything uses them. That covers a momentary read error, a malformed file and a wrong owner put right by hand. `start()` then only has the id check to repeat. Tests: malformed at start, `reset`, next call works at once; unreadable at start, readable again, next call works and no old grant is live.

For the id check: a refused call should also start a new attempt if the last one is over a minute old. Otherwise "it is tried again by itself" can mean an hour, and a restart is faster.

## Medium

### 3. A broken secrets file also stops an install that doesn't need it

`readSecretsFile` runs in every install, also with systemd-creds (`install.ts` 376). Today a broken leftover reads as empty and is then deleted. With the design the install stops and says "run the installer again with every token", although every token is in the `.cred` files.

The installer can make such a file itself: `removeSecretsFile` first overwrites it with zeros, then unlinks it. If it dies in between, the file is all zeros. The recorded backend is then still `file`, because the config is written later (521).

It isn't a lockout: moving the file away works. But the message is wrong and may make somebody create new tokens.

**Fix:** if every needed credential that isn't optional has a `.cred` file, the message says: `move it away and run the installer again; the encrypted credentials are still there`. Still stop, don't go on silently. Add a test for the all-zero file.

### 4. The plaintext secrets are deleted before the config is written

On a switch to systemd-creds the installer deletes the secrets file (511) and only then writes the config (521). With #400 a failed config write leaves the old config whole, and that one says `file`. The secrets file is gone, so the daemon doesn't start after a restart. The next install gets the tokens back from the `.cred` files, so nothing is lost for good.

**Fix:** write the config first, then delete the plaintext. A few lines in step 1.

### 5. Stricter parsing needs to say what is wrong

Step 3 refuses files that load today. That is right. But for a malformed file `import` refuses too, and only `reset` is left. With a repo already deleted, `reset` drops the record of the whole scrub. The log says "unexpected shape" and nothing else.

**Fix:** name the place, for example `scrubs."s-1".chains[0].restoreFailures.labels[2].kind`, in the log and in `import`'s refusal, without the value. Root can then correct one field in a copy and import it. The upgrade note should say that an old `.bak` may be refused for this reason.

I found no place where today's code writes a value the new rules would refuse.

### 6. Replacing a symlink can leave tokens behind

`writeSecretsFile` and `writeConfigFile` follow a symlink today. After the change the link is replaced by a file. If somebody keeps `secrets.json` on another volume through a link, the new tokens land in the config folder, and the old plaintext stays at the target without a word. A file that is itself a mount point can't be replaced at all (EBUSY); today that works.

Replacing is still right, and the agent commands already do it for the config. **Fix:** if the path is a symlink, print where it pointed and that the old file is still there. Put both cases into the changelog; `secrets.path` in the config is the proper way.

### 7. `must` on the state's folder can stop scrub in a custom folder

A folder sync needs read permission on the folder. With a custom `otp.statePath` in a folder the service user may write but not list, today's sync fails silently and scrub works. With `must` every scrub write fails after the update. The default folder isn't affected.

**Fix:** check it once at start and give the reason: `its state folder can't be synced (<code>); the service user needs read permission on <folder>`. Name it in `docs/scrub.md`.

## Low

- **8. The time can go back without `--clock` in one case.** If the current file is corrupt or missing, `reset` and `import` don't know its time. Today the running daemon still has the highest one in memory. With "the daemon takes over the time in a file that root replaced" that protection goes. No code counts twice, because used codes are in the OTP state, and `import` ends the grants. An expired session from an old copy could be live again. When a `.bak` lies there and no state file, take the `.bak`'s time as well. For a corrupt file the design should say it.
- **9. The takeover of a stale lock has a gap with three processes.** Two see the same stale lock; the first takes over and makes a new one; the second then renames that new one away. The check notices it, but the design doesn't say what follows. Say: put it back only if there is none, then wait as usual. What remains is no worse than today, because the signature comparison stays.
- **10. A root command during the daemon's start.** If the start needs to end grants and the lock is taken, scrub stays off until a restart. With finding 2's flag this goes away too.
- **11. Folder sync fails after `reserve`.** The reservation is in place but the agent gets an error. The next `reserve` answers "already pending" until it expires. The error should say that `cancel` frees it.
- **12. A failed listing while looking for a `.bak`** should refuse for now, like any momentary read error, and not start empty.

## Asked specifically

**Warn or refuse?** Warning is the right choice. Both are root commands, the old file is always kept, the undo command is printed, and `reset` is the only way out for a broken file. Refusing needs a flag that people would learn to add. The time to undo is not only the cooldown (120 seconds by default): the old file stays. But once a new scrub has started, the import replaces that one, and the design's warning then lists it. That is enough.

**Can the clock rules let a code count twice?** No. Used codes are in the OTP state, which `--clock` doesn't touch. The reservation is dropped, and a new one only takes codes from after it was made. Lockout: finding 1.

**Can refusing lock somebody out?** Not for good. Secrets and config: move the file away (finding 3 for the text). State: `reset` always works. `.bak` without a state file: both commands work. A stale lock: ends after a minute at most, also after a clock change now.

**Existing installs:** the default layout keeps working. Findings 5, 6 and 7 are the exceptions.

**The 34 test lines:** all have to change. The two `writeFileSync` tests pin the bug, and their mocks lack what a temp file needs. Lines 28 and 30 would be unused imports. Count and text are right. The 30 removed ones weren't fully taken over: "custom uid and mode", "no owner change without a gid" and the config's group weren't named. They are now, in test 2. I found no other existing line that has to change. The lock would have broken the "folder is gone" test (scrub-store 386) without the text rule added below.

**Simpler?**

- The lock (step 6, about 170 lines with tests) closes a gap of microseconds that the issue itself calls very small. The issue asks for it, so it stays, but as the last step. It can wait without harm to the others.
- Finding 2's flag makes step 4 smaller.
- The rest is about as small as it can be.

**Other designs:** the order is right. For #386, its new kind `read` fails the whole file if an older broker reads it after a downgrade; one line in the changelog. For #414, the text naming a `.bak` contains a path, so it needs the same "can't be shown" rule as its row for `import <path>`.

## Changed directly in 400.md

1. Refunds: one whose only problem is the folder sync is in place, so it counts as saved. Before, the message would have said the op stays counted. `refundBudget` also doesn't throw when the state can't be read. Test 12.
2. Leftover temp files are removed by a separate function, outside the installer's "file exists" check. Otherwise a first write that died would leave its tokens there.
3. Test 2 names each guarantee of the removed tests.
4. The lock: folder created first, the error text when it can't be created, the lock file named in the message, and a lock dated in the future counts as stale. Test 25.
5. The warning lists only chains the new state doesn't have. `import <itself> --clock` prints no undo, since that would bring the wrong time back. Test 18.
6. Writers missing from the table keep today's behavior.
7. "The OTP state has no comparison": only the daemon's write has none.

# Round 2, 2026-12-23

Only the changed parts were reviewed: the lock, #418, the followed link and the way back after a clock jump. Read against 1c89de5. Nothing was run.

**No high finding is open.** The four medium ones below are fixed in `400.md`.

## Fixed in 400.md

- **13 (medium). A followed link could make root write somewhere else.** "Only root can put a link in that folder" holds for `/etc/gh-broker`, not for a folder set with `secrets.path`, `GH_BROKER_SECRETS` or `GH_BROKER_CONFIG`. If the service user can write there, a link could aim root at any JSON file, which then gets tokens and the service group. Today's write in place already has this hole for the secrets; for the agent commands it would have been new. Now each link must lie in a folder only root can write to. Test 7.
- **14 (medium). The refusal hid the way back.** `otp rotate` and `otp setup --scrub` are complete, but only `otp status`, `otp unlock` and `--clock` said so. The agent still got "spent, ask for the next code" for ever. Both gates now name `otp status` when the mark is over five minutes ahead. Test 37.
- **15 (medium). A call without a code can write.** After a bad code that couldn't be saved, `authorize` saves the state before it looks at the code. The design said such calls don't need the lock, so an unlock could still have been lost there. Test 12.
- **16 (medium). Half a second per call, not in total.** The wait blocks the daemon. With a stuck root command each queued call would have added half a second, for up to a minute. A lock that was waited for in vain is now tried only once. Test 11.
- **17 (low). Lock details.** Process id 0 or negative; a file or folder at the lock's path; a stale lock that can't be removed (sticky folder); a holder removes only its own lock; putting back creates the link, since a rename would replace a newer lock; no ownership check when running without a lock. Test 13.
- **18 (low). Root waits five seconds, not half a second.** A disk sync by the daemon can take longer than half a second on a busy disk. For `otp rotate` a busy lock would cost another new key.

## Open

- **19 (low). A rotate that dies before the step is lowered needs a second new key.** It fails closed and the text says so. No change suggested.
- **20 (low). A lock that lives on a file system whose clock is over a minute off** always looks stale, so there is effectively no lock. That is today's behavior. No change suggested.

## The questions

**Can the lock lock everybody out?** No. Busy isn't counted, a dead holder is replaced at once, a living one after a minute, and a lock that can't be made or removed is skipped. In the default folder (0700, owned by the service user) each side can remove the other's lock: that depends on the folder, not on who made the link.

**Can it hang or meet itself?** No. The decision has no `await`, so one daemon never holds the lock twice, and the wait has a limit.

**Can a code count twice?** Not through the lock. Without one it is as today: a single daemon accepts codes, and an unlock spends everything up to the next step. After a lost lock the write is refused, so the call is too.

**Process id used again, clock jump:** covered by the one-minute rule in both directions. If a live holder is replaced that way, its check before the rename stops it.

**Is `otp rotate` complete?** Yes, for the normal key, and `otp setup --scrub` for the scrub key. The step per user isn't stored, so lowering the shared one is enough. Open windows end with the restart. Lockouts need `otp unlock --all`, as the design says. It must be done with the clock already right.

## Ready to build

- **2 and 3 (#418):** now. No existing test line changes.
- **1 (#400):** once the 34 test lines are signed off.
- **5:** now, it needs nothing. Step 5 has to agree with #386 on the kind `read`, as the design says.
- **8** after 3. **6 and 7** after 5. **4** after 1 and #389. **9** last.
