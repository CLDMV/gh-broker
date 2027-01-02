# Final review of #428 at 877d128286da3e43776095b4afc42bfd5053d126 (base 8464d51f4947ff81d94baf0821b8faf4c709c95a)

**Not accepted. YES, some cases break a rule.** The core is sound: new values go into the store in force first, a switch is read back before the config, a copy is deleted only when equal. The faults are in the order of `install.ts`, in later re-reads of a store, and in two places where "can't be read" counts as "not there".

All by reading. No project code, test or mutant was run, so "red" and "survives" are worked out from the code.

## Findings

### 1. BLOCKER: every first install stops (ordinary mistake, from the reordering)

`src/cli/install.ts:345` and `:480`, `src/cli/places.ts:32`

`ensureDirs`, which creates the config folder, moved below the checks. `installPlaces(paths)` stayed above and needs that folder. A missing *secrets* folder is returned to the caller; a missing *config* folder throws.

Sequence: a host without `/etc/gh-broker`, `sudo gh-broker install <user>`. `resolveWriteTarget("/etc/gh-broker/config.json")` gets ENOENT for the folder, throws `MissingFolderError`, and the run dies with "the folder /etc/gh-broker doesn't exist; nothing was changed." The same on every retry. At the base `ensureDirs` ran first (its line 363, `installPlaces` at 381).

Two more stops wait behind it:
- `install.ts:438`: with `file`, `secretsFolderMissing` is set for the default path, so it dies too.
- `--secrets-path /etc/gh-broker/x.json` on a first install: `planSecretsPath` says the folder doesn't exist and the installer doesn't create it.

No test shows it. Row 7 of `stores.test` demands that `ensureDirs` comes after the check, `drive` never calls `installPlaces`, and `real-place-rows.mts:546` asserts the throw.

Fix: when the config folder is simply missing (ENOENT, not behind a link), take it as "will be created by this run": its place is the real place of the nearest existing parent plus the rest, worked out once. The three checks accept exactly that folder. Everything else keeps stopping. Test: the read-only part of the run as one function, on an empty root folder, for both backends and for `--secrets-path` inside the config folder.

### 2. HIGH, breaks rules 2 and 4: a store that can't be read a second time counts as empty after the checks

`src/cli/stores.ts:668-670` (step 4), `:704-705` (step 5), `valuesOf` at `:141`

The checks look at the first read. Steps 4 and 5 read again and use `valuesOf(...)`, which turns "unreadable", "missing" and "broken" into `{}`. Entries that are `null` (one failed decrypt) are left out without a word. `trySystemdCredDecrypt` gives `null` for every kind of failure, a busy or locked TPM included. The read-back compares only what was copied, so it passes.

| Sequence | Result |
| --- | --- |
| Switch creds -> file, the second read of the folder fails | `writeFile({})`, config names `file`, drop-in removed. `--check` then stops the run, but the config on disk already names an empty file. The running process goes on until its next restart, then doesn't start |
| The same, one owner token fails to decrypt | the same, with that token missing |
| The same, only the OTP seed fails | `--check` doesn't look at the seed. The run ends with "installed", and the gated tools are hidden |
| Switch file -> creds, the second read of the file fails | nothing is copied, the drop-in names nothing (or only what was in `creds/`), the config names systemd-creds. `--check` can't see it for this backend, so the service is restarted without credentials |
| **Ordinary systemd-creds upgrade**, one decrypt fails in step 5 | the drop-in leaves that name out. An owner token: the service doesn't start and the smoke test fails. The seed or an optional one: **"installed" is printed** though it is missing |

The `.cred` files and the plaintext stay in all of these, so nothing is lost for good, and a later run can repair it. At the base an upgrade never needed to decrypt to write the drop-in.

Fix: in steps 4 and 5 a read that isn't `ok`, or a name that had a value in the checks (or was just stored) and has none now, throws `StoresStop` before the drop-in and the config are written. Test: an io whose second, third and fourth read fails, or gives `null` for one name, for both switches and an update.

