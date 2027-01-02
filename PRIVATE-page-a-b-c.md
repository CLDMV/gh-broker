# Private: points a, b and c next to case B

Local only. Nothing of this goes into a PR, issue, commit, test title or comment before the private part ships. Everything here comes from reading code; nobody looked into logs, config or secrets files.

## a) The old secrets file stays after a switch, and no later run finds it

- **In no release and not on `next`.** It came in with #428, which isn't pushed. There, a failed save of the credentials folder keeps the old file on purpose, which is right, but the note afterwards ("run the installer again") leads nowhere when the file was at a path of one's own.
- **So:** fixed inside #428 before it is pushed. The note names the file and says it still holds tokens and has to be deleted by hand. Nothing about it was ever public.

## b) The old secrets file is skipped without a word if it can't be looked at

- In every release from v0.10.3 to v0.21.1 that has the step (same line in v0.19.0), and on `next`.
- Needs a system error at that moment (disk or permissions), as root.
- Goes with case B: same function, same place.

## c) A new OTP key is printed wherever the installer's output goes

- **Releases:** v0.10.0 to v0.21.1. Before v0.10.0 the installer made no OTP key.
- **When it's printed:** only when the install makes a NEW key: none was stored and none was given. That is normally one time, on the first install with OTP. An ordinary upgrade that finds the stored key prints nothing.
- **"Unattended" is not what decides it.** `-y` / `--non-interactive` only turns the questions off. The key is printed in both cases. What matters is where the output went:

| How the install was run | Where the key is now |
|---|---|
| Typed into a terminal of one's own | only on the screen and in its scrollback |
| Output sent to a file, or through `tee` or `script` | in that file |
| From a systemd unit, a timer or cron | in the journal or in cron's mail |
| From a setup tool or CI job | in that tool's log |
| In a Claude session (`!` in front, or run by an agent) | in that session's transcript, which agents of the same user can read |

- **What somebody could do with it:** make valid codes, so approve writes, but only together with access to the broker as a registered agent.

### Yes or no, without showing the key

For the user, in their own terminal. The first asks the system journal, the second the usual log folder, the third the transcripts of the user who runs it:

```
sudo journalctl --no-pager -q -g 'key: [A-Z2-7]{16,}' >/dev/null 2>&1 && echo yes || echo no
sudo grep -rqsE 'key: [A-Z2-7]{16,}' /var/log && echo yes || echo no
grep -rqsE 'key: [A-Z2-7]{16,}' ~/.claude && echo yes || echo no
```

