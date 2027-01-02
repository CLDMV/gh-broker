# #428, details for builder and reviewer

Goes with `428-split.md`. By reading only: `origin/next` (db6078f), `fix/secrets-path` (6f585b6) `fix/credential-store-rule` (4cd6c84, the earlier build) and PR 1 as built (91c6015). Nothing was run.

**C** = the storage the deployed config names (none named: systemd-creds, as in the daemon). No deployed config: C is none, so S is never C, and `inUse` is empty. The default systemd-creds holds only for a config that names no storage. (Test row for P2: systemd-creds chosen, empty: C4 and C5, not P3.) **S** = the storage of this run. **O** = the other one. **Needed** = a required token, or an OTP key the deployed config names; with a config that is gone (P2), every key the new one names. **Unusable** = one `.cred` that can't be decrypted or looked at; it concerns that name only. **T** = a terminal: no `-y`, and stdin is a TTY. **U** = everything else; without a TTY nobody can answer, so it counts as `-y` here.

## Rules

1. **S** is the first of: `--secrets-provider`; `secrets.provider` in the `--config` file; C. At T the choice in a menu (F1, P2 to P5) replaces it for the run, exactly as if the option had been given; lines printed afterwards name the chosen storage.
2. **No value is taken from O** except by an answer at T. `--secrets-file` is a given value like any other, also when it names O's file.
3. **The place of the secrets file:** the path of this run, else `secrets.path` of the config, else `secrets.leftover`, else the default.
4. **Places.** Reading opens the configured path. The installer works out the real places once, in step 6 after the folders are set (`checkPlaces`), and every later write and deletion goes there, after comparing that the path still leads to it. An answer that is carried out in the round comes before that: `put` and `drop` follow the path at that moment and check it the same way, exactly as `otp rotate` does.
5. **When an answer is carried out.** At once, for that one credential, if S is C and its file or folder is there. Otherwise (a move, no config, or S not there yet) it is only remembered and carried out in step 7. So nothing the service uses is touched while the config still names it. Only values and new keys are ever remembered; "delete the copy" is offered only where it can be carried out at once. The installer itself changes nothing before all stops and questions are through.
6. **Encrypting** is tested with a short text before the first question: when `writes` is true, or, at T with S on systemd-creds, when any question is open, a hidden prompt included. If it fails, `credentialStates` is called again with `encrypts: false`. With `writes` that is P5; without, the choices that would write to systemd-creds are left out and the text says why. So P5 comes before any answer is carried out. Decrypting is tested by the stored credentials themselves.
7. **Commands in a message** are this run's own line with what has to change. `--secret` pairs are left out and their names listed. If the run didn't come from the global package, `sudo gh-broker` becomes `sudo <node> <path>/gh-broker.mjs`. If the storage comes from a `--config` file, the message says what to change there.
8. An unusable `.cred` that is replaced is overwritten, as today. The question says first to try again after a restart or to restore the host key.
9. Every stop and cancel has an exit code other than 0.
10. **One `--secrets-file` for all missing names together,** since the option exists once per run. O's own path is printed only if O is the file, has every missing name, and, when S is C, no name in both storages differs (the option would take those values too). Otherwise it is a file of one's own, with the list of all missing names. "Missing" means every needed name; an optional one is in the list only if it is readable in O. Only names the config uses are compared.
11. **The questions take only the bare number.** Enter is the default, anything else asks again. `choose` in `prompt.ts` uses `parseInt`, so "2 or 3" would count as 2; the round has its own small function, and `choose` and its tests stay.

12. **One function decides** where each credential lives and what is still open: `credentialStates`, next section. No step works out any part of that again.

## The one function

`credentialStates(input)` in a new file, `src/cli/stores.ts`. It is pure: it touches no disk, asks nothing and prints nothing. `readStores(...)` beside it does all the reading, also for the `otp` commands.

**Input**

| Field | What it is |
| --- | --- |
| `config`, `deployed` | the config of this run and the deployed one (null: none), and whether parts of an earlier install are there |
| `named` | the storage the run names, by option, by `--config`, or by the choice in a menu |
| `given` | the values given in this run, by name; from `explicit`, taken out of `credentialPlan` as a function of its own, so flag, file, environment have one order |
| `stores` | from `readStores`, for each of the two: fine, gone, damaged or can't be looked at (with the reason), and per name: value and date, unusable, or not a text. Names that aren't there are missing |
| `answers` | per name: what was chosen or typed, and the two values it was about (in S and in O; "missing" and "unusable" count as values) |
| `creates` | the credential this run creates, from `planNpm`: the npm token, or none |
| `encrypts` | false once the encryption test has failed |

`readStores` also returns `seen`, the signatures of PR 1, taken before each read. So an answer and what it was based on stay together.

**An answer lapses by itself.** If one of its two values differs at a later reading, the function ignores it and the question is open again. This is compared per name and not by the file's signature, since every `put` rewrites the whole secrets file. The values stay in memory only.

**Output**

| Field | What it says | Who uses it |
| --- | --- | --- |
| `inUse`, `store`, `other` | C, S and O | all |
| `problems` | the states that hold, in the order P2, P4, P3, P5, then P8 and P9 as notes; the first one is told | steps 3 and 4 |
| `credentials` | one entry per name, see below | all |
| `ways` | one list of ways out per state. Each has the storage to use, the names to give, whether something outside the installer is needed, and whether that storage has everything needed or at least one required token. Not as text | at T the menu, at U the printed lines (`commandWith`) |
| `writes` | whether anything will be written to systemd-creds whatever is answered: given, made, created, or needed and missing or unusable | the encryption test |

An entry has:

- the name and its need (required, key, optional, unused);
- its one state (C1 to C9, C1n, C8m, or F1);
- the value that counts and where it comes from: given, answer, S, still to be made, to be created, to be typed, none;
- the choices at T, the default last, and whether it stops at U;
- **S has it after the run.** Under systemd-creds exactly these names go into the drop-in;
- **the copy may be deleted:** because it is equal, or by an answer. Never if O is what the config names, or if the name is needed and S has no readable value;
- **keeps the service from starting,** if every stored name the config uses is handed over: unusable under systemd-creds, or missing and in `startCredNames`. Only for `cantStart`, and not the same as C3 to C5: a missing OTP key is asked for, but the service starts without it, and the installer leaves an unusable optional one out of the drop-in, which the `otp` commands don't;
- **the copy is unusable,** beside the state, with a note of its own;
- the dates.

Texts are built from the names, states and dates, never from a value.

**Who calls it, and with what**

| Step | Reading | Input that differs | Uses |
| --- | --- | --- | --- |
| 3, 4 | new, and again after every choice or answer | the run's own | at T the first open entry; at U everything that stops, and `ways` |
| 5 | new | with the answers so far | open again: back to step 4. Else the names to be typed are asked for |
| 5, after typing | the same | the typed values among the answers | this is the answer steps 6 to 8 work with |
| 7 and 8 | none | – | `changedSince` against its `seen`: unchanged means it still holds, changed means stop. What is stored are its values, through `credentialPlan` |
| 9, notes | new, after step 8 | the config just written is the deployed one; nothing named, given, answered or created | the notes; a stop there is told as a note. Whether the codes now come from another key is taken from the answer of step 5, because after step 8 S is C |
| 10, cleanup | new, after the test | as step 9 | deletes the equal copies |
| `cantStart` of the `otp` commands | new | the deployed config; nothing named, given, answered or created | the names that keep the service from starting |