### 3. MEDIUM, breaks rule 4: an unreadable other store counts as "holds nothing"

`src/cli/stores.ts:416-423`

The stop for "missing here, may lie there" asks for `ov[n] !== undefined || otherRead.state === "broken"`. `unreadable` isn't in it.

Sequence: `file` in force without `otp-seed`; `creds/` gives EIO, or holds one `.cred` that is a link to nowhere (which makes the whole read "unreadable"). The run makes and stores a new seed, though the old one may lie in `creds/`. For a token the text says "is in neither store", which isn't known. Same with systemd-creds in force, a credential that is new in the config, and an unreadable secrets file.

`lostMessage` doesn't mention an unreadable or broken other store either.

Fix: treat `unreadable` like `broken` here, with its own sentence: make it readable, then run again.

### 4. MEDIUM, breaks rules 1 and 2 as worded; it is the design's "One exception": an empty named store hands over to the other one

`src/cli/stores.ts:205-219`

Sequence: the config names `file`, `secrets.json` is `{}` or `{"owner-read": ""}`, and old `.cred` files exist. The run takes every value from the `.cred` files, unattended too, with one note that they may be old. No stop, no `--use-copy`. The other direction needs an empty `creds/` and a drop-in that names nothing.

An entry that isn't a text (`{"owner-read": 5}`) is dropped by `readSecretsFile`, so such a file counts as empty as well.

`400-stores.md` has this exception and test 22e pins it. The owner's rules don't have it. Either the owner confirms it in so many words, or the fallback goes: the needed names are then missing in the named store, and the existing "take it over / delete it" stop already covers them. I would remove it. If it stays, `deploy/README.md` and `docs/deploy-architecture.md` are untrue ("the other one never supplies a value").

### 5. MEDIUM, breaks rule 2 (the command to fix it): the way out for a broken systemd-creds can't work

`src/cli/stores.ts:541-544` (text), `:507` (`target`), and step 3 in `runStores`

If systemd-creds itself doesn't work, the message says: "Repair it, or install with --secrets-provider file and all values given." With the `.cred` files there but not decryptable, that run passes the checks (every lost name is given), `wholeLost` is false, so `target` stays `systemd-creds`. Step 3 calls `keepLostCred` and then encrypts with the tool that doesn't work. It fails after users, groups and node were touched, every time.

The seeds would also have to be "given", which an operator can't do, and `--replace-lost` is refused here. So there is no way out except editing the config by hand.

Fix: with `cryptBroken`, `provider === "file"` and everything lost given, treat the store as lost as a whole (`target = provider`). Decide with the owner whether `--replace-lost` may make new seeds in that one combination. Test 26 checks only the text; run the advice on the model with `writeCred` failing when `crypt` is false.

### 6. MEDIUM, breaks rule 2 as worded, for the owner to confirm: with `file`, a lost seed is replaced silently

`src/cli/stores.ts`, `classify` (lost names only for systemd-creds), and `:432`

The deployed config names `cred:otp-seed`, the secrets file is fine but has no such entry, and no copy exists. An unattended upgrade makes a new seed, and the operator's authenticator stops working. With systemd-creds the same loss stops the run. A token in that state stops without a terminal.

Fix: for `file`, a seed that the *deployed* config names and that isn't in the file counts as lost. A seed that only the new config names is still made. If installs exist that name a seed and never stored one, that has to be weighed; the owner decides.

### 7. LOW: some stops for a missing value still come after the first changes (breaks rule 2 in order, not in effect)

- With a terminal, a token in neither store is asked for in step 3, after users, groups, folders and the node copy, and after new seeds were shown. An empty answer or Ctrl-C ends the run there. With systemd-creds the names before it are already stored. The prompt could sit right after the checks.
- `--npm -y` without a token: `checkRun` counts the npm token as given (`stores-flow.ts:107`), then `credentialPlan` refuses it in step 3. It is known in the checks.

