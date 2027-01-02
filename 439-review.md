# Review of #439 (only a clear "doesn't exist" counts as missing)

Head 106334cd98cb4f5a08654deb9c262f1d27c31f49 on #438's 1f620e5167ea4eb19b3beb9deb62339fe61ae4cd. **Not accepted.** One point must be fixed here (finding 1).

**YES: there are cases of the mechanism outside the builder's list. Two matter:**

- **`--print-paths` (`src/index.ts` l.57–61), used by the installer.** Any error while loading the deployed config counts as "it names no `secrets.path`", and the default place is used.
- **`removeAgentGroup` (`system.ts` l.122–125), used by `agent remove`.** A failed group lookup counts as "no such group". Nothing is emptied, but the command says the group was emptied.

How this was checked: I read the code, and ran one-liners on made-up names and files for how `getent`, `id`, `spawnSync` and `mkdirSync` behave. No tests, scripts or builds were run, so nothing here says that the suite is green.

## The two cases

### `--print-paths`

`readDeployedConfig` stops later when the file can't be read or isn't JSON, so a lasting read error is caught. What isn't caught is a config that is valid JSON but that the new version's loader refuses. The installer merges the config and may repair it, for example its tools, which come from the shipped example. The run then goes on with the wrong secrets path.

With `provider: file` and an own `secrets.path`:

1. The secrets are read from the default place, so none are found.
2. A new OTP key is made and shown.
3. Without the tokens on the command line, a non-interactive run stops there. With them, or typed in, they are written to the default place.
4. The config keeps its `secrets.path`, so the service goes on reading the old file. The install says "installed", and the key it showed doesn't work.

The old file isn't touched, so nothing is lost. #429 closes this: at b65a5d7 `install.ts` reads the path straight from the deployed config. It doesn't have to be fixed twice, but #439 shouldn't be called complete for the installer until #429 is in.

### `removeAgentGroup`

`agent remove` has just found the agent in `/etc/group`. `removeAgentGroup` then asks `getent` again and does nothing on any exit code but 0. `run` throws when the command can't be started, so that part is fine. A lookup that fails in another way (a killed process, a read error inside the lookup) is a "no".

The command then prints "unregistered (group … emptied)" and exits 0, while the agent keeps its access. It takes a passing error, but this is the step that closes the agent's socket.

Fix: treat only `getent`'s exit code 2 as "no such group" and throw on the rest. The existing test uses `fail(2)`, so it stays as it is. A read error inside the lookup can also give 2, so `agent remove` should read `/etc/group` again afterwards and check that the group is empty.

This is outside the three parts the rule names, so it can be its own issue.

## Findings

### 1. MEDIUM, must be fixed: after the rename, the `otp rotate` message is false

The new order is right: list, remove the side file, encrypt, rename, drop-in. The message is the same for every failure: "the key above is not in use and the old seed is still the stored one".

| Fails at | Is the message true? |
|---|---|
| listing | yes |
| removing the side file, encrypt | yes |
| rename | yes |
| `writeDropin`: its folder, the file, `systemctl daemon-reload` | **no: the new seed is already stored** |
| file backend, any step | yes |

An operator who believes the message throws the new key away. At the next restart of the service that key is the valid one, and the old one no longer works. `otp setup --scrub` has the same text and the same fault.

Fix: let `storeSeed` say whether the rename has happened, and give a second text for that case: the new seed is stored, the key above is the one to keep, the service wasn't restarted, run the command again. Add a row where `writeDropin` throws.

Next to it, low: `writeCredsDropin` writes the drop-in in place. A full disk leaves it empty or cut off, and the service then starts without its credentials. The atomic writer is already there.

### 2. LOW: `readJson` for the version file

`readJson(package.json)?.version ?? ""` overwrites a right version with an empty line when the read fails. The "package is newer than the service" warning then stays away. It takes a passing error, because the same file was copied a moment before. Let it throw.

### 3. LOW: `scanConfigFolders` (`mcp-config.ts` l.346), not in the builder's list

A home folder that can't be listed counts as "no other Claude folders". The installer's agents step and `agent sync` then leave those folders out without a word, and `agent remove` leaves their entries in place. The entries hold no secret. Only ENOENT should be quiet; anything else should print a line. `sessionConfigFolders` just below does the same with `/proc`.

### 4. LOW: the installer's user lookup

`userExists` takes any failed `id` as "no such user". `id` gives exit code 1 for both, so it can't tell them apart; `getent passwd` gives 2 for "not found". In the migration of old group members, a failed lookup skips the member with "no such user", and the install goes on without that agent. It is printed, so it isn't silent.

## C and D

