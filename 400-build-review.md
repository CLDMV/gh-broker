# Review of the step 1 build (#400)

Branch `fix/config-and-secret-writes`, head 93fbbc61f49cdb4ab391d7e14ccbdb77f6b6ff01 on ed8e304. By reading only; nothing was run except `git merge-tree`, `git apply --check` and the mutants' `sed` lines on copies.

**Not accepted yet: 4 medium, 4 low.** The core is right: replacing a file, the link rules and the stop on a broken file.

## Medium

**1. The pod script can't give a valid run.** `k3s-test` never copies `.git`. `git checkout -q -- src` (run.sh 13) therefore fails, and `src` keeps the old code after the red stage. Green, mutants, `build:ci` and the whole suite then all test the old source. The script also ends with an `echo`, so it always exits 0, also with a surviving or unapplied mutant.
Fix: apply `src.patch` forward again, as 418's script does, check that the tree equals the head, and exit non-zero on any failure, survivor or `NOT APPLIED`. Take the queued run out.

**2. After a power cut the credentials can be gone.** On the switch to systemd-creds the plaintext is overwritten with zeros and deleted. Before that nothing makes the `.cred` files durable: `systemdCredsReplace` (system.ts 172) syncs neither the new file nor `creds/`. Nor is the folder of the config synced: the design's table says `try` for secrets and config, but no caller sets `syncDir`. The check by decrypting reads from memory, so it doesn't show this.
Fix: fsync `<name>.cred.new` before the rename and the `creds` folder after it, and set `syncDir` for both files. Test the order: syncs, config, then removal.

**3. A switch to `file` can bring back an old token.** `credWins` is used in `storeSystemd` only. `storeFile` (credentials.ts, `tokens = { ...o.existingFile }`) and `resolve` still take the plaintext first. With systemd-creds in the deployed config, a plaintext file left by a crash, and `--secrets-provider file`, the older values win over the newer `.cred`, an old OTP seed included. The design says the `.cred` wins.
Also, a deployed config without `secrets.provider` means systemd-creds to the daemon, but `credWins` is false for it (install.ts 516).
Fix: with `credWins`, look at the `.cred` first in both. Treat a deployed config without a provider as systemd-creds. One test each.

**4. The only good copy can be deleted.** With `credWins`, a `.cred` that exists is kept without being decrypted, and then the plaintext is deleted. If that `.cred` can't be decrypted (another host key, a damaged file), the plaintext was the last copy. Before this change it would have been encrypted again.
Fix: before deleting, decrypt each kept `.cred` that also has a value in the plaintext file. If it can't be read, use the plaintext value. A different value is fine, the `.cred` is newer. Test it.

## Low

**5. The folder's owner isn't tested.** `resolveWriteTarget` checks owner and mode; the tests and the mutant cover only the mode. A folder that belongs to the service user with mode 0755 is the case the rule was made for. Test it with `trustedUid: ME + 1`, and add a mutant.

**6. `systemdCredsReplace` has no test.** A failed encrypt must leave the old `.cred`, and a leftover `.new` must not get in the way.

**7. The mutant `plaintext-first` is weak.** It replaces `writeConfig` by `removePlaintext`, so the config is never written, and any test sees that. Move the removal before the config instead.

**8. The function lacks parts the design lists:** `beforeRename(tmp)`, the returned signature and `folder: must | try`. Step 1 needs only the folder part (finding 2). The rest can come with step 4; the PR should not claim otherwise.

## Checked and right