`put` and `drop` read the one name again under the lock, in both storages, and compare it with the two values the answer keeps. That is the same comparison as above, in one small function.

`--check` doesn't call it. It asks something else: does the service, with what was handed to it, find everything. It is the independent test after step 8.

**What `credentialPlan` still does.** It carries out and words things: the hidden prompt, the App key error, creating the npm token, the lines about what was stored. In step 5 it gets only the names to be typed. In step 7 it gets only the names S has after the run, so the list `storeSystemd` returns is the drop-in's by itself. Values S already holds are passed as existing, never as given, or they would be written and reported as replaced; copied, typed and made ones are passed as given. It never sees the other storage: from PR 2 on `decrypt` is passed as "nothing", until PR 3 takes it out.

**The table is its test.** The tables under "States" are the rows of one test: P2 to P5, P8, P9 (6), C1 to C9, C1n and C8m (11), F1 (1), so 18. Each state stands there once, with its whole output. P1, P6 and P7 aren't decided here; their rows stay with `deployedConfig`, `planSecretsPath` and `secretsBlock`. A caller gets one row that shows it follows the answer, with a made-up answer passed in, and never the states again.

**What exists today and answers the same question**

| At 91c6015 | Becomes |
| --- | --- |
| `detectSecretsProvider`, and the choice of storage in `preflight.ts` | goes, PR 2 |
| `readExistingSecrets` with its own list of missing names, and `secretsAdvice` | goes, PR 2: P3, P4 and P8. Its text "it takes the encrypted copies" wouldn't be true any more. Also the call in `checkPlaces`, whose result nobody uses, and with it `readExisting` and `existingFile` in `planInstallSecretsPath` |
| `seedExists`, `toMake` and `credExists` in `preflight.ts` | goes, PR 2: C2, C5, C6 |
| the dry run of `credentialPlan` in `preflight.ts` (`later`, `values`, `decrypted`, `typed`, and `source` if nothing else uses it) | goes, PR 2: it is the second place that finds out what is missing. Its stop for `-y --npm` is C1n |
| `cantStartNames`, and the reading in `cantStart` in `real-deps.ts` | goes, PR 2; the option `cantStart` of the `otp` commands stays |
| in `credentialPlan`: `decrypt`, and the test for a file entry in `storeSystemd` | goes, PR 3 |
| `removePlaintext` in `install.ts` | goes, PR 3: step 10 |
| `secretsPathInForce` and `secretsPathOf` (where the secrets file is) | one function for rule 3, PR 3, under the name `secretsPathInForce`, because `secrets.leftover` would otherwise have to go into both |
| which storage a config names, the list of `.cred` names, the order of given values | one function each already in PR 1 (`backendOf`, `cred-files.ts`, the order exported from `credentials.ts`); PR 2 calls them |

`referencedCredNames`, `optionalCredNames` and `startCredNames` stay: they read the config and are input. `changedSince` stays: it asks whether something changed, not what holds.

**Different questions, stay separate:** `secretsBlock` (may this block be written), `planSecretsPath` (may the file be there), `loadSecretStore` with `validateRefs` (what was handed to the service), `availability.ts` (which tools are shown), the list of names the `otp` commands keep in the drop-in (every stored one, also a damaged one).

**The same thing written several times, but not part of this. To file:**

- `secrets.ts:39` and `index.ts:74` in the service have their own default for the storage; they can use `backendOf`.
- Required or optional: `optionalCredNames` and `validateRefs` each list the kinds of credentials. A new kind has to go into both, and into `referencedCredNames`.
- `real-deps.ts:243-246` picks the storage and reads the scrub token by itself. `readStores` could do it.
- The path `<name>.cred` is put together in about ten places (D2 of the PR 1 review, unless PR 1 does it).
- The rule "one line break at the end doesn't count, then empty is missing": twice in `secrets.ts`, once in `real-deps.ts` (D6, the same).

The PR 1 review lists more of this kind that has nothing to do with the storages (names out of `cred:`, file signatures, config path).

## The order

| Step | What happens |
| --- | --- |
| 1 | Flags and files. An entry in `--secrets-file` that the config uses and that isn't a text stops |
| 2 | Read the config and keep its text for step 7. The config of this run, the stops on paths that look only at their text, the npm questions |
| 3 | `readStores` for S and O, then `credentialStates`: S, P2 to P5, P8, P9. T: the menu, if there is one; a choice sets S and step 3 starts again. `secretsBlock` with S (P7) |
| 4 | T: the question round. U: stop if the answer says so (C1n, C3, C4, C5, C7) |
| 5 | Read and call again, with the answers. T: something open again: back to step 4; else ask for tokens that are missing everywhere, as today; an empty answer for a required one stops. This answer and its `seen` are what steps 6 to 8 work with |
| 6 | First change of the installer: users, groups, folders, node. Then the checks of folders and links (`checkPlaces`), as in PR 1, and the drop folder. A stop here comes after the round, so its text lists what was settled |
| 7 | `changedSince` against the config text and `seen` of step 5; changed: stop. New keys shown (C6, and remembered ones), the npm token created (C1n). Then under the lock: the same comparison again, store given, typed, copied and created values and new keys in S, sync, read back |
| 8 | Still under the lock. S is systemd-creds: the drop-in, then the config. S is the file: the config, then the drop-in is removed |
| 9 | Notes. `--check`, deploy, restart, smoke test |
| 10 | Only after a passed test and a sync that worked, under the lock: read and call again, delete from O the equal copies (compared without line breaks at the end). A read that fails deletes nothing |

PR 1 ends every stop before step 6 with "Nothing was changed". From PR 2 on that holds only if no answer was carried out; otherwise the text lists the settled names.

The drop-in names what the config uses and S holds in readable form. An unusable optional credential stays out, so the service can start.

## States

"Goes on with" is the script's command from the message; the last column says why it is accepted in that state. These tables are the test of `credentialStates`, one row per state. A second test takes the lines of `ways` for each stopping state, runs them through the real argument parser and calls the function again, until nothing stops.

### The storage as a whole

