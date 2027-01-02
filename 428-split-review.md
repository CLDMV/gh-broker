# Review of 428-split.md

By reading only (the design, `origin/next`, the present branch, tags v0.2.0, v0.10.0 and v0.21.1). Nothing was run.

**Result: the shape is sound, the text isn't ready for the owner.** One store for `install` and a separate command to settle things removes the mix that caused most earlier findings. But several printed commands are refused in the state that prints them, `otp rotate` can still stop a running service, and the list of upgrades that stop lacks a case an ordinary host can hit.

## HIGH

### 1. `credential set` is printed where it refuses

`set` refuses names the config doesn't use. That is the deployed config, but B5 looks at the new one.

- Installed host with owner acme: `install -y --owner beta`. B5 stops with `credential set beta-read`. That is refused, because the deployed config doesn't know beta. The installer stops again. Circle.
- First install with `-y` and no config: B3 to B5 print `set`, `take` or an `otp` command. Without a config there is no store in force, and `otp rotate` refuses too.

**Fix:** for a name that only the new config has, and on every first install, print the install command with `--secrets-file <file>` (B1 stores it). An unreadable seed on a first install needs a line of its own, for example the `mv` that puts it aside.

### 2. `credential delete` is printed where it refuses

`delete` needs a readable value in force. These places print it without one:

- Table C, "missing × differs" and "can't be decrypted × differs": plain `delete`, refused without `--last-copy`.
- Table C, "missing × can't be decrypted": the same.
- Notes: `file` in force, optional `npm-token` missing there, its `.cred` can't be decrypted. The note prints `delete npm-token`, which is refused. The note comes back on every install.

**Fix:** a copy that can't be decrypted isn't a last good copy, so `delete` takes it without a flag. Where the copy is readable and the only one, print `--last-copy` everywhere, or drop the flag (see "What can go").

### 3. `otp rotate` can still take the service down

The design holds the restart back only while a *required* credential can't be read. `rotate` writes the drop-in from every `.cred` in the folder (`listCreds` in `src/cli/real-deps.ts`, `storeSeed` in `src/cli/otp.ts`), not from what the config uses. By the design's own upgrade table, a named `.cred` that can't be decrypted keeps the service from starting.

- systemd-creds in force, all required tokens fine, an old unused or optional `.cred` can't be decrypted. The installer stops for a lost seed and prints `otp rotate`. It writes that `.cred` into the drop-in and restarts. The service is down.

`otp setup --scrub` has the same code and also restarts. The design gives the new rule only to `rotate`.

**Fix:** both commands write the drop-in only from names the config uses and that can be decrypted, and both restart only if every name in it can be decrypted. When they don't restart, the text must say: the running service still takes codes from the old entry until the next install or restart. Keep both entries until then.

### 4. The list of upgrades that stop is incomplete, and ordinary hosts are affected

- **A5.** Every `.cred` can be read, but encrypting a test value fails. Today the upgrade goes through, because it encrypts only values that are new (`storeSystemd` in `credentials.ts`). With the design it stops on a host nobody edited, with nothing to store. **Fix:** test decryption through the stored credentials; test encryption only if this run will write, otherwise note it. Add what remains to the list.
- **The documented way to turn scrub on.** The v0.20.0 release notes say: add the `scrub` block, store the scrub PAT, run `otp setup --scrub`. Whoever stores the PAT with the installer now stops at B5, because the deployed config names a seed that was never made. Today the installer makes it. The table lists this as "added to the config by hand", which sounds like an odd case; it is the documented one. **Fix:** name it as that, and change `docs/scrub.md` so `otp setup --scrub` comes before the installer.
- Also missing: a place that can't be looked at (A3); a script that always passes `--secrets-provider` for the other store (say "every time", not only "switches").

Checked and fine: the normal seed on hosts since v0.10.0. That installer made one whenever the config named it and none was stored. A config older than that gets the `otp` block in the same run, so the seed is "only in the new config" and is made.

## MEDIUM

### 5. `--without` has to be carried along

The design says no flags have to be carried from one command to the next.

- `switch file --without a` stops for b, which differs. The operator settles b and gets `switch file` printed. That stops for a again. Circle, unless every printed line repeats `--without a`.
- Systemd-creds failed for a moment and works again: `--without a` is refused because a can be read. The printed command fails although everything is fine.
- A switch died after the config was written. "The same command" includes `--without a`, but the target is now in force. It isn't said whether the flag is accepted then.

**Fix:** a stop of the switch repeats the flags given. If the name can be read after all, copy it and say so instead of refusing. After the config write the flag is ignored. Or cut the flag (below).

### 6. A4 puts good credentials aside

One entry in the secrets file isn't text, all others are fine. The `mv` line puts the whole file aside; then A2 and B5 ask for every token. **Fix:** for a file that parses, tell the operator to remove or correct that entry. `mv` only for a file that can't be parsed.

The same entry in the *other* store: "nothing rewrites such a file", so `take` and `delete` refuse, and the note for a differing copy prints two commands that don't work. **Fix:** print the same advice there first.

### 7. One bad entry blocks `take` for another name

`take` needs both stores to be readable. One `.cred` that is a link to nowhere makes the store unreadable, so a good copy of another credential can't be taken. The claim "a rule never depends on another credential" doesn't hold here. **Fix:** `take` and `delete` need only the entry they are asked about. Only a folder that can't be listed or a file that can't be parsed blocks everything.

