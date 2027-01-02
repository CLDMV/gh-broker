# Review 3 of #428 at 4cd6c8479d999d43b4329183e1f4b2986fa4e223 (base 6f585b6f2fed1afa6f7956945194226f41412fce)

**Not accepted. YES, four cases break a rule (findings 1-4).** The core holds: a first install gets through, new values go into the store in force first, a switch is read back before the config is written, a later failed read stops, and no ordinary upgrade from a released version stops or loses a value. The faults are in the ways out and in what counts as "given".

All by reading. Nothing was run, so "red", "survives" and every sequence are worked out from the code.

## Findings

### 1. HIGH, YES (rules 1 and 2), blocks: a move to `file` with systemd-creds not working drops the credentials that can still be read

`src/cli/stores.ts:394`, `:410`, `:506-509`; `stores-flow.ts:138`, `:182`

`toFile` sets `wholeLost = true` even if only one credential is lost. From then on `existingFile` is empty and `hasCred` is false for every name, the readable ones included. This needs a mixed store: the test value fails (say the TPM is out of reach) or one `.cred` is gone, while credentials encrypted with the host key alone still decrypt.

**Sequence A, no `--replace-lost`:**

1. The config names systemd-creds. `owner-read.cred` can't be decrypted; `owner-write` and `otp-seed` can. `cryptWorks()` is false.
2. `sudo gh-broker install -y --secrets-provider file --secrets-file tokens.json`, with both tokens in the file.
3. `lost = {owner-read}`, settled by the given value. `unsettled` is empty, `toFile` is true, so `wholeLost = true`.
4. `needsSeed("otp-seed")`: not given, `hasCred` false, so a new seed is made and shown.
5. The file and a config naming `file` are written, "installed" is printed.

The OTP seed in force was readable and is replaced unasked; the authenticator stops working. The old `.cred` stays and gets a note, so it can be taken back. Readable optional credentials are left out as "not stored".

**Sequence B, the printed command:**

1. The same store, a plain `install -y`. The message says `Lost: owner-read` and prints `sudo gh-broker install --secrets-provider file --non-interactive --replace-lost`, plus `--secrets-file <file>`.
2. The operator puts `owner-read` in the file, as named, and runs it.
3. Line 401 only looks at lost names. `owner-write` isn't lost, and `fv` has it, so it isn't "absent" (line 430) either. The checks pass.
4. Users, groups, folders and node are touched, new seeds are shown.
5. `storeFile` reaches `owner-write`: no value, no terminal, `missing credential "owner-write"`. A stop after the first changes.

Fix: keep what was read. In this case the readable values join the values written to the file (a copy like a switch, without step 3 going to the encrypted store); only the lost names need a value or `--replace-lost`. Rows: one undecryptable name and `crypt: false`, both sequences.

### 2. MEDIUM, YES (rule 2: the command must work), blocks: a printed command leaves out the choices this run already made

`src/cli/stores.ts:461-479`, `:287-305`; `src/cli/preflight.ts:31`

`--use-copy`, `--delete-copy` and `--replace-lost` are in `OWN_FLAGS`, so "Add the other flags of this run" doesn't name them, and `command()` doesn't add them.

1. `file` in force, `creds/` holds `owner-write` with another value and an `owner-read.cred` that can't be decrypted. `install -y --secrets-provider systemd-creds`.
2. Stop. `take them over: … --use-copy owner-write --secrets-provider systemd-creds --non-interactive`. Run it.
3. Stop: `owner-read` can't be decrypted there. `delete them: … --delete-copy owner-read --secrets-provider systemd-creds --non-interactive`. Nothing says that `--use-copy owner-write` is still needed. Run it.
4. Stop: `owner-write` holds another value. Back at step 2, for ever.

The same with two credentials missing in the store in force, when the operator wants to take one and delete the other: after `--use-copy owner-write` the second stop names only `otp-seed`, and that command stops for `owner-write` again. `lostMessage` has it too for a run that settled one of two names; only the switch stop says `Add --replace-lost again.`

Nothing is changed or lost. The one "delete all" command does work.

Fix: every printed command starts with this run's own `--use-copy`, `--delete-copy` and `--replace-lost`, except for a name it now settles another way. In the switch stop, "take them over" also carries `--delete-copy` for the names that can't be decrypted. Row 35 checks only the text; run the commands until nothing stops.

