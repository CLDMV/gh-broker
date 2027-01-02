# Which file does a path mean? The whole mechanism

For #429, at 5143b698c3383e9213084e24ec65a5ca0e0b8844 on next 8b0b401. From reading the code, plus a scratch script with made-up values. No test suite was run.

## The cause of every case so far

A path is a text. Which file it means is decided by the system, on the way through links and mounts. Each case came from code that answered the question itself, from the text. **Only two parts answer it rightly: opening the file, and comparing device and file number.**

The service opens the text of `secrets.path` as it stands. So the question is always: **what does the system open at this text?**

## Every place that decides it

| # | Place | Decides | How | Right? |
| --- | --- | --- | --- | --- |
| 1 | The service, `fileStore` | what is read | opens the path | yes, this is the measure |
| 2 | `install.ts`, path in force | which text is in force | the deployed config's own path, else the printed one | yes |
| 3 | `planSecretsPath`, same text | nothing new is named | `next === inForce` | yes: one text, one file |
| 4 | `planSecretsPath`, `..` | a newly named path is clear | refuses it | yes, but covers only the text given, not a `..` inside a link (6) |
| 5 | `planSecretsPath`, two names | same file or another | device and file number. "Is it there" comes from `existsSync`, which says no for every error | the numbers yes. An error counts as "not there" instead of "can't tell". Shielded in a real run by 6, which stops on it first |
| **6** | **`resolveWriteTarget`** (#433) | **which file is replaced** | **follows links itself: `resolve(folder, readlink)`, as text** | **no** |
| **7** | **`writeFileAtomic`** (#433) | **where the temp file lies** | **`join(dirname(path), …)`, which removes `..` as text** | **no, for an installed path with `..`** |
| 8 | `removeLeftoverTemps` | where temp files are looked for | 6, then the folder as the system sees it | no, wherever 6 or 7 is wrong |
| 9 | `checkServicePath` | whether the service sees the place | compares the text with `/tmp`, `/home`, … and looks at the mode of each folder | the modes yes. The places no: `/srv/x` linked to `/home/y`, `//tmp/x` and `/./tmp/x` get through |
| 10 | `removeSecretsFile` | what is zeroed and deleted | opens the path, as the service does | yes. Of a link only the link goes, the file behind it is zeroed |
| 11 | `oldFileNote` | the text at the end | numbers, then times, only for the text | yes |

6 is used by: the check at the start of the install (config and secrets file), the link check in `planInstallSecretsPath`, every write of the secrets file, `otp rotate`, `otp setup --scrub`, and every write of the config.

## The new case

`/a/link` is a link to the folder `/b/c`. In it, `s.json` is a link to `../s.json`. The path is `/a/link/s.json`: no `..` in it, and it can have been in the config for a long time.

| | File |
| --- | --- |
| The service opens | `/b/s.json` |
| The installer writes | `/a/s.json` |

Shown on real files:

- **`/a/s.json` doesn't exist:** the run stops with "is a link to /a/s.json, which doesn't exist". The path is fine, so an ordinary update fails without reason.
- **`/a/s.json` exists:** it is replaced, so what it held is gone. The service goes on with the old values. `--check` and the smoke test pass, because the old values are still valid. No note comes.
- **`otp rotate`:** by reading, the new key is shown, and the service keeps the old one.

The same for `config.json`, if `/etc/gh-broker` is a linked folder with a relative link in it. This came with #433, which is on `next` and in no release. I accepted it; that was my miss.

**7** in the same picture: an installed path `/a/link/../s.json` is written rightly to `/b/s.json`, but the temp file is made in `/a`. If `/a` and `/b` are on different filesystems, the rename fails and the update with it. That breaks the decision that an installed path must not make an upgrade fail. A temp file left by a crash is never found, and it holds tokens. The place of the temp file is shown; the failing rename follows from how rename works.

## The one rule

> **Every path is turned into its real place once, by the system. All later steps use that place. No step works on the text.**

One function, `realPlace(path)`, beside `resolveWriteTarget`:

1. The real folder: `realpathSync.native(dirname(path))`. **Not `realpathSync`**: that one removes `..` from the text first and has the same fault.
2. Is the last part a link? Then check that the real folder belongs to root and nobody else can write to it, as today. The next path is the link's target; a relative one is put behind the **real folder** with a plain `/`, not with `join` or `resolve`. Back to 1, at most 40 times.
3. Result: real folder plus file name. No link and no `..` is left in it, so `join` and `dirname` are safe from there on.
4. An error other than "doesn't exist" is a stop, never "not there".

What changes:

| # | Change |
| --- | --- |
| 6 | becomes this function |
| 7, 8 | get its result, no other change |
| 9 | is asked about the real place, and also about the text |
| 5 | "is it there" uses `look`, where an error isn't "missing" |
| 1, 2, 3, 4, 10, 11 | stay |

The config keeps the text the operator gave. Only the installer's own steps use the real place.

About 20 lines in `write-all.ts` and 5 in `secrets-path.ts`. The part in `write-all.ts` repairs #433, so it can be a PR of its own before #429.

## Every state, and what is printed

"In force" means the config names `file`. "Old" is the path in force, "new" the one named by `--secrets-path` or `--config`.

**No new path** (no flags, `upgrade`, a config edited by hand, or `--config` with exactly the installed text):

| State | Result |
| --- | --- |
| Any place, `..` or not | used as it stands, no check of the place, no note |
| A link whose target isn't there, or in a folder others can write to | stops, names the link |
| Relative path in the installed config | stops: `secrets.path must be an absolute path …` with the place to correct |
| File missing | goes on and asks for the tokens; #428 turns this into a stop |

**A new path, checked in this order.** The first that fits counts:

| New path | Printed |
| --- | --- |
| relative | `must be an absolute path` |
| has a `..` part | `has a .. part; give the path without ..` |
| a folder | `is a folder; name the file inside it` |
| its folder is missing | `the folder … doesn't exist` |
| the service doesn't see it, can't enter it, or others can change it | says which |
| the same file as old, by the numbers | goes on, writes at the new name |
| can't be compared with old | `Couldn't check … against …` |

Then, for two different files:

| Old | New | file in force | systemd-creds in force | no config |
| --- | --- | --- | --- | --- |
| missing | any | goes on (#428: stop) | goes on | goes on |
| tokens | tokens | stop, copy text, "already at" | goes on | goes on |
| tokens | missing | stop, copy text | goes on | stop, copy text |
| tokens | empty or broken | stop, copy text, "already at" | goes on if empty, stops if broken | stop, `holds no tokens` |
| empty | any | stop, copy text | goes on | goes on; stops if new is broken |
| broken or unreadable | any | stops with #400's message | the same | the same. **Never "goes on"** |

A broken file on either side is stopped by `readExistingSecrets`, for the old path before anything here runs.

**After a successful install, about the old path:**

| Old path | Note |
| --- | --- |
| gone, or the same device and number | none |
| both times equal | `looks like the same file under another name. Don't remove it.` |
| anything else that can be looked at | `The service now reads … is still there and may hold tokens. Before you remove it, make sure …` |
| can't be looked at | `Couldn't look at …` |

## What can't be told, and why it does no harm

One file seen through two filesystems has two device numbers. No program can prove that it is one file. So nothing is moved or deleted on the word "different", and every text says to look first. That stays.

## Tests that prove the rule

One helper makes each shape on real files. For each shape: what the service reads after the run is what the run stored, every other file is byte for byte as before, and no temp file is left anywhere.

- plain; file is a link, absolute, relative, and relative with `..`;
- the folder is a link; the folder is a link **and** the file in it a relative link with `..`;
- a chain of two links in different folders;
- an installed path with `..`, with and without a link before it;
- a hard link on either side.

Each shape for an install without flags, with a new token, for `otp rotate`, and for the config file. A mutant that puts `resolve` or plain `realpathSync` back has to fail.
