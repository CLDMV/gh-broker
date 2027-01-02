# Review of #428 PR 1

`fix/install-checks-first` at 3780517879eb87bf09c6814f55765c0b14d255ae, base 056bfa1. By reading only; nothing was run.

**Not accepted yet: 3 must-fix.** The structure is right: the checks come first, the writes are synchronous and under one lock, and the order of the writes is today's. Two of the three are a few lines each; the third is one line in a test.

## Must-fix

### 1. `otp rotate` doesn't restart a service that could start (HIGH)

`src/cli/real-deps.ts`, `cantStart`: `optional: new Set(optionalCredNames(cfg))`. `optionalCredNames` lists the npm token, the GHCR credentials and the scrub PAT, but **not the two OTP keys**. For the daemon both are optional: `validateRefs` in `src/secrets.ts` only checks their format, and the tools are hidden.

- The config has a `scrub` block, the scrub key isn't made yet. `sudo gh-broker otp rotate`: the new key is stored, then "stored, not restarted, because scrub-seed can't be decrypted or is missing", exit code 1. At 056bfa1 the service was restarted and started. The old codes go on working until somebody restarts by hand.
- The same the other way round: `otp setup --scrub` on a host without a stored `otp-seed`.

**Fix:** in `cantStart` add both key names (`seedCredName`, `scrubSeedCredName`) to `optional`. `optionalCredNames` itself stays, since the installer relies on it. A stored key that can't be decrypted still counts, which is right under systemd-creds. Test: the real `cantStart` with a config that names both keys and only one stored.

### 2. An existing config folder is judged before it is put in order (MEDIUM)

At 056bfa1 `ensureDirs` ran before `installPlaces` and the path plan. It sets the config folder to 0750 `root:gh-broker`, also when it exists. Now both checks come first and see the folder as it was found.

- `/etc/gh-broker` was made by hand as root with 0700. First install with `--secrets-path /etc/gh-broker/tokens.json`: `checkServicePath` stops with "the service user can't enter /etc/gh-broker". Today it goes through. Running it again doesn't help, because step 6 is never reached.
- The folder is group-writable and `config.json` in it is a link: `resolveWriteTarget` refuses the link. Today the mode was corrected first.

The missing folder was thought of (`toBeMade`), the existing one wasn't. "What stays exactly as it is today" doesn't hold here.

**Fix:** treat the config folder itself, there or not, as the one this run puts in order: `checkServicePath` skips its mode and group for it, while its owner must still be root and the folders above it are checked as before. For the link case a stop is the safer answer; then the text has to name the `chmod` that helps, and the design has to list it as a new stop. Test: an existing config folder with 0700 and a new path in it.

### 3. A test that can't pass (MEDIUM)

`tests/install-checks.test.vitest.mts:159`, "typed values are asked for here and handed on". The config is deployed without `secrets`, no `.cred` and no secrets file is there, and the run has no `-y`. `detectSecretsProvider` returns undefined, so `preflight.ts:272` asks which storage to use, and the helper records `"choose"`. Expected is `["typed acme-read", "typed acme-write", "test-encrypt"]`, but the list begins with `"choose"`.

**Fix:** expect `"choose"` first; that also proves the order of the questions. In the pod the green stage would stop here, before any mutant.

## 1. Before step 6

Gone through `install.ts` from top to bottom. Nothing before `preflight` or in it creates, writes or deletes a user, group, folder, drop-in, config or credential. The agent user is confirmed first and made in step 6. `ensureServiceUser`, `ensureAgentGroup`, `ensureDirs`, `ensureBrokerNodeLink` and `ensureDropDir` all come after it.

One remark: `systemd-creds encrypt` makes the host key (`/var/lib/systemd/credential.secret`) when there is none. So on a very first install the encryption test can create that file. It is harmless and wanted anyway, but the comment "Nothing on the system is changed here" should name it.

## 2. What stays as today

Compared step by step with 056bfa1: the choice of the storage, the source of each value (given, npm token, secrets file, `.cred`, typed), moving in both directions, when a key is made, the order of the writes, `--check`, deploy, restart, smoke test, the notes at the end. All the same, except for finding 2. Intended differences:

- Values are read back after they are stored; a value that differs stops the run.
- The npm token is created before anything is stored, no longer between two credentials.
- The lines about stored credentials come after the writes. If a write fails, they are lost, also a sync warning. Low.