### 3. MEDIUM, YES (rule 2), blocks, one line: a value in `--secrets-file` that isn't a text counts as given

`src/cli/stores-flow.ts:109` (`Boolean(i.imported[n])`), `src/cli/stores.ts:939`; against `credentials.ts:67-68`, which takes only non-empty texts

1. First install, `-y --secrets-file t.json` with `{"acme-read": "…", "acme-write": 12345}`.
2. `given` has both names, so the checks pass.
3. Users, groups, folders and node are made, the seed is shown, `acme-read` is stored.
4. `credentialPlan` refuses `acme-write`: `missing credential "acme-write"`. A stop after changes.

Worse on a switch: with `{"owner-read": 5}` the name leaves the comparison at `stores.ts:453`, so another value in the new store is overwritten by step 4 although it was neither compared nor replaced by a given one. For a lost credential it counts as settled, and for `--delete-copy` it switches off the "last good one" guard.

Fix: refuse such an entry when the file is read, naming it, or count only non-empty texts in both places. A row for each of the three.

### 4. MEDIUM, YES (rules 1 and 4), blocks unless the owner says otherwise: a config that names no backend

`src/cli/stores.ts:172-175` (the trace stays `none`), `:150-152`, `:227-232`

Such a config means systemd-creds to the daemon; v0.2.x wrote it and had no drop-in. Here the store is named but treated as never used.

- **a. A missing folder counts as empty.** v0.2.x, `creds/` on a disk that isn't mounted. `install -y --secrets-file tokens.json` goes on, makes a new `creds/` and prints "installed"; the missing folder isn't mentioned. Without the tokens it stops, but says "in neither store", which isn't known. With a terminal it asks for them.
- **b. The other store supplies the values.** The same host with an old `secrets.json` beside the config: the creds side "holds nothing", so `file` becomes the store in force, the old tokens are used and the config is rewritten to `file`. No flag, no note.
- **c. A lost seed is made anew.** A config written by hand with `otp.seed` and no `secrets` block, the tokens in `creds/`, `otp-seed.cred` gone, no drop-in: a new seed without a stop. With a named backend the same loss stops.

b with an empty or absent `creds/` is the design's row "Config without a backend, no drop-in, only a plaintext file", and test 27 pins it. It doesn't fit "without exception", so it needs the owner's word. a and c aren't in the design.

Fix: treat such a config as naming systemd-creds (`trace = "config"`). A v0.2.x upgrade still goes through, since its deployed config names no seed. If the owner keeps b, then only when `creds/` was really read and is empty.

### 5. MEDIUM, blocks the first test run outside a pod: a test calls the real removal of the drop-in

`src/cli/stores-real.ts:159`; `tests/stores-checks.test.vitest.mts:139`

The four `file` rows of "a first install on an empty folder" run `runStores` on `realStoresIo`. `override.dropinPath` is used for reading only; `removeDropin` goes to `/etc/systemd/system/gh-broker.service.d/creds.conf`. In a pod nothing is there. On a machine with an installed broker the rows are red (EACCES), and as root they delete the running service's drop-in.

Fix: let the override cover `writeDropin` and `removeDropin` too.

### 6. LOW, own issue: a value that ends in two line breaks can't be switched to systemd-creds

`src/cli/stores.ts:128`, `:693-696`, `:752`; `system.ts`, `trySystemdCredDecrypt`

The decrypt strips one line break, then `strip` takes another from the copy but only one from the original. `K\n\n` reads back as `K` against `K\n`. A PEM key with an empty last line stops in step 4, after the `.cred` files were written, with "Run the installer again", which never helps. Config and old store are untouched. Fix: compare what a decrypt of the original would give, or strip all trailing line breaks on both sides.

### 7. LOW, rule 2 (text only), own issue or with this change: stops without all of name, store and command

| Where | What is missing |
| --- | --- |
| `stores-flow.ts:171`: `file` in force with a path of its own whose folder is gone | says only "the folder … doesn't exist; nothing was changed". No credential, no way out, no upgrade sentence. A missing *file* in the same place gets the full text |
| `stores.ts:438`, `:434`, `:404` | no command, only flag names. `sudo gh-broker install --secrets-file <file>` would do |
| `stores.ts:346`, `:446-450`, `:621` | "run the installer again" without a command |
| `stores.ts:397` | `--secrets-provider file with all values given`; adding `--secrets-provider file` to this same run is enough |
| `stores.ts:371`: a whole lost store, a switch, and tokens in the other store | the printed `--delete-copy` line stops here for a token; `--secrets-file <file>` isn't on it, unlike in `copyOnlyElsewhere` |

