# Review of #438 (the real place of a path)

Head c9afd0705abcdc759299a0fa7dd4d386ad2690d2 on next 8b0b401. **Not accepted.**

**Is there any place left that decides from text? Yes, one in the new code itself, plus one other caller.** `resolveWriteTarget` drops a trailing slash (finding 1), and the OTP state file still gets its temp place from text (finding 5). The folder, the links and the `..` are now right.

How this was checked: I read the code, and ran a scratch script (made-up values, removed again) against the real source, against next, and against the author's mutants. I ran no test suite. Where I say a test fails or a mutant survives, I worked it out from the code and the script; the pod run has to confirm it.

## Findings

### 1. HIGH, new in this PR: a trailing slash now loses all tokens

`basename("/a/s.json/")` is `s.json`, so `resolveWriteTarget` returns `/a/s.json`. The system says ENOTDIR for `/a/s.json/`. `readSecretsFile` also sees "not there" (`existsSync` is false), and returns `{}`.

Measured, with three made-up tokens in the file and `secrets.path` ending in `/`: `storeSeed`, the step behind `otp rotate`, replaced the file with only the new seed. No error. On next, `resolveWriteTarget` throws ENOTDIR for the same text, so nothing is written.

It takes a mistake in the config (`secrets.path` is changed to end in `/`), but then the other tokens are gone. The same goes for the config file with `GH_BROKER_CONFIG=…/config.json/`: `readDeployedConfig` says "first install".

Fix: refuse a path, or a link target, that ends in `/`, with the `PlaceRuleError` "doesn't name a file". Add a row for the path and one for a link target.

### 2. HIGH: the tests can't be green on the fixed source

By my count 16 of the 55 rows fail:

- **"an install without flags", 10 rows** (every shape where the file exists). It writes the same text again, so `expect(after[realRel]).not.toBe(before[realRel])` can't hold.
- **"an installed path with .. behind a linked folder", the 4 other rows.** The path is built with `join`, which removes the `..`. The path the test uses is the decoy itself.
- **"a file that isn't there yet" x `otp rotate` and x `otp setup --scrub`, 2 rows.** They expect the old token in a file that never existed.

"An installed path with .. and no link" is built with `join` too, so it only tests a plain path.

Fix: build both paths as text (`${d}/a/link/../s.json`). Compare the inode instead of the text to see that the file was replaced. Expect only the seed when there was no file.

The red stage proves little until then, because rows are red on both sources. The shape "the folder is a link and the file in it a relative link with .." is red on the old source for the right reason: the old code wrote to the decoy.

### 3. HIGH: the two mutants for the rule itself survive

All 10 mutants apply. These survive the tests as written:

| Mutant | Why | What kills it |
|---|---|---|
| `plain-realpath` | no row gives a `..` behind a linked folder | the row from finding 2, built as text |
| `text-folder` | the result is the same, only the temp file lies in the wrong folder (`a/` instead of `b/`) | look in `beforeRename` where the temp file is, or check the returned place |
| `temps-folder-error-swallowed` | no row where the folder can be entered but not listed | a folder with mode 0300 |
| `slash-root` | `join(folder, name)` gives the same result | nothing; remove the mutant |

`join-back` is killed for the wrong reason: it breaks absolute links. The mutant that matters is `target.startsWith("/") ? target : join(folder, target)`. It survives, because every relative target only starts with `../`. It needs a link target like `sub/../s.json`, where `sub` is a linked folder.

### 4. MEDIUM: the install doesn't keep the place it worked out

`install.ts` l.365 calls `resolveWriteTarget` for both files and throws the result away. Each write works its place out again. Prompts, the npm token and the seeds lie in between, which can take minutes. If a link changes in that time, the install reads the tokens from one file and replaces another, without a word. The condition was: if the place changes between that and the write, stop.

Fix: keep both places and give them to the writes, which compare them in the check that is already there. Do the same for the removal in the systemd-creds branch.

### 5. MEDIUM: one more caller of `writeFileAtomic` uses raw text

`writeStateAtomic` (`src/cli/otp.ts` l.269) passes `otp.statePath` as it stands in the config. `config.ts` only asks for an absolute path. `writeFileAtomic` then makes the temp place with `join(dirname(path))`. With `..` behind a linked folder, root creates the temp file in another folder. The rename still hits the right file, or fails with EXDEV on another disk, so nothing is lost.

Fix: refuse `.`, `..` and doubled slashes in `otp.statePath`, as `ghcr.dropDir` already does. Don't follow links there: that folder belongs to the service user.

### 6. MEDIUM: an install that worked before now stops

With `systemd-creds` and an old `secrets.path` whose folder is gone, the released version and next both go on. Now the install stops with `ENOENT: no such file or directory, realpath '…'`. `--print-paths` returns `secrets.path` for either backend, so this can happen on a plain upgrade.

