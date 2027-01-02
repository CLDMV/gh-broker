# Final review of #429

Head 04761b53d2e182c122d3dceb94766e7dd7e88762 on #439's 508e52288463f06ef0f788be7eed7b5153b0d075. The whole version was read. No test, script or build was run.

**Not accepted.**

**YES, there is one more case of the mechanism: a relative path in the installed config, together with a new absolute one (39).**

## 39 (medium, must be fixed). A relative installed path doesn't stop when the run names another path

The rule is that a relative path in an installed config keeps stopping. `planInstallSecretsPath` only checks the path of the **merged** config. With `--secrets-path /srv/x/s.json`, or an absolute `secrets.path` in a `--config` file, that one is absolute, so the check passes.

What then happens, with `provider: file` and `secrets.path: "rel/s.json"` installed:

1. The service starts in `/` and reads `/rel/s.json`.
2. The loader accepts a relative path, so `--print-paths` prints `rel/s.json`, and that becomes the path in force. If the loader refuses the config for another reason, the default path becomes the path in force.
3. The installer looks at `rel/s.json` from the folder it was started in. Nothing is there, so "the old file is missing".
4. The run goes on. The tokens are asked for again or taken from the flags, a new OTP seed is made and shown, and all of it is written to the new path.
5. No copy command, no stop and no note. `/rel/s.json` still holds the tokens and nothing names it.

Nothing is deleted. But the "file in force is never touched, the run stops" rule is passed by, and the authenticator entry changes without need. If the installer happens to be started in a folder that has its own `rel/s.json`, it reads that one instead.

**Fix:** in `planInstallSecretsPath`, check `deployedPath` first: not empty and not absolute stops, whatever the run names, with the text that points to the deployed config. Better still, do it where `secretsPathInForce` is called, so that nothing looks at a relative path before. **Rows:** relative path installed plus `--secrets-path`, and plus a `--config` file, each expecting the stop. My page `429-mechanism.md` listed the relative path only under "no new path"; I missed this pair there.

## 40 (high for the branch, must be fixed). About 47 rows of `secrets-path.test` are red

`planSecretsPath` now returns `{ path, old, place }`, with `place` always set for a new path. The rows still expect `toEqual({ path: newPath, old: oldPath })`. `toEqual` ignores only properties that are `undefined`, so every "goes on" row with a new path fails:

| Where | Rows |
|---|---|
| single rows (first install, switch, links, hard link, spelling, old file missing, …) | 11 |
| "the pairs that are one file, in every mode" | 12 |
| "every pair" table, results "goes on" | 24 |

This is by reading; the count is by hand. The code is right, the expectations are old. Add `place` to them, with the real place as text (not taken from the function), so that the rows also prove the place.

The builder's table `429-table.md` doesn't contradict this: it says "0/0 rows ok" for the new source and "SURVIVED" for every mutant, so no row was loaded. It proves nothing. `run.sh` would stop at its green stage.

## 41 (medium, must be fixed). Mutants that survive, once 40 is fixed

| Mutant | Why no row notices |
|---|---|
| `new-place-not-used`: `secretsPlace = planned.place;` gone from `install.ts` | the text test looks for `planned.path`, `planned.existingFile` and `planned.after`, not for the place |
| `old-folder-stop-kept`: `secretsFolderMissing = undefined;` gone | no row names it. A first install would stop because the old folder is missing |
| `plan-place-dropped`: `planned.place ?? o.placeOf()` | in the rows for an unchanged path the write gets no place and works it out itself. Expect `planned.place` there |
| the real `look`: an error returned as "missing" (not in `run.sh`) | every row about an error replaces `look`. The link loop at the end of the file is tried on `isDir`, `folderExists` and `statDir` only. Add `look(loop)` = `error`; the fourth note text depends on it |

The first two need the two lines added to the text test. The third and fourth need one row each.

## The user's rules

| Rule | State |
|---|---|
| Four note texts | word for word, with `note:` in front |
| Printed last, only after success | yes, after the smoke tests; one call only, and a row counts it |
| `cp -np`, never a move | yes |
| Newly given `..` | refused before a credential, the config or the service is touched. Users, groups and folders come earlier, as agreed until PR B, so "Nothing was changed" isn't exact |
| Installed `..` path | used as it stands; the place comes from the system |
| Same file | same text, or device and file number as bigint. Equal times only choose the text |
| Relative installed path | stops with the right text, **except in 39** |
| No config, broken old file | stops, also if the named file holds tokens. In a real run `readExistingSecrets` stops first, names the file and says what to do; nothing of the content is printed |
| One real place per path | yes: `installPlaces` for the path in force, `planSecretsPath` for a new one. The write only compares before its rename |
| What can't be looked at stops | yes, for the old path, the new path and the folders |

## `--print-paths` with a config the new loader refuses

Right by reading. `--print-paths` still falls back to the default, but the installer takes the path straight from the deployed config, before users and folders are made. A config that isn't JSON or can't be read stops there. One row uses a config the real loader refuses, one checks the order in `install.ts`, and `run.sh` has a mutant for each. The one hole is 39.

## The folder looks