### 8. Config gone, but traces of an installation (conditions 4 and 6)

`/etc/gh-broker` isn't mounted or was lost, while the drop-in or `/opt/gh-broker` is still there. E1 treats it as a first install and makes new seeds. So a missing store counts as empty and a lost seed doesn't stop. The design mentions it only in the last line of a table. **Fix:** no config, but a drop-in or a deployed version: stop, with "restore the config" and an explicit way to start afresh. Otherwise put it to the owner as a decision; table 1 can't say "met" for 4 and 6.

Related: an empty mount point (`creds/` exists, nothing in it) is A1, then B5 for every name. With a terminal it asks for all tokens. **Fix:** if every required credential is missing, say first that the disk may not be mounted, and stop.

### 9. States that are missing

- First install, systemd-creds chosen, the test value fails. A5 is listed only for upgrades, and its way out (`switch`) needs a config. **Fix:** E5, printing `install --secrets-provider file`.
- The deployed config can't be read, isn't JSON, or names an unknown store. No store is in force then. **Fix:** A0: stop, name the file and the error.
- C, "can't be decrypted" as old store: only `.cred` files can be undecryptable, so "both can't be decrypted" can't occur. The count of 10 cells is wrong; drop the counts.

### 10. `secrets.leftover` doesn't survive an install

`secretsBlock()` in `config-merge.ts` returns only `provider` and `path`. Every install rebuilds the block with it, released versions too.

- The switch dies after the config write, then the installer runs before the switch is run again: the entry is gone, and "the next install names it too" is untrue. A differing copy at the old place is no longer noted (condition 3).
- With a leftover entry *and* a file at the default path, "the other store" is two files. It isn't said which one is read, noted, or used by `switch file`.

The loader ignores unknown keys, so the service itself isn't affected. **Fix:** `secretsBlock` keeps the entry; while it is set, the other store is that place and a file at the default path is noted as well; `switch file` goes back to that place.

### 11. "Can't be decrypted" may pass, but the way out overwrites

The host key or TPM isn't available for a while. The installer stops at B3 and prints `set` and `otp rotate`. Both replace the `.cred`, which would have been readable again later. **Fix:** the first line of the stop is "try again after a restart, or restore the host key"; the replaced file is kept under another name that doesn't end in `.cred`.

### 12. `switch … --without <required>` says it is done when it isn't

The switch goes through and the next service start fails until `set` has run. **Fix:** the last lines name what is still open, with the commands, and don't say "done".

### 13. The pull requests

- **#429 first makes decision 3 and 4 wrong as written.** Its three test files are then existing lines on `origin/next`. By the design's own numbers about 29 are removed and 46 added. "None have to change" isn't true any more; the owner needs the exact lines. With #445 done separately, decision 3 goes from the list.
- **PR 1 alone:** A5's printed way out doesn't exist until PR 3. It has to print `install --secrets-provider file`, which still works until PR 4. PR 4 changes the text.
- **PRs 2 and 3 "can be merged":** any release cut in between ships commands whose result the old installer can undo. Keep 2 to 4 as a stack and merge them together. The `otp` restart rule can go with PR 1; it helps alone.
- **Sizes:** the sums are right. 1,350 test lines look low for "each printed command is run until the install goes through" in both directions; expect nearer 2,000. The source estimate is plausible, and lower with the cuts below.

## LOW

- **A2:** the `tee` line fails if the file's folder is gone too. Print the `mkdir` line as well. After `tee`, mode and owner must be right for the service.
- **B3, optional credential:** after the `mv` the drop-in still names the file, so the service can't start until the installer has run. Say it.
- **B5:** with `-y`, an optional credential the last install had and that is now missing is left out without a word. Name it in the output.
- **Two runs at once:** `credential`, `install` and `otp rotate` have no common lock. Two that rewrite the secrets file can lose one value. One lock, or a line under "could go wrong".

## The conditions (table 1)

| # | Met? |
| --- | --- |
| 1 | yes |
| 2 | no: findings 1, 2, 5, 6 |
| 3 | no: findings 2, 6, 10 |
| 4 | not when the config is gone (8) |
| 5 | yes, as designed |
| 6 | not when the config is gone (8) |
| 7 | names yes; the statement on test lines no (13) |

## An equal old copy

Only noting it is a step back: an upgrade cleans it up today, and with the design many hosts would see a note on every run that asks them to do something. The command for it, `credential switch <store already in force>`, is also hard to understand.

**Better:** the installer deletes a copy that is equal, at the end, after the service has started and the test has passed, by the worked-out place and only after comparing. The value in force was read in the same run, so nothing can be lost. Condition 3 is about differing copies and stays as it is. The sentence "it never deletes" becomes "it deletes only a copy that is equal".

## What can go

| Part | Needed? | What the owner loses |
| --- | --- | --- |
| `credential set` | no. `install --secrets-file` stores a given value (B1), also for new names and first installs. Removes finding 1 | a prompt for a single name |
| `--last-copy` | no. `delete` can refuse only for names the config needs; the note already says "the only copy" | a second question before an unused or optional copy goes |
| `--without` | probably not. The switch could copy what it can read, name the rest with commands and leave the old files; the next install stops for them. Removes findings 5 and 12 | the switch no longer stops before moving incomplete. Needs the owner's yes |
| `secrets.leftover` | keep, with finding 10 fixed. Without it a differing copy at a path of its own is forgotten after a crash | – |
| `credential switch` | keep. Without it A5 has no exact command, and something that works today is lost | – |

