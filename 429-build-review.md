# Review of the build for #429

Head 6849f8f5d99f8881915144d405c581d0e1d71a51 on db1fde5. By reading, plus one scratch script with made-up values that called `planSecretsPath` and `writeFileFollowingLink`. No test was run.

**Not accepted: one high, four medium, five low.**

## 1 (high). Through a hard link, the service reads the old values

For "the same file under another name" the plan returns the path in force, while the config that is written names the new path. The write replaces the file with a rename. That separates two hard links: the new token is in the old file, and the new path keeps the old content. Shown with the script. `--check` passes, because the file at the new path is there. This is exactly the second, silently diverging copy.

**Fix:** always return and write the path the new config names. If it is a link to the old path, the write follows it. If the old path is a link to it, that link still works. For a hard link the old name is a leftover then: name it as such.

The design said only "goes on" for a hard link, and I didn't see it there either. It is corrected in `400-stores.md`.

## Medium

- **2. The link check is skipped for the same file.** `resolveWriteTarget` runs only if the planned path differs. If the new path is a link to the secrets file, in a folder others can write to, the config then names that link, and somebody else can point it elsewhere. Shown with the script. Fixing 1 closes it, if the check always runs on the new path.
- **3. A test that proves nothing, and a mutant that survives.** `join(dir, "old", ".", "secrets.json")` removes the `.`, so the test compares a path with itself. The mutant `resolve-compare` can't be killed by it, so `run.sh` should end with `fail=1`. Build the spelling as text: `${dir}/old/./secrets.json`.
- **4. A place the service can't read, or that others control.** A path under `/tmp`, `/var/tmp`, `/home`, `/root` or `/run/user` passes `--check`, which runs as root. The unit has `PrivateTmp` and `ProtectHome`, so the service doesn't see the file and fails after the restart, when the config is already changed. The same goes for a folder the `gh-broker` user can't enter. And in a folder that others can write to, somebody else can replace the file, OTP seed included. Until now such a path never worked, so this change opens it. Stop for both before anything is written.
- **5. The wiring in `install.ts` can be wrong without anyone noticing.** See below.

## The wiring: a test is needed

`--check` catches only one mistake, a file that isn't at the path in the config. It doesn't catch these:

- `existingFile` isn't read again from the new path: the tokens of a file already there are overwritten.
- `deployed` or `provider` is taken from the wrong config: the stop never comes, or always.
- The link check isn't called for the new path.
- Finding 1.

Move the block out of `runInstall` into one function in `secrets-path.ts`: deployed config, merged config and paths in, `{ path, existingFile, notes }` out. `install.ts` then only takes over the result.

**Test: `tests/secrets-path-install.test.vitest.mts`**, on real files, with the real `parseArgs`, `buildConfig`, `credentialPlan().storeFile()`, `writeSecretsFile` and the daemon's own loader for the read:

> "what the service reads at the config's path is what this run stored"

Rows: first install; a file already at the new path, whose other tokens stay; a switch from systemd-creds, where the leftover is unchanged; the same file by link and by hard link, with a new value given; `secrets.path` from `--config` instead of the flag. For file in force and another path: it stops, and both files and the config are byte for byte as before. Mutants: don't read again, return the old path, skip the link check.

## Low

- **6. No config, and files at both paths:** the text says to keep the one you want at the new path and run the same command again. The old file still has entries, so the run stops again with the same text. Add: move the other one away.
- **7. The leftover** is named in this run only. From then on nothing names it, though it holds tokens. Say so: `Delete it yourself once the service runs; no later install names it.`
- **8. A folder as the path** stops, but with the advice to restore the file from a copy. `it is a folder, name the file` is clearer.
- **9. `secrets.path` from a `--config` file** isn't checked for being absolute, as the flag is. A relative one means one file to the installer and another to the service.
- **10. Both new files** have a stray `/**` before the real comment.

## Checked