`isDir`, `folderExists` and `statDir` now throw on every error but `ENOENT` and `ENOTDIR`, with the path and the code, and a row with a link loop proves it. `ENOTDIR` counts as "not there": right for these, since nothing can lie below a plain file. For the path in force `readSecretsFile` stops on it before.

## Ordinary runs

| Run | Result |
|---|---|
| first install, either backend, no path given | the path is the default on both sides; no new check, no note |
| first install, `file`, new path | written at the new path, service reads it |
| first install, systemd-creds, with a path | refused by `secretsBlock`, as before |
| upgrade, either backend, same path | used as it stands, also under `/home` or in an open folder |
| upgrade, systemd-creds to `file` | as before; an old leftover file is named at the end |

No new stop for them found.

## Low, not blocking

- `checkServicePath` looks at the text and at the final place. A link on the way through `/home` to a good place isn't seen; the smoke test catches it. ACLs, second groups and open folders further up (15, 17) are as before.
- The test title "(27, 28)" uses numbers from the review files. Nobody else can look them up.

## Tests and commits

- **Existing test lines on `origin/next` (e2cd836) changed:** only `tests/secret-store.test.vitest.mts`, the row "returns {} when the file is absent" (two lines out, three in). It comes with #438, not from here. I can't see the approval itself. The two commits of #429 add two new files and one line in #439's `only-missing.test.vitest.mts`.
- Both commits are signed, conventional, and `Resolves #429` is there once. The commit texts are true, except "a relative path stops the run", see 39.

# Second look

Head 27c34e252323678a8e530532ef082ca3894a3c16, still on 508e52288463f06ef0f788be7eed7b5153b0d075. By reading, plus two one-liners for how the system answers on `/root/x` and a missing folder. No row and no mutant was run.

**Not accepted yet: seven rows are still red. The source is right as far as I can read it.**

**No new case of the mechanism.**

## 39 is closed

`secretsPathInForce` stops on a relative installed path, with the text that names the deployed config. In `install.ts` that is before the users and folders and before anything looks at a secrets path; only the config has been read. It doesn't ask what the run names, so `--secrets-path` and `--config` stop alike. Four rows cover both, with either backend, and a mutant removes the check.

No ordinary run stops now: no config, no path, an empty path and an absolute path go on as before. A relative path with `systemd-creds` stops too, but the service refuses that config already.

## 40: the 47 rows are right now, seven others are red

I went through every row of both files. The expected place is written out in all of them (`newPath`, `oldPath`, or the end of the link), not taken from the function. **I missed the following in the last look; they were red then as well.**

| Row | File | Why it fails |
|---|---|---|
| "under /tmp", "/var/tmp", "/home", "/root", "/run/user" (5) | `secrets-path.test` l.619 | see below |
| "hidden places are refused by default" (1) | `secrets-path.test` l.505 | see below |
| "passes exactly these arguments to planInstallSecretsPath" (1) | `secrets-path-install.test` | the call in `install.ts` holds a comment line (`// Only asked for a path that isn't new: …`). The row compares the whole text, and `squash` only removes white space |

**The six rows about hidden places.** They replace only `folderExists`. The order in `planSecretsPath` is: folder as the path, folder exists, **real place**, then the hidden check.

- `/tmp/x`, `/var/tmp/x`, `/home/x`, `/run/user/x` don't exist, so the real `place` stops with "the folder /tmp/x doesn't exist".
- `/root/x/secrets.json` can't be looked at by a normal user, so the real `isDir` stops with "Couldn't look at … (EACCES)".

Neither text holds "is under …". Fix in the rows: also give `isDir: () => false` and `place: (p) => p`. The code is fine: a real path in a folder that exists reaches the check.

**The seventh:** move the comment above the call, or put it in the expected text.

The row "a folder of another owner" was red before too (its folder has mode 0700); the new `chmodSync(dir, 0o755)` repairs it.

As it stands `run.sh` stops at the green stage, so no mutant would run.

## 41 is closed, by reading

The place, the reset of the missing-folder stop, the place of an unchanged path and the real `look` each have a line or a row now. Every pattern in `run.sh` finds its target in the source, and `head.sum` fits. `hidden-default-empty` and the `install-*` mutants say nothing until the seven rows are green, because those rows fail anyway.

## The grid

No expected result is wrong. No combination is missing that leads to another result. Three remarks:

- **Another spelling without `..`** (`/a/./s.json`) of the installed path isn't a column. It is covered by the row "another spelling of the same path".
- **Installed with `..`, another file named:** the grid points to "every pair", which has no installed `..` path. The code treats it like any absolute path, so the result is right, but no row has this pair.
- **The installed file or its folder is gone** (a disk that isn't mounted, say): goes on with a new path. That is known and belongs to #428.

## Texts, commits, existing lines

- "No secrets file or config was written" is true at every place it is used. The link rules from #438 still say "nothing was changed" in the same step; low, and older.
- Two commits, both signed and conventional, `Resolves #429` once. The commit texts are true now, the part about the relative path too. Nothing in the commits, comments or titles that shouldn't be there.
- Existing test lines: unchanged since the last look. The changed "returns {} when the file is absent" row is approved.