### 8. LOW, own issue: systemd-creds that doesn't work is noticed late when nothing is lost yet

`cryptWorks()` is asked only when something is lost. A first install (systemd-creds is the default with `-y`) or a switch from `file` on a host where it fails gets through the checks, makes users and folders, on a first install shows a seed, and dies at the first encrypt. The old store and the config stay. Fix: ask it in the checks whenever this run will encrypt something.

### 9. LOW, own issue: entries that aren't texts vanish

`secret-store.ts:109` drops them, so `cleanUp` (`stores.ts:863-873`) sees no entry left and deletes a leftover file with `{"legacy": {…}}`; an update with `file` writes the file without them. As on `next`, but rule 3 wants what differs to be named. Fix: report the names of dropped entries and keep the file.

### 10. LOW: small things

- `creds/` that is a link to a missing folder reads as "missing", not as "can't be looked at" (`stores-real.ts:67`). As the other store it then counts as holding nothing. The secrets file gets the stricter treatment.
- `classify`'s parameter `also` is always empty, and `ctxProvider` in `cleanUp` is always undefined.
- `install.ts:67` has a `prettier-ignore` that serves no purpose, and the comment at `:328` ("set where the values are stored, further down") is hard to follow.

## The earlier findings (`428-final-review.md`)

| # | State |
| --- | --- |
| 1 first install | closed |
| 2 later reads | closed, steps 4 and 5 and the clean-up |
| 3 unreadable other store | closed |
| 4 empty named store | closed for a config that names a backend; finding 4 here for one that names none |
| 5 systemd-creds not working | closed if every `.cred` is unreadable; finding 1 here if some can be read |
| 6 seed with `file` | closed |
| 7 stops after changes | closed, except for finding 3 here |
| 8 | stays by decision |
| 9 texts | closed |
| 10 documents | closed |

The builder's table agrees with the code except in two cells: "undecryptable, systemd-creds broken" (true only if all are) and "in neither, a seed the deployed config names: stop (both backends)". The second isn't so without a named backend (4c), nor with a drop-in that doesn't list the seed. That last case is right: it was never stored.

## First install on a host with nothing

| Backend | `--secrets-path` | `-y` | Terminal |
| --- | --- | --- | --- |
| systemd-creds | no | goes through | goes through: backend, npm, then tokens are asked |
| systemd-creds | yes | stop: the path is only for `file` | same |
| file | no | goes through | goes through |
| file | inside the config folder | goes through, at that path | same |
| file | another folder that exists | goes through | same |
| file | a folder that doesn't exist | stop | same |

With `-y` a missing token, owner or agent user stops before any change.

## Upgrades

| From | Result |
| --- | --- |
| v0.2.x, creds whole | goes on; drop-in and `secrets` block are written, a seed is made (the deployed config names none) |
| v0.2.x, `creds/` missing | finding 4 |
| v0.9, either backend | goes on; the seed is made, because only the new config names it |
| v0.19, either backend | goes on, nothing asked with `-y` |
| both stores filled, equal | the copy not in force goes |
| both filled, different | the named store counts, one note per name on every run, also with `-y` |
| config by hand naming a backend, never installed | stops once. `--replace-lost` with the tokens goes on, `-y` too |
| config by hand naming none | first install, or findings 4b and 4c |
| `file`, a seed named but never stored | stops; the printed `install --non-interactive --replace-lost` works as it stands |
| systemd-creds, the same, drop-in there | the seed is made |

## Outcome table

"stop" = before any change, exit 1. U = unattended, T = terminal. x = the backend the deployed config names.