- **First install and switch from systemd-creds:** the file goes to the path the config names, and a file already there is read first.
- **File in force, another path:** stops before a credential or the config is written. The steps in the text are right. Nothing is moved or deleted by the installer.
- **Order at a crash:** secrets file (synced), drop-in, config, as released. After the first step the old state is whole, and the same command finishes the run. After the second, with systemd-creds in the config, the service has no credentials at its next start until the command is run again. That is as released and belongs to #428.
- **systemd-creds with a path:** refused by `secretsBlock` before anything is stored or deleted. The refusal can't delete the file at the new path.
- **A link that points nowhere, or in a folder others can write to:** stops, apart from finding 2.
- **There is no `--dry-run`.** `--print-paths` only reads and is unchanged.
- **"Nothing was changed"** is as inexact as everywhere until PR B: users, groups and folders come earlier.
- **Existing test lines:** none changed. Both commits are signed, and `Resolves #429` is there once.
- **`run.sh`:** honest. It says when the whole suite is skipped, and it would report finding 3 itself. The red stage fails only because the new file is missing, so it says little; the mutants do the work. None of them touches `install.ts`.

# Round 2: head 49e75f4b1425f5b7f501ff6334bdf3828af80c8d

By reading, plus one scratch script with made-up values. No test was run. **Not accepted: two high, one medium, five low.** Findings 1 to 10 are done, 5 only in part.

## 11 (high). A new case of the hard-link kind: following the note deletes the file in force

`planSecretsPath` calls every same file a hard link unless the last part of a path is itself a link. If a **folder** on the way is a link (`/srv/link/s.json` and `/srv/real/s.json`, with `link` pointing to `real`), both names are one and the same place. The run then says: `… is another name of the old secrets file and keeps the old content. Delete it yourself once the service runs`. Shown with the script: the old name holds the new content, and deleting it deletes the only secrets file, tokens and OTP seed included. A folder mounted at a second place gives the same.

The reverse exists too: if one name is a link and the other a hard link to its target, an old copy stays and isn't named.

**Fix:** don't guess before the write. Compare after it: only if the old name still exists and is no longer the same file as the new path, name it. That covers links, linked folders, mounts and hard links alike. Test rows: a linked folder, no note, and the old name reads the new value; a link beside a hard link, note.

## 12 (high). The tests fail on GitHub's runners and in any checkout under `/home`

The scratch folders lie in the checkout. On GitHub's hosted runners that is under `/home/runner/work`, and the new check refuses everything under `/home`. The k3s pod works in `/work`, so its run stays green while CI goes red. Shown with the script for such a path. **Fix:** make the list of hidden places part of `PathPolicy`, with the present list as default, and give the tests an empty one. The row that checks each place keeps the default.

## 13 (medium). Wrong wiring in `install.ts` still goes unnoticed

The new test drives the real functions, but through its own copy of the call. It turns red for mistakes inside `planInstallSecretsPath`. In `install.ts` itself it only looks for three texts and their order. These stay green: `current: null`, `printed` with another value, `checkLink: () => {}`, a `readExisting` that ignores its argument, `service` left out. No mutant touches `install.ts`.

**Enough is:** compare the whole call block in `install.ts` with the expected text, whitespace aside, and add two mutants in `install.ts` (`checkLink` empty, `current: null`).

## Can an install that works today be refused at an update?

If the config's path doesn't change, the plan returns at once. None of the new place, folder and owner checks run then.

| Install today | At an update | Right? |
| --- | --- | --- |
| Default path, default modes and owners, either backend | goes on | yes |
| `secrets.path` in the config, same path or the same `--secrets-path` on every run | goes on, also under `/home` or in an open folder | yes, no break |
| The same path in another spelling | goes on | yes |
| The path itself is a link | goes on by this change. The stop for a link in a folder others can write to comes from #400 and is agreed | yes |
| Path edited by hand, file moved along | goes on | yes |
| Relative `secrets.path`, edited by hand | **refused.** It works today only if the installer is started in `/`, because the service starts there. From any other folder the installer already looks at another file | right to stop, but the message has to help: finding 14 |
| Empty `secrets.path` | refused. The service can't start with it today, but an update used to drop the entry and repair it | small break: finding 14 |
| `--secrets-path` with a new path | stops, or the new checks apply. It failed today too, unless the file had been put there by hand | right |

All refusals come before a credential, the config or the service is touched. Users, groups, folders and the node link come earlier, as agreed until PR B.

## Low