### 8. LOW, rule 5: the plaintext file is deleted by its text path

`src/cli/install.ts:560-565`

The read goes by text, which #438 allows. The delete does too: `existsSync` and `removeSecretsFile(paths.secrets)` don't use `secretsPlace`. Hand `removeFile` the place, as `writeFile` and `removeTemps` get it. The behaviour is as on `next`; the claim "every later step uses only that place" isn't met.

### 9. LOW: texts and commands

- No config, no drop-in, `/opt/gh-broker/dist` left behind, both stores gone: "the secrets file … doesn't exist, although the deployed config uses it". There is no deployed config (`stores.ts:533`, `configPath` is fixed text). A reinstall after somebody removed `/etc/gh-broker` lands here and needs `--replace-lost`. The stop is by design; the text should name the real trace.
- `lostMessage`: missing and undecryptable names mixed give "aren't there" for all of them, and "restore the host key" is printed for files that are simply missing.
- For a token the printed `--delete-copy` command stops with "Give the token in the same run". A line below says so, but the command alone isn't runnable. Print `--delete-copy <name> --secrets-file <file>`.
- An agent user given without a flag isn't in "Add the other flags of this run"; the design asks for `--agent-user`.
- `install.ts:435` prints a `StoresStop` of `chooseStores` without the upgrade sentence.

### 10. LOW: documents

- `deploy/README.md`, the numbered list "in order": steps 2-4 (create the user, service user, drop folder, node) now come after 5-7 and after the checks of step 8.
- "Every check runs before the installer changes anything": not true for finding 7.
- "The other one never supplies a value": see finding 4.
- Otherwise generic. No host, address or private repo name in the change.

## Tests

**Red as written, one row:** `stores.test.vitest.mts`, group 15, "an update goes on, names it, and keeps it out of the drop-in". It expects `legacy in the encrypted credentials`. With systemd-creds in force the code says `note: legacy.cred can't be decrypted and the config doesn't use it. It stays where it is.` The code follows the design, so the row's text is wrong. (The second row of that group, the switch to `file`, does get the expected text.) I found no other red row in the new file, in `only-missing` (the counts fit), in `secrets-path-install` or in the changed row of `real-place-rows`.

**Mutants that would survive:**

| Mutant | Why |
| --- | --- |
| `\|\| otherRead.state === "broken"` removed (`stores.ts:422`) | no row has a missing credential and a broken other store |
| the two stops "so nothing can be copied into it" removed (`:446-453`) | no row switches onto an unreadable or broken store |
| the note for an unreadable other store removed | no row |
| the notes "is replaced by the copy" and "It stays where it is" removed | no row, or only the red one |
| fallback without `state === "ok"` for the other store | no row |
| read-back comparison removed for the switch to `file` | `corrupt` only spoils `writeCred` |
| `syncCreds` left out in `runStores` step 3 or 4, one of the two, on a switch | the model has no event for it, and either call sets the error |
| `writeCred`, `cryptWorks`, `writeDropin`, `removeDropin` in `stores-real.ts` | not covered by group 37 |

**Is the disk helper true to the real functions?** Mostly. It differs where the findings are:
- every read gives the same answer for the whole run (finding 2);
- `writeCred` works with `crypt: false` (finding 5);
- `readFile` never drops an empty or non-text entry, the real one does (finding 4);
- the real `trySystemdCredDecrypt` strips the last line break, the model doesn't;
- a stop always comes after a whole write, never in the middle of one. That is right for the atomic writes, not for the drop-in, which is written in place;
- `drive` doesn't contain `installPlaces`, `planInstallSecretsPath` or `ensureDirs` (finding 1).

**Existing test lines (rule 6):** this commit changes none that are on `origin/next` (e2cd836). The three changed test files exist only on the branches below. `tests/secret-store.test.vitest.mts` differs from `next` by two lines, but that comes from below this commit.