- **First commit:** exactly the agreed lines, 4 changed (28, 81, 83, 85) and 30 removed, plus two blank separator lines. Content, mode, owner, custom uid and mode, and no owner change without a gid are all checked again on real files.
- **Full disk, failed fsync or rename, crash:** the old file stays whole. The temp file is opened 0600, gets mode and owner on the descriptor before any content, and is removed on an error. A crash's leftover goes with the next secrets write.
- **Two writers:** never a mixed or half file. The last one wins, or the other one's temp file is swept and it fails with the old or the new file whole. A token written by one can still be lost to the other, as today.
- **Links:** chains, dangling links and folders others can write to are refused before anything is asked or written.
- **Errors:** none repeats a value or a part of the file.
- **Installer, read not run:** a first install (no config, no secrets, no creds) and a normal update on either backend come out as before. The config is still written before `--check`, as before.
- **Mutants:** all ten `sed` lines apply to the head. `src.patch` equals the head's source difference.
- **`Resolves #400`** is right once 2 to 4 are in: this step is all of #400. Messages are neutral, prefixes conventional, commits signed.

## Rebase after #422 (2095ffc)

`git merge-tree` gives one conflict: the import block of `src/cli/otp.ts`. `real-deps.ts` merges by itself, and this branch doesn't touch `agent-cli.ts`.

Keep both sides:

```ts
import { writeAllSync, writeFileAtomic, type AtomicWriteIo } from "../write-all.ts";
import { withLock, type LockHandle } from "../lock.ts";

export { writeFileAtomic, type AtomicWriteIo };
```

`writeFileAtomic` must not come back into `otp.ts`: only #400's version in `write-all.ts` stays. #422's lock check sits in `beforeRename`, which the moved function still calls right before the rename. If `beforeRename` gets an argument later, #422's function still fits. After the rebase: `src.patch` made again, #422's `lock`, `otp-gate-lock`, `otp-state-overlap` and `otp-cli-lock-order` tests along with this branch's, then types and the whole suite.

# Round 2: head 857eb2832f89a1063602c4ed8c42a6713b121b29

By reading only. All eight findings of round 1 are dealt with; for 8 the rest of the function comes with step 4. The commit with the agreed test lines is unchanged.

**One medium finding is open (9), and it needs a decision by the user. Three low ones.**

## 9 (medium). A newer plaintext value is dropped without a word when systemd-creds is in force

- **File backend in force, an old `.cred` lying there: right.** The deployed config says `file`, so `credWins` is off and the plaintext wins, on both targets. The case the coordinator asked about is safe.
- **systemd-creds in force, somebody puts a `secrets.json` with a new token there and runs the installer: this changes.** Today the installer encrypts that token over the old one and deletes the file. Now it keeps the old `.cred`, logs `existing systemd-creds kept`, and deletes the file. The new token is gone, and nothing says that it differed. The documented ways are `--secret`, `--secrets-file` and the environment, but this one worked.
- The same after a crash on a switch to `file` with `--secret`: the new value is in the plaintext only. A second run without `--secret` takes the old `.cred` over it. That also holds for an npm token this run created. The table says "no" for an older value there; that is only true without a new value in the run.

The installer can't know which one is newer. The design chose the `.cred`, and I agreed to it without naming this effect.

**Suggested fix, small:** when both can be read and differ, stop before anything is written, and name the credentials, never the values: `<names>: the plaintext file <path> and the encrypted credentials hold different values. Nothing was changed. To keep the encrypted ones, delete the file; to use the file's, run the installer again with --secrets-file <path>.` No value is lost then, whichever is newer. The leftover of a crash normally holds the same values and goes away as now. A name given by `--secret`, `--secrets-file` or the environment isn't compared.

**For the user:** stop and ask (suggested), or keep the `.cred`, say so, and delete the file.

## Low

- **10. The comment at the top of `credentials.ts` gives the old order** (plaintext file before `.cred`). It holds only with `file` in force now. The installer's help doesn't name that order and stays right.
- **11. Two log lines.** On a normal switch to `file` the line `migrated from systemd-creds` no longer appears, because the values are taken before the loop that logs it. And a `.cred` that can't be decrypted is replaced by the plaintext value as `rotated`, without saying why; that value may be older. Say it. The `credWins` part in `resolve` is then never needed: both callers have tried the `.cred` before.
- **12. A folder sync that fails is silent.** The design says it is logged. After it the plaintext is deleted all the same.

