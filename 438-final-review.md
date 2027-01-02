# Final review of #438 at 995cca5f4c9f33834cd96595c83267a36afafa50 (base 8b0b4011cbc982666905cffd8278778766daf38a)

**Not accepted. YES: the mechanism answers wrongly in one more case (finding 1). No wrong file is written there.**

How this was checked: by reading, plus one node one-liner on made-up files for how the system treats a path. No project code or test was run, so every "a mutant survives" and "a row is red" below is worked out from the code.

## Findings

### 1. YES, MEDIUM, new in this branch: a link into a missing folder counts as "there is no secrets folder", and the install goes on

`src/write-all.ts:208`, `src/cli/places.ts:35`, `src/cli/install.ts:561`

`resolveWriteTarget` throws `MissingFolderError` on every hop, not only for the path's own folder. `installPlaces` takes that class as "the secrets folder doesn't exist" and goes on.

| `secrets.json` is | base 8b0b401 | this commit, systemd-creds |
|---|---|---|
| a link to `/mnt/disk/s.json`, `/mnt/disk` there, file gone | stops | stops |
| a link to `/mnt/disk/s.json`, `/mnt/disk` gone (not mounted, say) | stops | **goes on** |
| `/gone/secrets.json`, no link | goes on | goes on (round 1, finding 6: wanted) |

Scenario: the file backend with such a link, the disk not mounted, and `--secrets-provider systemd-creds`. `readSecretsFile` gets ENOENT and returns `{}`. The stored OTP seed isn't seen, so a new one is made and shown. Tokens are asked for again. The cleanup is skipped without a word (`secretsPlace` is undefined), so the old plaintext file is back when the disk is. The function's own comment says "A link that points nowhere is refused".

With the `file` backend the install stops (`install.ts:459`), so no wrong file is written.

Fix: `MissingFolderError` only when `!followed`. After a link, throw the existing "is a link to …, which doesn't exist" `PlaceRuleError`. Rows: `resolveWriteTarget` and `installPlaces` with a link into a missing folder must throw something other than `MissingFolderError`.

### 2. MEDIUM: the branch no longer merges into next