## Table

"stop" = before any change, exit 1, installed version untouched. U = unattended, T = with a terminal. Values: S = the needed credential.

**Deployed store named (file or systemd-creds; the same both ways unless said)**

| S is | none or the same store requested | the other store requested (switch) | Rules |
| --- | --- | --- | --- |
| in the named store only | used, U and T | copied, read back, config, old copy deleted | ok, except finding 2 |
| only in the other one, named store has other entries | stop, name, store, both commands | the same | ok |
| only in the other one, named store has no entries at all | **taken from the other one, with a note** | the same | finding 4 |
| in both, same value | used, the copy is deleted | goes on, old copy deleted | ok |
| in both, different | named store's value, note with both commands every time, U too | stop, both commands | ok |
| undecryptable (creds named) | stop; `--use-copy` offered if there is a copy | stop | ok; way out: finding 5 |
| named store unreadable or broken | stop, code or reason | stop | ok |
| named store gone as a whole | stop, "lost", ways out | stop | ok |
| missing here, other store broken | stop | stop | ok |
| missing here, other store unreadable | **U: token stops with "neither store"; T: asked for; seed: new one made** | stop | finding 3 |
| in neither, a token | U: stop. T: asked for in step 3 | the same | finding 7 |
| in neither, a seed the deployed config names | creds: stop. **file: new seed made** | the same | finding 6 |
| in neither, optional | U: left out. T: may be skipped | the same | ok |

**No store named**

| Situation | U | T |
| --- | --- | --- |
| First install, nothing there | **stops, finding 1** | **stops, finding 1** |
| Config without a backend, creds there (v0.2.x) | systemd-creds, goes on | the same |
| Config without a backend, only a plaintext file | `file` | the same |
| No config, one store filled | that store | the same |
| No config, both filled, equal | systemd-creds | asks |
| No config, both filled, different | stop, name the backend; with the flag that one | asks |

**Where a token could be overwritten or deleted:** no case deletes or overwrites one that wasn't compared, given, or named by the operator's flag. "Installed" with a needed credential missing: finding 2 only.

## A crash or a full disk after each step of a switch

| After | Service can start with | Second run |
| --- | --- | --- |
| step 3, part or whole | the old store | goes on; each value is whole, old or new |
| step 4, part or whole | the old store | with the switch: goes on. Without: equal copies go |
| drop-in written (to creds) | the old store; the drop-in's `.cred` files are there | the same |
| drop-in cut off by a full disk (update, creds) | runs until its next restart, then may lack a credential | repairs it, the `.cred` files are whole |
| config written | the new store | deletes the old copies |
| drop-in removed (to file) | the new store | the same |
| part of the clean-up | the new store | the same; a file of zeros is deleted |

At no step does the service have neither store, apart from finding 2.

## Upgrading from an old release with both stores filled

- systemd-creds named: the `.cred` values are used. Equal plaintext goes. Different plaintext stays and gets one note per name on every run. No stop.
- `file` named: the same the other way.
- A needed credential only in the store not named: stops with the two commands. Where an older version died in a switch to systemd-creds, one command finishes it.
- Ordinary and unattended upgrades don't stop where they shouldn't. New reasons to stop, all by design: a `.cred` that can't be decrypted (optional ones that the drop-in names included), a store that is gone, an unreadable one.

## Against the design and the earlier review

The 14 findings of `428-build-review.md`: 1-8 and 10-14 are cured in the code (8 for the cases it names; what is left is finding 7 here). 9 concerns `run.sh`, not looked at. Its test advice, one function shared by `install.ts` and the tests, was followed for the stores but stops short of the paths and folders, which is where finding 1 sits.

Findings 1, 2, 3 and 5 aren't in the design. Finding 4 is its written exception. Finding 6 follows from its table, which speaks only of `.cred` files.

Commits: both conventional and signed; `Resolves #428` stands once.