**Smallest version that meets the conditions:** `take`, `delete`, `switch`, plus the existing `otp` commands.

## Sentences to change for the owner

- "The commands can't send you in circles", "no flags have to be carried": leave out until findings 1, 2 and 5 are fixed.
- "**In force**": say "the store in use", and once that the config decides it.
- "drop-in": "the file that tells systemd which credentials to hand to the service".
- "test value": "it encrypts and decrypts a short text to see whether systemd-creds works".
- "Work out each path's real place, once": "follow links once and use the result everywhere".
- "`.cred` files": "the encrypted files, one per credential".
- "`--without <name>` means: go on without the old store's value": "switch although <name> can't be read; you enter it again afterwards".
- "an entry that isn't text": give an example, `"npm-token": 123`.
- "they add up and don't multiply", "10 cells", "run on the model", "every effect is passed in": leave out, or move to a part for developers.
- Table 2 and the table of code parts: into an appendix. The owner needs the shape, the decisions, the upgrades that stop and the pull requests.
- The decisions need the case of finding 8, the equal copies, and what is cut.

# Second look

At the reworked `428-split.md` and `428-split-detail.md`. By reading only, against `origin/next` and `fix/secrets-path` (6f585b6).

**Result: nearly ready.** The shape holds, and going through the tables row by row, the printed commands are accepted, except in findings A and B. Before the owner decides, C has to be corrected on the owner page. D to F belong in the detail file.

## The earlier findings

Solved: 1, 2, 3 (a new side effect: D), 4, 5, 6, 7, 9, 11, 12, 13 (except the test lines: C), and the LOW ones. 8 is solved as a stop, but its flag breaks on the second run (A). 10 is solved, except for a place that isn't mounted (E).

## Findings

### A. `--fresh` is refused when the same command is run again (HIGH)

The flag is "accepted exactly when there is no config". The install writes the config in step 8; check, deploy, restart and smoke test come in step 9.

- `install --fresh`: the config is written, then the smoke test fails, or the run is cut off. The crash table says "the same command". It is refused, because there is a config now. The same happens to a script that carries the flag.

**Fix:** if there is a config, `--fresh` has no effect and the installer says so in one line. That is safe: the flag then never throws anything away.

### B. The other store can also be named by `--config`, and a path by `--secrets-path` (MEDIUM)

A6 and A5 know only `--secrets-provider`. The installer also takes `secrets.provider` and `secrets.path` from a `--config` file, and `--secrets-path` is a documented flag.

- **Circle:** systemd-creds is broken, the run has `--config my.json` with `"provider": "systemd-creds"`. A5 prints `credential switch file`, then `INSTALL`. The line still has `--config my.json`, which names the store that isn't in use any more. If A6 applies to it: `switch systemd-creds` fails with "stay with the file, `INSTALL` without the flag". There is no flag to leave out. Again from the start. If A6 doesn't apply to it, the table doesn't say what happens, and the config merge would switch the store without moving anything.
- **Path lost:** systemd-creds in use, `install --secrets-provider file --secrets-path /srv/broker/secrets.json`. A6 prints `credential switch file`, which writes to the default path. The following `INSTALL` names another path than the one in use, and the rule from #429 stops it and asks for a copy by hand. It gets there, but by a detour the table doesn't have.

