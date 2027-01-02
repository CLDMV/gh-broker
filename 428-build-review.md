# Review of the #428 build

Head d6071451bb773e988973d50e3a05dc548149e628, only the two commits on e71e8504f2916239a7b105cfe5b894030c7edbb6. By reading, plus a scratch script that ran `drive` on the model disk with made-up values (removed). No test suite was run.

**Not accepted.** The core is right: the order of the writes, the copy that is read back, no value from the other store, values in no message. The findings are mostly at the seam between `stores.ts` and the real installer, which no test runs.

## High

1. **A config that names no backend can be taken for `file`.** `findStores` never looks at `hasConfig`. With a config without `secrets.provider`, no `creds.conf`, and `/opt/gh-broker/dist/index.mjs` there, it says `file`. The design says that trace needs "no config", and that a config without a backend means systemd-creds, as it does to the daemon. This is a released setup: v0.2.x had its `LoadCredentialEncrypted` lines in the unit itself and no `secrets` in the config. Its update now stops with "the secrets file doesn't exist, although the deployed config uses it". The command it prints then takes every credential into the **plaintext** file. Shown with the script. Cure: config there, no backend named, dist there, no drop-in: systemd-creds. Test: this disk updates without a stop and stays encrypted. (If only a plaintext file is there, the design's last row still holds: the file counts.)
2. **The run tells people to delete a file that can be the one in use, or the only copy.** `<path> is deleted at the end. If this run stops before that, delete it yourself.` has two faults:
   - It is printed before `writeConfig`. If that write fails, the config still names the file, and the person has been told to delete it.
   - It is printed whenever a plaintext file is there. On an ordinary update with a differing copy it stands right above the note about that copy, and the file is not deleted at all. Same after a failed sync. Shown with the script.

   The sentence and its place come from the design, which I passed; that was my miss. Cure: print it only if every entry is going to be deleted, and say `Once the config names systemd-creds, <path> isn't used any more. This run deletes it at the end; if it stops after the config was written, run the installer again, or delete the file.`
3. **A switch from `file` with a `secrets.path` to systemd-creds is still refused.** `install.ts` calls `secretsBlock(provider, merged.secrets)`, which throws when a path is left over. Decision 8 of the design says the switch works and drops the path. The command printed for a switch that an older version died in fails the same way for such a config. Test 16 is named for this case but uses the model only. Cure: drop a path that comes from the deployed config; refuse one given in this run.

## Medium

4. **`--delete-copy` does nothing for a `.cred` that can't be decrypted.** In `cleanUp` the `v === null` branch comes before `deleting.has(n)`. The note prints that command, the run goes through, and the note is back on every install. It can never be settled. Shown.
5. **`--replace-lost` doesn't settle an optional credential.** Without a new value the undecryptable `.cred` stays, and `classify` counts it as lost again, because it is needed and `null`. So the next update stops, and every one after it. Shown. Cure: rename it to `.lost-<time>` once the drop-in no longer names it.
6. **First unattended install with `--config` that names `"provider": "file"`.** Until now `merged.secrets.provider` decided. Now `chooseBackend` returns systemd-creds without looking at it. With a `path` beside it, the run stops in `secretsBlock`. With a terminal, the preselected answer is lost too.
7. **Plaintext temp files stay behind.** `next` calls `removeLeftoverTemps(paths.secrets)` on every systemd-creds install, also when the file itself isn't there. Now it runs only inside `removeFile`, which isn't called for a missing file. A switch to `file` that dies while writing leaves all tokens in a temp file for good. That undoes a part of #400.
8. **A required credential that is in neither store, without a terminal,** stops only in `credentialPlan`, after users, groups, folders, node link and drop folder were changed. Same for `--secret` with an unknown name. The condition says the stop for a missing credential comes before any change. Both are known in `checkStores`. The same goes for the App key, which can't be typed.
9. **`tmp/pod/run.sh` can't get through.**
   - `src.patch` was made before the last formatting of `stores.ts` (806 lines against 807). `git apply -R --check` fails, so the run ends with `reverse-apply-failed`, exit 97.
   - The mutant `old-path-not-printed` doesn't apply for the same reason: the `if` and the `io.log` are now on two lines.

   The other 28 mutants change the source.

## Low

10. A switch onto a `.cred` that can't be decrypted: the one "take them over" command names it too, and `--use-copy` then refuses the whole command. Leave such names out of it. For a copy the config doesn't use, the text "holds other values" doesn't fit either.
11. `Add the other flags of this run` knows five flags. Missing among others: `--secret`, `--secrets-file`, `--no-mcp-config` (without it the MCP configs get written), `--create-agent-user`, `--default-owner`, `--listen`, `--ghcr-*`, `--npm-*`, `--claude-config`. Names only, as the design says.
12. After a failed sync the run doesn't name what is left in the other store.
13. `StoresStop` says "nothing has been changed when it is thrown", but the read-back in step 4 throws it after writes. Its own text is right; the sentence about `upgrade` is missing there. The comment is wrong.
14. The store that is lost as a whole, with a switch: `--replace-lost` stops again if the new store has copies, and `--delete-copy` for a name the config doesn't use has no effect, since step 4 is skipped.

## The conditions

| Condition | State |
| --- | --- |
| Only the named store counts | holds when the config names one; not for finding 1 |
| Stop before any change, exit not 0, name, store, command, no value | holds for a credential found in the other store and for a lost one; not for finding 8 |
| Note on every install, both ways out | comes every time, unattended too; one way out doesn't work (finding 4) |
| "Can't be read", "can't be decrypted", "folder missing" is never "empty" | holds, tested |

## The other questions

- **Values in texts:** none found. Names, paths, error codes and the fixed reasons only.
- **Commands for root:** only flags, the checked provider, and names that pass `assertSafeCredName` and `isPlain` and don't start with a dash. The places they come from can be written by root only. Fine.
- **Two names for one file, across mounts too:** the clean-up overwrites the plaintext file only when systemd-creds is in force, so it can't hit the store in force. Only the text of finding 2 can.
- **Deviation 1,** the broken file without full command lines: fine. The design has no command there, and the text says one follows after the move.
- **Deviation 2,** test 13 with real files for two cases: fine for the reason above. The case "with a `secrets.path`" is the one that is missing, see finding 3.
- **Do the tests go through `install.ts`?** No. `drive` repeats its calls by hand, and `install.ts` itself is checked only by the order of texts in its source. `stores-real.ts` has no test. Findings 3, 6, 7 and 8 lie exactly there. `drive` also leaves out `--secrets-file` and the environment. Cure, as for #429: one function that `install.ts` calls and the tests call too, with the merged config and the flags going in. Plus tests of `realStoresIo` on real files for `readCreds`, `readFile`, the drop-in lines and `keepLostCred`, with paths passed in.
- **`/home` and a normal user:** the new tests work under the checkout's own `tmp/`, with the owner change replaced and their own user trusted. By reading, both are fine.
- **Existing test lines on `next`:** none changed. Two lines of #429's own new test file changed with the code they quote, which is fine.
- Both commits are signed; `Resolves #428` stands once, in the second.
