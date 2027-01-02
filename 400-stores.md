# Two credential stores: one rule for which one counts

Follows [#400](https://github.com/CLDMV/gh-broker/issues/400). It replaces these parts of `400.md`: "Switching the backend", test 9, and the two "Left out" points about a broken leftover file and old `.cred` files. Existing test lines: `400-stores-test-lines.md`. Everything here comes from reading the code; nothing has been run.

Two words used below: the **store** is where the credentials lie, either the encrypted `.cred` files or the plaintext secrets file. The store **in force** is the one that counts.

## The rule

> **The store named by the deployed config is the only one that counts. The other one never supplies a value.**

- A config that names no backend means systemd-creds, as it does to the daemon.
- For the plaintext file, the path in the deployed config belongs to the name. The installer doesn't move a file to a new path: [#429](https://github.com/CLDMV/gh-broker/issues/429), a step of its own below. Whether two paths are the same file is decided by device and inode, not by the text.
- **One exception:** if the named store was really read and holds nothing, the other store counts, and the installer says so and that the values may be old. A store that is damaged or gone isn't empty: see "Empty, or lost".
- Without a config, the traces of an earlier install name the store, see the same section. Without any trace, the store that holds something counts. If both do, the backend chosen for this run counts (`--secrets-provider` or the answer to the question). Without a terminal and without the flag, the run then stops if the two hold different values.

The daemon, `otp rotate`, `otp setup --scrub` and the root scrub commands already work this way. Only the installer mixes the two stores.

**Three things follow, and they are the whole mechanism:**

1. **A new value always goes into the store in force first.** So the store in force always has the newest value.
2. **A switch is a plain copy** of the store in force. Writing the config is the moment of the switch.
3. **A copy in the other store is deleted only if the store in force holds the same value.** Anything else stays and is named.

The other store is still read for point 3, but only to compare.

## Empty, or lost

If a damaged store counted as empty, an old copy in the other one would quietly come back. So the installer first asks whether the store **was used before**.

| Trace, in this order | Says | Why it can be trusted |
| --- | --- | --- |
| `secrets.provider` in the deployed config | this backend was used | Every version writes the config only after the credentials are stored, and always with the backend |
| No config, or none named in it: the systemd drop-in `creds.conf` is there | systemd-creds was used | Every install with systemd-creds writes it, every install with `file` removes it |
| No config and no drop-in, but `/opt/gh-broker/dist/index.mjs` is there | `file` was used | A finished install without the drop-in |
| None of them | nothing was used: a first install | |

The config wins if the traces differ. The drop-in also names each `.cred` that has to be there. If systemd-creds was used but the drop-in is missing (only `/etc/gh-broker` restored, say), every credential the deployed config uses, except the optional ones, has to be there. Without a config, the path of the file is the one this run names, else the default.

| Store that counts | Used before | Not used before |
| --- | --- | --- |
| Can't be read: the folder or file gives any error except "doesn't exist" | **stops** | **stops** |
| A `.cred` the config uses can't be decrypted | **lost: stops** | **lost: stops** |
| The folder or the secrets file doesn't exist | **lost: stops** | empty |
| The folder is there, but a `.cred` that the drop-in names and the config uses isn't | **lost: stops**. An unmounted disk leaves such an empty folder | can't occur |
| The folder is there without any `.cred`, and neither the drop-in nor the config says that one has to be there; or the file is valid and has no entries | really empty | really empty |

A broken secrets file (cut off, only zeros) stays a stop of its own.

**A lost credential doesn't stop the run if it is settled:** a new value is given, `--use-copy` names it, or `--replace-lost` gives it up. (`--delete-copy` doesn't settle it.) It stops even if the other store holds nothing, because otherwise a new seed would be made and the old one forgotten.

| Situation | Traces and stores | What happens |
| --- | --- | --- |
| First install | no trace, both stores missing | asks for the tokens, makes the seeds, as today |
| First install that died before the config | no trace, or only the drop-in; one store has values | that store counts |
| Restored machine, all of `/etc`, systemd-creds | config and `.cred` files there, but the host key is another one | every `.cred` is lost: stops |
| Restored machine, all of `/etc`, `file` | config and file there | goes on |
| Restored machine, only `config.json` | the store is missing | lost: stops. With all tokens given, only the seeds are left to settle |
| A config written by hand that names a backend, never installed | looks like the row above | stops once, though nothing is lost: the two can't be told apart. `--replace-lost` goes on. A script that puts `config.json` there before its first install needs the flag for that one run, or hands the file over with `--config` instead. The flag must never stand in a script for updates: there it would give up a seed whenever a disk isn't mounted. The help says so |