- **14. The message for a relative path** names only what it got. Say what to do: `The service reads it as /rel/s.json. Write the full path in <config>, then run this again.` Treat an empty path as not set, as before.
- **15. "Can't enter" can be wrong.** Only mode bits and the main group count. An ACL or a second group of the service user isn't seen, and the run stops for a folder that works. The service user exists by then: ask with `sudo -u gh-broker test -x <folder>`, and use the mode bits only without that user.
- **16. The place is judged by the text of the path.** `/srv/x` that links to `/home/y`, or `/srv/../tmp/x`, gets through, and `/home/../srv/x` is refused. Use the real path of the folder.
- **17. Only the last folder is checked for others' write access.** If a folder above it is open, without the sticky bit, somebody can swap the whole folder. Check each one on the way.
- **18. "Can't enter" and "can be changed by others"** say what is wrong, but not what to do. Add `Use another folder, or change its mode or owner.`

## Checked

Existing test lines: none changed. Two commits, both signed, `Resolves #429` once. `src.patch` equals the source difference. The mutants fit the new code, apart from finding 13. Hard link, link on either side and a file already at the new path: the service reads what the run stored.

# Round 3: head e71e8504f2916239a7b105cfe5b894030c7edbb6

By reading, plus one scratch script with made-up values. No test was run. **Not accepted: one high but rare, two medium, four new low.**

## 19 (high, rare). A new case of the two-names kind: one file seen through two filesystems

Device and file number only work inside one filesystem. If the same file is reached through a second one, the device number differs, and the comparison says "different". Examples: a pool over single disks (mergerfs, `/srv/pool/s.json` and `/mnt/disk1/s.json`), a bindfs mount, the same share mounted twice with separate settings. The note then says: `The service no longer reads … It still holds tokens. Remove it …`. That is the file in force. Without a config, the stop says to "move the other one away too", with the same effect. An ordinary bind mount isn't affected, it keeps the device number.

Shown only with a stand-in for the comparison, since I can't mount anything; the rest follows from how these filesystems work.

**Fix, inside the user's four outcomes:** if the numbers differ but the content is byte for byte the same, treat it as "can't be compared": `Couldn't check …, it may be the same file under another name`. If the content differs, it can't be the same file. That closes the whole kind, without knowing any filesystem. The price: a true copy with equal content also gets the careful text. Use it for the note and for the stop. Rows: equal content and different numbers, for both.

## Medium

- **20. The mutant `error-is-different` survives,** so `run.sh` can't be green. No test makes the real `sameFile` fail; both rows about an error replace the whole function. That an error never counts as "different" is therefore unproven. Add: `realSecretsPathIo.sameFile(oldPath, "<missing>")` is `unknown`.
- **21. `hidden: []` does hide something.** The rows for the five places pass the list themselves. Nothing tests that it applies by default, and `install.ts` relies on that, since it passes no `hidden`. `?? HIDDEN_FROM_SERVICE` could become `?? []` and everything stays green. Leave `hidden` out in those rows (their paths are fixed, so the checkout's place doesn't matter), and add that mutant.

## Other states

| State | Result |
| --- | --- |
| Link as the file, linked folder, bind mount | same file, no note. Right |
| Hard link | after the write the old name is another file: named. Right |
| Hard link beside a link | compared after the write, named. Right |
| Crash after the secrets file, before the config; the config names the old path | no note was printed yet. The next run stops with "compare the two files", and the old one stays in force until the config is changed. Right |
| Second install after a finished or failed one | the config names the new path, no note. The advice is lost, no file is |
| systemd-creds chosen with a path | refused before the note |
| Switch from systemd-creds, old file left over | named. "No longer reads" isn't exact, it wasn't read before either. Harmless |
| Old file can't be read | "Couldn't check". Right |

## Is "once this install has finished without an error" enough?

Yes, in every normal mode. There are two checks: `--check` reads the new path through the daemon's own loader, but as root; after the restart each agent's smoke test needs an answer from the service, which loads all credentials before it listens. `--no-mcp-config` and `--non-interactive` skip neither. No flag does.

**One gap (low, 22):** with no agent left there is no smoke test. That happens if only the old shared group has members and none of those users exists. `systemctl restart` reports success even if the service dies right after, and `is-active` is only printed. The run then ends with "installed". Stop if the agent list is empty.

## Earlier findings

- **11** done for one filesystem, see 19. **12** done, see 21. **13** done: the whole call is compared, and three mutants touch `install.ts`.
- **14** done, empty and relative. One slip (low, 23): for a path from a `--config` file the message names the deployed config as the place to correct.
- **15 to 18** (low) are still open: ACL and second groups, the place judged by text, folders further up, what to do after a refusal. None blocks. They need a decision or an issue.

## Low, new