## The crash table

Right for a run without new values. Missing:

| Crash after | State | Verdict |
| --- | --- | --- |
| Plaintext overwritten with zeros, not deleted | `.cred` files new, config systemd-creds | Readable. The next install stops with "only zeros" and says to move the file away. Good |
| Plaintext replaced on a switch to `file`, the run had a new value | new value in the plaintext, old one in the `.cred`, systemd-creds in force | Readable, but the older one wins on the next run: finding 9 |
| Some `.cred` renamed on a switch to systemd-creds, the run had a new value | new value in the `.cred`, old one in the plaintext, `file` in force | Readable, the older one is encrypted over the new one on the next run, as today. The run had failed, so the operator repeats it with the value |
| No deployed config, both stores there | nothing is in force | The plaintext wins, as today |

At every point each secret can be read in at least one store. The one exception is damage that was there before: a `.cred` that can't be decrypted and no plaintext value. Then the install asks or stops.

**Is the plaintext kept longer than needed?** Only after a crash between the config and the removal. The next install removes it. Until then nothing reports it, as before this change. Every other stop happens with `file` still in force or says that nothing was removed.

## run.sh

Sound without `.git`: it copies the fixed `src`, reverses the patch, restores from the copy and compares. All stages count towards the exit code, a surviving or unapplied mutant too. `src.patch` equals the head's source difference.

# Round 3: head 1fec8933250854e85446415efe6276ab8518dd9b

By reading only. Finding 9 is built as decided, and 10 to 12 are done. **Not accepted: one high, one medium, three low.**

## 13 (high). On the file backend the stop comes back on every update

A switch to `file` leaves the `.cred` files in place: only the systemd drop-in is removed. From then on `otp rotate`, `otp setup --scrub` and `install --secret` write the plaintext file only. After the first new value the two stores differ, so **every later install or update stops**, unattended ones too. Nothing has crashed for this; it is the normal use of that backend.

The way out finishes that one run, but it also writes the plaintext only. The old `.cred` stays, and the next update stops again. The message doesn't say that the `.cred` has to go.

**Fix:** on the file backend, once the secrets file and the config are written and synced, delete the `.cred` of every name that is now in the secrets file. Nothing old goes before the new is in place. This changes "Old `.cred` files after a switch to `file` stay" in the design's "Left out", and the row that offers the encrypted copies for a broken file then rarely applies.

An install that is on `file` today and has rotated since the switch still stops once at its first update. Only the operator can decide that one. It belongs in the changelog.

**Tests:** switch to `file`, store a new value, install twice without one: no stop. The same after the way out was used. Today's crash test ends right after the way out, so it doesn't see this.

## 14 (medium). A line break at the end counts as a different value

`trySystemdCredDecrypt` removes a last line break, the plaintext value keeps it. A private key (PEM) from `--secrets-file` normally ends in one. With both stores present it is reported as different although it is the same. `storeSecrets` already compares without it; `credentialConflicts` has to do the same. Add a test and a mutant.

## Low

- **15. The way out isn't practical for a seed.** Nobody has an OTP seed at hand to enter again. It works without a terminal if the message names the short ways: `--secrets-file <the secrets file itself>` takes all its values; with systemd-creds in force, moving the file away keeps the encrypted ones. `otp rotate` doesn't help, since it writes one store only.
- **16. "Nothing was changed" is a little too much.** No credential, config or service is written before the stop. But a missing agent user, the groups and folders, the broker's own node and the GHCR drop folder come earlier. Say `No credential and no config was changed.`
- **17. The last check in the crash test can't fail** when the second run didn't stop: it compares the value with itself. Check instead: if any store held the given value after the crash, it is the one stored at the end.

## Checked