Fix: a missing folder isn't an error when the backend is `systemd-creds`. For `file`, stop, but say "the folder … doesn't exist; nothing was changed".

### 7. MEDIUM: an error still counts as "not there" for the `.cred` files

`existsSync` on `<name>.cred` (install.ts l.138, 476, 493, 546; system.ts l.150; the listing in real-deps.ts l.320) has the same fault as the secrets file. If it errors at l.476, the install makes a new seed, shows it and stores it over the old one. It takes a disk or network error, since root isn't stopped by modes. It breaks the condition "a place that can't be looked at stops the install". One small helper that only takes ENOENT as "not there" covers all of them.

## `existsSync` on the secrets file

**What can go wrong**

| Error | When | Result |
|---|---|---|
| Lasting (EIO, ESTALE, ELOOP, EACCES on a network disk) | in `readSecretsFile` | `resolveWriteTarget` meets the same error and stops. Nothing lost. |
| ENOTDIR from a trailing slash | in `readSecretsFile` | all other tokens lost (finding 1) |
| Passing (a network disk that comes back) | `otp rotate`, `otp setup --scrub` | reads `{}`, then writes a file with only the new seed: tokens lost |
| Passing | install | new seed made and shown; the file is replaced if the tokens were given or typed in, otherwise the install stops for the missing tokens |
| Any | `removeSecretsFile`, install.ts l.557 | the plaintext file stays, and nothing says so |

**A clean way without touching the tests:** I found none. The mock offers no `lstatSync`, and its `statSync` always says the file is there. Any second look after `existsSync` would be shaped by the mock.

**The code:** `readSecretsFile` reads directly; ENOENT gives `{}`, everything else throws, ENOTDIR too. `removeSecretsFile` calls `statSync` first; ENOENT returns, everything else throws. Install.ts l.557 then needs the function to say whether it removed a file.

**The exact test lines** in `tests/secret-store.test.vitest.mts`. These need the user's yes.

Line 28, old:

```ts
import { readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
```

new:

```ts
import { readFileSync, existsSync, writeFileSync, rmSync, statSync } from "node:fs";
```

"returns {} when the file is absent", old:

```ts
		mockExists.mockReturnValueOnce(false);
		expect(readSecretsFile("/x")).toEqual({});
		expect(mockRead).not.toHaveBeenCalled();
```

new:

```ts
		mockRead.mockImplementationOnce(() => {
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		});
		expect(readSecretsFile("/x")).toEqual({});
```

"is a no-op when the file is absent", old:

```ts
		mockExists.mockReturnValue(false);
```

new:

```ts
		vi.mocked(statSync).mockImplementationOnce(() => {
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		});
```

The other rows in that file stay as they are. `mockExists` is then only used in the `beforeEach`; it can stay. The error rows (EIO, ENOTDIR) go in a new test.

## Is it worked out before anything is written?

| Step | Verdict |
|---|---|
| install, config and secrets | Checked before a seed is made or a token asked for, but after the service user, the groups, the folders and the node copy. The result isn't kept (finding 4). |
| install, unit, drop-in, `/opt` | Fixed places, no path from the config. |
| `otp rotate`, `otp setup --scrub` | Yes, each write works it out before it writes. The seed is shown first, and the error says the shown key isn't in use. |
| The check again before the rename | Right. A changed link stops the write and the temp file goes. The gap between that check and the rename is stated in the comment, and I accept it. |

## Ordinary installs

Default places don't stop anywhere new. New stops compared with the released version: finding 6, and a leftover temp file that can't be listed or removed. The second one comes after the `.cred` files are stored and before the config is written; running the install again repairs it. The stops for a link to nowhere and for a link in a folder others can write to came with #433.

## The 11 places

| # | Place | Verdict |
|---|---|---|
| 1 | the service opens the raw text (`secrets.ts`) | the measure; fine |
| 2 | the path in force (`install.ts`) | not in this PR; belongs to #429 |
| 3 | `planSecretsPath`, same text | only in #429 |
| 4 | the refusal of `..` | only in #429 |
| 5 | two names, one file | only in #429 |
| 6 | `resolveWriteTarget` | right, except the trailing slash (1) |
| 7 | `writeFileAtomic` temp place | right for config and secrets; raw text for the OTP state (5) |
| 8 | `removeLeftoverTemps` | right |
| 9 | `checkServicePath`, hidden places | only in #429 |
| 10 | `removeSecretsFile` | opens the raw text, so the right file; an error counts as "not there" |
| 11 | `oldFileNote` | only in #429 |