| State of the credential | Same store | Switch | Rule kept |
| --- | --- | --- | --- |
| fine in x | used | copied, read back, config, old copy goes | yes |
| only in the other store | stop, both commands | stop | yes; several names settled differently: finding 2 |
| in both, different | x counts, note | stop, both commands | yes; mixed with an unreadable one: finding 2 |
| x unreadable or broken | stop | stop | yes |
| x gone as a whole | stop, ways out | stop | yes; folder of an own path gone: thin text (7) |
| undecryptable, systemd-creds works | stop, or given or `--replace-lost`; the old `.cred` is kept aside | same | yes |
| undecryptable, systemd-creds broken, all of them | stop | to `file` with `--replace-lost` | yes |
| the same, some still readable | stop | **readable ones dropped, or a stop after changes** | **no, finding 1** |
| missing in x, other store unreadable or broken | stop | stop | yes |
| in neither, token | U stop, T asked before changes | same | yes |
| in neither, seed the deployed config names | stop | stop | yes, see 4c |
| in neither, optional | U left out, T may be skipped | same | yes |
| given, but not a text | **stop after changes** | **a copy is overwritten uncompared** | **no, finding 3** |
| x not named, `creds/` missing | **goes on** | **goes on** | **no, finding 4** |

"Installed" with a needed credential missing: no case found. Overwritten without being compared: finding 3 only. Deleted without being compared: finding 9, and what the operator names with `--delete-copy`.

## A crash or a full disk during a switch

| After | The service starts with | Second run |
| --- | --- | --- |
| a new value in the old store | the old store | goes on |
| part or all of the copy | the old store | with the switch: goes on. Without: equal copies go |
| the drop-in, whole | the old store | the same |
| the drop-in, cut off by a full disk | config and values are whole. A last line cut in the middle can name a file that isn't there, and then the unit doesn't start until the second run | writes it again |
| the config | the new store | the same command, or a plain install, goes on |
| the drop-in removed (to `file`) | the new store | the same |
| part of the clean-up | the new store | goes on |
| the move to `file` with systemd-creds broken, before the config | the old store | stops once for the new seeds in the file and prints how to go on; that works with `--replace-lost` and the tokens given again |

Writes of the secrets file, the config and each `.cred` are whole or not at all.

## The printed commands

| Command | Works as it stands |
| --- | --- |
| `--use-copy` for all missing names | yes |
| `--delete-copy` for seeds | yes |
| `--delete-copy … --secrets-file <file>` for tokens | after filling in `<file>` |
| the two commands in a note | yes |
| `--replace-lost`, only seeds lost | yes, with `-y` too |
| `--replace-lost`, tokens lost, `-y` | after adding `--secrets-file`, as the text says |
| "take them over" on a switch, all readable | yes |
| the same with an unreadable one among them | **no, finding 2** |
| the move to `file` | all lost: yes. Some readable: **no, finding 1** |
| finishing a switch an older version died in | yes |

Quoting: only plain names get into a command, `sudo` is on every one, and the other flags are listed by name without values. The three flags of this change are the ones not carried over.

## Tests

**Red as written:** none found for a pod. On a machine with an installed broker, the four rows of finding 5.

**Mutants that would survive:**

| Mutant | Why |
| --- | --- |
| `if (toFile) wholeLost = true` made dependent on all names being lost, or the reverse | every row with `crypt: false` has all `.cred` files unreadable |
| `\|\| !i.hasConfig` removed from `ctxProvider` (`:336`) | no row looks for `--secrets-provider` in a message without a config |
| the `wholeLost` and `--delete-copy` branch for systemd-creds (`:717-724`) | row 36 covers only `file` |
| `trace` of a config without a backend set to `config` | only values that are there are tested |
| `secretsFolderMissing` cases in `preflight.ts` | only checked as source text |
| `Boolean(i.imported[n])` against a check for texts | every imported value in the rows is a text |

**Where the disk helper differs from the real functions:**

- `crypt: false` and unreadable `.cred` files are two separate settings, and only one combination is used (finding 1);
- `makeIo` never gives an entry that isn't a text, in the store or in `--secrets-file` (findings 3, 9);
- `drive` skips `buildConfig`, `planNpm` and the path steps. `preflight` is run on real files only for a first install and one upgrade;
- the model's decrypt strips `\n`, the real one `\r\n` too, and an empty value is null only in the real one.

**Existing lines:** this commit changes no test line that is on `origin/next`. Its edits are in files the branch added below it. The three changed lines in `tests/secret-store.test.vitest.mts` ("returns {} when the file is absent") come from an earlier commit of the branch and need the owner's yes if it isn't there yet.

## Documents, texts, commits

- `deploy/README.md` and `docs/deploy-architecture.md` match the order of the code. "The other one never supplies a value" isn't true for finding 4b, and "every check comes before the installer changes anything" not for findings 1 and 3.
- Plain, nothing about a specific host, no private names.
- Both commits are conventional and signed; `Resolves #428` stands once.