## 3. The lock

- `check()` stands before each `.cred`, the drop-in, the removal of the old file, the secrets file, the drop-in's removal and the config.
- Nothing asynchronous and no `die()` under it. The effects throw, and `run` in `system.ts` throws.
- Both comparisons are there. Config, secrets file and `.cred` files are all covered. Creating or changing the mode of a folder in step 6 doesn't change a signature.
- All callers use the real place of the config, so the same lock file.
- Nobody takes the lock while holding it. That matters: `withLock` would treat a second one in the same process as left over and take it over. Worth a sentence in the comment of `withStoreLock`.

## 4. Texts

The line with `--secrets-provider file` is accepted by the parser: `--secret` pairs are left out, and the parser has no `--secret=…` form that could slip through. No value and no key is in any text or error; `run` puts the arguments into its error, but the values go in through standard input. The other commands are `sudoedit` lines.

## 5. The tests

The rows for preflight and the store step run the real functions on real files; that is good. Gaps:

- **`check()` before the single writes.** The rows cover "between two credentials" and "before the removal of the old file". Deleting the `check()` before the config, the drop-in, the secrets file or the drop-in's removal would survive. One table with "taken over just before X" for each write, and a mutant each.
- **The real wiring in `real-deps.ts`.** No row shows that `storeSeed` or `writeConfig` there really takes the lock. Replacing `withStoreLock(…)` in `storeSeed` by a direct call, or `configFile.write` by the old write, would survive. A row each with a lock held by another process.
- **One lock for a link and its target.** The tests pass `placeOf: (p) => p`. A row with a linked config, or a mutant for `configPlaceOf`, is missing.
- **`placeToBe` and `inTheNewFolder`:** the first has a row, a new path in the folder to be made has none, and neither has a mutant.
- **`cantStart`:** see finding 1.
- **The red stage proves little:** on the old source the new test files fail because `preflight.ts` and `store-step.ts` don't exist. The mutants carry the proof, so the gaps above count.
- Read from source text only: that the changes come after `preflight` in `install.ts`. Acceptable, because `install.ts` can't be run in a test. The mutant `in-force-dropped` is killed by a text comparison only; a row with a config that names its own path would run it.

The 35 mutants apply, as far as reading shows, and cover the rules except for the gaps named.

## 6. Size

+936/-289, so 647 more lines. About 230 of the new ones are moved from `install.ts`, comments included. So roughly 700 are new, against 515 estimated. The difference lies in `store-lock.ts` (111 instead of 30, because of `guardedConfig` and `checkedSeedIo`), the types and comments of the two new modules, and the folder that is still to be made (about 65).

What can go:

- `credsSignature` returns `names`, which nobody uses; `preflight` lists the folder a second time. Use one of them.
- `StoreBusy.holder` as a field: only the text uses it.
- `deployedConfig(paths.config);` followed by `readDeployedConfig(paths.config)`: the config is read and parsed three times. Once, together with its text, is enough, and it closes the gap between the reads.
- `Preflight.secrets` repeats `run.paths.secrets`; `places` is needed only for two values.
- `Asked` in `tests/helpers/install-world.mts` isn't used.

Together about 30 lines. Nothing big is superfluous.

## 7. Wording

Commit messages, test titles and new texts are neutral.

## Low

