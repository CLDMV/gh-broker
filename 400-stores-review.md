# Review of 400-stores.md

Read against `next` (ed8e304) and the branch at 1fec893. No tests were run. One thing was tried on made-up files: finding 1.

**The rule holds.** It is better than comparing the two stores on every run. One high and three medium gaps were found; all are fixed in the design.

- **PR A:** ready to cut.
- **PR B:** ready to build with the changes below, once the user has decided the two points at the end.

## Fixed in 400-stores.md

**1 (high). Two paths to one file: the only copy is destroyed.** "A new `secrets.path` is a different store" compared the text. If the old path is a link to the new one (somebody moved the file and left a link), the copy is equal, and the clean-up then deletes the "old" file. `removeSecretsFile` writes zeros through the link, into the store in force. Tried: the new file holds only zeros afterwards. Now device and inode decide, and it is checked again before deleting. Test 13.

**2 (medium). Without a config an older value could win.** The rule fell back to the default, systemd-creds. A host on `file` with old `.cred` files whose config was lost, or moved away as #400's advice says, would have got the old tokens and the old seed in an unattended run. Today the plaintext wins there. Now it stops if the values differ and no backend is given. Test 14.

**3 (medium). A `.cred` that can't be decrypted wasn't covered** (another host key, no systemd-creds):
- "Copy every credential" would have let an unused old `.cred` stop every switch.
- New values go into the store in force first. If that is broken, nobody could switch away from it. The way out is now named: move it away, then it is empty.
- One in the other store stopped each run as "missing here, but there is one", with a command that can't work. The message now also says how to delete it.
- The drop-in must list only what the config uses. A line for an unreadable file stops the service.

Test 15.

**4 (medium). A plaintext file could be forgotten.** After a change of path, or a switch away from a `secrets.path` (change 8), the config no longer names the old file. A crash before the clean-up, or a failed sync, would leave all tokens there, and no later run would know. The path is now printed before the config is written. Test 16.

**5 (low). "Nothing older can win, because nothing else exists"** isn't quite true if a newer file was moved away or its disk isn't mounted. The run says that the values may be old.

## 1. The rule

**Writers:** the list is complete. Searched in `src`, `scripts` and `deploy`: the installer, `storeSeed` (rotate, setup) and nothing else. The agent commands write only the config. An edit of `secrets.provider` by hand changes the store in force; the values of the other file are then named, not lost.

**Crash at each step:** right. New values into the store in force first is what makes it work. The one open crash window concerned the old path, finding 4.

**Can the only copy get lost?** Not after finding 1: a copy goes only if the store in force was read and holds the same value.
**Can an older value win silently?** No. With an empty named store it can win, and the run says so.
**Can an update get stuck?** No. A stop always names a way that works, after finding 3.
**A seed nobody can enter?** No. The command passes it on without showing it. If the decryption fails, the value is empty and the run stops again; nothing is overwritten.

| Earlier finding | Gone? |
| --- | --- |
| 2, power cut | Yes. File sync, folder sync and the clean-up only after a good sync. The part for the `.cred` files is in A |
| 3, old token on a switch to `file` | Yes, the other store supplies nothing |
| 4, only good copy deleted | Yes, only an equal, readable copy goes |
| 9, newer plaintext dropped | Yes, it is kept and named. It is no longer used, though: decision 1 |
| 13, stop on every update | Yes. Different values never stop an update. Test 3 |
| 14, line break at the end | Yes, ignored in the comparison. Test 5 |
| 15, way out for a seed | Yes |
| 16, "Nothing was changed" | Yes, if the text says "no credential and no config" as the design does |
| 17, a check that can't fail | Yes, if test 2 compares with the value that was given, and not with what is stored |

## 2. The cut

**PR A is complete for #400:** whole-file writes, a broken file is never read as empty, a broken config is no first install, leftover temp files go. It is safe by itself.

**The switch in A is as released:** same order, same precedence. It is better in one way, since the `.cred` files are replaced whole and synced before the plaintext goes. The reason for leaving the order alone is right: turned around without the rule, an old seed could win.

**One rare case is worse (low):** if `config.json` itself is a mount point, a switch deletes the plaintext and then can't replace the config. Before, it was written in place. The credentials are still in the `.cred` files. The changelog has to say that such a mount no longer works, as `400.md` already asks.

**Test lines:** by reading, only the 34 agreed ones. The three test files that go along import nothing that stays behind. The whole suite has to confirm it. `run.sh` needs its mutants for `store-secrets.ts` and `credentials.ts` removed.

A has to be reviewed again as a new head: `install.ts` is put together anew.

## 3. The eight changes

All eight are described plainly, and each recommendation is right.

| # | Needed? | Who decides |
| --- | --- | --- |
| 1 | Yes, it is the rule itself | **The user.** Something that works today stops working |
| 3 | Yes, it follows from 1. A plaintext file can stay on the disk | **The user, together with 1** |
| 5 | Yes. An unattended update can stop where it goes on today | **The user** |
| 2 | Yes, it prevents finding 13. Only equal copies go | Tell the user |
| 4 | Yes, otherwise values are overwritten | Bug fix |
| 6 | Yes. The file holds all the other tokens at that moment anyway | Tell the user |
| 7 | Yes. The stop comes only with A | Bug fix |
| 8 | Useful, not necessary | Bug fix, or leave it out |

## 4. Could it be smaller?

The rule and its three points are as small as it gets. What can go is the **change of path from file to file**. Findings 1 and 4 come mostly from it, it needs a third kind of switch, and it has never worked. Instead: the path is taken from the new config on a first install, and a changed path stops with `move the file there yourself, then run this again`. The named store is then empty and the file at the new path counts, before any old `.cred`. That saves perhaps 30 lines and the riskiest deletion. The design itself says it deserves its own issue. I recommend it, but the design is right either way. The check for the same file stays in both cases.