**Fix:** A6 applies to the store the run names, whether by flag or by `--config`. If it comes from the file, the message says to change `secrets` in that file. `credential switch file` takes `--secrets-path <path>`, and A6 prints it when the run had one. Add both as rows, and a row for `--secrets-path` with the file in use (the stop from #429).

### C. Decision 7: "No others" isn't the whole truth (HIGH for the owner page)

`tests/credentials-switch-as-released.test.vitest.mts` is on `origin/next`. It holds exactly the behaviour this design ends: on a switch the installer takes values from the other store, the file's value wins over a differing `.cred`, and "different values in the two never stop the run". `tests/credentials.test.vitest.mts` also has a row in which an entry of the secrets file is encrypted into systemd-creds.

These lines can stay green only if `credentialPlan` keeps code the installer no longer uses. The test would then describe something that doesn't happen any more.

**Fix:** decide it openly. Either the owner agrees to remove or change these lines too (then the exact lines and a new count), or decision 7 says: "Two more test files describe the old switch. They stay as they are, and so does the code they test, although the installer no longer uses it." The first is better.

### D. `otp rotate` without a restart can leave a good credential out (MEDIUM)

The drop-in gets only names that can be decrypted, also when nothing is restarted.

- `owner-read.cred` is damaged, the OTP key too. `otp rotate`: stored, not restarted, `owner-read` is no longer in the drop-in. The operator then restores `owner-read.cred` from the backup, as the first line of the stop advises. Every file is good now, but the service doesn't start, because the drop-in doesn't hand over `owner-read`. Before the rotate it would have started.

**Fix:** leave out only names the config doesn't use. A used name that can't be decrypted stays in the drop-in; it already prevents the restart.

### E. `secrets.leftover` is dropped when its place isn't mounted (MEDIUM, conditions 3 and 4)

"An install that finds nothing at that place leaves the entry out of the config it writes."

- After a switch, a differing copy lies at a path of its own on another disk. One install runs while that disk isn't mounted. The file is "not there", the entry goes, and once the disk is back nothing names the copy.

**Fix:** the entry goes only when the installer or `credential delete` has itself removed the last copy there. Otherwise it stays, with a note "nothing found at <path>". The operator removes the entry by hand if the place is gone for good.

### F. `INSTALL` isn't defined for the `credential` commands (LOW)

Rule 7 says "this run's own command line", but the switch prints `INSTALL` and `INSTALL FILE` too. After `install -y --owner beta` → A5 → `switch file`, the last lines of the switch can only be `sudo gh-broker install --secrets-file …`. Whoever follows them doesn't get beta added, and nothing says so. **Fix:** the `credential` commands print the plain `sudo gh-broker install`, plus: "if the installer sent you here, use the line it printed".

## Checked, no finding

- The switch without `--without`: one name unreadable and another differing; both stores with gaps; encryption broken; run again after a crash before and after the config write. Each stop prints an accepted command, and the next run gets further.
- Equal copies: deleted only after a passed test, after a fresh read of both, never after a failed sync. A crash in the middle leaves a complete store in use.
- `.cred.old-<time>` isn't read by anything that lists `*.cred`, and `mv -n` with a new name always moves. The message should say how to put a file back: rename it, then run the installer.
- `take` leaves the copy; run again it is accepted and changes nothing.
- The sums are right: 1,150 and 2,000; 29 out, 46 in.

## The owner page

**Could go from the decisions:**

- **3** (no command for a single token): a detail. One sentence under "The shape" is enough.
- **6** (config names no store): follows from the first condition, as the page says itself. It is already in the list of upgrades.

**Missing in "Upgrades":** under "Sometimes", a `--config` file that names the other store (B).

**How common:** plausible. The scrub case is rightly first. "Everyone else has nothing to do" is true if B is added.

**Wording:**

| Now | Better |
| --- | --- |
| "If something is missing or can't be read, it stops before it changes anything." | "If a credential it needs is missing or can't be read, it stops before it changes anything. At a terminal it asks for a missing token; an optional one may be left out." |
| "Your conditions" 1: "Only the store in the config counts" | add: "A credential that lies only in the other store stops the install; it isn't used." |
| Decision 2: "that one counts from then on" | "the installer then uses the value already in the file, which may be older" |
| Decision 5: "A rebuilt machine with remains of the old install needs the flag once" | add: "So does a first install that was cut off shortly before its end." |
| "All checks before the first change; the `otp` commands restart only if the service can start." | "The installer checks everything before its first change. `otp rotate` and `otp setup --scrub` no longer restart a service that couldn't start again." |
| "traces of an install" | "parts of an earlier installation (the program in `/opt/gh-broker` or its systemd settings)" |

# Third look: the installer asks

At the rewritten `428-split.md` and `428-split-detail.md`. By reading only, against `origin/next` and `fix/secrets-path` (6f585b6).

**Result: the right shape, simpler than before. Not ready to build until 1 to 5 are fixed in the detail file and 6 to 8 are on the owner page.** All the fixes are small.

## Must change before building

### 1. "Delete the copy" can delete from the storage the service uses (HIGH)

`drop` always takes the name out of O. In a move, O is the storage the config still names (O = C).

- The file is in use. At a terminal: `install --secrets-provider systemd-creds`. An old `.cred` for `owner-read` differs. C8: the operator picks "delete the copy". The entry goes from the secrets file at once; `drop` allows it, because S has a readable value. At the next question the operator cancels, or the service test isn't reached. The config still names the file, and the service can't start any more: a required token is missing. If it was the last name, the whole file is gone.

The crash table says "drop: C, unchanged", and "Moving" says nothing the service uses is changed until step 8. Both are untrue here. C7 and C9 have the same option.

**Fix:** while O is C, `drop` isn't carried out. The answer is remembered and done in step 10, after the service test. The text says "is deleted at the end of the install", and a cancel says it wasn't done. Test: every answer with O = C, then cancel, then start the service on C.

### 2. In a move, Enter can bring back an old value (HIGH)

C8 has "Enter leaves both" and doesn't say which one counts afterwards.

- systemd-creds is in use, an old secrets file is there. At a terminal: `install --secrets-provider file`. "otp-seed is different in the two storages", Enter. Both stay, and the install goes on with S, the old key. The authenticator entry no longer works.

**Fix:** if S isn't C, the question has no harmless default: "1) use the value the service has now, 2) use the one in <S>, 3) cancel", Enter cancels. If S is C, the third option says "leave both; <S> goes on being used".

### 3. A config changed during the questions is overwritten (MEDIUM)

The config of the run is built in step 2 and written in step 8. In between, a question may wait for an hour. Step 7 compares only S.

- During a question, `gh-broker agent add` writes the config (`writeConfig` in `agent-cli.ts`, for `claudeConfigDirs`). The installer then writes its older version over it. Nobody notices.

**Fix:** under the lock in step 7, read the config again and compare it with the one from step 2; if it differs, stop with "changed meanwhile, run it again". `agent-cli.ts` takes the same lock for its write.

### 4. Answers can't be carried out when the config is gone (MEDIUM)

P2 at a terminal goes into the round, and `put` writes at once, before step 6.

- `/etc` is new, `/opt/gh-broker` is still there. The service user and group don't exist yet, so `requireGid` throws at the first answer. The config folder may be missing as well; then there is no place for the file, and `withLock` runs without a lock.

**Fix:** with no config, answers are collected and stored in step 7, as on a first install. There is no running service that would profit from doing it earlier.

### 5. Two missing names can print commands that lead in a circle (MEDIUM)

C3 prints `--secrets-file <O's path>`, C4 prints `--secrets-file <file>`. The option exists once per run.

- A script, S lacks `owner-read` (it is in the secrets file) and `owner-write` (nowhere). With O's path it stops for `owner-write`; with an own file that holds only `owner-write` it stops for `owner-read`.

**Fix:** one command for all names together. O's path is printed only if O has every missing name; otherwise one own file, with the list of all missing names.

In the same place: P3 prints the move with `--secrets-file <O's path>` only if O *doesn't* have everything, while the owner page and "By hand" show both lines. And P5 doesn't offer plain `--secrets-provider file` when the file already has everything. Correct both cells, since the table is the test.

## For the owner page

### 6. A script that goes through, but with older values (HIGH)

The page lists only scripts that stop. This one doesn't:

- The host once moved from systemd-creds to the file. The old `.cred` files are still there, because released versions leave them. The script has always had `--secrets-provider systemd-creds`. Today the values in the file are taken and encrypted. In future the named storage counts: it is complete, so the script goes on with the old tokens and the old OTP key, and the config changes to it. The note at the end names the difference.

That follows from "a script names the storage and goes on with it", so it isn't a contradiction. But he should read it. **Text:** "Rare: a script names a storage that still holds older values. It goes through and uses those, also the old OTP key; the end of the output names each difference." The note must say "the codes now come from the older key".

### 7. Decision 2 goes further than his words

He wants a script to go on *when it names the storage*. General's condition: with no storage named and something to decide, it stops. An optional credential that is only in the other storage is something to decide; at a terminal C7 asks.

**Fix, and then it is no longer a question:** named: goes on without it and names it. Not named: stops, and prints the line with `--secrets-provider <S>` (accepted, goes on without it) and, if O is the file, the one with `--secrets-file`. The case goes into the list of scripts that stop, as rare.

### 8. "Where this differs" isn't complete

Add:

- **Answers count at once.** "Stop before any change" now holds for the install itself. What was answered stays, also after a cancel. The page says so further up, but not as a difference.
- **At a terminal a differing copy can be deleted before the service test,** because the operator says so. "Only if it is the same, after the test" holds for what the installer does by itself.
- **The rule for the optional ones,** as in 7.

### 9. Decision 3 can't be both

"You see the exact lines before anything is pushed" is right, since existing test lines need his yes. But then building doesn't go through without another question. Say it: his yes to the 13 tests and to #429's lines comes after building and before the push. Otherwise put the lines on the page now; the detail file already has the table.

Decision 1 is right and doesn't contradict him: the script does go on if the named storage is complete. Add that a lost or unreachable OTP key has to be made anew in this case, not only the tokens entered again.

## Smaller points for the detail file

- **The same move command again.** Once step 10 has removed the file, it stops because the file can't be read. That stop has to print the line without `--secrets-file`; a hint in an earlier run's output isn't enough. If the run died after the config was written and `otp rotate` ran in between, the same command stores the old key over the new one. The stop or failure text after step 8 should already say "from now on without `--secrets-file`".
- **An entry that isn't a text, in a file being moved.** If the config doesn't use it, step 1 lets it through, but P8 calls the whole file damaged. Then step 10 can't clean up anything and the note comes on every run. Say what holds: either the note names `sudoedit` and the entry, or step 10 removes the equal entries and leaves this one as it is. It must never vanish through the rewrite: `readSecretsFile` leaves such entries out.
- **The lock may be taken over after 60 seconds,** even if its process lives. Steps 7 and 8 encrypt, decrypt and sync every credential one after another. Check `still()` before each write and stop if it is false.
- **A new key and "changed meanwhile".** The key is shown first and stored after. Compare before showing it as well; if storing is refused, the text is "the key above is not in use". The same in step 7 for C6. If the npm token was already created there, name it, so it can be revoked.
- **`choose` uses `parseInt`,** so "2 or 3" counts as 2, and 2 deletes. For these questions only the bare number should count; anything else asks again.
- **PRs 2 and 3:** "no release between" can't be relied on once 2 is on `next`. Keep them stacked and merge them together. PR 1 alone is fine.

## Checked, no finding

- Cancel or crash between two answers with O ≠ C, and between the round and step 6: C stays complete, the next run goes on with the open names.
- Step 8 in both directions: after each write the config names a storage that is complete, and the drop-in fits. The new order (config first, then the drop-in goes) is right.
- The move with `--secrets-file`: names the config doesn't use aren't taken, aren't refused and stay in the file, as described.
- A first install, with and without a storage named; the stop for two paths (#429, `secrets.leftover`).
- An answer that settles or opens a later question: the loop ends.
- Sums: 1,050 and 1,700; 13 tests, 8 and 5; 67 out, 13 in; #429 30 out, 46 in. The test estimate is tight, because of the rows for O = C.

## What can still go

- **"Enter a new value" in C3 and C7.** Step 5 and `--secrets-file` do it. C3 becomes: use the copy, or cancel.
- **"One by one"** in the question that copies all. Whoever doesn't want one of them settles it afterwards.
- **The question for names the config doesn't use (C9).** It comes at every install at a terminal and decides nothing about the service. The note is enough, with the `sudo rm` line, or `sudoedit` for the file.
- `secrets.leftover` stays: without it a differing copy at a path of its own is no longer named after a move.

# Fourth look

By reading the two files only; the code as known from the third look.

**Result: points 1 to 9 and the small ones are solved. Both additions hold. One new break (A) and one trap in the code (B) have to be corrected, and the places under "Where a builder would guess" need a sentence each. After that it can be built; no further look at the design is needed.**

## The two additions

**Remembered answers.** Gone through:

- Token typed or copy chosen, then cancel or crash before step 7: nothing was stored, the config's storage is unchanged, the next run asks again. Right.
- "Make a new key" in a move, then cancel: no key was made or shown yet. Right.
- Key shown in step 7, crash before storing: the key isn't in use, the next run makes and shows another. No text can be printed after a crash, so the sentence of today has to stay next to the key: "If this install fails and the next run shows a different key, use that one."
- Key stored in S, crash before the config: the service stays on C with the old key. The next run finds both, C8m asks which one counts. Right.
- Deletion remembered, then the service test fails: not carried out, asked again. Right.

**Rule 10.** With O's path left out, the own file is accepted and gets further. No circle.

## Must be corrected

### A. A deletion in the round makes the run stop itself (MEDIUM, PR 3)

- S is C, systemd-creds, with `secrets.leftover`. The operator deletes the last copy there. `drop` then removes the entry by a config write of its own. The next answer, or step 7, compares the config with the text from step 2: "changed meanwhile, run it again". Without that check, step 8 would write the entry back.

**Fix:** `drop` in the round doesn't write the config. The run leaves the entry out of the config it writes in step 8. Only step 10 writes it itself.

### B. The lock doesn't cover asynchronous work (HIGH, PR 1)

`withLock` releases the lock when `work` returns. `credentialPlan.storeSystemd` and `storeFile` are `async`, and their tests stay. If a builder puts them inside `withLock` as they are, the lock is gone at the first `await` and the writes run without it. No error shows that.

**Fix, as a rule in the Lock section:** the plan runs before the lock, with an `encrypt` that only collects names and values. Under the lock there is only synchronous work: compare, write, sync, read back, drop-in, config. A test checks that the lock is still held at the last write.

## Where a builder would guess

| Place | What is open | Suggested sentence |
| --- | --- | --- |
| **PR 1**, contents | Which steps and states belong to it isn't said. The storage rules only change in PR 2 | "PR 1: steps 1, 2, 5, 6, the encryption test (rule 6), P1, P4 for S, P6, P7, the lock, the config compared in step 7, the `otp` rule. Which storage counts, and fetching from the other one, stay as today. A failed encryption test prints `--secrets-provider file`." |
| P3, "start with an empty one", S is C | Rule 5 says "at once", but the folder is only made in step 6, `storeSeed` can't read a damaged file, and when the damaged file is renamed isn't said. Renamed at once, a cancel would leave the service without its file | "After this answer all others are remembered, as without a config. The damaged file is renamed in step 7, just before the first write." Rule 5 and the crash table get the same case |
| Rule 8 | `put` is "`storeSeed` as it is today", which replaces without renaming. Does the rule hold for `otp rotate` too? | "The rename is in the `rename` effect in `real-deps.ts`, so it holds for `put` and the `otp` commands. `storeSeed` stays." |
| First question of a move | It offers all names, also optional ones, and Enter cancels. C7 says Enter leaves it. What if only optional ones are missing? | "If only optional names are missing, the question is skipped and C7 asks for each." |
| C8m | "Enter cancels" in the table, "except for an optional credential" under "Enter" | "C8m cancels for every credential; the exception is C7 only." |
| C7, script | Does a storage in the `--config` file count as named? | "Named means by option or by `--config`, as in rule 1." |
| Rule 10 | "Every missing name": with or without optional ones? "Differs": also names the config doesn't use? | "Every needed name that is missing; only names the config uses are compared. Optional ones that are readable nowhere are left out of the list." |
| Remembered deletion, step 10 | What if the copy has changed since the question? | "It is deleted only if it is still the copy the question was about; otherwise it stays and is named." |
| Error in step 7 or 8 after a new key was stored, S isn't C | The texts under "Cancel" only know the round | "The key above is stored in <S>, but the service still uses <C>. Keep both entries, run the same command again and choose the one in <S>." |
| The loop | "Read S and O, take the first open name": remembered answers must count here too, not only in step 5, or the same question comes again | "Read S and O, with the remembered answers on top" |

## The owner page

- "The script stops … or there is no config" isn't true for a normal first install: F1 goes on with systemd-creds. **Better:** "… or the config is gone although gh-broker was installed here, or on a first install the secrets file already holds something".
- "Rare" lacks one case that goes through today: "the secrets file in use has an entry that isn't a text, such as `"npm-token": 123`".

## PR 1 alone

The scope is right and it can be merged by itself. It is ready to build once B and the first row of the table are in the detail file.

# Fifth look

By reading only: both design files of today, `credentials.ts` and the tests named there. PR 1's code isn't judged here.

**Result: not ready to build yet.** One function is the right shape, and the steps no longer decide by themselves. But its input is incomplete in four places, so a caller would have to add a rule of its own (1 to 4), and three states aren't unique (5 to 7). Each needs a few sentences, no new design.

## Must be corrected

### 1. The call after storing gives wrong notes (step 9)

The table says "a new reading and call after step 8", but not with which input.

- With the same `given`, every value given in the run is C1 again. A differing copy of it is then never named.
- After step 8 the config names S, so S is C. The note "the codes now come from the older key" only exists while S isn't C, and is lost.

**Fix:** say the input per call. For steps 9 and 10: the config as just written is the deployed one, `given` is empty, `answers` holds only remembered deletions. Whether the codes changed to another key is taken from the answer of step 5 and handed to the notes.

### 2. A remembered answer isn't tied to what it was about

"Compared with `seen`" is said for answers carried out at once. In a move an answer is only remembered. If the copy changes before step 5 reads again (an `otp rotate` during a question), the old answer silently applies to a new value. `changedSince` can't notice: `seen` is then the new one.

**Fix:** each answer keeps the two values it was about, in memory. If one of them differs at a later reading, the answer lapses and the question comes again; a remembered deletion isn't carried out and is named. Compare per name, not by the signature of the file: a `put` rewrites the whole secrets file, and every "leave both" would lapse with it.

### 3. The npm token this run creates isn't in the input

With `--npm`, `credentialPlan` creates `npm-token` even if one is stored. The function doesn't know that.

- At a terminal it asks C7 or C8 about a token that is about to be replaced.
- `-y --npm` stops today because creating needs a browser login. PR 1 does that before the first change through the plan's dry run. If the plan only gets the names "still to be typed" in step 5, that stop moves to step 7, after keys were shown.

**Fix:** input `creates` (the name, or none) from `planNpm`. New state C1n: given wins; at T it is created in step 7, no question; at U stop with today's text, or a token by `--secrets-file`.

### 4. "Keeps the service from starting" has two answers for one state

An optional `.cred` that can't be decrypted: the installer leaves it out of the drop-in, so the service starts. The `otp` commands keep it in on purpose, so it doesn't. Also, a missing OTP key is "needed" (C5), but the service starts without it; PR 1 has rows for that (`store-commands.test`, "the other key never set up").

**Fix:** define the field as "if every stored name the config uses is handed over", only for `cantStart`: unusable under systemd-creds, or missing and in `startCredNames`. Not derived from C3 to C5. Add a second field "goes into the drop-in" for the installer.

### 5. C9 overlaps

"The copy is unusable" is also true for names in C1, C4, C5 and C7, so an entry with one state has two. **Fix:** C9 is only "the config doesn't use the name". An unusable copy becomes a field of its own beside the state, with its note.

### 6. A new key with something already there

C6 covers "missing in S" only. Open: a key only the new config names, and S has an unusable `.cred` of that name, or O has a readable one. **Fix:** treat both as C5. Only "nothing in S and nothing in O" makes a key without asking.

### 7. First install against P3

By its wording P3 ("holds none of the required tokens and none is given") holds on every first install, and F1 doesn't say which rows it switches off. **Fix:** "With F1, P2, P3, C3, C5, C7, C8 and C8m don't apply. P4 and P5 do. At U a missing required token stops with `--secrets-file`."

### 8. When encryption is tested

P5 belongs to step 3, but needs `writes`, which comes out of the same call and changes with each answer. In the round `put` encrypts at once. **Fix:** the test runs as soon as `writes` is true, before the first answer is carried out, and at the latest before step 6; then call again with `encrypts: false`. `writes` counts values given, to be made, to be created and to be typed.

## 1. One answer?

| Step | Decides by itself? |
| --- | --- |
| round, script stop, step 7 comparison, `drop`, cleanup | no |
| notes, `cantStart`, encryption test | not once 1, 4 and 8 are fixed |
| storing | `credentialPlan` still decides about the npm token (3) |
| after an answer at the prompt | right when carried out at once, since it reads again; when remembered only with 2 |
| changed meanwhile | right between steps 5 and 8; before that only with 2 |
| in a move | right up to step 8; afterwards only with 1 |

## 2. States

With S as readable, unusable or missing, O as the same three (readable: same or different), and required, optional, key or unused, every combination has a row and one outcome each for T and U, except those in 3, 5, 6 and 7. An entry that isn't a text counts as "no readable copy" in O and as P4 in S. Several P states can hold at once; say that they are handled in the order P4, P3, P5, then P8 and P9 as notes.

## 3. Fit with PR 1

After PR 3 only one decides, with these additions to the list of what goes:

- **The dry run in `preflight.ts`** (`credentialPlan` with collecting effects, `later`, `values`, `decrypted`): PR 2. It is the second place that finds out what is missing, and it isn't in the table. Its stop for `-y --npm` has to move first (3).
- **`readExistingSecrets` in `checkPlaces`,** whose result is dropped: PR 2, together with `readExisting` in `planInstallSecretsPath`.
- `credentialPlan` stays as the part that carries out. Values S already holds must be passed as existing, never as given: a given one counts as replaced and is written and reported again.
- Between PR 2 and PR 3 `decrypt` is still in the plan. It has to be passed as "nothing" from PR 2 on, or two places decide in between.

## 4. Size

**Where the bulk is:** PR 1 is half, 969 lines, about 230 of them moved. Of PR 2's 790, `credentialStates` with `readStores` is 300, the round with its texts, `put`, `drop` and remembered answers 300. All figures count lines added; with what goes (306, 200, 70) the source grows by about 1,370.

**Cuts that keep his words.** He wants questions about credentials that need a decision. The states of a whole storage can be a stop with the lines to go on, at a terminal too. The numbers are my estimates.

| Cut | Source | Tests |
| --- | --- | --- |
| P3 at T: no question and no "start with an empty one"; the same lines as at U. A damaged file isn't renamed by the installer, the message has the `sudo mv` line. Rule 5 loses its special case, the crash table two rows | 60 | 120 |
| P5 at T: stop with the line PR 1 already prints | 25 | 50 |
| P2 at T: stop with the two ways to go on | 10 | 20 |
| C7 in a move: no "delete the copy". The next install offers it. Then no deletion is remembered and step 10 needs no answers | 20 | 40 |
| Rule 8, renaming an unusable `.cred`: replaced as today; the question already says to try the host key first | 15 | 25 |
| The special message when the move command is run again after step 10; "from now on without `--secrets-file`" stays | 10 | 20 |
| **Together** | **140** | **275** |

That leaves about 1,810 and 2,375.

**Only with his yes:** without `secrets.leftover` about 100 source and 150 test lines less. A differing copy at a path of its own is then named once, at the end of the move, and no longer on every install. That goes against "on every install until it's settled", but only for a secrets file at a path of its own.

Not worth cutting: C8 and C8m, the dates, the new order of step 8, the lock.

## 5. The 18 tests

The count is right: 5, 2, 6, 4 and 1; 13 go, 5 change.

- **The 13 that go are needed.** Two describe fetching from the other storage, eleven belong to `detectSecretsProvider`, `secretsAdvice` and `seedExists`. Keeping those functions only for their tests would keep a second answer. The new table must have rows for `secret-store` 143 and `otp` 104.
- **Two changes are needed:** `credentials.test` 77 and 130, since `decrypt` and the plaintext entry leave the plan.
- **Three are titles only** (`credentials-switch-as-released` 48, 67, 73). The assertions stay; what has to change there is only the shared `decrypt` option. Leaving the titles is possible, but they describe a switch that no longer exists. Tell the owner that these three are wording.

**Missing from the lists for #429 and PR 1:**

- `secrets-path-install.test` 320 and 331 name `secretsPathInForce`; they change if PR 3 merges it with `secretsPathOf`. Keep the name for the shared function, then 320 can stay.
- `install-checks.test` 248 to 257 (`plan.imported`, `seedName`) and `store-step.test` 277 (`--npm`) depend on what step 5 hands on.
- In `tmp/pod/run.sh` the mutants `key-not-made`, `typed-not-handed-on`, `decrypted-counted-as-typed` and both `cant-start` ones lose their target in PR 2.

# Sixth look

By reading only: `428-split.md` and `428-split-detail.md` as of now. Only what would lead to a wrong build counts.

**Result: ready to build, once one sentence is added.**

## The sentence

**With no deployed config, C is none.** The definition says "none named: systemd-creds", which is meant for a config that names no storage. A builder who also uses that for a missing config gets, after P2 and the choice of systemd-creds, "S is C": P3 would hold for the empty folder, C8 would appear instead of C8m with its cancel, and answers could be carried out at once. The rest of the text says the opposite (rule 5, "not P3 (not in use)" in the table by hand, "with a config" in C8m).

Suggested, at the definition of C: "No deployed config: C is none, so S is never C, and `inUse` is empty. The default systemd-creds holds only for a config that names no storage." Add to the P2 row of the test: systemd-creds chosen, empty → C4 and C5, not P3.

## The fifth look

All eight points are in, the six of the report among them: input per call, answers that lapse per name, `creates` with C1n, the separate field for the start of the service, C9, C6 and F1 without overlap, the encryption test before the first question. The cuts are in; `secrets.leftover` stays. The dry run in `preflight.ts` is on the list of what goes.

## The menu for P2 to P5

- **No loop.** Each of the four states asks once; one that comes back stops. Followed by hand: P3 to P5 and back, P5 to P3 and back, P4 to an unreadable O, P2 to either storage. All end.
- **Nothing written before the answer.** The menu is in step 3, before the round. If such a state only appears after an answer was carried out, the run stops and lists what was settled. If answers were only remembered and the storage changes, they lapse, since their two values are swapped.
- **Same as the option.** The choice becomes `named` and step 3 starts again, which is what the printed line does. The menu is offered from one required token in O on, the line only if O has everything. That is a wanted difference: at a terminal the round asks for the rest, a script can't. `ways` carries both facts, so no caller has to work it out.
- Choosing systemd-creds while the deployed config has a `secrets.path` of its own isn't P7, because the run doesn't name that path. It is dropped as described under "Moving". That part is in PR 3, so PR 2 alone would stop there; both are merged together, so this is fine.