- **24. "It still holds tokens"** counts any entry: `{"note": 5}` and an empty value too. Count only non-empty texts, as `readSecretsFile` does.
- **25. File numbers above 2^53 are rounded** by `statSync`. Two files can then look the same, which only drops a note or lets the run go on. `statSync(p, { bigint: true })` avoids it.

## Checked

Existing test lines: none changed. Two commits, both signed, `Resolves #429` once. `src.patch` equals the source difference.

# Round 4: head 8ebc45f990ad1242065e2b6f2d5924d1052dac32, on next 8b0b401

By reading, plus a scratch script with made-up values (removed). No test suite was run. **Not accepted: one new two-names case, one high, five medium.** The note itself is what the user decided.

## 26 (medium, rare). A new two-names case, the other way round: two files taken for one

`resolve(o.next) === resolve(o.inForce)` compares text. `/a/link/../s.json` becomes `/a/s.json` as text. But if `/a/link` is a link to `/b/c`, the system opens `/b/s.json`. With `file` in force at `/a/s.json`, the run goes on: no stop, no check of the place, no note. The tokens in force aren't read. They are asked for again, and a new OTP seed is made. Nothing is deleted. Shown on real files. `--secrets-path` accepts such a path.

Cure: refuse a path with a `..` part, or drop the text comparison when there is one and let device and file number decide.

No other new case found. For one file seen through two filesystems the note now gives a careful text whatever the times say, also if the second view shows old times.

## 27 (high). The printed steps can lead to a path the service can't read

The stop for "file in force, another path" comes before `checkServicePath`. For `--secrets-path /tmp/x.json` it prints `sudo cp -np <old> /tmp/x.json`, then "set the path in the config", then "run the installer again". On that run the path named is the path in force, so `planSecretsPath` returns in its first line and nothing is checked. The service is restarted onto a file it can't see and stays down. For a folder others can write to, the tokens are copied there and nothing says so. Shown. The `mv` text had the same fault in the earlier rounds; I missed it.

Cure: check the folder and the place first, before any stop that prints a command.

## Medium

- **28. Without a config, a named file that holds tokens skips the place check too.** The new `return` stands before the folder check and `checkServicePath`. Shown with a folder of mode 0777. The same cure as 27.
- **29. The green stage fails.** `secrets-path-install.test`, "file in force and another path: it stops", still expects `The installer doesn't move it`. The text is now `The installer doesn't touch …`. `run.sh` stops there.
- **30. The mutant `notes-in-failed-run` survives.** It adds a second loop with another variable name, and the test only looks for the exact text of the first one. That a failed run prints no note is right by reading, but not proven. Count every `oldFileNotes()` call instead.
- **31. "Holds tokens" counts any entry.** `{"note": 5}` or an empty value counts, and the run goes on with that file although it has no token. With a terminal the tokens are asked for and a new seed is made, while the real ones lie at the old path. This was 24 (low); now it decides a run. Count only non-empty texts, as `readSecretsFile` does.
- **32. Without a config, a broken or unreadable file:**

| Old path | Named path | Result |
| --- | --- | --- |
| tokens | tokens | goes on, right |
| tokens | broken, unreadable or `{}` | stops with the copy command. But `cp -np` does nothing there, and the same command stops again, for ever. Say: `it holds no tokens; use another path, or put the right file there` |
| broken or unreadable | tokens | stops with "it may be the same file under another name", although it was just found to be another one. The user's rule says go on |
| broken or unreadable | nothing | the same text, though there is nothing to compare with |

In `install.ts` a broken file at the old path usually stops earlier, with #400's message.

## Is it exactly the user's version?

| Point | State |
| --- | --- |
| Gone, or same device and number: no note | yes. `ENOENT` and `ENOTDIR` only |
| Both times equal: second text | yes, word for word, with `note:` in front |
| Differ, missing or zero: third text | yes. Also if the new file can't be looked at, which is the careful side |
| Can't be looked at: fourth text | yes |
| Printed last, after success only | yes, after the smoke tests |
| `cp -np`, never a move | yes |
| Without a config | not fully, see 31 and 32 |
| No text says a file can simply be removed | yes, in the new texts |

- **Times too early, or a later write:** no. Both files are looked at in the last lines of the run, after the write, its `chown` and the restart. Nothing in the run writes the file after that.
- **Failed install:** every failure ends in `die` before the note. **Nothing written:** can't occur with `file`, the file is always written. **systemd-creds with a path:** refused before.