`origin/next` is now e2cd836 (#434). `git merge-tree` reports a content conflict in `src/cli/otp.ts`; `real-deps.ts` merges by itself. Rebase, and look at the new head again: #434 moved the append function out of `otp.ts` and touches the same imports. A new `join(dirname(statePath), "manual.md")` came with it; it uses the same text as the rest of the scrub store.

### 3. LOW, tests: one mutant of installPlaces survives

`places.ts:35` with `instanceof PlaceRuleError` instead of `MissingFolderError` passes every row. The only "must throw" row for the secrets uses ENOTDIR, which is neither class. With that mutant and systemd-creds, a planted link, a trailing slash or a link to nowhere would be skipped instead of stopping. Add a secrets path with one of these to the `installPlaces` row (the row for finding 1 does it).

### 4. LOW, untrue text

- `src/write-all.ts:277`: "Best effort: a folder that can't be read has nothing to remove." The function now throws in that case, and a row proves it.
- `src/write-all.ts`, `resolveWriteTarget`: "Each link on the way must lie in a folder that belongs to `trustedUid`". Only links as the last part are checked. A linked folder is followed by the system without that check. The behaviour is as before; the sentence should say it.
- `src/cli/install.ts:367`: "every later step of this run uses them and only compares". The two reads (`readDeployedConfig`, `readExistingSecrets`) still open the text. It is safe, because the write compares afterwards.
- "nothing was changed" in "now means another file …" (`write-all.ts`, in `beforeRename`; `secret-store.ts`): when the install reaches it, credentials and the drop-in may already be stored. "This file was not changed" is true everywhere. With a handed place, "than when this write began" should be "than when this run began".
- `tests/real-place.test.vitest.mts:21` and `tests/helpers/real-place-rows.mts:17` speak of a plain Node script that isn't in the repo.

### 5. LOW: the agent commands read the config by text and work the place out in the write

`src/cli/real-deps.ts:256-260`. If the link changes between the read and the write, the content of one file goes over another. The window is short, and round 2 named it. The commit message doesn't claim it. Worth its own issue if it isn't covered yet.

## The five questions

**2. Races.** With the place `/real/a/s.json`:

| What changes | Result |
|---|---|
| the last link moves, any time before the check | stops, temp file removed |
| `a` becomes a link before the temp file is made | the temp file (0600, then 0640) lies in the other folder for a moment; the check stops the run and the temp file is removed |
| `a` becomes a link after the temp file is made | the check stops, but the temp file stays in the folder that was moved away: the removal goes by path and `force` hides that it found nothing |
| `a` becomes a link between the check and the rename | the rename finds no temp file there and fails; same leftover |
| `a` is replaced by another real folder | same place by name, so not seen before the temp file; the write goes to the file the service opens |

No case replaces a wrong file. All of the folder cases need write access to the parent folder, which is root's in an ordinary install. Accepted.

**3. writeStateAtomic.** No fallback any more; the error comes before a temp file exists. `otp unlock` passes it on as the command's error, `agent remove` catches it and reports it, and the lock is released in both. One leftover answer from text: `basename` drops a trailing slash, so with an absent file the function would write `/a/st.json` for `/a/st.json/`, where the old code failed with ENOTDIR. It can't be reached: every caller writes only after reading a file that is there, and reading a present file through a trailing slash gives ENOTDIR. A one-line refusal would close it.

**4. installPlaces.** Both named mutants are caught: the secrets place from the config path by "gives the real place of each of the two files", every error as "folder missing" by the ENOTDIR row. `installPlaces(paths)` in `install.ts` is held by a text search, which is weak but catches a second or different call. Swapping the two names when they are taken apart passes the text search; it fails safe, since the comparison then stops every write. The mutant that survives is finding 3.

**5. Tests.** On the old source the vitest file is red as a whole, because it imports two files that don't exist there; that red says nothing per row. By reading, the rows that are red on the old code for the right reason are: linked folder with a relative `..` link, `..` behind a linked folder (temp place), link target `sub/../s.json`, the handed place, and the ENOENT rows. Existing test lines: only the three allowed places in `secret-store.test.vitest.mts` differ from the base. (Compared with today's `origin/next` more files differ; that is #434, not this branch.)

**6. Commits and texts.** Subjects are conventional, all three commits are signed, `Resolves #438` is there. No real host names or addresses, no private repo names, no host-specific setup.

## My list of places

| Place | Uses the kept place? |
|---|---|
| install: secrets write, leftover temps | yes |
| install: config write | yes |
| install: reads of config and secrets | by text, after the place was worked out; the write compares |
| `otp rotate`, `otp setup --scrub`, file backend | yes, read and write |
| agent commands, `writeConfig` | worked out inside the write (finding 5) |
| `writeFileAtomic` temp file | beside the place it is given; right for all callers above |
| `writeStateAtomic` | real folder, last part not followed, on purpose |
| the daemon's own OTP state write | path plus a suffix, no `join`; right |
| lock file | path plus a suffix; right |
| scrub store, archive, `manual.md` | `join(dirname(statePath))` in shared functions, so CLI and service agree |
| `creds` folder, `.cred.new`, drop-in | one text (`join(dirname(config), "creds")`) for the installer, `otp` and the unit; consistent |
| `--print-paths` | falls back to the default secrets path when the config can't be loaded; known, belongs to #428/#429 |
| a new `secrets.path` given in this run | not in this branch; belongs to #429 |
| `ghcr.dropDir`, MCP config, node copy, unit, `/opt`, sockets, `deploy/install.sh` | fixed places or their own checks; unchanged |

## To accept

Findings 1 and 2, with the row that also closes 3. The untrue sentences in 4 are quick and belong in the same round.

# Second look: 1f620e5167ea4eb19b3beb9deb62339fe61ae4cd (base e2cd83620391d35926ee19e6a1aaf1c3b0cf861f)

**Accepted. YES or no: no.** I found no further case where the place mechanism (`resolveWriteTarget`, `installPlaces`) answers wrongly. The pod run and CI still have to confirm the rows: I read the whole diff against the base and ran only one-liners on made-up files, no project code.

## The earlier findings

| # | Now |
|---|---|
| 1, link into a missing folder | closed: after a followed link it is a refusal, so both backends stop. Rows for `resolveWriteTarget` and `installPlaces`. |
| 2, conflict with next | closed: it sits on e2cd836, which is still `origin/next` |
| 3, surviving mutant | closed: `instanceof PlaceRuleError` now fails the refused rows of the matrix |
| 4, untrue text | closed, all five points |
| 5, agent commands | unchanged, low, not part of this PR |

The trailing slash in `writeStateAtomic` is refused now too, with a row.

## The rebase over #434

Nothing lost, nothing doubled. Against e2cd836, `otp.ts` differs only in the two import lines and the body of `writeStateAtomic`. The append function stays in `append-owned.ts` and is re-exported once; none of the imports #434 dropped came back. `real-deps.ts` has the same change as before.

## A missing folder behind a linked folder

Right by the rule: the system can't tell "never made" from "disk not mounted" there. `throughLink` stops at the first link or the first missing part, so it never judges by text past a link, and an error other than ENOENT is thrown.

- Ordinary first install with systemd-creds: goes on. `ensureDirs` makes the config folder before the places are worked out, and the default secrets path lies in it, linked parent or not.
- A secrets folder that simply doesn't exist, no link on the way: still `MissingFolderError`; systemd-creds goes on, the file backend stops.
- New stop: a secrets folder that is really gone, but below a linked folder. That is the price of the rule, and the message names the path.

## The table

I followed all 23 lines through the code and compared them with what the system does. No expected answer is wrong. For every "place" line whose file exists, the system opens that file; for every "refused" or "missing" line it gives ENOENT or ENOTDIR; for "unreadable", EACCES.

Combinations not in the table, by reading; none is answered wrongly:

| Combination | Answer | System |
|---|---|---|
| link that points to itself through another | refused after 40 links | ELOOP |
| folder link that loops | ELOOP thrown, stops | ELOOP |
| a file where a folder should be | ENOTDIR thrown, stops (has its own row) | ENOTDIR |
| `gone/../t/s.json`, no link | missing | ENOENT |
| `dead/../t/s.json`, `dead` a link to nowhere | refused | ENOENT |
| link with a relative target through a linked folder and `..` | place (has its own row) | opens it |
| the path is a folder | place; the read then stops with EISDIR | EISDIR |

The first two would be cheap extra rows. Not needed to accept.

## Small points, none blocks

- LOW, `src/write-all.ts`, the refusal for a missing folder when no last-part link was followed: `path` and `current` are the same there, so the operator reads "/disk/sub/s.json is a link to /disk/sub/s.json, which doesn't exist". Better: "the folder /disk/sub doesn't exist and lies behind a link; nothing was changed."
- LOW, not new and not this mechanism: `isThere` follows links, so a single `<name>.cred` that is itself a link to a missing file counts as "not there". For the OTP seed the install would then make a new one and replace the link. The base does the same with `existsSync`, the installer never makes such links, and `isThere`'s comment says links are followed. If the whole `creds` folder is such a link, the install stops when it tries to make the folder. Worth an issue, not a change here.

## What was accepted before

Still holds: the kept places and their wiring, the comparison before the rename, the races, no fallback in `writeStateAtomic`, and the list of places. #434 adds one place, `manual.md`, from the same text in broker and CLI. Existing test lines: only the three allowed places in `secret-store.test.vitest.mts` differ. Commits conventional and signed; no real names, addresses, private repos or host setup.

# Third look: 4538b824e77f79bdc4deb7ab9e1b0b5227f6bf75 (base e2cd83620391d35926ee19e6a1aaf1c3b0cf861f)

**Accepted. New wrong answer: no.** By reading only; the pod run and CI have to confirm the rows.

- **Against 1f620e5:** only what was announced. One part is back as on `origin/next`, its rows and its test line went with it, one comment in `install.ts` was adjusted, and the refusal text for a missing folder behind a link is fixed, with its row. Nothing else changed.
- **Against the base, and each of the three commits:** consistent. All signed, subjects conventional, `Resolves #438` in the last one. Existing test lines: only "returns {} when the file is absent" differs.
- **The table, both backends:** every answer is as before. A refused or unreadable place stops the install at `installPlaces`, before anything is stored. A secrets folder that is gone, with no link on the way, stops the file backend and lets systemd-creds go on. An absent file is a first write, or nothing to do.
- **Code:** nothing counts on the part that was taken out. No import is missing or unused in the files that changed.
- **The rest** of what was accepted at 1f620e5 is unchanged and still holds.