| # | State | T | U: goes on with | Accepted because |
| --- | --- | --- | --- | --- |
| P1 | config can't be read, isn't JSON, or names an unknown storage | stop, the error, `sudoedit <config>` | the same | plain shell |
| P2 | no config, but the drop-in or a version in `/opt/gh-broker`, and no storage named | menu: systemd-creds, the secrets file, Enter cancels; the text also says "or restore the config" | restore the config, or `--secrets-provider <storage>` | the storage is named, so P2 doesn't hold any more. The first install's own needs stay, such as `--owner`. A missing key is C5, not C6, so a lost one is never replaced silently |
| P3 | the storage in use (S is C) is gone or holds nothing for any required token, and none is given; or the config names `secrets.leftover` as S and nothing is there; or the file of S can't be parsed, in a move too | "is a disk not mounted?" O has at least one required token: menu: use <O>, Enter cancels. Else stop with the `--secrets-file` line | O has everything needed: `--secrets-provider <O>`. Always: the `--secrets-file` of rule 10; for a file that can't be parsed with `sudo mv <file> <file>.old` before it, since the installer doesn't rename it | first: S is then another one, so this P3 doesn't hold. Second: a token is given, and a missing place is made. What is still missing is C4 or C5 |
| P4 | S can't be looked at, or an entry in it isn't a text | path and error with "is a disk not mounted?", or the entry and `sudoedit <file>`. O has at least one required token: menu: use <O>, Enter cancels. Else stop | the same text. O has everything needed: also `--secrets-provider <O>` | plain shell; or S is another one. After a disk error no command on that path is certain to work |
| P5 | S is systemd-creds, encrypting fails, something has to be written | menu: keep the credentials in the secrets file, Enter cancels; the round then copies and asks | the file has everything needed: `--secrets-provider file`. Else the same with the `--secrets-file` of rule 10 | writes only to the file |
| P6 | the file stays S and the run names another path | the stop of #429, unchanged: a relative path or `..` in step 2, folders and links in step 6 | the same | `planSecretsPath` |
| P7 | S is systemd-creds and the run names a path | stop, as `secretsBlock` does today: leave the path out, or `--secrets-provider file` | the same | S is the file, or there is no path |
| P8 | O can't be read or can't be parsed | note. If a needed name is missing in S, the text says so | the same note | it doesn't decide anything |
| P9 | an entry in O isn't a text | its other entries count as usual; note with the entry and `sudoedit <file>`. Until it is corrected, nothing is deleted from that file, by an answer or in step 10 | the same note | the file is never rewritten, so the entry can't vanish (`readSecretsFile` leaves such entries out) |

**The menu.** It shows the ways that need only another storage; a script prints the same ways as commands. Choosing does what `--secrets-provider` in the printed line does: S is set for this run and step 3 starts again. Nothing else happens, and nothing has been written by then. A way that needs something outside the installer (correct a file, mount a disk, a file with values) is only text, at T too. The menu takes answers as in rule 11.

**No loop:** a state that comes back after a choice stops with its text. There are only four such states and each asks once, so it ends. If one of them comes up only after an answer of the round was carried out, because something else changed the storage, it stops as well and lists what was settled.

An unusable `.cred` counts as "there" for P3, so a lost host key leads to C3 to C5 with their text. In a move an empty or missing S is normal and not P3: at T the round offers to copy, at U C3, C4 and C5 stop with the same lines.

If S was named by the run, C is another one, and C has everything needed, every message for P3 to P5, C3, C4 and C5 also has the line without the option. It is accepted because S is then C.

### Each credential

| # | State | T | U: goes on with | Accepted because |
| --- | --- | --- | --- | --- |
| C1 | value given in this run | stored in S | stored in S | |
| C1n | the run creates it (`--npm`) and none is given | created in step 7, no question, also if one is stored | **stop** with today's text: it needs a browser login; or a token in `--secrets-file` | C1 |
| C2 | readable in S; no different readable one in O | – | – | an equal copy: step 10 |
| C3 | needed token missing or unusable in S, readable in O | use the copy, Enter cancels; the cancel names `--secrets-file` for another value | O has everything needed: `--secrets-provider <O>`. Always: the `--secrets-file` of rule 10, or a terminal | C1; S is then complete |
| C4 | needed token missing or unusable in S, no readable copy | asked in step 5. The App key can't be typed: stop with `--secrets-file`, before the first question | the `--secrets-file` of rule 10 | C1 |
| C5 | needed key missing or unusable in S; or a key only the new config names, missing or unusable in S, with anything of that name in S or O, or with an O that can't be read | use the copy (if readable), make a new key, Enter cancels | as C3. If the deployed config names the key, S is C and its file or folder is there: also `otp rotate` or `otp setup --scrub`. If only the new config names it: also the `sudo rm` or `sudoedit` for the leftover | C1; the `otp` commands need the config, S and encrypting, all checked in P1 to P5; without the leftover it is C6 |
| C6 | key that only the new config names, nothing in S and nothing in O | made in step 7 | the same | |
| C7 | optional, missing or unusable in S | copy readable: use it, delete the copy (only if S is C), Enter leaves it and goes on without. No copy: asked in step 5 as today, Enter skips | copy readable and no storage named: **stop**; `--secrets-provider <S>` goes on without it, the `--secrets-file` of rule 10 takes it. Storage named, or no readable copy: goes on without it and names it | with the option the storage is named; C1 |
| C8 | readable in both, different; S is C | use the copy, delete the copy, Enter: "leave both; <S> goes on being used" | goes on, note | |
| C8m | the same, but S isn't C | use the one in <O> (with a config: "the one the service has now"), use the one in <S>, Enter cancels | goes on with the one in S, note | |
| C9 | the config doesn't use the name | no question; note | the same note | |

For an unusable `.cred` the text begins with "try again after a restart, or restore the host key". If S isn't C, the first question is one for all names that are missing in S and readable in O: copy them all, Enter cancels. If only optional names are missing, it is skipped and C7 asks for each. "Storage named" in C7 means by option or by `--config`, as in rule 1. What is not wanted is settled afterwards: the next install offers "delete the copy".

The first state in the order C9, C1, C1n, then the rest, is the entry's only one. An unusable copy in O isn't a state; it is the field beside it, with the note "the copy of <name> in <O> can't be used; to remove it: `sudo rm <file>`". The `.cred` of an unused name is only listed, never opened.

**First install** (F1; no config, no parts of an earlier one). S by option, `--config` or question. U without either: systemd-creds, unless the secrets file holds something; then it stops with both options. P2, P3, C3, C5, C7, C8 and C8m don't apply; P4 and P5 do. What S holds counts. A required token that is missing or unusable is typed at T and stops at U with `--secrets-file`, whatever O has; an optional one is asked for at T, Enter skips, and named at U; a key is made. Copies in O are noted at the end. There is no round.

**The note** is one line per name, before the restart: "owner-read is different in <O>, last changed <date>. To use or delete that copy: sudo gh-broker install, in a terminal." For C9: "nothing uses <name> in <O>; to remove it: `sudo rm <file>`", or `sudoedit <file>` for an entry of the secrets file. If S isn't C and a key differs, the note is plain: "the codes now come from the older key, the one in <S>, last changed <date>" (without "older" if its date isn't).

That is 9 states for the storage, 11 for a credential and the first install. The last version had more than 50 rows, because each command needed its own conditions.

## The question round

A loop, not a plan: read S and O, call `credentialStates` with the answers so far ("leave" is one too), take the first open name, ask, carry out or remember, start again. So an answer that settles a later question removes it, and one that opens a new question gets it asked. For example, a new key made while O still has an older copy leads to C8. It ends because each answer settles a name, leaves it, or cancels.

**Two small functions do the work,** each for one name, with the place as in rule 4. They decide nothing: what may be done is in the answer of `credentialStates` that the question came from.

- **put:** the value into S, when S is C. It is `storeSeed` as it is today, for any credential, followed by reading back.
- **drop:** the name out of O. The answer never allows it if O is what the config names at that moment, or if the name is needed and S has no readable value. The last name out of a secrets file leaves the empty file (`{}`), which counts as holding nothing; no text says the file was removed, and the round doesn't write the config (see `secrets.leftover`). Test row: the last copy deleted leaves `{}`, and the next reading finds nothing there. It is always carried out at once, so it exists only while S is C.