The author is right that 5 and 9 only exist in #429: next has no `src/cli/secrets-path.ts`. The same is true of 3, 4 and 11.

## Every other place in src and deploy

| Place | Verdict |
|---|---|
| `paths.ts`, `real-deps.ts` l.61, 302 | builds the default text; fine |
| `creds` folder, `join(dirname(config), "creds")` | text, but the installer, `otp` and the drop-in all use the same text; fine |
| `.cred.new` and its rename | same folder, checked names; fine |
| `readDeployedConfig` | `existsSync`; the check before it covers lasting errors, except the trailing slash (1) |
| `ghcr.dropDir` | a text with `..` or doubled slashes is refused when the config is loaded; fine |
| `verbs/ghcr/archive.ts` | text first, then the opened file is checked by its real place; fine |
| `scrub/paths.ts`, `scrub/store.ts`, `cli/scrub.ts` | `join(dirname(statePath))` in one shared function, so CLI and service agree; fixed for good by 5 |
| `otp/state.ts`, `lock.ts` | the temp and lock names are the path plus a suffix, no `join`; fine |
| `mcp-config.ts` | works through the opened folder; fine |
| `system.ts` node copy, `runtime-deps.ts`, unit, `/opt` | fixed places or the package's own files; only the real result is used; fine |
| `server.ts`, `agents.ts` | sockets in one folder, checked names; fine |
| `deploy/install.sh` | only its own checkout and fixed node links; no config or secrets path; fine |

# Second round: 0b720c19a76a74bd21622fea8f212b861b537a41

**Yes, there is a new case, so this stops and goes up as one page: `writeStateAtomic`, new in this round, falls back to the raw text when the system can't say where the folder is. Going through all of src again I also found three older places that treat an error as "not there" or as "done". I missed those three in round 1.**

**Not accepted.** How this was checked: I read the code and ran 11 rows of my own on real files, plus two wiring mutants against the builder's shared rows. The scratch is removed. I ran no test suite and didn't rerun the builder's table.

## The page: what is left

| # | Place | What happens on an error | Harm | Right rule |
|---|---|---|---|---|
| A | `writeStateAtomic`, `otp.ts` l.280–288 (**new**) | `catch {}` keeps the raw path, and the temp place is made from text again | Small. Measured with `/a/link/../st.json`, `link` to a missing folder: root made the temp file in `/a`, then the rename failed and the temp file went. The comment says the open fails there; it doesn't. | no `catch`: the error stops the write |
| B | `removeSecretsFile`, `secret-store.ts` l.130–136 (older) | the overwrite's error is swallowed, and `rmSync(path)` removes only the **link** | **High.** Measured with a linked secrets file whose target can't be written: it returns `true`, the install logs "removed plaintext secrets file", and the target still holds the token. When the overwrite works, a file of zeros stays behind. | overwrite and remove the file at `place`, then the link if there is one; if the target can't be removed, say so and stop |
| C | the listing in `real-deps.ts` l.322 (older, named by the builder) | `existsSync` false gives `[]`, so the drop-in is written with only the new seed | **High.** After the restart the service gets no other credential and doesn't start. The `.cred` files stay; running the installer again repairs it. | see below |
| D | `ensureStoreDirs`, `scrub/store.ts` l.136 (older) | an error makes `dedicated` true, so an existing folder gets mode 0700 and the service user as owner | Needs a passing error. The function's own comment says this must never happen to a folder it didn't create. | only ENOENT means "not there" |

B isn't a wrong place: the text opens the right file. It is the kept place not being used for the last step, and an error counted as success.

One more, low: `removeCredsDropin` (`system.ts` l.203). An error leaves the drop-in, and nothing says so.

## The findings of round 1

| # | Finding | Now |
|---|---|---|
| 1 | trailing slash loses tokens | closed, for the path and for a link target |
| 2 | tests red on the fixed source | closed by the builder's table (81 of 81); the pod run has to confirm it |
| 3 | surviving mutants | closed for the functions; the wiring isn't, see below |
| 4 | the install doesn't keep its places | closed for config, secrets, leftovers and the comparison before removal; the removal itself is B |
| 5 | temp place of the OTP state | closed when the folder can be looked at; otherwise A |
| 6 | systemd-creds with a missing old folder | closed: goes on; with `file` it stops and names the folder |
| 7 | `.cred` errors in the install | closed at all four places in `install.ts`; `system.ts` l.150 and the listing are below |

The three test places in `secret-store.test.vitest.mts` are as I wrote them.

## "Every other place", again on this head