- **Stop before any write:** yes for credentials, config, drop-in and service. No seed is made or shown and no npm token is created before it.
- **Way out:** `--secret`, `--secrets-file` and the environment all win over both stores on both targets, with and without a terminal. There is no prompt for it, so both need a second run. After a crash at any step it finishes that run; what follows on `file` is finding 13.
- **Stuck for good:** nobody, root can always read or remove either store. In practice see 13 and 15.
- **No value, or anything about one, in the message:** right.
- **The four table rows** are in. The row for a new value on a switch to `file` needs the deletion from 13.
- **Mutants:** the five new ones apply and are meaningful. `src.patch` equals the head's source difference, and `run.sh` is sound.
- **`Resolves #400`** is in one commit only. Commits are signed, messages neutral.

# PR A: head 9dab0f1a50d0f850692be6cb000f4d6833b382de (`fix/whole-file-writes`)

By reading only (2026-12-23). **Accepted, on condition of a green run at this SHA.** Two low notes, neither blocks.

- **Complete for #400, and nothing of the store rule in it.** `credentials.ts` is the file on `next`. `store-secrets.ts`, `credWins` and the conflict stop are gone from `src` and `tests`. The other files are as at 1fec893, apart from `real-deps.ts`.
- **`install.ts` against ed8e304, step by step.** The checks of the two files come first: links, then config, then secrets file. After that everything is in the released order. To systemd-creds: folder, `.cred` files, drop-in, plaintext away, config. To `file`: secrets file, drop-in away, config. Three things are added: each `.cred` is replaced whole, the folder is synced before the plaintext goes, and leftover temp files are removed. No value is taken from another place than before. A failed folder sync is logged and the plaintext still goes, which is no worse than released.
- **A test on that order isn't needed here.** The order is the released one, `runInstall` has never had a test for it, and PR B replaces this block and pins its own order (its tests 2 and 8). A source test now would be thrown away. The store precedence is pinned, in `credentials-switch-as-released`.
- **The first commit** is identical to 3714eec: 4 lines changed, 30 removed.
- **`otp rotate`:** right. The new `.cred` is synced before the rename, the folder after it. If the first sync fails, the old seed stays in force, and the leftover `.cred.new` goes at the next rotate or install. `listCreds` doesn't pick it up.
- **Tests and mutants:** the tests work on real files. The 12 mutants are the ones that fit this cut, and the script reports one that doesn't apply. `run.sh` needs no `.git`, `src.patch` equals the head's source difference, and every stage counts towards the exit code. `credentials-switch-as-released` also passes on the old source, as it should.
- **`Resolves #400`** is there once, in the third commit, and true. All three commits are signed.
- **Merge with `fix/otp-state-lock` (2095ffc):** one conflict, the imports of `src/cli/otp.ts`. Keep both sides, with one `writeAllSync` import. `real-deps.ts` merges by itself. Nothing else.

**Low:**

1. `otp rotate` ignores a folder sync that fails; the installer logs the same case. The two syncs in `real-deps.ts` have no test. PR B or a later change can add the line.
2. The last stage of `run.sh` runs the whole suite in the pod. CI does that after the push; the targeted files and `build:ci` are enough here if the slots are short.

# PR A rebased: head 40d76cf23f0648d14295c7eba04627ba55c132cb on 9c06b20

By reading only. **Accepted, on condition of a green run at this SHA.** The range-diff shows the first three commits unchanged except for the import block of `otp.ts`, solved rightly (both sides, one `writeAllSync` import). New are only the test commit and `renameSynced`, which reports a failed folder sync and leaves the rename in place. #422's lock isn't bypassed: `stateStore.write` still passes its lock and change check as `beforeRename`, and the moved `writeFileAtomic` runs it just before the rename. `src.patch` equals the source difference, `Resolves #400` is there once, all five commits are signed.

**Head 1ee318dafcd4bce3e4ce49b1db8fa99ea99ab925:** accepted, on condition of a green run at this SHA. One test file changed, `src` didn't. Each failed-write row now checks for its own error, so it proves more than before; the owner is still checked in the rows for a write that works. `run.sh` stops after a red green stage, so mutants can no longer look killed for the wrong reason.