"Make a new key" compares first (see Lock), then `showSeed`, then put. If it is only remembered, the key is made and shown in step 7. Typed tokens of step 5 are kept in memory until step 7.

**Cancel** is the last option, Ctrl-C, or an error while carrying out. The text lists what was settled; where answers are only remembered, that is nothing: "nothing was changed". A key that was shown and stored: "the new key is stored and counts from the next start of the service on this storage; until then codes come from the old entry, so keep both". Shown but not stored: "the key above is not in use". The next run finds the stored key and makes no other.

**An error in step 7 or 8 after a new key was stored,** when S isn't C: "the key above is stored in <S>, but the service still uses <C>. Keep both entries, run the same command again and choose the one in <S>." After a crash no text can be printed, so today's sentence stays next to every key: "If this install fails and the next run shows a different key, use that one instead."

**Enter:** the harmless option is always the last one and the default. In a move that is cancel, for C8m with every credential; the only exception is C7.

**Dates:** the `.cred` file's own, or the whole secrets file's, and the text says which.

## Moving

| | Where values come from | Where they are kept |
| --- | --- | --- |
| `--secrets-provider file` or `systemd-creds` | that storage | that storage |
| `--secrets-file <path>` | that file, before anything stored | S |

**To systemd-creds in a script:** `--secrets-provider systemd-creds --secrets-file /etc/gh-broker/secrets.json`. Checked against the code on `origin/next`:

- `credentialPlan.explicit` takes the values for every name the config uses, optional ones and the App key included. A key given this way isn't made again.
- A value from the file replaces a differing `.cred`; that is what the option says.
- **Names the config doesn't use** aren't taken (`storeSystemd` goes through `needed` only) and aren't refused; only `--secret` refuses unknown names.
- **The file afterwards:** step 10 removes every entry that is now equal. If names are left that the config doesn't use, the file stays with those and C9 names them. With an entry that isn't a text it stays as it is (P9). Today the whole file goes. If `--secrets-file` names any other file, it isn't touched.
- `secrets.path` in the deployed config has to be dropped, since `secretsBlock` and the daemon refuse it with systemd-creds. See `secrets.leftover`.

**To the file in a script:** not possible without entering the values, because `.cred` files can't be named with `--secrets-file`. Settled: it isn't built.

**At a terminal:** naming O makes it S. The round then finds the names missing there and offers to copy them all. The answers are remembered and stored in step 7, like the values of `--secrets-file`; so both ways are the same step, and a cancel leaves everything as it was.

**`secrets.leftover`** in the config names the place of a secrets file at a path of its own, once the config is on systemd-creds. The daemon ignores the entry; v0.21.1 does too (`parseSecretsConfig`).

- It is written in the same config write that drops `secrets.path`. `secretsBlock` passes it on; its existing assertions stay true.
- It goes when the last copy there has been removed. If an answer in the round did that, the run leaves the entry out of the config it writes in step 8; a write in between would look like "changed meanwhile" to the run itself. Only step 10 writes the config itself for this. If the run is cut off before either, the entry stays and is noted.
- "Nothing found there" is a note, not a reason to drop it: the disk may not be mounted. Named as S with nothing there, it is P3, also in a move.
- If the run names another path for the file while the entry is there and its file holds something, the run stops: leave out `--secrets-path`, or take the entry out of the config.

## A crash, a full disk or a cancel

Each `.cred`, the secrets file and the config are whole or not at all. The drop-in: #445.

| After | The service starts with | The same command then |
| --- | --- | --- |
| an answer: put (S is C) | C, that value new | goes on with the next open name |
| an answer: drop (S is C) | C, unchanged | the same |
| an answer that is only remembered (rule 5) | C, unchanged | asks again |
| step 7, a new key shown, not stored | C | makes and shows another |
| step 7, a new key stored, S isn't C, config not written | C, with the old key | C8m asks which one counts |
| step 7, some values stored | C; if S is C, each value old or new | finds them |
| step 8 to systemd-creds, drop-in written, config not | the file. The drop-in names only files that were just decrypted, and the file provider ignores them | writes both again |
| step 8 to systemd-creds, config written | systemd-creds; all needed values are there and in the drop-in | S is C now |
| step 8 to the file, config written, drop-in not removed | the file, if the `.cred` files decrypt. If they don't, not until the drop-in is gone; before the run it didn't start either | removes it |
| step 9 | S | S is C now |
| step 10, part of it | S | the next install |

**One order changes for this.** Today the drop-in is removed before the config is written (`install.ts` at 6f585b6, 607 and 611). A crash in between leaves a config on systemd-creds without a drop-in, and the service doesn't start.

**The same move command again.** A script that keeps only `--secrets-provider` goes on without change. With `--secrets-file` still in it:

- step 10 has removed the file: step 1 stops, because it can't be read. The message at the end of the move has already said so (next point).
- the run was cut off after step 8 and the file is still there: the same values are stored again. After an `otp rotate` in between that would bring the old key back. So every message from step 8 on, failure or not, says "from now on without `--secrets-file`".

## `otp rotate`, `otp setup --scrub`

They store as today. The drop-in is written from every stored name the config uses; only unused names are left out, so a damaged file that is restored later is still handed over. Restart only if every credential the config uses and C holds can be decrypted and none that the service reads at its start is missing ("keeps the service from starting"). If not: "stored, not restarted, because <names> …; the running service still takes codes from the old entry until its next start, so keep both entries until then". A missing or damaged secrets file stops them. The filter goes into `listCreds` in `real-deps.ts`; `storeSeed` and its tests stay.

## Lock (#453)

One lock for both storages and the config, from `src/lock.ts`, on the config's path. The installer, `otp rotate`, `otp setup --scrub` and the config write of `agent add` and `agent sync` use it.

**No lock is held while a question waits.** So the lock is taken for each put and drop, for storing in step 7 together with step 8, and for step 10. Showing a key, the npm login and the restart are outside.

**`withLock` is synchronous, the plan isn't.** It releases the lock when `work` returns. `credentialPlan.storeSystemd` and `storeFile` are `async` and stay so with their tests; inside `withLock` they would lose the lock at the first `await`, and no error would show it. So:

1. Before the lock the plan runs with effects that write nothing: `encrypt` collects name and value, `storeFile` returns the map as today, `log` collects its lines.
2. Under the lock there is only synchronous work: compare, write, sync, read back, drop-in, config.
3. The collected lines are printed after the lock, since "encrypted" isn't true before.

What gets built is in "PR 1".

- **It can be taken over after 60 seconds,** even if its process lives, and steps 7 and 8 handle every credential one after another. So `check()` stands before each write; if the lock is gone, the run stops.
- **A second command during a question** simply runs. An answer is carried out only if that name still has the two values the question showed, read again under the lock. A remembered one lapses the same way at the next reading. Changed: the run stops with "changed meanwhile, run it again".
- **The config changed since step 2** (an `agent add` during a question, for example): the run stops with "changed meanwhile, run it again" and writes nothing over it. This is compared before each answer is carried out and in step 7. The config writes of step 10 read it again and change only their own entry.
- **`agent add`, `agent sync`:** under the lock, `writeConfig` in `real-deps.ts` compares the file with what the command read and stops if it differs. `agent-cli.ts` and its tests stay.
- **New keys:** compared before the key is shown and again when it is stored. If storing is refused: "the key above is not in use". If the npm token was already created in step 7, the message names it, so that it can be revoked.
- **During steps 7 and 8** a second command waits up to 5 seconds, then stops with "another command is writing; run it again".
- **Changed between steps 5 and 7:** the message says that users and folders may already have been set up.
- Two installs that deploy at the same moment aren't covered, as today.