## For the user

1. **Changes 1 and 3:** a token put by hand into `secrets.json` while systemd-creds is in use is no longer taken. The run names it and keeps the file. Recommended: yes.
2. **Change 5:** a needed credential that lies only in the other store stops the run, unattended ones too. Recommended: yes.

# Round 2 (2026-12-23): only the additions

By reading; nothing was run. Items 1 to 9 are fixed in `400-stores.md`.

| # | Severity | Found | Now in the design |
| --- | --- | --- | --- |
| 1 | High | `--delete-copy` was done in step 8. On a switch the copy lies in the new store, which is in force by then, so the value in force could be deleted | It takes effect in step 4. Step 8 never deletes from the store in force. Test 20 |
| 2 | High | A `.cred` in force that can't be decrypted counted as there. `--delete-copy` could remove the last good copy | It isn't a value: the flag is refused, and a needed one stops with both commands |
| 3 | Medium | After the stop, `upgrade` prints "finish by running:" with the same `install` line, which stops again | The stop's own text says which command to use instead |
| 4 | Medium | With two missing credentials, each command settled one, and the run stopped at the other | One command each way with all names. Test 21 |
| 5 | Medium | A seed missing in force and a broken plaintext file: a new seed would be made, though the file may hold the old one | Stops |
| 6 | Medium | `a/b` is plain, so a command was printed that the flag refuses. The check on the flag's name wasn't mentioned; `../x` would become a path | `assertSafeCredName` for both. Test 19 |
| 7 | Medium | After `npx` or a checkout, the global `gh-broker` in the printed command may be older and not know the flags | One more line |
| 8 | Medium | #429, first install or switch: a file already at the new path would be overwritten without being read. A missing folder failed late. No config with a file at the default path would ignore that file and make a new seed | Read first, stop, stop |
| 9 | Low | #429: `mv -n` moves nothing if the target exists, and step 2 then puts the wrong file in force. The note didn't say that taking a copy over loses the value in use, or that a copy may be the only one | All said |

**Condition 1 is met, with one exception to tell the general:** if the named store is completely empty, the other one counts and the run goes on with a line. That includes an old seed. It is needed to recover from a switch by an older version that died halfway, and it was in the design before.

**Condition 2 is met.** A run that fails before step 8 doesn't print the notes, but that install isn't finished, and the next one prints them.

**After `upgrade`** the user has the new command and the old service, which keeps running. That is the same state as after any failed install today, and `agent list` and `otp status` warn about it. Honest and good enough with item 3.

**A crash at each step of a flag is safe.** `--use-copy` is a given value: after step 3 both copies are equal. `--delete-copy` removes only what was named, after the store in force has its value, or, for an unneeded one, because the user asked for it.

**Token, PEM key, OTP seed:** the value never passes through a shell, so line breaks don't matter. Deleting the App key needs the value from a file or the environment; the text says so now.

**The flags are needed.** `rm` works for a `.cred`, but nothing existing takes or removes one entry of the plaintext file, and `--secrets-file` takes all of them.

**Outside this design, already released:** when a step of `upgrade` fails, `finishLines` prints the install flags as given, with the value of `--secret`. That puts a token on the terminal and in logs. It needs an issue of its own; the new stops make it happen more often.

**#429 and PR B are ready to build.**

# Round 3 (2026-12-23): "Empty, or lost"

By reading; nothing was run. Items 1 to 5 are fixed in `400-stores.md`. **Final.**

| # | Severity | Found | Now in the design |
| --- | --- | --- | --- |
| 1 | High | Only `/etc/gh-broker` restored, so no drop-in: an empty `creds` folder counted as really empty and let an old copy back in, and a missing seed was made anew | Without the drop-in, the config says what has to be there. Test 26 |
| 2 | High | `trySystemdCredDecrypt` gives the same answer for a wrong host key and for a systemd-creds that is missing or broken. `--replace-lost` would have given up good credentials | A test value first. If it fails, the flag is refused and isn't offered. Test 26 |
| 3 | Medium | `--replace-lost` renamed the old `.cred` before the new one was there. A crash in between left the drop-in with a missing file, and the service wouldn't start | Copied first, then replaced |
| 4 | Medium | The command that finishes an old switch named only the needed credentials. An unused one, such as a disabled `npm-token`, stopped the run again | It names every copy |
| 5 | Low | "One of the flags names it" would have let `--delete-copy` settle a lost credential | Only `--use-copy` and `--replace-lost` do |

**Is "used before" reliable?** Yes, with one case that can't be told apart: a config written by hand that names a backend, and a restored machine with nothing but `config.json`. It stops there although nothing may be lost. That is the safe side, and one run with the flag goes on. First install, restored machine and a config without a backend come out right. A version older than the `provider` entry is covered by the drop-in.

**Locked out?** Nobody. Every stop has a way on: put it back, take the copy, give it up, or give all values on the other backend. A store that can't be read has no flag on purpose; once it is moved or unmounted it counts as lost.

**Can an old copy come back?** Only by name with `--use-copy`, or if the store in force was read and is really empty (a file with `{}`, say). That is what the general's rule says.

**Are three flags needed?** Yes. Values can be typed for tokens, but not for a seed: nobody has one at hand, and there may be no copy for `--use-copy`. `otp rotate` doesn't replace the flag: it needs a config and the `creds` folder, and it restarts the service while the tokens are still missing. `--delete-copy` is about the other store. A question on the terminal instead would leave unattended runs without a way out.