## `cp -np`

- **Both names are one file:** seen by the numbers, no command is printed. Through a second filesystem the target exists, so `-n` leaves it alone. No harm.
- **A linked folder on the path:** the copy lands in the real folder. **A link that points nowhere:** `cp` refuses.
- **Owner and mode:** `-p` as root keeps them, so a file the service reads today stays readable, and the install writes it again with `0640 root:gh-broker`. If the old name is a link, the file behind it is copied. Right.
- **Low, 33:** after the three steps the config names the new path, so no run ever mentions the old file, which still holds all tokens. One line in the stop would do: `<old> stays and still holds the tokens.`

## Earlier findings, rebase, tests

- **20** done: real `sameFile` on a missing file. **21** done: the default list is tested, with a mutant. **23** done. **25** done, in both places.
- **Rebase:** `next` has #433 as accepted. The write, link check and re-read use its functions. Nothing lost. `src.patch` and `head.sum` fit the source, all 31 mutants change it.
- **What `install.ts` passes in:** each argument is used by a test through the function, with stand-ins for the owner and the hidden list, and the call is compared as text. Two things around it aren't tested: taking the path straight from the deployed config, and the note loop (30).
- **Existing test lines:** none changed. Both commits signed, `Resolves #429` once.

# Round 5: head 5143b698c3383e9213084e24ec65a5ca0e0b8844

By reading, plus a scratch script with made-up values (removed). No test suite was run. **Not accepted: another "which file is it" case, 34. The whole mechanism is on one page now: `429-mechanism.md`.**

## 34 (high, rare). The installer can write another file than the one the service reads

Not in the new code, but in `resolveWriteTarget` from #433, which every write here uses. It follows a relative link as text. If a folder on the path is a link, and the file in it is a link like `../s.json`, the installer replaces a different file, and the service keeps the old values. No `..` in the path is needed, and an installed path is hit too. Shown on real files. Details and cure: the page.

**35 (medium), the same root:** an installed path with a `..` after a linked folder gets its temp file in another folder. On two filesystems the rename fails, and the upgrade with it. That is what General's decision rules out.

## Newly given or installed

The code doesn't ask where the path comes from. It compares the text of the merged config with the text in force: the same text counts as installed, any other as new.

| Case | Result |
| --- | --- |
| no flags, `upgrade`, config edited by hand | the merged config holds the installed text: used as it stands. Right |
| `--config` or `--secrets-path` with exactly the installed text, `..` included | installed. Right |
| the same file in another spelling without `..` | new, checked, then the same by the numbers: goes on. Right |
| another spelling with `..` | refused. Right |
| relative path in the installed config | still stops, and says where to correct it. The one installed path that does. Only a hand-written config can have it. General should confirm |

## 27 to 33

27, 28, 30 and 33 are done. 29 is done for that row, but see 36. 31 is done. 32 is done for a named file without tokens; for a broken old file see 37.

## New

- **36 (medium). The green stage fails again.** `no config, the old file can't be read: it stops without move advice` still expects `Couldn't check … against`. The code now goes on. The row contradicts the table in the same file.
- **37 (medium). The table took over what the code does in four rows:** no config, old file **broken**, named file missing, empty or broken gives "goes on", and so does a named one with tokens. In a real run `readExistingSecrets` stops on the broken old file first, so nothing bad happens. But the rows state the wrong thing: a file that can't be read isn't empty, as the comment in `entries` says itself, and going on would make a new seed. For the first three expect a stop. The fourth is the user's rule in `planSecretsPath`, but the installer doesn't follow it because of that earlier stop. Decide which of the two holds. I'd keep the stop.
- **38 (low). What the table leaves out:** the pairs that are one file (link, linked folder, hard link) in all three modes, an old path that gives an error, and `file` in force with the old file missing is only right until #428.

The other rows are right. `systemd-creds` with a broken named file "goes on" in this function; the install stops when it reads that file.

## A released setup's update

systemd-creds without a path: the path is the default on both sides, nothing is checked, no note. `file` at the default place, or with an installed absolute path: the same. Only the link shapes of 34 and 35 can fail, and those only since #433, which is in no release yet.

## Checked

`src.patch` and `head.sum` fit, all 38 mutants change the source. Both commits signed. Existing test lines on `next`: none changed.