- **C is closed**, apart from the message above. The listing takes only ENOENT as empty, in `real-deps.ts` and in `install.ts`, and `storeSeed` lists before it changes anything.
- **D is closed.** `ensureStoreDirs` looks before it touches anything, and an error leaves the folder's mode and owner alone. For the service nothing new stops: where it can't look, the `mkdirSync` after it failed before as well.
- **`removeCredsDropin` is closed.** The second look with `lstat` also finds a dangling link.

## The entries "left on purpose"

| Place | What a wrong "no" does | Verdict |
|---|---|---|
| `trySystemdCredDecrypt` | See below. | may stay until #428 |
| node candidates | A candidate isn't considered. An existing copy is kept, with the text "nothing newer on this box", which may then be untrue. Without a usable copy, another candidate or the download is used. Every one is checked. | fine |
| existing node copy (the `catch`) | Any error, also `--version` taking more than 5 s, makes the copy "unusable". It is then replaced, possibly by an older version, although the function's comment promises only newer ones. The replacement is checked and at or above the floor, and the log names it. | acceptable; low |
| `readJson`, `--secrets-file` | Stops. The text says "must be a JSON object" for a read error too. | fine, the text is off |
| `readJson`, example config | Stops. | fine |
| `readJson`, version file | Finding 2. | low |
| `mkdirp`, `ensureDropDir` parent | The builder's reason isn't quite right: a recursive `mkdir` on a folder that exists succeeds. The `chmod` after it runs in both cases, so the result is the same. | fine |
| `ensureDropDir`, `lstat` | The plain `mkdir` fails if anything is there. | fine |
| `socketExists` | One column of `agent list`. | fine |
| `binaryExists` | The command stops. | fine |
| download sweep, root's home, nvm versions | Looking for candidates only. | fine |
| `lock.ts` | "Never in done" is true, but "no lock" means the write goes on without one. That is a decision with its own tests, not a question of existence. | fine |
| scrub store and `scrub.ts` rows | As the list says. | fine |

**`trySystemdCredDecrypt`, in detail.** The list says the operator is asked for the token. That holds only for an interactive run. When switching from systemd-creds to file:

- A required credential, the OTP seed among them: asked for, or a non-interactive run stops. No new seed is made, because the `.cred` still counts as stored.
- An optional one (npm token, GHCR, scrub credential) in a non-interactive run: skipped with the line "not stored — its tools stay hidden", and the install ends with "installed".

Nothing is overwritten and the `.cred` stays, so a second run repairs it. By the rule it should stop. #428 does that, because it takes null as "can't be decrypted" and stops for every credential the config needs. The list should say so.

**`agent-cli.ts`, "outside this list".** Its error paths print what went wrong. The two silent ones are `removeAgentGroup` (above) and `userInfo`: when the lookup fails, `agent remove` skips the MCP entries without a word and exits 0. The entries hold no secret; a printed line is enough.

## The source test

It catches a new line with `existsSync` in `src/cli/*` or `scrub/store.ts`, and also a second copy of an allowed line. That is all it promises.

What passes it:

- **`statSync`, `lstatSync`, `accessSync` or `readdirSync` with an empty `catch`.** This is the most likely way back in: the old listing in `install.ts` was exactly that.
- A one-line import under another name (`import { existsSync as there } from "node:fs"`), because lines that start with `import` are skipped.
- `existsSync` in other files the installer and the otp commands use: `write-all.ts`, `lock.ts`, `append-owned.ts`, `index.ts`, `otp/state.ts`.
- A new subfolder of `src/cli`: the listing isn't recursive.
- An exit code used as a "no", as in `groupExists`.

Not a reason to stop. Worth adding: those five files, and a fixed list of the `catch` blocks without a variable, so that a new one has to be named.

## New stops for ordinary runs

None found by reading.

| Case | Result |
|---|---|
| no `/etc/group` | empty, as before |
| first install, no creds folder, no drop-in | nothing found, as before |
| a folder another user owns | root can look, as before |
| a checkout on a disk root can't read | stops now with the real error; before, it stopped with "is missing" |
| a dangling link | ENOENT, so "not there", as before |
| `node_modules/<name>` is a plain file | stops now with ENOTDIR instead of looking further up; not an ordinary install |

Errors thrown by `isThere` in the installer end in its normal "gh-broker install: …" line.

## Tests, texts, commits

- No existing test line changed; there is one new file.
- `system.ts` keeps `existsSync` plus a second look because of the mock in `system.test.vitest.mts`. The comment says what it does and is true.
- The subjects are conventional (`test:`, `fix:`), both commits are signed, and `Resolves #439` is there once.
- The commit text is true, except that "stop on every error but a missing file" is wider than the change: see the two cases at the top.

# Second look