- They print only yes or no. The `grep` pattern was tried on made-up files; the `journalctl` line wasn't run.
- "yes" can also be something else that looks like it, such as an example key in a transcript. "no" doesn't cover compressed old logs or a file somewhere else.
- **Whatever the answer:** a new key (`sudo gh-broker otp rotate`, typed into one's own terminal) makes an old printed one useless. Best right after the update to v0.21.2, not before, because the update also corrects a wrong message in that command.

### Decision for the user, with the private part

1. **Recommended:** a new key is only shown when the output is a real terminal. Otherwise the install stops before it changes anything and says how to go on: run it in a terminal, or give a key of one's own. A flag for those who really want it in the log.
2. Leave it and describe it in the docs.
3. Never print it, only write it to a file that root alone can read. Safer, but one more file that somebody has to delete.

## Beside removeAgentGroup: `agent remove` when the broker's config can't be read

- It stops with an error before the agent's group is emptied, so the agent keeps its access. It says so with an error and exit code 1, not as a success. So it's less bad than the case with the failed group lookup.
- Same code in v0.19.0 and on `next`. By reading only.
- Proposal: belongs in the same private step. Taking away access shouldn't depend on the config; the group is emptied first, and what then can't be cleaned up is named.
- Agreed with General: empty the group first, then name what couldn't be cleaned up, exit code stays non-zero, a test row for the unreadable config. Nothing public before the user has updated.

## Beside a): crash between the config and the clean-up (only in the unpushed #428)

- After a switch away from a secrets file at a path of its own, the new config no longer names that path. If the run dies before the clean-up, the file stays, and "run the installer again" doesn't find it. In no release. Has to be solved in whatever replaces #428's present form (for example: note the path before the config is changed).
- Titles and comments in tests must not say "zeroed" or hint at the removal (stores.test.vitest.mts 447 and 457).

## From the new #428 design (private side remarks)

- `otp rotate` run without a terminal also prints the new key wherever the output goes: same as point c, same solution (one place that shows a key).
- `upgrade`'s failure text repeats `--secret` values; more reasons to stop would show that text more often. So the private fix for it must be in the same release (it is: one release).
- #428 redesign, plaintext that stays on disk (private note, reviewer a98f): differing copies in the file on a systemd-creds host (deleted by today's upgrade; the user's condition says named until settled), a file put aside as `.old-<time>`, the file given with `--secrets-file`, and after a switch until an install has passed. To cover in the private part: the messages for these may say plainly that the file still holds tokens (user already agreed to such wording for #429's note).

## Side remark from the review of #428 PR 1 (2026-12-23)

- `storeSeed` in otp.ts: when the rename fails there is no clean-up, so the temp file with the new value can stay. Older than #428. Private part, with B.

## Side remark from #428 PR 2 (December 24, private, goes with B)

After #428 PR 2 the installer no longer calls `removeSecretsFile`: equal copies are taken out of the old secrets file one at a time, and the empty file stays. So B can't happen through the installer any more. But the released version overwrites the old file's content before it unlinks it, and the new way (temp file, rename) doesn't: the old content isn't overwritten on disk. The private part decides: overwrite the old file's content after the rename, or say plainly that it isn't done (overwriting is no guarantee on SSDs and journaling file systems). Until then nothing about it in public.

## Side remark from #428 PR 3 (December 24, private, goes with a)

A move to a new `--secrets-path` that is cut off after the new secrets file is written and before the config is: the new file, with values in it, is named by no config and by no later note. The same command run again picks it up; a different one doesn't. Decide with a and b, so that one rule covers every file with values that no config names.

Side remark from #448's review (December 24): if the refusal of an unusable, unused secrets file is put off, the look for leftover temp files of that file must still run or say that it didn't, as such a file can hold values. Same rule as above: every file with values that nothing names.

From #428 PR 3's second look (December 24): someone switches the provider to `file` by hand while `secrets.leftover` is there: the next install drops the entry without a word, and the file it named isn't named any more. Same rule as above.

## Does the released version overwrite the old secrets file? Yes (checked December 24)

`removeSecretsFile` in v0.19.0 (the live broker) and v0.21.1 (`src/cli/secret-store.ts:60`), called at the switch to systemd-creds (`install.ts:500` and `:511`): it writes zeros over the file at its full size, then unlinks it. If the overwriting fails, it goes on without a word. next still does the same.

Parts 2 and 3 of #428 (local only) write a temp file and rename it, so the old content stays on the disk, not overwritten, until the space is used again. That is a protection the release has and the new version would lose. The private part must bring it back: after the rename, or before each deletion of an entry, write zeros over the old file's own content, and say so if that fails. On SSDs and journaling file systems it is no guarantee, today neither.

Rule from General (December 24): #428 parts 2 and 3 stay local (bundle PRIVATE-428-all.bundle, 056bfa1..e2b2b8a, all three parts) and are pushed at the end together with the private part.

## Added Dec 25: window opened while the clock was ahead (private, low, ruling by General)

- The end of an OTP window is a wall-clock time in memory. Clock ahead when it opens, then put back: the window stays open longer by the difference, until the service restarts. All releases, live 0.19.0 included; needs root (clock). Source: 396d-review.md line 38.
- Fix with the private part: measure the window with a monotonic clock; a row. Then also correct the sentence in docs/TOOLS.md from #396 step 8 ("both gates refuse each right code until then").
- Nothing public before the user has updated: no issue, PR text, commit or test title. No restart of the live service for it.

## Printed root commands with unquoted names (added 2026-12-25)

General's ruling: goes in with the private part, nothing public, the list below isn't posted either.
- `scrub lock-clear <id>`: the id comes from the holding repo's SCRUB-LOCK.json (or the state file) and is printed unquoted. In v0.21.1 and next (`src/scrub/lock-check.ts` clearWith, two texts in `src/scrub/service.ts`), not in 0.19.0. Low while no scrub block exists.
- The scrub id is also chosen by the agent and has no format check (reviewer, 386 6B): so an agent can reach the printed line, too. Consider a format check for new ids besides the quoting.
- Fix: one function for the printed line, `scrubWords` (dash) and then `shellQuote`, as `waive` does. The dash handling for lock-clear also moves here from #483.
- Same round, one pass: every other printed command (all of the CLI and the daemon's texts, not only scrub) that contains an id or name from a file or from GitHub. Rows with shell characters, a space, a quote, a leading dash, a control character.

## A batch delete approval outlives its chain (added 2026-12-25)

See PRIVATE-retire-batch.md. In v0.21.1 and next. After `retire`, or an `abort` that returned the last issue, an approved batch delete stays ready and can delete the repo in a later chain of the same scrub without a new code (24 h, same connection). Fix: a chain that ends drops its ready items in the same save, decided once in `writeChain`/one helper, for retire, retire --strand and both endings of abort. Row per ending. Failing row first. Taken out of the public step 6A of #386.

## Added 2026-12-28 (review of row 41)
`storeSeed` (src/cli/otp.ts:218-220) and `systemdCredsReplace` (src/cli/system.ts:183-194) do the same replace. storeSeed leaves `<name>.cred.new` when the encrypt, its sync or the rename fails; systemdCredsReplace cleans up after encrypt and sync, not after the rename. One shared function that cleans up in all three cases. The file is encrypted, so low weight. Goes with the private part, nothing public.