The message names what is wrong, what is missing, and each way out:

```text
/etc/gh-broker/config.json names systemd-creds, but the folder /etc/gh-broker/creds doesn't exist.
Lost: owner-read, owner-write, otp-seed. Nothing was changed; the installed version keeps running.
Is it on a disk that isn't mounted, or do you have a backup? Put it back, then: sudo gh-broker install
  take the copies in the secrets file, which may be older: sudo gh-broker install --use-copy owner-read --use-copy owner-write --use-copy otp-seed
  give them up: sudo gh-broker install --replace-lost
Giving them up: the tokens are asked for (without a terminal, add --secrets-file <file>), and a new OTP key is made and shown.
```

- The first line for the other cases: `the secrets file <path> doesn't exist`, `<name>.cred isn't there, although the last install used it`, or `<name>.cred can't be decrypted on this host (another host key, or systemd-creds doesn't work)`. For the last one the way back is `Try once more, or restore the host key`.
- **If systemd-creds itself doesn't work,** nothing is known to be lost. Before the message is made, a test value is encrypted and decrypted in memory. If that fails, the message says `systemd-creds doesn't work on this host`, and there is no "give them up" line for systemd-creds. The way out is to repair it, or `--secrets-provider file` with all values given.
- If the other store has only some of them, the "take" command also gets `--replace-lost`. If it has none, that line is missing.
- `can't be read (<code>)`: nothing is known to be lost, so there is no flag. `Make it readable, then: sudo gh-broker install`.
- Config names `file`, the file is missing, and the drop-in is there: an older version died in a switch to systemd-creds. The "take" command then gets `--secrets-provider systemd-creds`, which finishes that switch. It names every copy there, those the config doesn't use too; otherwise the check before a switch would stop again.

## What one install run does

| Step | What happens |
| --- | --- |
| 1 | Find the store in force and read it |
| 2 | Every check in "When it stops". **Nothing on the system has been changed before this point**, see "Checks first" |
| 3 | New values (`--secret`, `--secrets-file`, environment, npm token, new seed, answers) are written to the store in force. On a first install, or if the store in force is lost as a whole, that is the chosen store: nothing is there to protect |
| 4 | Only on a switch: every credential in the store in force is copied to the new store, read back and compared. A difference stops the run |
| 5 | Files and folders are synced. With systemd-creds the drop-in is written, with only the credentials the config uses: one line for a `.cred` that can't be decrypted stops the service |
| 6 | If every entry of an old plaintext file is to be deleted, its path is printed first: `Once the config names systemd-creds, <path> isn't used any more. This run deletes it at the end; if it stops after the config was written, run the installer again, or delete the file.` After a switch away from a `secrets.path`, no later run knows that path. (Review of the build, finding 2: before the config is written the file is still the one in force, so the sentence must not ask for a delete then.) Then the config is written. **From here on the new store counts** |
| 7 | With `file`, the drop-in is removed. This comes before any `.cred` goes, because a drop-in line for a missing file stops the service |
| 8 | Clean-up: point 3 of the rule. Before a plaintext file is deleted, it is checked once more that it isn't the file in force: deleting overwrites with zeros and follows a link. Skipped if a sync in step 5 failed; then the run names what is left, and the next run does it, unless the switch dropped a `secrets.path`. A plaintext file with other entries left is written again without the ones that went |

An update without a switch is the same run without step 4. So step 8 also cleans up after a crash, and after switches made by older versions.

The copy takes every credential, also those the config doesn't use right now, such as the npm token of a disabled integration. Otherwise the clean-up would have to keep them, or would lose them.

## Every writer