Head 83d1f5458fca654efaeaae75b5b4e26207b1d9b2 on #438's 4538b824e77f79bdc4deb7ab9e1b0b5227f6bf75. **Not accepted yet.** The code order is right. One sentence is still false in one case, and the rows don't prove which message belongs to which step.

I read the code and the two commits. Nothing was run, so nothing here says that the suite is green.

**No new case of the mechanism within #439's scope.**

## Finding 1, step by step

`storeSeed` throws `SeedStoredError` only around `writeDropin`, which comes after the rename.

| Fails at | Message | True in `rotate`? | True in `setup --scrub`? | A row proves the choice? |
|---|---|---|---|---|
| listing | old seed still stored | yes | yes | no, see below |
| removing the side file | old seed still stored | yes | yes | no row |
| encrypt | old seed still stored | yes | yes | no, see below |
| rename | old seed still stored | yes | yes | no row |
| folder sync after the rename | a warning, the run goes on | yes | yes | not needed here |
| drop-in folder or file | new seed stored | yes | **not at the first setup** | yes |
| `daemon-reload` | new seed stored | yes | **not at the first setup** | yes |
| file backend, any step | old seed still stored | yes | yes | not for `setup --scrub` |

### 1a. LOW, to be fixed: "it is the one in use from the next start of the service"

In `rotate` the drop-in already names the credential, so the next start delivers the new seed. At the first `otp setup --scrub` (the way docs/scrub.md describes turning scrub on) it doesn't name it yet:

- Folder or file step failed: the drop-in still lacks the scrub seed. The next start doesn't deliver it, and scrub stays unavailable with "is not stored".
- `daemon-reload` failed: systemd still has the old unit in memory, so a restart alone doesn't deliver it either.

"Stored" and "keep the key above" are true, and running the command again repairs it. So the harm is small, but the sentence promises something that doesn't happen.

The second run also shows another new key, which replaces the first. "Keep the key above" followed by "run … again" doesn't say so.

Text that is true in every case: `the new SCRUB seed is stored, but a later step failed (…). Keep the key above. The service wasn't restarted and may not get the new seed yet; run "…" again. That shows another new key, which then replaces this one`.

### 1b. MEDIUM, to be fixed: no row separates "before the rename" from "after"

`SeedStoredError` takes over the message of its cause. The rows for the listing (`toThrow("EIO")`) and the encrypt (`toThrow("tpm busy")`) only look at the message. If the `try` were widened to cover the encrypt or the rename, both would still pass, and the operator would be told to keep a key that isn't stored. That is the first round's fault the other way round.

Rows needed, all in the new file:

- `storeSeed` with a failure in the listing, the side file, the encrypt and the rename, one each: the error is not a `SeedStoredError`.
- `otp setup --scrub` with a plain error from `storeSeed`: the "old seed is still the stored one" text. Only `rotate` has that row.

## The other points

- **Finding 2 is closed.** A read error for the version file throws. It comes after the deploy and before the restart, but the same file was copied a moment before, so an ordinary install doesn't meet it.
- **The source test** now has the five files, the subfolders, the aliased import and the count of `catch` blocks that drop the error. By `grep` the counts match the code. No row proves the version file's change; that is fine for a passing error.
- **Ways left around it:** a `catch (err)` that ignores `err`; `statSync` with `throwIfNoEntry: false`, which also gives nothing for ENOTDIR; one allowed line swapped for another in the same file, because only the number is checked; an exit code used as a "no"; files outside the list, such as `config.ts`. Not a reason to stop.
- **The commit text** now names the places instead of "every error", and is true. The subject is still a little wide while #443 is open; the body makes up for it.
- **The corrected list:** `trySystemdCredDecrypt` and `mkdirp` are right now. The `lock.ts` row still doesn't say that "no lock" means the write goes on without one. Low, only the list.
- **Existing tests:** no line changed, one new file. Both commits are signed, `Resolves #439` is there once.
- **New stops:** none for an ordinary install or upgrade, found by reading. The table of the first round still holds.

Not counted as open: the atomic drop-in write (own issue), finding 3 and the user lookups (#443), `--print-paths` (#429).

**Third look, 508e52288463f06ef0f788be7eed7b5153b0d075: accepted**, by reading only. The false sentence, the rows for the four steps before the rename and the old-seed row for `setup --scrub` are closed. Since 83d1f54 only the `seedStored` text and the new test file changed, and no existing test line did.
Low, not blocking, and missed by me before: at a first `setup --scrub` there is no old seed, so "the old seed is still the stored one" (failure before the store) and "The old SCRUB authenticator entry no longer works" (success) speak of something that doesn't exist. Both are older texts and what they tell the operator to do is right; every other text is true for rotate, first setup, replacement and both backends.