## PR 1, on its own

**What it is for:** checks and questions come before the first change (except those of folders and links), the writes are under a lock, and `otp rotate` and `otp setup --scrub` don't stop a running service.

**What stays exactly as it is today:** which storage counts (`--secrets-provider`, the config, else `detectSecretsProvider`, else the question). Where a missing value comes from (given, npm token, secrets file, `.cred`, typed), so naming the other storage still moves the values. When a new key is made. The order drop-in, secrets file removed, config, or secrets file, drop-in removed, config. That a differing copy isn't named and an equal `.cred` stays. No question about copies, no `secrets.leftover`, no renamed `.cred`, no new option. A `.cred` that can't be decrypted is still kept without a word by the installer; C3 to C5 come with PR 2. `credentials.ts` changes in one way: it says where each value came from, and exports the order in which a given value is found.

**One function per rule:** the storage a config names (`backendOf`), the `.cred` files (`cred-files.ts`), a stored value (`tokenFrom`), a changed config (`configChanged`) and a text that may not be there (`textIfThere`) are each decided in one place.

### Steps

| Step | In PR 1 |
| --- | --- |
| 1 | As above |
| 2 | The agent user is asked for and checked, but not made yet. Config read, its text kept. The secrets file in use read. Config of this run, the relative and `..` stops on the secrets path (text only), the file at a new path read, npm questions, storage as today, `secretsBlock`. No check of owner, group, mode, links or real places of folders |
| 5 | Keep a signature of the config, the secrets file and the `.cred` of each name the config uses (`fileSignature` in `otp.ts`: file number, time, size; "missing" is one too, and so is the error code of a file that can't be looked at: the signature never stops). Work out what is missing by today's order, and ask for it. Then the encryption test, if something will be written to systemd-creds |
| 6 | First change: agent user, service user, groups, folders, node. Then the checks of folders and links, where they have always been: `installPlaces`, `planInstallSecretsPath`, the missing secrets folder. Then the drop folder |
| 7 | Only after those checks: compare config text and signatures. Keys made and shown. The plan runs with the collecting effects: the typed values are passed in as given ones, and its own `promptHidden` answers empty, so nothing is asked twice. The npm token is created in here. Then the lock: compare again, write, sync, read back |
| 8 | Still under the lock: drop-in and config, in today's order |
| 9 | As today. There is no step 10 |

Steps 3 and 4 (the rules for S and O, the round) aren't there yet.

### States and texts

The checks of folders and links in step 6 keep their texts of today. Every stop before step 6 ends with "Nothing was changed; the installed version keeps running."

| State | Text | Goes on with |
| --- | --- | --- |
| P1 | the config <path> can't be used (<reason>). Restore it, or correct it: `sudoedit <path>` | the same command |
| P4 for S: can't be read | as today (`secretsAdvice`) | as today |
| P4 for S: an entry isn't a text | "npm-token" in <file> isn't a text. Correct or remove it: `sudoedit <file>` | the same command |
| the secrets file is damaged | as today (`secretsAdvice`) | as today |
| P6, P7 | as in #429 and `secretsBlock`: the text-only stops and `secretsBlock` before step 6, the checks of folders and links in step 6 | as today |
| a required token is missing, `-y` | today's text: missing credential "<name>" … | `--secrets-file` |
| a required one left empty; the App key | today's texts | the same |
| the encryption test fails | systemd-creds can't encrypt here (<error>). To keep the credentials in the secrets file instead: `<this command> --secrets-provider file` | that line. It is accepted because the values are still moved as today; one that can't be decrypted is asked for, or stops as missing |
| changed since it was read, before the lock or under it | <config, or the storage> was changed meanwhile; run the command again. No credential and no config was written. Users and folders may already have been set up | the same command |
| the lock is busy for 5 seconds | another gh-broker command is writing (process <id>); run it again. Then as above | the same command |
| any other failure after a key was shown, a token created or a value stored | <the error> Stored so far: <names, or nothing>. Then the key and npm lines below | the same command |
| the lock was lost between two writes | the lock was taken over while writing; stored so far: <names>. Run the command again | the same command |
| one of the last three after a key was shown | also: the key above is not in use; or, if it was among the names stored: it is stored | |
| one of the last three after the npm token was created | also: the npm token created in this run isn't stored; revoke it in your npm account's Access Tokens settings | |

### The lock: what gets built

A new file, `src/cli/store-lock.ts`, about 130 lines with the writes of the other commands, used by all four callers:

```ts
/** Run synchronous work under the one lock for the config and both storages. */
export function withStoreLock<T>(configPlace: string, work: (check: () => void) => T): T {
	const r = withLock(configPlace, 5000, (lock) => {
		const value = work(() => {
			if (!lock.still()) throw new StoreLockLost();
		});
		if (typeof (value as { then?: unknown } | undefined)?.then === "function") throw new Error("withStoreLock takes synchronous work only");
		return value;
	});
	if (r.busy) throw new StoreBusy(r.holder);
	return r.value;
}
```

- `configPlace` is the real place of the config, so a link and its target share one lock. The lock file is `<config>.lock` beside it.
- **`check()` stands directly before each write:** each `.cred`, the secrets file, the drop-in, its removal, the config, the removal of the secrets file. It is a check and not a guarantee: a lock lost during one write is noticed before the next.
- **No `die()` under the lock.** It ends the process and skips the release. The work throws, and the caller reports. (A lock left by a dead process is taken over at once, so this is about tidiness, not about being stuck.)
- If the lock can't be created (no permission, disk full), `withLock` runs the work without one, by its own design; `still()` is then true.

What the installer runs under it, in one function with every effect passed in:

```ts
withStoreLock(configPlace, (check) => {
	compareAgain();                       // config text, signatures
	if (provider === "systemd-creds") {
		for (const [name, value] of collected) { check(); replaceCred(name, value); }
		syncCreds();
		for (const [name, value] of collected) readBack(name, value);
		check(); writeDropin(stored);
		check(); removeSecretsFile();     // as today
	} else {
		check(); writeSecretsFile(tokens); readBackFile(tokens);
		check(); removeDropin();          // as today
	}
	check(); writeConfig(merged);
});
```

The other callers:

- **`otp rotate`, `otp setup --scrub`:** `storeSeed` in `real-deps.ts` wraps the call to `storeSeed` of `otp.ts`, which is synchronous. First it compares the config with the one the command read; then each writing effect (`encrypt`, `rename`, `writeDropin`, `writeSecretsFile`) begins with `check()`. An error reaches the operator through today's text: "storing the new seed failed (…); the key above is not in use …".
- **`agent add`, `agent sync`:** `readConfig` in `real-deps.ts` keeps the text it read. `writeConfig` compares it under the lock, checks, writes, and keeps the new text.

### `otp rotate`, `otp setup --scrub`

- `listCreds` in `real-deps.ts` returns only names the config uses (`referencedCredNames`).
- `readSecretsFile` there stops for a missing file, instead of taking it for an empty one.
- `OtpDeps` gets an optional `cantStart(config)`: the names that keep the service from starting. With systemd-creds: every stored one the config uses that can't be decrypted, and every required one that is missing. With the file: every required one that is missing. If there are any, no restart and the text from the section above, with exit code 1. Without the function, as today.

### Tests

New, all with the effects passed in:

- For each stop above: no changing effect was called, the text, and the printed command run again with the real argument parser.
- The order of the effects: every question before the first change; keys shown before they are stored; writes and config in today's order.
- **The lock is still held at the last write:** the config write looks for the lock file and finds this process in it. A second row puts an `await` into the work and expects the refusal.
- A lock taken over between two writes: the next write isn't made, and the text names what was stored.
- Busy; config changed; one `.cred` changed; the secrets file changed; each before the lock and under it.
- A second installer and an `agent add` between steps 2 and 7: the change of the other one stays.
- Moving in both directions by `--secrets-provider`, with the same result as today.
- The encryption test: not run on an upgrade with nothing to store.
- `otp`: an unused damaged `.cred`; a used optional one; a missing required one; everything fine.

### Existing tests it touches

- **On `origin/next`: none.** `credentials.test`, `credentials-switch-as-released.test`, `secret-store.test`, `otp.test`, `agent-cli.test` and `lock.test` stay, because the functions they test stay. `otp-cli.test` stays, because `cantStart` is optional.
- **From #429,** 24 lines out and 27 in (counted at 91c6015), in the three files under "Existing test lines". They read the source of `install.ts`, and what they look for moves to `preflight.ts`. The one line for `decrypt` comes with PR 3.

The exact lines need a yes before the push.

## The findings of the reviews

| Finding | Where it is met |
| --- | --- |
| **build** 1 no storage named, taken for `file` | rule 1, P3 |
| 2 text about the old file; 13 "nothing was changed" untrue | each step has its own text |
| 3 switch from a path of its own refused | Moving, `secrets.leftover` |
| 4, 5 a flag that settles nothing; 10 refused for an unusable copy | no flags or commands; C9 has a note |
| 6 `--config` names `file` on a first install | F1 |
| 7 one of two code paths skips a call | the call stays as released |
| 8 missing token stops late | steps 4, 5 |
| 9 pod script | not part of this |
| 11 other flags not listed | rule 7 |
| 12 failed sync | no step 10 |
| 14 lost storage together with a switch | P3, then the round |
| **final** 1 every first install stops | places; F1 |
| 2 second read taken for empty | steps 7 and 10 compare; a failed read stops or deletes nothing |
| 3 unreadable O counts as empty; 4 empty S hands over to O | P8; P3, rule 2 |
| 5 no way out without systemd-creds | P5 |
| 6 lost key replaced silently | C5 |
| 7 questions after changes | step 5. **Remains:** the npm token is created in step 7, as today |
| 8 a path taken as text | rule 4, `checkPlaces` |
| 9, 10 texts, documents | the table is the test; PR 3 |
| **third** 1 readable ones dropped; 2 earlier choices lost | rule 5; in a move all are copied |
| 3 value that isn't a text; 9 entries vanish | step 1; P4 |
| 4 no storage named | systemd-creds everywhere |
| 5 a test calls the real removal | every effect is passed in |
| 6 two line breaks | compared without them |
| 7 texts without name or command | the table |
| 8 systemd-creds noticed late | rule 6, P5 |
| 10 link to a missing folder | P4 |

**The two reviews of the split:** what they found on printed commands (1, 2, 5, 9, 12, A, B, F) is gone with the commands. 3 and D: the `otp` part above. 4: rule 6, and the scrub case is on the owner page. 6, 7: P4, P9 and C9. 8: P2, P3. 10 and E: `secrets.leftover`. 11: the question names the host key first; the renaming is gone. 13 and C: the test lines below.

**The third look:** all points taken over. For 1 and 4 the fix is one rule, rule 5: in a move, or without a config, every answer is remembered, not only a deletion. Rule 10 adds one case the review doesn't have: O's path isn't printed when S is C and another value differs, since `--secrets-file` would replace that one too.

**The fourth look:** A and B are corrected, the open places have their sentences. Nothing disagreed with.

**One function per rule.** The review of PR 1 at 91c6015 lists eight places where the same thing is decided twice (D1 to D8). D1, D4 and D5 touch this mechanism and are in "The one function". The others belong to PR 1 or are filed.

**The fifth look:** 1 to 8, the additions to what PR 2 removes, and all cuts are in, except that P2 to P5 ask at a terminal where another storage is a way out (one menu for all, instead of a question per state). `secrets.leftover` stays. Two things the cuts needed that the review doesn't have: P3 for an empty S holds only for the storage in use, or a move at a terminal into an empty storage would always stop; and answers are also only remembered while S isn't there yet, since `storeSeed` refuses a missing secrets file.

## Every state once, by hand

By reading, with the tables above. "Changed" means that another command changes that credential, or the config, while the run is between reading and storing.

| State | T | U | After an answer | Changed meanwhile |
| --- | --- | --- | --- | --- |
| P2 | menu | stops; each line names the storage | S is named, P2 is gone. That storage is empty: not P3 (not in use), so C4, C5. It can't be looked at: P4 | a config that appears: stop before the next answer or in step 7 |
| P3 | menu if O has a required token, else stops | stops; each line leads out of P3 | S is O and not in use: what is missing there is typed or made, all remembered. O needs writing and can't encrypt: P5; choosing the file there leads back to P3, which stops | S disappears during the round: stops, lists what was settled |
| P4 | as P3 | stops | as P3. The old storage is now the other one and unreadable: P8, nothing is deleted from it | as P3 |
| P5 | menu | the line, with values if the file lacks some | S is the file. Not in use: the round copies, types, makes. In use: its own states; if it is gone, P3, and choosing systemd-creds there leads back to P5, which stops | encrypting fails only later, under the lock: step 7 stops |
| P8 | goes on, note; a needed name is C4 or C5, a new key C5 | the same, stops there | – | O readable again: the answers lapse only where a value differs |
| P9 | note; nothing deleted from that file | the same | "delete" isn't offered for it | corrected meanwhile: the next reading counts it |
| C1 | stored | stored | none asked | step 7 stops; the copy in O is noted in step 9 (C8) |
| C1n | created in step 7 | stops in step 4, before any key is shown | none asked | step 7 stops; the created token is named to be revoked |
| C2 | nothing | nothing | – | differs now: C8 or C8m at step 5, else step 7 stops |
| C3 | asked | stops | at once: C2. Remembered: counts, still in memory | copy differs: asked again; S has one now: C2, C8 or C8m |
| C4 | typed in step 5 | stops | typed value counts | a copy appears before step 5: C3; after it step 7 stops |
| C5 | asked | stops | copy: C2. New key, at once: C2, or C8 if O has an older one. Remembered: made in step 7 | key stored by `otp rotate`: C2 or C8, no second key is made |
| C6 | made | made | none asked | anything of that name appears: C5 at step 5, else step 7 stops |
| C7 | asked, or typed in step 5 | stops only if a copy is readable and no storage is named | use: C2. Delete: C7 without a copy, typed in step 5. Leave: goes on without | copy differs: asked again |
| C8 | asked | goes on, note | use or delete: C2. Leave: goes on; note in step 9 | asked again |
| C8m | asked, Enter cancels | goes on with S, note | remembered; equal afterwards or noted | asked again |
| C9 | note | note | – | – |
| F1 | storage asked if not named (the same menu), values typed, keys made | systemd-creds, or stops with both options; a missing token stops | the storage is `named` from then on | a config that appears: step 7 stops |

Nothing was left without an outcome. A script's line never leads back to its own message; at a terminal a menu can lead back once (P3 and P5), and then it stops.

## Sequences from the reviews

| Sequence | Now |
| --- | --- |
| **third look** 1: file in use, `--secrets-provider systemd-creds` at T, an old `.cred` differs, answer, cancel | C8m has no deletion; the answer was only remembered. The file is unchanged, the service starts |
| 1, optional: C7 in a move | "delete the copy" isn't offered; the next install asks |
| 2: systemd-creds in use, old file, `--secrets-provider file` at T, Enter for the key | C8m: cancelled, nothing changed |
| 3: `agent add` during a question | the next answer or step 7 stops; the change stays |
| 4: `/etc` new, `/opt/gh-broker` there, T | P2: menu; after the choice the answers are remembered and stored in step 7, after users and folders exist |
| 5: S lacks `owner-read` (in the file) and `owner-write` (nowhere), `-y` | one line with a file of one's own and both names → goes through |
| 6: script names systemd-creds, file in use, old complete `.cred` files | goes through with those; the note names each difference and says the codes come from the older key |
| 7: config names systemd-creds, `npm-token` only in the file, `-y` without the option | C7 stops; `--secrets-provider systemd-creds` goes on without it, `--secrets-file <path>` takes it |
| the move command again after step 10 | step 1 stops, the file isn't there; the end of the first run said to leave `--secrets-file` out |
| an unused entry that is a number, in a moved file | needed values are taken; the file stays, P9 names the entry |
| "2 or 3" at a question | asked again |
| **fourth look** A: S is C, the last copy at `secrets.leftover` deleted in the round, then another answer | the config wasn't written, so nothing "changed meanwhile"; step 8 leaves the entry out |
| P3 with a damaged file | T with a token in systemd-creds: menu. Else stops; `sudo mv`, then `--secrets-file` → goes through |
| acme installed, `install -y --owner beta` | C4, `--secrets-file` → goes through |
| `file` in use, `--secrets-provider systemd-creds -y`, nothing there | C3, C5: without the option, or with `--secrets-file <path>`. Both go through |
| systemd-creds in use, `--secrets-provider file -y`, no file | C3, C5: without the option, or all values in a file of one's own |
| the config names nothing, only the file has tokens, `-y` | P3: `--secrets-provider file` → the config names it from then on |
| encrypting fails, `--config` names systemd-creds, T | P5: menu; the choice of the file wins over `--config` for this run. The next run without it names systemd-creds again: P5, and rule 7 says what to change in that file |
| host key gone, T: one token readable, one token and the key not | P5: menu; with the file chosen the round copies the readable one, the token is typed, the key made in step 7 → goes through |
| an unused `.cred` can't be decrypted, `otp rotate` | not in the drop-in; restart goes ahead |
| `owner-read` damaged, `otp rotate`, `owner-read` restored | still in the drop-in; the service starts |
| S is C: new key made, then cancel | stored; the next run doesn't ask; the text says which entry counts |
| S is C: cancel after "use the copy" | equal now; step 10 of the next install removes it |
| `/etc/gh-broker` not mounted | nothing to tell it from a first install except the drop-in or `/opt`: P2 |
| a differing copy at `secrets.leftover`, one install without the disk | noted; named again once the disk is back |

## No terminal at all

Every state has a script command except three: a lost OTP key while the storage in use is gone too, or the config is (`otp rotate` needs both, so only a terminal can make a new one); a value that is only in systemd-creds can't be moved to the file, and a differing or unused `.cred` can't be deleted by the installer (`sudo rm` does it; until then the note stays). `ssh -t` or `script` gives a terminal where there seems to be none. That isn't worth commands of their own: about 60 source and 120 test lines for one that deletes a copy.

## Documents

- `deploy/README.md`: "You can switch backends on any run" and "no tokens" for a move become the two options and the questions. `docs/deploy-architecture.md` the same.
- `docs/scrub.md`: at a terminal the installer asks for the scrub key; for a script `otp setup --scrub` comes before the install.

## Code

PR 1 replaces the earlier build. From `fix/credential-store-rule`, PR 2 and 3 can still take:

| Part of the earlier build | Lines | |
| --- | --- | --- |
| `stores.ts` | 959 | about 120 (types, comparing) |
| `stores-flow.ts` | 187 | `askValues`, parts of the texts |
| `stores-real.ts` | 163 | about 105, for `readStores` |
| `preflight.ts`, `places.ts` | | nothing; PR 1 has its own |
| the three flags in `install-args.ts` | 10 | nothing |
| tests and disk model | 2,153 | parts of the disk model; PR 1's `install-world.mts` is the base |

**Counted for PR 1** at 91c6015, against `fix/secrets-path`: source 969 lines in, 306 out (about 230 of the new ones are moved). Tests 1,101 in, 24 out. The estimate was 515 and 500, so about half. The estimates for PR 2 and 3 are raised for that reason; they are still estimates.

| Lines added | Source | Tests |
| --- | --- | --- |
| PR 1 (counted) | 969 | 1,101 |
| PR 2: `credentialStates` 225, `readStores` 90, menu and round with texts 145, `put`, `drop` and remembered answers 80, stops, `ways` and notes 115, changes in `preflight.ts`, `store-step.ts` and `real-deps.ts` 60 | 715 | 995 |
| PR 3: naming O, order of step 8 and cleanup 80, `secrets.leftover` and rule 3 100 | 180 | 380 |
| together | about 1,860 | about 2,480 |

The cuts of the fifth look take out 140 and 275 (PR 2: 130 and 255, PR 3: 10 and 20); its corrections put about 30 and 50 back into PR 2, and the menu for P2 to P5 another 25 and 50.

Taken out: PR 1 306 (counted), PR 2 about 240 with the dry run, PR 3 about 70. So the source grows by about 1,250. PR 1's figures are those of 91c6015; the round for D1 to D8 changes them a little.

Of PR 2's tests about 260 are the 18 states, about 120 the callers with one row each, the rest the round, the lines in `ways`, crashes and cancels.

Also on PR 3's list: the one question for all names missing in a move ("copy the missing ones from the storage used until now?"), which PR 2 asks name by name; the owner is told.

PR 1 is merged alone. PR 3 is stacked on PR 2, and both are merged together. PR 3 carries `Resolves #428`.

## Existing test lines

Counted by reading. The exact lines are shown once it is built; they need a yes before anything is pushed. Dates in file headers aren't counted.

**On `origin/next`: 18 tests in five files describe the old behaviour. 13 go, 5 change; about 101 lines out, 16 in.** The code they test goes too. Line numbers are those of `origin/next` at db6078f.

`tests/credentials-switch-as-released.test.vitest.mts` (5 tests)

| Line | Test | | Why |
| --- | --- | --- | --- |
| 48 | to the file: the plaintext entries stay, whatever the .cred holds | changes | the assertion stays true for the file as storage; the title describes the old switch |
| 52 | to the file: a name only the .cred has is taken from it | goes | the installer takes nothing from the other storage by itself (C3) |
| 59 | to systemd-creds: the plaintext value is encrypted over a .cred that differs, with no stop | goes | a file entry reaches systemd-creds only as a given value (`--secrets-file`) or by an answer |
| 67 | to systemd-creds: a .cred with no plaintext entry is kept | changes | title only: a stored `.cred` is kept |
| 73 | a value given for the run wins over both | changes | title only: over the stored value |

Also there: the comment (17-20), the `describe` title (47), and `cred` and `decrypt` (27, 37), which nothing uses any more. The file gets a name that fits, with `git mv` (line 4). 26 out, 8 in.

`tests/credentials.test.vitest.mts` (10 tests)

| Line | Test | | Why |
| --- | --- | --- | --- |
| 61 | refuses a --secret name the config does not use | stays | |
| 67 | takes an explicit value from --secret, then --secrets-file, then env | stays | |
| 77 | resolves explicit → stored file → decrypt → prompt | changes | "decrypt" (80-82, and in 77 and 79) was the way from systemd-creds into the file |
| 88 | fails a required credential that is missing or left empty | stays | |
| 98 | lets an optional credential be skipped, never failing | stays | |
| 106 | creates the npm token when this run mints it, unless one is supplied | stays | |
| 117 | keeps existing creds, encrypts new ones, and lists only what is stored | stays | |
| 130 | rotates on an explicit value or a plaintext entry, and notes a replaced npm token | changes | without "or a plaintext entry" (130, 134, 138) |
| 146 | keeps stored values, fills missing ones, rotates on an explicit value, and skips an optional one | stays | |
| 157 | replaces a stored npm token with a newly created one and says the old one is still live | stays | |

Also there: `decrypt` in the shared options (32). 9 out, 4 in.

`tests/secret-store.test.vitest.mts`, only `detectSecretsProvider` (6 tests). The function guesses the store from what is there when the config names none. Now the run or the config names it, or the installer asks or stops (P3, F1), so nothing calls it any more.

| Line | Test | | Why |
| --- | --- | --- | --- |
| 143 | trusts the provider recorded in the deployed config, whatever is on disk | goes | still true; a row for S in the test of `credentialStates` |
| 148 | ignores an unrecognised configured value and falls back to what is on disk | goes | P1 stops |
| 153 | infers systemd-creds from encrypted .cred files when nothing is recorded | goes | the config decides; none named is systemd-creds |
| 157 | infers file from tokens in the secrets file when nothing is recorded | goes | P3 asks at T, stops at U |
| 161 | returns undefined on a first install, so the installer asks | goes | F1 asks, tested there |
| 167 | returns undefined when both backends hold credentials and nothing is recorded (ambiguous) | goes | the config decides |

With the import (33, 34): 32 out, 1 in.

`tests/secrets-advice.test.vitest.mts` (5 tests). New in this list: `secretsAdvice` decides from its own list of missing names what to do about a broken secrets file. P3, P4 and P8 say that now.

| Line | Test | | Why |
| --- | --- | --- | --- |
| 28 | systemd-creds with every needed .cred: the file isn't used | goes | P8 |
| 32 | the file backend, a file of zeros, every needed .cred there: the same | goes | P3 |
| 36 | the file backend with every needed .cred: restore it from a copy, or take the encrypted copies, which may be older | goes | P3; the installer takes no copies by itself any more |
| 42 | any backend with some .cred missing: names them | goes | P3 and `ways` |
| 49 | a command that doesn't know the list says so | stays | |

With the comment, the import and the constant: about 28 out, 3 in.

`tests/otp.test.vitest.mts`, line 104, "knows whether a seed is already stored in either backend": goes with `seedExists`; the rows C2, C5 and C6 say the same. 6 out.

**Of the 5 that change, 3 change only their title** (`credentials-switch-as-released` 48, 67, 73). The assertions stay; the old titles describe a switch that no longer exists.

**Looked at and unchanged:** the `storeSeed` rows in `tests/otp.test.vitest.mts`, `optionalCredNames` and `referencedCredNames` in `tests/secret-store.test.vitest.mts`, `secretsBlock` in `tests/config-merge.test.vitest.mts`, the flags in `tests/install-args.test.vitest.mts` (no new ones), `choose` in `tests/prompt.test.vitest.mts`, `writeConfig` in the `agent` tests (injected).

**From #429, once it is on `next`,** counted at 91c6015: 24 out, 27 in, with PR 1.

| File | Out | In | What they check |
| --- | --- | --- | --- |
| `tests/secrets-path-install.test.vitest.mts` | 15 | 20 | source text of `install.ts` that moved to `preflight.ts` |
| `tests/helpers/real-place-rows.mts` | 8 | 6 | the same |
| `tests/only-missing.test.vitest.mts` | 1 | 1 | list of source files |

Later in the same files, line numbers at 91c6015:

- PR 2, `secrets-path-install`: 93 and 106 (`readExisting`, `existingFile`), 353 and 367 (`readExistingSecrets(`). `secrets-path.test`: 516 and 530 (`readExisting`).
- PR 3, `secrets-path-install`: 107 (`decrypt`), 331 (how `preflight.ts` calls `secretsPathInForce`). 320 stays, because the shared function keeps the name and the order of its arguments.

**From PR 1, once it is on `next`.** These rows hold today's behaviour on purpose and change with PR 2 or 3, line numbers at 91c6015:

| File | Rows | |
| --- | --- | --- |
| `tests/store-commands.test.vitest.mts` | `cantStartNames` (217) | goes; its cases are in the table. PR 2 |
| `tests/install-checks.test.vitest.mts` | a damaged secrets file (88), a required token missing with `-y` (110), can't encrypt (125) | texts and the printed line. PR 2 |
| `tests/install-checks.test.vitest.mts` | a `.cred` that can't be looked at (95) | is C3 or C4 instead of a stop of its own. PR 2 |
| `tests/install-checks.test.vitest.mts` | a value taken from the other storage isn't handed on (262) | goes. PR 3 |
| `tests/install-checks.test.vitest.mts` | typed values are handed on, keys only named (251) | reads the answer of step 5 instead of `plan.imported` and `seedName`. PR 2 |
| `tests/store-step.test.vitest.mts` | after the npm token was created (273) | what step 5 hands on; the assertion stays. PR 2 |
| `tests/store-step.test.vitest.mts` | order of the writes (74, 94) | the new order, no removal before the config, no values from the `.cred` files. PR 3 |

The row "the other key never set up" in `store-commands.test` (168) stays and has to hold for "keeps the service from starting".

The mutants `key-not-made`, `typed-not-handed-on`, `decrypted-counted-as-typed`, `cant-start-optional` and `cant-start-missing` in PR 1's `tmp/pod/run.sh` lose their target in PR 2 and need new ones in `credentialStates`.

`detectSecretsProvider`, `secretsAdvice` and `seedExists` go with PR 2, the rows of `credentialPlan` with PR 3.