| Writer | Writes to | Change |
| --- | --- | --- |
| Install and `upgrade` (which runs the install), no switch | the store in force | no longer takes values from the other one |
| Install, switch in either direction | the store in force, then the copy | new order |
| `--secret`, `--secrets-file`, `GH_BROKER_SECRET_<NAME>`, `--use-copy` (new), prompts | the store in force, step 3 | on a switch they went only to the new store |
| npm token (`--npm`, or on a first install) | the same. `npm-setup.ts` only creates it, the install stores it | the same |
| First OTP seed and scrub seed | the same | "is there a seed?" asks the store in force only |
| `otp rotate`, `otp setup --scrub` | the store the config names | none |
| By hand into the store in force | | none, works as today |
| By hand into the other store | | not used any more, but named: decision 1 |

A search of `src`, `bin` and `deploy` found no other writer. The agent commands write only the config.

## Checks first

Today the installer creates the agent user, groups, folders and the broker's own node before it looks at the config and the credentials. That changes:

1. The agent user is asked for, but not created yet.
2. Paths, deployed config, new config, backend and both stores are read. Every stop below happens here.
3. Only then the first change: the agent user, then the rest in today's order.

So after a stop the running service, its files in `/opt/gh-broker`, users, groups, folders, node, config and credentials are as before. The exit code is 1. On a first install the question about the owner comes before the confirmed user is created, and the one about the backend before the one about npm.

With `gh-broker upgrade`, npm has already replaced the global package when the install starts. The `gh-broker` command is then the new version; the running service is still the old one, untouched. `upgrade` ends with exit code 1 too. After the installer's message, `upgrade` prints `finish by running:` with the same `install` line that has just stopped, then `agent reconnect`. That text comes from the old version's process, so this change can't alter it the first time. Therefore the stop itself ends with: `If gh-broker upgrade started this, use one of these commands in place of the install line it prints next.` Running `upgrade` again also works later: it looks at the version of the deployed service, not only at the package.

## When it stops, and when it only says something

**Stops, with nothing changed:**

| Case | Message, in short |
| --- | --- |
| The store in force can't be read, or credentials in it are lost | see "Empty, or lost" |
| The store in force is a broken secrets file | #400's first sentence, then `Restore it from a copy, or move it away and run the installer again with: <all needed names>.` It isn't overwritten. Once it is moved away it counts as lost, so the same commands follow, for after the move |
| A required credential, or an OTP seed, is missing in the store in force, which is otherwise fine, and wasn't given, but the other store has one | below. If the copy can't be decrypted either, only the second command |
| The same, and the plaintext file as the other store is broken, so it may hold the missing one | names the credential and the file: restore it, or move it away. Otherwise a new seed would be made beside the old one |
| A switch, and the new store already holds something that isn't an equal copy (other value, unreadable, or unknown to the store in force), and no new value was given for that name | `<new store> already holds other values for: <names>. A switch would replace them.` Then both commands |
| A switch to systemd-creds, and the file has an entry whose name can't be a `.cred` name | names the entry |
| No config, no terminal, no `--secrets-provider`, and the stores hold different values | says to name the backend |
| `--use-copy` or `--delete-copy` with a name that is in neither store, both for one name, `--delete-copy` for a name whose `.cred` in force can't be decrypted while no value is given (the copy may be the last good one), or `--use-copy` with a copy that can't be decrypted or a value given as well | says which |

The stop for a credential that is only in the other store looks like this:

```text
otp-seed is missing in the secrets file /etc/gh-broker/secrets.json, which this install uses.
A copy that isn't used was found in the encrypted credentials (/etc/gh-broker/creds). It may be older. Nothing was changed; the installed version keeps running.
  take it over: sudo gh-broker install --use-copy otp-seed
  delete it:    sudo gh-broker install --delete-copy otp-seed
Take it over only if your authenticator still has this key. If you delete it, a new key is made and shown.
```

For a token the last line is `If you delete it, give the token in the same run.` For the App key it also says how, since the prompt takes one line only: `--secrets-file` with a file that holds just that key, or `GH_BROKER_SECRET_<NAME>`. **Several names in one stop share one command each way**, with the flag repeated. A command for one name alone would stop again at the next. Without this stop the installer would make a new seed while the old one still lies in the other store.

**Goes on, and says it on every install until it is settled**, with a terminal and without one:

- A copy with another value. The same two commands, one block for each name:

```text
note: owner-read has another value in the secrets file /etc/gh-broker/secrets.json. This install uses the encrypted credentials.
  take it over: sudo gh-broker install --use-copy owner-read
  delete it:    sudo gh-broker install --delete-copy owner-read
```

  The note ends with: `Taking it over replaces the value in use, which is then gone.` A PAT can't be read again at GitHub.
- A copy of a credential that the store in force doesn't have and doesn't need (an optional one, or one the config doesn't use): `npm-token is only in <store> and isn't used.` The same two commands, and `Deleting it removes the only copy.`
- A copy that can't be decrypted: the note says so and has only the second command.
- A `.cred` in force that can't be decrypted and that the config doesn't use: named, and left where it is, on a switch too.
- systemd-creds in force and the plaintext file is broken: `<path> can't be read and isn't used. Look at it, then delete it.` A file of only zeros is deleted without asking: the installer makes those itself while deleting.

The notes are printed in step 8, before the service is restarted, so a later failure can't hide them. No flag or answer turns them off.

No message holds a value or says anything about one. The comparison ignores one line break at the end, as the daemon does.

## The three flags

`--use-copy <name>`, `--delete-copy <name>` and `--replace-lost` are new flags of the installer. The first two can be repeated.

- **`--use-copy`** reads that one value from the other store and treats it like a value given with `--secret`. It goes into the store in force, and the copy, now equal, is deleted by the clean-up.
- **`--delete-copy`** deletes that one copy, in step 8. By then the store in force has a value for every credential the config needs. If it doesn't, the run stops before anything is changed, and the copy stays. A `.cred` that can't be decrypted isn't a value.
- **On a switch** the copy lies in the new store, and that store is in force from step 6 on. So there `--delete-copy` takes effect in step 4: the value from the store in force replaces the copy, or, if there is none, the copy is removed from the new store. Step 8 never deletes anything from the store that is then in force.
- **`--replace-lost`** gives up what is lost in the store in force, and nothing else. A lost token has to be given or typed; a lost optional one may be left out; a lost seed is made anew and shown. It takes nothing from the other store: a copy there stays and is named. A `.cred` that can't be decrypted is kept as `<name>.cred.lost-<time>`, so it can still be read if the host key comes back. It is copied and synced under that name first, and only then replaced by the new one, so the drop-in never names a missing file. With systemd-creds in force the flag is refused if the test value above fails. Without a terminal, a lost token that isn't given stops the run in step 2. If nothing is lost, the flag does nothing and says so.
- `--use-copy` and `--delete-copy` check the name with `assertSafeCredName`, as `--secret` does, before it becomes part of a path.

**Why not the commands planned before.** Checked for a seed, by reading:

| Command | Problem |
| --- | --- |
| `--secrets-file <the other secrets file>` | It takes **every** credential in the file, not only the one named. An old token beside the seed would replace a newer one |
| `sh -c 'GH_BROKER_SECRET_…="$(systemd-creds decrypt …)" …'` | It works for a seed: the value is used, not shown, and no new seed is made. But a path stands inside two levels of quotes |
| `sudo rm <path>` on the secrets file | It deletes all entries, not one. If the path is a link, only the link goes and the tokens stay |

The new flags need no path at all, work the same in both directions, and never put a value on a command line.

**For an OTP seed, step by step:**

| | `--use-copy otp-seed` | `--delete-copy otp-seed` |
| --- | --- | --- |
| Seed missing in force | Counts as given, so no seed is made or shown. Stored, service restarted, copy deleted | A new seed is made, shown and stored, then the copy is deleted |
| Another seed in force | Replaces it. The authenticator entry of the replaced one stops working | The seed in force stays |
| Wrong choice | `sudo gh-broker otp rotate` makes a new one | the same |

The scrub seed works the same way, with `otp setup --scrub`.

**Building them.** `rootCommand` from `414.md`: a value goes in only if it is plain and doesn't start with a dash; nothing is quoted. If [#414](https://github.com/CLDMV/gh-broker/issues/414) isn't there yet, this change brings the function in that form. A command is printed only for a name that `assertSafeCredName` accepts too: `a/b` is plain, but the flag refuses it. Names the config can use may still start with a dash, and entries in a secrets file can have any name. Then there is no command: `its name can't be shown in a command; give the value again, or edit the file by hand.` Paths appear only in text.

The command also gets `--secrets-provider <backend>` if the run is a switch or there is no config, and `--non-interactive` if the run had it. If the run had other flags, a line follows: `Add the other flags of this run: --owner, --npm.` Only their names, since `--secret` holds a value. An agent user given without a flag is listed as `--agent-user`. If the run didn't come from the global package (`npx`, or `deploy/install.sh` from a checkout), a line says to start it the same way with this flag, because the global `gh-broker` may be older and not know it.

## A crash at each step

| Crash after | In force | Next run |
| --- | --- | --- |
| Part of step 3 | the old store. Each credential is whole, old or new | uses them. Nothing newer lies elsewhere |
| Step 3 | the old store, with all new values | the same |
| Part of step 4, or 5 | the old store, complete. The new one has equal copies | with the switch: goes on. Without it: the copies are deleted |
| Step 6 | the new store, complete and synced | deletes the old copies |
| Step 7 | the new store | the same |
| Part of step 8 | the new store | the same. Zeros are deleted |

After every row each value exists in the store in force, and it is the newest one. This is what writing new values there first gives. Today, and with the built version, a new value could lie only in the store that isn't in force.

One rare case is left: a crash in step 4, then `otp rotate`, then the switch again. The half-made copy is now older, so the run stops and names it. Deleting it is enough.

A new npm token that was created but not yet stored when the run dies is lost, as today. The old one stays in use, and the new one can be revoked at npm.

## Today's installs

| State today | First update with this |
| --- | --- |
| systemd-creds, no plaintext file | nothing changes |
| systemd-creds, equal plaintext left over | the file is deleted, as today |
| systemd-creds, a newer token put by hand into the file | **not used**, named, the file stays. Today it is used |
| `file`, old `.cred` files with equal values | they are deleted |
| `file`, a seed or token replaced since the switch | the run goes on with the file. The old `.cred` is named on each run until it is deleted. **No stop** |
| `file`, a needed credential only in a `.cred` | stops and says how to take it. Today it is taken without asking |
| An older version died between deleting the plaintext and writing the config | the file is missing although it was used: **stops**, with the command that finishes the switch. Today the `.cred` files are taken without asking |
| systemd-creds, a `.cred` that can't be decrypted | **stops**, and the service keeps running. Today it is kept, and the service doesn't come up after the restart |
| Config without a backend, no drop-in, only a plaintext file | nothing was used before, so the file counts, as today |

## What happens to the decision "different values: stop"

The rule replaces it on every normal install and update. There the config decides, so there is nothing to ask, and finding 13 (a stop on every update on the `file` backend) can't occur. Findings 9, 14 and 15 lose their cause too. The question stays in one place, a switch onto a store that holds something else, because there a value would be overwritten.

`credWins`, `credentialConflicts`, `conflictMessage` and `deployedUsesSystemdCreds` aren't needed.

## What an operator sees

Settled as recommended; the owner can still object.

| # | Change | Why |
| --- | --- | --- |
| 1 | A token put by hand into `secrets.json` while systemd-creds is in force is no longer used by itself. The run names it, with both commands | It is the price of the rule. The value isn't lost, and an old file can't replace a newer token any more |
| 2 | Equal old `.cred` files are deleted after a switch to `file`, and on the first update for older switches | Otherwise they go stale with the next `otp rotate` |
| 3 | A copy with another value is never deleted by the installer on its own. It is named on each run | It may be the only copy. A plaintext file can stay longer than today because of it |
| 4 | A switch stops if the new store holds other values | It would overwrite them |
| 5 | A credential that is missing in the store in force, but lies in the other one, stops the run before anything is changed | It may be older |
| 6 | On a switch to systemd-creds with a new token in the same run, that token is in the plaintext file for a moment, like all the others | Without it a crash can lose the new value. To avoid it: switch first, then give the token |
| 7 | A broken plaintext file no longer stops an install that uses systemd-creds | It isn't used. The advice was "move it away" |
| 8 | A switch from `file` with a `secrets.path` to systemd-creds works and drops the path. Today it is refused | The way around it is to edit the config by hand, which now changes the store in force |

**New since then, suggested yes:**

| # | Change | Why |
| --- | --- | --- |
| 9 | The flags `--use-copy <name>` and `--delete-copy <name>` | The commands planned before do more than they say |
| 10 | All checks come before the first change, so on a first install two questions come in another order | Condition for 5 |
| 11 | A store that was used before and is now missing, or can't be decrypted, stops the run. An unattended update can stop where it goes on today | Otherwise an old copy comes back unasked. The service keeps running |
| 12 | The flag `--replace-lost` | The way out if nothing can be restored. An OTP seed can't be given by hand |

## `--secrets-path` with a new path: #429, a step of its own

The installer takes the file's path from the deployed config, before the flags are applied. With `--secrets-path` (or `secrets.path` in a `--config` file) on a first install, or with a new path, it writes the tokens to the old path and a config that names the new one. The check after it then fails.

- **`file` isn't in force yet** (first install, or a switch from systemd-creds): the file is written to the path in the new config. A file that is already there is read first, as the one at the default path is today; otherwise it would be overwritten. The link check covers this path. If its folder doesn't exist, the run stops: the installer doesn't create it. With systemd-creds in force, a leftover file at the old path is named and stays.
- **No config, but a file with entries at the default path, and another path named:** stops too. Then the text has only step 1, and `run the same command again`.
- **`file` is in force and the new path is another file:** the run stops, with no credential and no config changed. The installer doesn't move the file:

```text
The secrets file is /etc/gh-broker/secrets.json, and this run names /srv/example/secrets.json. The installer doesn't move it. To move it:
  1. sudo mv -n /etc/gh-broker/secrets.json /srv/example/secrets.json
  2. set "secrets": { "path": "/srv/example/secrets.json" } in /etc/gh-broker/config.json, and keep the provider
  3. run the installer again without --secrets-path
```

  The `mv` line is printed only if both paths are plain; otherwise the text says to move it by hand. If there is already a file at the new path, there is no `mv` line, and the text says so: `mv -n` would leave both files alone, often without an error, and step 2 would then put the wrong file in force.
- **The same file under another spelling or through a link:** the run goes on. It writes to the path the new config names, never to the old name, and the link check covers that path. A write replaces the file, so it separates hard links: written under the old name, the new value would be missing where the service reads. The old hard link is then a leftover and is named.
- **A path the service can't read, or in a folder others can write to:** stops. `--check` runs as root and doesn't see `PrivateTmp`, `ProtectHome` or a folder the service user can't enter.

This way there is no copy from file to file, and nothing deletes an old path. In step 3 the config names the new path, so the rule holds without an exception.

The path in force is taken from the deployed config directly. `--print-paths` falls back to the default path when the config doesn't pass the loader.

About +35 −5, tests 70: first install, switch from systemd-creds, another file, the same file by link, hard link and `/a/./b`, `--config` instead of the flag, a path that isn't plain, a file already at the new path (both cases), a missing folder, no config with a file at the default path. No existing test line changes. It can go in before the stores, on top of PR A, with `Resolves #429`.

## Code

- `src/cli/stores.ts`, new, about 235 lines: `storeInForce` (the traces, and for each store: read, empty, lost or unreadable), `compareStores` (one function for the check before a switch and for the clean-up), `checkStores` (all stops; it gets only functions that read), `runStores` (steps 3 to 8, every effect passed in) and the messages.
- `install.ts`: the checks move up, `createAgentUser` moves down. It hands `credentialPlan` only the store in force: with systemd-creds an empty `existingFile`, with `file` a `decrypt` that finds nothing. `seedExists` and `storeSystemd` get only `.cred` files that can be decrypted as existing; otherwise a lost one would be "kept". A value from `--use-copy` joins the imported ones, so it counts as supplied for the seeds too. One for a credential the config doesn't use is stored by `runStores`.
- `install-args.ts` and the help: the three flags, set only when given.
- `credentials.ts`: unchanged against `next`, apart from the comment at the top.
- `deploy/README.md`, `docs/deploy-architecture.md`: the rule in two sentences, the three flags, and the hint to delete `creds/` by hand goes.

## Tests, failing first

New file `tests/stores.test.vitest.mts`, with the small disk model of the branch's `store-secrets` test:

1. `storeInForce`: each backend named, none named, an unknown one named, no config, each trace, both filled without a config, another path.
2. For both switches and an update, each with and without a new value: stop after every step. Then the store in force has every credential, and the new value if it was in any store. A second run without the value ends with the newest one.
3. `file` in force: switch, `otp rotate`, two installs. No stop, and the rotated seed stays.
4. systemd-creds in force with a newer token in the file: not used, named, file kept. Then with `--use-copy`: used, file deleted.
5. Clean-up: equal copies go; a different, unreadable or unknown one stays and is named. A line break at the end is equal. Only zeros is deleted. A failed sync: nothing is deleted.
6. A switch onto other values stops before the first write. Equal ones go on. A given name isn't compared.
7. **Condition 1.** A seed, and a required token, only in the other store, in both directions: `checkStores` stops. The message has the name, the store and the exact command, and no value. No seed is made. An optional one: a note. A source test on `install.ts`: the call comes before the first of every function that changes something (`createAgentUser`, `ensureServiceUser`, `ensureAgentGroup`, `ensureDirs`, `ensureBrokerNodeLink`, `ensureDropDir`, `createNpmToken`, `deployDist`, the unit, the restart), and a stop goes through `die`, which exits with 1.
8. Order: config after copy and sync, drop-in away before the first `.cred`, plaintext last.
9. A copy that reads back differently: stops, old store and config unchanged.
10. A credential the config doesn't use is copied too. An entry with an impossible name stops the switch.
11. No message holds a value.
12. **Condition 2.** Three installs in a row without a terminal, with a differing copy: the note with both exact commands each time. After either command: no note on the next one. Both directions, and for a plaintext file with a second differing entry, which stays.
13. **The same file under two paths** on a switch from `file` with a `secrets.path`, by link and hard link: the clean-up never zeroes a file that is in force. On real files.
14. No config, both stores filled with different values, no terminal and no flag: stops. With the flag: goes on.
15. A `.cred` that can't be decrypted and that the config doesn't use: an update and a switch go on and name it. It is never in the drop-in.
16. A switch away from a `secrets.path`, stopped after the config: the old path was printed before.
17. **The printed commands do what they say.** Each one is taken from the message, parsed by `parseArgs` and run on the disk model, for a token, `otp-seed` and the scrub seed. `--use-copy`: exactly that name changes, no seed is made. `--delete-copy`: exactly that copy goes; a missing seed is made anew; a missing token without a value stops, and the copy stays.
18. A name that starts with a dash, or has a space, a quote or a line break: no command, and the reason. `--secret` in the run: its value isn't in the output.
19. `--use-copy` and `--delete-copy`: every refusal in the table, `../x` as a name included.
20. `--delete-copy` on a switch, in both directions, stopped after every step: the store in force never loses a value, and the copy is gone at the end. Also for a name the store in force doesn't have.
21. Two missing credentials: the one printed command settles both. A run that didn't come from the global package: the extra line.
22. **Damaged or empty.** Each with an old copy in the other store, and again without one, for an update and a switch, with and without a terminal:
    - a. unreadable: the folder and the file give EACCES and EIO: stops, no flag offered;
    - b. not decryptable, one `.cred` and all: stops;
    - c. folder missing: stops. Folder there but empty, while the drop-in names files: stops;
    - d. secrets file missing: stops;
    - e. really empty (folder without a `.cred` and no names in the drop-in, file with `{}`): goes on, the other store counts, and the line says so.

    In a to d nothing is written, no seed is made, and the old value isn't used.
23. The traces: config against drop-in, no config with drop-in, no config with only `/opt`, none. A first install with both stores missing goes on. The restored machines in the table.
24. Each printed command for a lost store, run on the disk model, settles it. Only some copies there; the switch that died in an older version. All tokens given: only the seed still stops.
25. `--replace-lost`: a new seed is shown, a readable credential stays, the other store's copy stays, the old `.cred` is kept under its new name and was never missing under the old one. Without a terminal and without a token: stops before any change. Stopped after every step: the next run finishes or stops, and never takes an older value.
26. Only `/etc/gh-broker` restored, no drop-in: an empty folder, and a folder without the seed, both stop. systemd-creds that doesn't work: no `--replace-lost` in the message, and the flag is refused.

## How to cut the branch

**PR A, #400 proper. It can go out alone.** It doesn't change which store wins, so it brings none of the open cases. Contents:

| Part | From the branch |
| --- | --- |
| `write-all.ts`, `secret-store.ts`, `config-merge.ts`, `otp.ts`, `real-deps.ts`, `system.ts` | as at 1fec893 |
| `install.ts` | the link check, `readDeployedConfig`, `readExistingSecrets`, `resolveWriteTarget` and the clean-up of temp files. The storing step keeps the shape it has on `next`, with three changes: `systemdCredsReplace` instead of `systemdCredsEncrypt`, `syncDirSync(credsDir)` after the last one, `removeLeftoverTemps` beside the existence check |
| `credentials.ts` | as on `next` |
| `store-secrets.ts` | left out |
| Tests | commit 3714eec (the 34 agreed lines), `replace-file-writes`, `secrets-advice`, `system-creds-replace` as they are. `store-secrets` and `credentials-cred-wins` are left out |

- Size: about +370 −110, tests 525.
- One small addition: `otp rotate` syncs its `.cred.new` and the folder too, 4 lines in `real-deps.ts`. No test line changes.
- `run.sh` loses the mutants for `store-secrets.ts` and `credentials.ts` and the two test files; `src.patch` is made again.
- The fix commits mix both parts, so it can't be done by picking commits. Start a new branch from `next`, pick 3714eec, then take the files above. Then the conflict with [#422](https://github.com/CLDMV/gh-broker/pull/422) in the imports of `otp.ts`: keep both sides.
- The advice table stays true: on `next`, a file that was moved away is replaced by the `.cred` values.
- `Resolves #400` belongs here. The later steps of `400.md` need only `write-all.ts`, so they can go on after it.

**PR B, this design,** under an issue of its own, on top of A. "Config before the plaintext goes" and the comparison after encrypting belong here.

**Why the order can't go into A.** Today the plaintext goes first and the config second. If that is only turned around, a crash between the two leaves the plaintext behind with systemd-creds in force. The next install on `next` takes plaintext values first. After an `otp rotate` in between it would encrypt the old seed over the new one. So the new order needs the rule. The old order is worse for the service, which has no credentials until the next install, but that next install recovers by itself from the `.cred` files.

**What stays open between A and B, all as today:** that crash, a new value lost in a switch that died, an old plaintext file that wins over a newer `.cred`, and old `.cred` files after a switch to `file`.

## Build steps for PR B, on top of PR A (`fix/whole-file-writes`)

First #429 as its own PR, as above. Then, each step with its failing tests first and green by itself:

| # | Step | Source | Tests |
| --- | --- | --- | --- |
| 1 | Checks first: `install.ts` reads and refuses before it changes anything. No other change in behavior; #400's and #429's stops move along | +45 −35 | 50 |
| 2 | `stores.ts` with `storeInForce`, `compareStores`, `checkStores` and the messages; `rootCommand` if it isn't there | +170 | 270 |
| 3 | The three flags in `install-args.ts` and the help | +35 | 45 |
| 4 | `runStores`, and `install.ts` uses it all | +130 −45 | 270 |
| 5 | The two documents and the comment in `credentials.ts` | +20 −8 | |

Together about +400 −90, tests 635. `Resolves` the stores issue belongs to step 4.

`isPlain` (`src/core/plain.ts`) comes with `hotfix/plain-commands`. If it isn't on `next` yet, step 2 has to wait for it or bring the same file.

## Left out

- **`otp rotate` when the named store is empty or lost.** With a missing secrets file it writes a file with only the new seed; with a missing `creds` folder it fails and says that the old seed is still the stored one. The next install asks for the missing tokens, or stops if the other store has them. No old value is used.
- **The drop-in is still written in place.** It holds no secret, and every install writes it again.
- **Going back to an older version** while another value lies in `secrets.json`: that version uses it, as it does today.
- **Two branches in `credentialPlan`** (decrypting a `.cred`, encrypting a plaintext entry) are no longer reached by the installer. Removing them would change existing test lines, so they stay, with a comment.