| Place | Verdict |
|---|---|
| `paths.ts`, default texts in `real-deps.ts` | unchanged, fine |
| `--print-paths` | falls back to the default secrets path when the config can't be loaded; #429 and #428 read the deployed path directly, so it closes there |
| `creds` folder, `.cred.new`, drop-in | same text everywhere, fine; the listing is C |
| `readDeployedConfig` | closed (`isThere`) |
| `writeConfig` for the agent commands | works its place out inside the write, not when the config is read; the time between is short; low |
| `ghcr.dropDir`, `archive.ts` | unchanged, fine |
| `scrub/paths.ts`, `scrub/store.ts`, `cli/scrub.ts` | the store's folder is `join(dirname(statePath))`. I wrote that finding 5 would settle this; since `..` isn't refused, it doesn't. With `..` behind a link the scrub store lies in another folder than the OTP state. CLI and service use the same function, so they agree and nothing is lost. `ensureStoreDirs` is D. |
| `otp/state.ts`, `lock.ts`, `mcp-config.ts`, node copy, `runtime-deps.ts`, unit, `/opt`, sockets, `deploy/install.sh` | unchanged, fine |

## The table, and my own rows

**Same steps?** Yes. The script and the vitest file both call `allRows()` from `tests/helpers/real-place-rows.mts`, so they run the same code.

**Do they prove the installer?** Only in part. The "install" and "otp rotate" rows call the functions without a kept place, which isn't what the installer and `real-deps.ts` do. The kept place is covered by three separate rows, and the wiring by two rows that search the source for certain text. Two wiring mutants of mine pass both of those rows:

- `secretsPlace = resolveWriteTarget(paths.config)`: the secrets place is worked out from the config path.
- `if (true) secretsFolderMissing = err`: every error counts as "folder missing", so with systemd-creds the install goes on past it.

Fix: move working out the two places into a small function that takes the paths, returns the places and can be run on real files. Give the `otp` rows a kept place too.

My rows, new source:

| Row | Result |
|---|---|
| rotate with a kept place, `..` behind a linked folder | right file, decoy untouched |
| rotate, link moved between read and write | stops, both files unchanged, no temp file |
| rotate, linked folder moved between read and write | stops, both files unchanged |
| rotate, trailing slash | stops, tokens kept |
| config through a link target `sub/../c`, `sub` a linked folder | right file, link stays |
| missing folder | stops, names the folder |
| leftovers in a folder that can't be listed | stops with EACCES |
| removal through a link | returns true; a file of zeros stays (B) |
| removal through a link, target can't be written | returns true; **the token stays** (B) |
| state file, folder can't be worked out | temp file in the wrong folder, then ENOENT (A) |
| state file, trailing slash | the write alone would go to the file without the slash; `otp unlock` reads first and stops with ENOTDIR, so it isn't reached |

## `otp rotate`: is the seed shown before it is clear that the file can be written?

Yes, and the same for `otp setup --scrub`. The place is worked out in `storeSeed`, after `showSeed`. It is **not worse than before**: the order is the same, and next refused after showing too. For a place that is refused, the message is true: the shown key isn't in use and the old one still is. Still, the operator may have scanned a key that doesn't count. Working the place out before showing the key is cheap and better, but it isn't a reason to stop this PR.

With systemd-creds that message can be false. `storeSeed` renames the new `.cred` first, then lists the folder and writes the drop-in. If one of those fails, the new seed is already stored, but the message says the old one is.

## The two `.cred` places

**`system.ts` l.150 (`trySystemdCredDecrypt`): leave it.** On an error it returns null. Without the check, `systemd-creds decrypt` would fail and return null as well, so changing the line gains nothing. What counts is what the callers make of null:

- Install, this PR alone: a required credential is asked for or the install stops. An optional one is skipped with a note, the OTP seed among them. The `.cred` stays.
- Install with #428: covered. The names come from the folder listing, so null means "can't be decrypted", never "missing", and a needed one stops the install. I read this in `classify`, the same at d607145 and at the current head eadcb69.
- The scrub commands: stop with "could not be decrypted".

**`real-deps.ts` l.322 (the listing): not covered by #428.** The line is the same there. #428 changes the install, not `otp rotate`. This is C.

The fix has two parts:

1. In `real-deps.ts`, call `readdirSync(dir)` directly. ENOENT gives `[]`, everything else is thrown.
2. In `storeSeed` (`otp.ts`), list the folder **before** the encrypt and the rename. Otherwise the error comes after the new seed is in place, with the false message above.

**Test lines to change: none, for either place.**

- l.150 stays, so its rows in `system.test.vitest.mts` stay.
- For the listing, no existing test calls `storeSeed` or `listCreds` of `realDeps()`. The builder's reason doesn't hold here.
- The `storeSeed` rows in `otp.test.vitest.mts` don't record when `listCreds` is called, so the new order passes them unchanged.

New rows needed: a listing that fails with EIO stops before the encrypt; a missing folder gives only the new name.