- `otp-cli.ts`, `leftRunning`: if `cantStart` throws (a file that can't be read), the command ends with a bare error after the key was stored. Catch it and say "stored, not restarted, because …".
- The same text after a *first* `otp setup --scrub` speaks of an "old entry" that doesn't exist.
- `install.ts`: some stops before step 6 lack the line "Nothing was changed; …": an invalid agent name, the missing `dist/`, the missing example config.
- `sudoedit <path>` refuses a link. Print the real place where it is known.
- An error that isn't one of the three named ones (a failed encryption for the third credential, say) doesn't say which were stored or whether the key shown is in use. As before, and the design asks for no more; the names are there, though.
- The `// prettier-ignore` above an import in `install.ts` has no reason given.
- `deploy/README.md` lists the steps in the old order (users and node before the questions).

## Older, not from this PR

- Two installs that deploy at the same moment aren't covered, as the design says.

# Second look: the fix round

8375338d6bbe42a1d8dbe6fd63d64ce772d94a7f. By reading only; nothing was run.

**Not accepted yet: 2 must-fix.** Both are small. The rest of the round is right.

## Must-fix

### A. The config folder: two stops that 056bfa1 and `origin/next` don't have

In both, `ensureDirs` runs first: `mkdirp(configDir, 0o750, 0, gid)` sets the mode **and the owner** of the folder, also when it exists. Only then come `installPlaces` (056bfa1) or `resolveWriteTarget` (`origin/next`), which see a folder of root with 0750. So neither stops there. In the new order (`src/cli/preflight.ts`, `installPlaces`; `src/cli/secrets-path.ts`, `checkServicePath`) these runs stop:

1. **A link in the config folder while others can write to that folder, or it isn't root's.** Example: `/etc/gh-broker` is 0770, and `config.json` or `secrets.json` in it is a link. Today the install goes through; now it stops with the `chown`/`chmod` line. The line itself is right, and the run goes through after it.
2. **The config folder isn't root's, and a new secrets path lies in it.** `!ownerOk` still counts for the run's own folder, so it stops with "can be changed by other users", without a line that helps. Today `ensureDirs` makes the folder root's first. My first look asked for the owner check to stay; that was wrong by the same measure. The row "still has to be root's" now holds this stop in place.

(The question was about a config folder reached by a link. That isn't the case here: it is a link *in* the folder.)

**Fix:** judge the run's own folder as step 6 leaves it, for the owner too: `checkServicePath` skips owner, group and mode for it, and `resolveWriteTarget` gets the same exception for a link that lies directly in it. The full rule still applies later: `writeFileFollowingLink` works the place out again just before each rename, after `ensureDirs`, and stops if it differs. Links in any other folder stay refused. The hint and its row then go.

**Or** the owner decides that these two stops are wanted. Then both go into the design as new stops, and the second one needs the helping line as well.

### B. One row is red

`tests/store-step.test.vitest.mts`, "the lock is checked directly before each write", the row `systemd-creds, taken over just before the removal of the old file`. The replaced effect calls `real[before]()` without arguments. `writeDropin` of the helper spreads its `names`, so it throws a `TypeError` before `hold(w)`. The message is then the general one with "Stored so far", not "the lock was taken over while writing".

**Fix:** pass the arguments on: `[before]: (...args: unknown[]) => { const value = (real[before] as (...a: unknown[]) => unknown)(...args); … }`. The green stage stops at this row, before any mutant.

## The first round's findings

- **1, `cantStart`:** solved. `startCredNames` uses the daemon's own `validateRefs`, so the installer and the service can't drift apart. A config the service would refuse makes it throw, and the service is then left running, which is right. An empty value in the secrets file counts as missing, as in the daemon.
- **2, the config folder:** solved for its group and mode; owner and links are point A. The exception covers only that one folder, also under another name. Folders below it are judged as before.
- **3, `"choose"`:** solved.
- **Low ones:** all solved. The general error now names what was stored and whether the key is in use. That is true in each case, since the writes either throw before their rename or only warn after it.

## The restart text

"the running service keeps what it read at its last start until the next one, so keep any old authenticator entry until then" is right in all four cases: `otp rotate` and `otp setup --scrub`, each with names that are missing or with a check that failed. "Any" fits a first scrub key too. Low: it no longer says that the *new* entry has to be kept as well; "keep the new entry and any old one" would.

## The expected lists, by hand

Gone through every new or changed row in the four test files. Only the row in B is red. Two remarks:

- The rows for the config folder use `service: {}`, so every folder above the checkout must be open to others. In a checkout below a 0750 home they would be red. `service: { gid: GID }` avoids that and changes no expected text.
- Fixing A changes the rows "still has to be root's" and "open to others with a link in it", and the mutants `own-folder-owner-unchecked` and `no-folder-line`.

## Low

- `preflight.ts:107` and `:173` use `catch (_)`. The test in `only-missing.test.vitest.mts` that wants each new error-dropping catch named counts only `catch {`, so these two pass unseen. Write `catch {` and name them there (that changes an existing test line, so it needs the owner's yes).
- `deploy/README.md`, step 5: the npm login and the token come in step 9, not before the questions of step 6. Step 5 only decides about them.

Commit messages and new texts are neutral.

# Third look

f3d70d281afb291da0a4e38807c1703bf13791cd. By reading only; nothing was run.

**Not accepted yet: 2 must-fix.** Both are installations that go through at 056bfa1 and stop now. A is there since the first build and I missed it; B came with the signatures of the first build and was only half solved by the last commit. Both are a few lines.

## Must-fix

### A. A folder the install makes, reached through a linked folder

`src/write-all.ts`, `resolveWriteTarget`, answers a missing folder with a link on the way ("the folder of … is behind a link and doesn't exist") with a `PlaceRuleError`, not a `MissingFolderError`. `inTheNewFolder` (`src/cli/secrets-path.ts`) and both `catch` blocks of `installPlaces` (`src/cli/places.ts`) only take the second one for "will be made".

- `/opt` is a link to `/data/opt`, first install, `--secrets-path /opt/gh-broker/tokens.json`. At 056bfa1 `ensureDirs` had made `/opt/gh-broker` through the link, so it goes through. Now: "the folder /opt/gh-broker doesn't exist; the installer doesn't create it". The same command stops every time.
- The same for the config folder, when `GH_BROKER_CONFIG` names one below a linked folder that isn't made yet.

**Fix:** decide it by the folder, not by the kind of error: when the folder is missing, every link on the way leads somewhere, and `willBeMade(dirname(placeToBe(path)))` holds, use that place. A link that leads nowhere, and any folder the install doesn't make, stay refused as they are; the rows in `real-place-rows.mts` call `resolveWriteTarget` directly and keep holding. Rows: the app folder and the config folder, each missing behind a linked parent; one with a dead link.

### B. A `.cred` of a used name that can't be looked at, while the secrets file is the storage

`src/cli/preflight.ts`, `credsSignature(credsDir, needed)`, looks at the `.cred` of every name the config uses, whatever the storage is, and stops on any error except "not there".

- The secrets file is in use and complete, and `creds/acme-read.cred` can't be looked at. At 056bfa1 nothing looks at it: `resolve` takes the value from the file first, `seedExists` too, and `trySystemdCredDecrypt` answers "none" for an error. It goes through. Now: "couldn't look at …/acme-read.cred". The same with `--secrets-provider file` and a `creds` that isn't a folder.
- With systemd-creds there is no difference: 056bfa1 looks at each used name with `isThere` and stops as well.

**Fix:** let the signature keep the error code as its value (`acme-read=ELOOP`) instead of stopping. Where the value is really needed, `credExists` still stops as before. The comparison goes on working. A row with the file as storage.

## The two must-fix of the last look

Solved.

- **One rule, one place:** `installedFolders` in `places.ts`. `ensureDirs` makes the config and the app folder from it, and the checks judge by it. Owner, group and mode are the same as at 056bfa1 (config: root, service group, 0750; app: service, service group, 0755). Links count as `ensureDirs` treats them: it follows a linked folder, and `installedAs` compares device and file number. A link in the app folder stays refused, as today, because that folder belongs to the service.
- **The node folder doesn't match (low).** `ensureDirs` has nothing to do with it, and `ensureBrokerNodeLink` makes it only when it is missing; an existing one that isn't root:root 0755 is refused, not corrected. So a secrets path in such a folder passes the checks and stops in step 6, after users and folders were made. 056bfa1 stopped there too, so it's no new stop, but the comment and the row "the node folder, closed: goes through" say something that isn't so. Use the entry only while the folder is missing.
- **The real check before the write stands.** `writeFileFollowingLink` calls `resolveWriteTarget(path, trustedUid)` without `folderAs` directly before the rename, for the config and the secrets file. The lock's place and the `otp` and `agent` commands use the full rule too.

## Every stop before step 6

Compared with 056bfa1, the design's table aside. **Yes, there are such installations: A and B.** All others are the same stop, only earlier, or in the table:

| Stop | Against 056bfa1 |
| --- | --- |
| flags, `--config`, `--secrets-file`, root, prerequisites, agent user, `dist/`, `--print-paths`, example config | the same |
| config can't be read or parsed, relative `secrets.path` | the same |
| unknown `secrets.provider`; an entry of `--secrets-file` or of the secrets file in use that isn't a text | new, in the table (P1, step 1, P4) |
| link rules, missing secrets folder | the same, except A |
| secrets file damaged or out of reach | the same |
| questions of the config, `--secrets-path`, npm | the same, except A |
| `creds` can't be listed when no storage is named | the same |
| a used `.cred` can't be looked at | the same with systemd-creds; new with the file: B |
| an unused `.cred` can't be looked at | goes through, as today |
| missing credential, empty input, App key, npm token with `-y` | the same |
| the encryption test | only when something is written, where the write itself would have failed |

Two more differences exist only on paper, and I wouldn't build anything for them: a secrets path directly in a *parent* that `ensureDirs` happens to make (`/opt` itself missing), and a restored folder whose numeric owner happens to be the number the new service user gets.

## Tests

- The red row is solved. Gone through all new and changed rows by hand: none would be red. The new mutants apply and each has a row that fails for it.
- `tests/only-missing.test.vitest.mts` differs from 056bfa1 in one line, where the `.cred` files are listed (`install.ts` becomes `preflight.ts`). That is within the design (1 out, up to 3 in); the list of source files needs no change, since the test reads the folder. Its two counting rows still hold.

## Low

- The other low points are solved: the `catch` blocks, the README, the restart text, the service ids in the rows.
- `InstallPlaces.toBeMade` is used only by tests now. Remove it, or keep it only if A needs it.
- A path in a folder that isn't made yet, with tokens at the old path and no config: the printed `sudo cp -np` line has no folder to copy into. At 056bfa1 the folder was there by then. The stop itself is the same.

Commit messages and new texts are neutral.

# Fourth look

SHA `91c6015e131e9e52f7b73cb048a32a719cd8febb`, base 056bfa1, the whole diff. By reading only; nothing was run.

**Not accepted.** One row is red, and by the rule "one function per rule" several decisions have a second copy inside the mechanism this PR changes. The new approach itself holds: no installation was found that goes through at 056bfa1 and stops now, outside the design's table.

## Must-fix

1. **Red row.** `tests/secrets-path-install.test.vitest.mts:371` expects `paths.secrets = ready.run.paths.secrets;` in `install.ts`. Line 360 there is now `paths.secrets = storePaths.secrets;`. The file is also in `NEW` in `tmp/pod/run.sh`. While it is red, every mutant run fails for that reason, so "killed" proves nothing; run the mutants again after the fix.
2. **Second copies of a decision**, D1 to D8 below.

## Where each decision is answered

| Decision | Answered in | One place? |
| --- | --- | --- |
| which storage a run uses | `checks` in `preflight.ts` (flag, `detectSecretsProvider`, config, question) | yes |
| which storage a config names (nothing named means systemd-creds) | `preflight.ts:149`, `:228`, `real-deps.ts:243`, `:325`, `:360`, `secrets-path.ts:338`, `otp.ts:203`, `secrets.ts:39`, `index.ts:74` | no: D1 |
| where a credential lives: the `creds` folder and `<name>.cred` | folder: `preflight.ts`, `real-deps.ts:245`, `:335`, `:361`, `system.ts`. File: `preflight.ts:142`, `:261`, `:281`, `install.ts:425`, `:427`, `store-step.ts:70`, `real-deps.ts:245`, `:369`, `otp.ts:210`, `system.ts:195` | no: D2 |
| where the secrets file lies | `secretsPathInForce` / `namedSecretsPath` (installer), `secretsPathOf` (`real-deps.ts:262`), `resolveSecretsPath` (`paths.ts`, daemon) | no: D3 |
| which names have a `.cred` | `preflight.ts:236`, `real-deps.ts:265`, `:348`; for one name `preflight.ts:141` and `:260` | no: D4 |
| which one is missing, and where a value comes from | `credentialPlan`, used for the dry run and the real one; parts again in `toMake` and in the loop for `typed` | no: D5 |
| whether a stored value counts as empty | `secrets.ts:147`, `:179` (the service), `real-deps.ts:363` | no: D6 |
| whether the config changed since it was read | `changedSince` (`store-step.ts`), `assertUnchanged` (`store-lock.ts`) | no: D7 |
| what counts as "not there" | `isThere` and `listIfThere`; for a text `configText` (`store-step.ts`) and `readText` (`real-deps.ts:67`) | no: D8 |
| which names the config uses | `referencedCredNames` | yes; taking the name out of a ref is older, see below |
| required or optional | installer: `optionalCredNames`. Service: `validateRefs`, through `startCredNames` | two lists, older, see below |
| what keeps the service from starting | `cantStartNames`, with `startCredNames` from the service's own check | yes |
| the real place of the config | `resolveWriteTarget`, through `installPlaces` and `configPlaceOf` | yes |
| how a file's signature is made | `fileSignature`; `secretsSignature` and `credsSignature` build on it | yes here; older copies in the daemon |

## Copies to fold in this round

None of them gives a wrong answer today, except where noted. "New" means this PR wrote the copy; "moved" means it was in `install.ts` before and this PR moves or rebuilds it.

- **D1, new at `real-deps.ts:360`:** `cantStart` works the storage out again, 35 lines below `storeSeed`. One `backendOf(config)`, used in `preflight.ts`, `real-deps.ts`, `secrets-path.ts:338` and `storeSeed`.
- **D2, new at `store-step.ts:70`, `real-deps.ts:361`, `:369`, and moved ones:** one `credsDirOf(configPath)` and one `credFile(credsDir, name)`.
- **D3, touched here:** `secretsPathOf` was made from an inline line and now has two callers, but repeats `resolveSecretsPath(cfg.secrets?.path)`. The two already differ off Linux, where the default folder is another one. Call `resolveSecretsPath`. The installer's `secretsPathInForce` stays: it also refuses a relative path.
- **D4, new:** `credNames` in `real-deps.ts` was added while `listCreds` 80 lines below keeps the same three lines, and `preflight.ts` has a third. One `credNamesIn(dir)`. In `preflight.ts`, `readExistingSecrets` and `credExists` hold the same look with the same error; one function for both. This touches an existing row: `only-missing.test.vitest.mts:253` and `:254` look for `credNames = listIfThere(credsDir)` and `listCreds: (dir) => listIfThere(dir)` as text, so the new lines need the owner's yes.
- **D5:** `toMake` repeats the order flag, file, environment from `credentialPlan`'s `explicit` (moved; it was there twice, now once). The condition for `typed` is new and works out from outside that a value was neither given, nor in the file, nor decrypted. If the plan's order changes, a value is sorted wrongly here without a stop. Let the plan say where each value came from, and export `explicit` for `toMake`.
- **D6, new at `real-deps.ts:363`:** the service's rule "one line end doesn't count, then empty is missing" is written out again. Export it from `secrets.ts` and use it in all three places. `trimEnd` in `store-step.ts` compares two values and stays separate.
- **D7, both new:** two functions, two texts, one question, and they differ: with no config, `changedSince` compares and `assertUnchanged` lets it pass. One comparison; the callers may keep their own ending ("No credential and no config was written").
- **D8, new:** `configText` is `readText` with another error text. One `textIfThere` in `exists.ts`; `configText` adds `lookFailed`.

## The questions

1. **stops.md** is true in what it lists. It doesn't list the errors of the calls in step 6 (users, groups, folders, node, drop folder), `--check`, the restart and the smoke test, or the plan running again in step 7. All are as at 056bfa1 or follow from step 7's comparison. Text only: a new secrets path that is a folder now stops with "can't be used (EISDIR)" instead of "is a folder".
2. **What the move opens:** nothing. Keys, the npm token and every write come after `checkPlaces`. At a folder stop the same is left as at 056bfa1 (users, groups, folders, node), the drop folder no longer. New: the questions were answered by then and come again on the next run.
3. **Still true.** A missing credential, a damaged config and a damaged secrets file stop before the first change.
4. **Leftovers:** none of the old approach in source, tests or mutants. What can go is listed under Low. The source is +969/-306, against +1063/-308 before; without the files that are new (`preflight.ts` 385, `store-step.ts` 243, `store-lock.ts` 112) it is +229/-306. About 230 lines of `preflight.ts` are moved. D1 to D8 take some more out.
5. **Design:** the steps and the table match, and nothing goes against the owner's words. PR 1 doesn't ask about the storage any differently than today; that is PR 2. Wording is under Low.
6. **Red rows:** the one above. The other changed and new rows were followed by hand and hold. In the three #429 files 24 lines go and 27 come, within the design's 29 and 46.

## Older copies elsewhere, to file

- **Name out of a `cred:` ref:** `credName` in `secrets.ts` answers it. Again in `secrets.ts` (four times in `validateRefs`), `secret-store.ts:150`, `:178`, `otp.ts:148`, `otp-cli.ts:302`, `otp/policy.ts:52`, `scrub/setup.ts` (four times), `core/availability.ts:95`, `:101`, `verbs/ghcr_push.ts:117`, and `preflight.ts:219`, `:259` (moved unchanged).
- **Required or optional:** `optionalCredNames` and `validateRefs` each list the kinds of credentials. A new kind has to be added to both and to `referencedCredNames`. The two seeds are in neither list as optional for the installer, which makes them itself; that difference is wanted and should be written down in the one place.
- **File signature:** `otp/state.ts:442`, `:523` and `scrub/store.ts:105`, `:301` build the same string as `fileSignature`.
- **Config folder and path:** `configDir` and `configPath` in `real-deps.ts:65` repeat `paths.ts`, with the Linux default only.
- **Which storage a config names,** in the daemon: `secrets.ts:39`, `index.ts:74`. They can use D1's function.
- **Which storage names are valid:** `config.ts:103`, `install-args.ts:199`, `secrets.ts:46`; `preflight.ts:125` is a fourth, new in this PR, and can share a list with them.

Separate on purpose: `secrets-path.ts` also takes ENOTDIR for "not there", because it asks whether an old file still exists; `namedSecretsPath` is called twice, but it is one function.

## Low

- Comment in `checkPlaces`: "checked first, before a seed is made or a token is asked for". Tokens are asked for earlier now.
- `checkPlaces` reads the secrets file again through `planInstallSecretsPath` and drops the result.
- `storeStep({ ...ready.run, configPlace }, {…})` indents about 45 moved lines once more. A `const` before the `try` keeps them out of the diff.
- Design: "checks and questions come before the first change" needs "except folders and links"; `store-lock.ts` has 112 lines, not about 30; the general error text ("Stored so far: …") isn't in the table. Line 448 still says a missing config folder "is reported instead of refused"; it is refused again.
- `deploy/README.md`, step 7, names the drop folder before the node and the folder checks; it is made after them.

Commit messages, comments and row titles are neutral.

# Fifth look: one function per rule

SHA `90e4c90d65ac861a5b05524ef9ce555c2ffb0cab`, base 056bfa1. By reading only; nothing was run.

**Accepted for this SHA.** No must-fix. The red row is solved, D1 to D8 are folded, and no row was found that would be red.

## D1 to D8

| | Now | Callers |
| --- | --- | --- |
| D1 | `backendOf` in `secrets.ts` | `preflight.ts`, `secrets-path.ts`, `storeSeed` in `otp.ts`, `real-deps.ts` (scrub token, key store, `cantStart`): all |
| D2 | `credsIn`, `credsDirOf`, `credFile` in `cred-files.ts` | all; no path to a `.cred` is put together elsewhere |
| D3 | `resolveSecretsPath` from `paths.ts`; `secretsPathOf` is gone | key store and `cantStart` |
| D4 | `credNamesIn`; for one name `credExistsIn` | all |
| D5 | `explicitValue`, and `source` in the plan | the plan, `toMake`, the typed values |
| D6 | `tokenFrom` in `secrets.ts` | both stores of the service, `cantStart`; one more place, see below |
| D7 | `configChanged` | `changedSince`, `guardedConfig` |
| D8 | `textIfThere` in `exists.ts` | `configText`, `/etc/group`, the config of the commands |

**Copies that remain, all older and unchanged by this PR:** `trySystemdCredDecrypt` (`system.ts:155`) also cuts one line end and takes empty for nothing, which is `tokenFrom`. My D6 didn't name it. `secrets.ts:49` and `index.ts:74` have their own default for the storage. They belong with the list of older copies.

## Behavior

- **Service:** the same. `tokenFrom` cuts the same one line end, and the two stores keep their own error texts for an empty value.
- **`otp`:** the same storage, path, order of effects and texts. On Linux `resolveSecretsPath` gives the same path as before; elsewhere it now agrees with the service.
- **`agent`, `otp`, one intended difference:** a config that disappeared while the command ran gave the bare read error and now gives "was changed meanwhile". Nothing is written in either case. A command that finds no config at the start still fails with the read's own error.
- **`--check`:** not touched, apart from the two stores above.
- **Installer:** the same stops and texts. `checkPlaces` no longer reads the secrets file again; a change in between is still caught by the comparison in step 7.
- **Paper only:** with an unknown `secrets.provider`, `cantStart` no longer names a `.cred` that can't be decrypted. The service refuses such a config anyway, and the installer stops at it.

## Rows and mutants

- The changed source-text rows (`only-missing` 253 and 254, `real-place-rows` 592, `secrets-path-install` 353 and 368) match the source. The counts for `catch` and `existsSync` still hold. The rows with a mocked `node:fs` don't reach a function the mock lacks.
- The new mutants apply, and each has a row in `shared-rules.test` or `install-checks.test` that fails for it. The run now stops if the unchanged source is red.
- **One old mutant proves nothing:** `unused-cred-looked-at` puts `listIfThere` into `preflight.ts`, which no longer imports it, so every row fails with a ReferenceError. Use `credNamesIn(credsDir)` instead. By reading, the row for it does catch the right mutant. `run.sh` isn't part of the commit.

## Scope

Nothing in the diff belongs to the older copies filed separately; I took #456 to be that list and didn't look at the issue itself. The scrub token's storage and `/etc/group` are older code, but they go through functions named in D1 and D8.

The counts for the owner's list of changed #429 lines have to be taken again, since D2, D4 and the read in `checkPlaces` changed a few more. The title of `only-missing` 252 still names `listIfThere`; it is reached through `credNamesIn` now.

# Sixth look: one test row

SHA `783b04eeaab5eb7865996938cbc478298b16787c`, 90e4c90 plus one commit. By reading only.

**Accepted for this SHA.** The fifth look said no row would be red. That was wrong: the "not a folder" case was, and I missed that a run without the option lists the folder.

- **Without the option, 056bfa1 stops too.** `install.ts` lists the `creds` folder whenever `--secrets-provider` is missing, even if the config names the storage. `listIfThere` lets only ENOENT pass, so ENOTDIR ends in `die`. PR 1 stops at the same check, only before the first change and with "couldn't look at …" as its text. So it is no new stop.
- **With `--secrets-provider file`, 056bfa1 goes on.** The listing is skipped, both tokens come from the secrets file, and no `.cred` is looked at, since the row's config names no OTP key. PR 1 takes the same way; its signature only records ENOTDIR.
- The ELOOP case keeps running without the option, which is right: the folder can be listed there.
- The commit has nothing else in it: one row in one file, signed, neutral message. The source is that of 90e4c90.

# Seventh look: #442

`783b04e..9a20804cb96409e2c61a660a19762105e28800ec`, by reading only; nothing was run.

**Accepted.**

## Does `guardedConfig` solve #442

Yes. The issue's fault is that the content of one file is written over another. `agent add`, `sync` and `remove` all write through `d.writeConfig`, which is `guardedConfig.write`.

- **Path changed between read and write:** the text at the path is compared with the text that was read, under the lock. Other text means nothing is written.
- **Path changed after that comparison:** `writeFileFollowingLink` compares the place just before the rename and stops.
- **Path changed to a file with the same text:** the write goes to the file the path now means. Its content is what the command read, so nothing is lost.
- The issue proposes another way, one place worked out before the read. The result is the same for the fault it describes, and there is only one function that decides it.
- **A place the link rules refuse** stops only the write, because only `write()` works the place out.

## The rows

All five should be green.

- **`add`:** `userInfo` runs before the config is saved, and the save comes before the group. So exit 1 and no group.
- **`sync`:** `groups` runs before the save. Exit 1.
- **`remove`:** `restart` runs before the config write, which has its own `try`. So the message, the rest of the removal and exit 0.
- **The link that stays, and the refused folder:** as in the old branch.
- Dropped from a6b7ebe: the rows for `configPlace`, and for the place handed to the read. Neither exists here, so nothing is missing.

## Mutants

- `config-link-replaced` turns one row of the new file red, "is written through its link". The moved-link rows and the refused folder stop before the write.
- The three moved-link rows are held by `config-write-unguarded`: without the comparison the other file is overwritten.
- The new file is in `NEW`, so both stages and the mutants run it.

## The commit

One new test file, no source change, signed, neutral wording, `Resolves #442`.

## Note, not a condition

The header of `store-lock.ts` names the config write of `agent add` and `agent sync` as users of the lock. `agent remove` uses it too.
