# #428: the installer asks, and a script names the storage

For [#428](https://github.com/CLDMV/gh-broker/issues/428). Replaces the solution on `fix/credential-store-rule`. The first of three pull requests is built; the rest is from reading the code only. Details: `428-split-detail.md`.

Tokens and OTP keys are kept in one of two storages: encrypted with systemd-creds, or in the secrets file.

## At a terminal

The separate commands are gone. Before the install changes anything, it asks about each credential that needs a decision, one at a time:

```text
owner-read is different in the two storages.
  in use:  systemd-creds, last changed 2 December 2026
  copy:    /etc/gh-broker/secrets.json, last changed 14 December 2026 (date of the whole file)
  1) use the copy
  2) delete the copy
  3) leave both; systemd-creds goes on being used
Choose [3]: 2
  owner-read: the copy is deleted.

otp-seed is missing in systemd-creds. There is no copy.
  1) make a new key (you add it to your authenticator)
  2) cancel
Choose [2]:
Cancelled. Settled: owner-read. Everything else is unchanged and the service keeps running.
```

No value is ever shown. Enter alone never deletes anything. Each answer is carried out at once and stays, also after a cancel. In a move to the other storage it is only remembered until the install stores everything, so a cancel leaves all as it was. If the config or a whole storage is gone or can't be used, or encrypting fails, it first asks which storage to use for this run, and Enter cancels. It stops with a text only where the way out is outside the installer: correct a file, mount a disk, give a file with values. When nothing is open, the installer reads everything again and starts. A different token than the copy is given with `--secrets-file`.

## In a script (`-y`)

The storage named with `--secrets-provider` counts, also when the config names the other one; the config is brought in line. Without the option it is the one in the config. The script stops before any change only if

- no storage is named and there is something to decide: the one in the config lacks something, an optional credential is only in the other one, the config is gone although gh-broker was installed here, or on a first install the secrets file already holds something, or
- the named one lacks a token or key the config needs, or can't be read.

The message then has the commands that go on, for example:

```text
owner-read is missing in systemd-creds, the storage this run names.
The secrets file, which the config names, has everything. Nothing was changed. To go on:
  keep the secrets file:  sudo gh-broker install -y
  move to systemd-creds:  sudo gh-broker install -y --secrets-provider systemd-creds --secrets-file /etc/gh-broker/secrets.json
```

**Moving needs nothing new.** `--secrets-provider` says where values are kept, `--secrets-file` where they come from. Naming a storage alone never fetches a value from the other one. At a terminal it is the same step, with the question "copy the missing ones from the storage used until now?". Where both have different values, it asks which one counts, and Enter cancels.

A leftover copy never stops a script. It is deleted at the very end, after the service test, if the value is the same; if not, one line names it on every run and says how to settle it.

**A script can't move from systemd-creds to the file:** there is no readable file to name. A terminal does it (`ssh -t` is enough). If systemd-creds is broken, nothing could be copied anyway: the tokens come through `--secrets-file`, and a lost or unreachable OTP key has to be made anew.

## Existing tests

18 tests on `origin/next` describe the old behaviour: that the installer takes values from the other storage and guesses which one is meant. 13 go and 5 change, 3 of those only in their title, with the code they test (about 101 lines out, 16 in). In #429's tests 24 lines go and 27 come with the first pull request, and a few more later, also in that pull request's own tests. You get the exact lines after building; your yes to them comes before the push.

## Where this differs from what you said earlier

- "Only the storage in the config counts": now the one a run names counts, and the config follows.
- "A lost OTP key stops the install": at a terminal it asks. A script still stops.
- "Can the installer not prompt you to choose?": it does, wherever a choice is enough. If the other storage has nothing to offer either, it stops and says what is needed.
- "A differing value stops a switch": a named storage counts, so a script goes on and names the copy.
- "Stop before any change" holds for the install itself. What you answered stays, also after a cancel, except in a move.
- At a terminal a differing copy can be deleted before the service test, because you say so. By itself the installer deletes only equal ones, after the test. During a move it doesn't offer to delete; the next install does.
- An optional credential, such as the npm token, that is only in the other storage: a script that names the storage goes on without it and names it. One that doesn't stops.
- "Leave both" isn't remembered. The question comes back at every install at a terminal; that is your "on every install until it's settled".

Checks of folders and links run once users and folders are set up, as today, but before any credential or config of the install is written.

Everything else is as you said: links followed once, "can't be read" is never "empty".

## Scripts that go through today and would stop

- **Sometimes:** `--secrets-provider` names the other storage and relies on the values being fetched. It needs `--secrets-file` once; after that the same script goes through.
- **With scrub:** the config names a scrub key that was never made. Run `otp setup --scrub` first, or install at a terminal.
- **Rare:** a needed credential is only in the other storage or can't be decrypted; an optional one is only in the other storage and no storage is named; the storage is gone (a disk that isn't mounted); a key is lost; the config is gone or damaged; the secrets file in use has an entry that isn't a text, such as `"npm-token": 123`.

**Goes through, but with older values (rare):** a script names a storage that still holds older values. It goes through and uses those, also the old OTP key; the end of the output names each difference and says that the codes now come from the older key.

## Size and pull requests

The whole adds about 1,860 source and 2,480 test lines; about 230 of the source lines are only moved and about 620 old ones go, so the source grows by about 1,250. That is more than the 1,025 and 1,680 first said, because the first pull request is built and came to about twice its estimate, and the other two are estimated higher for that reason.

After #429; #445 separate.

1. Checks and questions before the first change, those of folders and links right after the folders; the lock; `otp rotate` and `otp setup --scrub` no longer restart a service that couldn't start again. 969 and 1,101. Merged alone.
2. The questions, the rules for scripts, the notes. One function says where each credential is and what is open; every step uses it. 715 and 995.
3. Naming the other storage, removal of the old code, documents. 180 and 380. Stacked on 2; both are merged together.
