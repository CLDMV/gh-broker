# #386 step 6A: `retire --strand` and clean-up (review)

Head reviewed: `380b9214420ac1e0f053eec4b8aa10df7ba55eb3` (7fa1798, 691b8a1, f040370, 380b921) on f68c06d. By reading only; no test, mutant or build was run.

**Not accepted yet: M1 and M2.** Nothing in this branch lets a running action get past A or B. Part B of the task is in its own file.

## Must-fix

**M1. Two existing rows in `tests/scrub-marker.test.vitest.mts` turn red, and the pod run doesn't include that file.** `chainOf` uses the batch harness's `chainFixture`, whose default `movedOut` is `node-1`, #1, `in-holding`. So `retire` now asks for a number there:

- Row 7, line 250: `r.run("retire", ["example-org/y"])` expects 0 and gets 1; the marker then stays at `moved-out`.
- Row 18, line 841: `["retire", ["example-org/w"]]` expects a rejection with "changed while this command ran". `retire` returns 1 before it saves, so nothing is rejected.

Both need `"--strand", "1"` in their arguments; the expected values stay. These are two more existing lines, so 386-test-lines.md (which says 2 lines for step 6) and the owner's yes have to cover them. Add the file to `run-all.sh`.

**M2. A plain `retire` keeps the repo's ready batch items.** `const grants = strands ? dropReadyItems(...) : reading.state.grants`. The helper's own comment gives the reason to drop them ("its coverage is over, so a later chain on the repo needs a fresh approval"), and it holds with nothing left behind too. Drop them on every `retire`, add a row for the plain case, and say it in the docs line for both cases. One source line.

## Should be fixed in the same round (small)

**S1. "In the holding repo" isn't always true.** An `issue_transfer_back` without an answer, or one that landed on another number (a standing `shift` halt), leaves the record `in-holding`, so the issue is listed as "In the holding repo, and nothing will move them back". In the first case it may be in the recreated repo; in the second the broker knows it is, and on which number. `retire` then sets `claim: null`, so the only hint is gone. List a number with an open `transfer-back` claim as "there or already in the recreated repo", and one with a standing transfer `shift` halt by where it landed. The same goes for an unanswered rebuild: the original is in holding, but a rebuilt copy may exist. The count can stay as it is.

**S2. "Settings not restored: N" is short.** It counts `snapshot.kinds` only. The repo's access to organization secrets and variables (`snapshot.orgSecretAccess`) goes with the original and isn't counted or named, and waived items are left out although they aren't restored either. Name the access as its own line, and say "not restored or waived".

**S3. Texts for a plain `retire`.** The `manual.md` line and the output still say the holding issues stay for a later cycle. That branch now runs only when there are none.

**S4. Help.** `src/cli/cli.ts:66` still shows `scrub retire <chain>` without `[--strand <n>]`.

**S5. Cosmetic.** The new test file has a doubled `/**` after its header.

## Must ship together with 6B

Until 6B, two things a stranding needs don't work:

- `show-snapshot` refuses a retired chain, so root can read the kept snapshot only in the raw state file.
- `lock-clear` refuses while a retired chain has an `in-holding` record, even after holding was emptied by hand. With the scrub token lost there is no other way to free the lock. (That is so on `next` today as well.)

"No other scrub can start until the holding repo is empty" is also only half of it: the lock then still has to be released (`lock_release` or `lock-clear`). 6B's printed steps say so.

## The questions

1. **Lock and clean-up.** `retire` doesn't touch the holding lock. `lock_release` and `lock-clear` both need GitHub's own count to be zero, so neither frees it while an issue is there; `finish` of another chain doesn't release it. The clean-up keeps a retired chain with an issue in holding, now also a rebuilt original and a `pending:` record, and every stranded chain; its scrub record and archive stay with it. Afterwards the numbers are in the chain's record and in `manual.md`; the texts of deleted originals are in `show-archive`.
2. **At the moment of the strand.**
   - A running action saves afterwards only to an unfinished chain with the same nonce, so it records nothing on the retired one. Anything it saved first makes root's save fail on the changed file.
   - A move out writes its `pending:` record before it sends, so it is counted and named. The 10-minute wait comes with #383's second PR, as designed.
   - A delete writes `attempted` before it sends. If `retire` saves first, the delete isn't sent; if not, `--strand` is asked for and the text says GitHub didn't confirm.
   - A claim is dropped, see S1.
   - A second strand: "no unfinished chain". A new scrub of the same repo: another scrub is refused by the lock, the same scrub can open it again, and the old chain's record stays untouched beside it.
3. **Text.** True and complete apart from S1 to S3. Escaped: the CLI escapes every printed line and `manual.md` escapes each entry, the environment name in the "can't be counted" text included. The name in the command is quoted. Nothing is deleted on GitHub; `retire` makes no GitHub call.
4. **Rows, mutants, pod, commits.** The two changed lines are exactly those in 386-test-lines.md and their titles are true; M1 adds two. All 15 mutants match one place and name an existing row, and by reading each would fail there. There is no mutant for a plain `retire` with ready items (M2). `src.patch` and `head.sum` match the tree. `restoreCompleteOf` answers as before, including the throw at an unreadable kind. The abort's drop of ready items is the same code, moved. Commits are signed and neutral, `Refs #386`, no closing keyword.

## Second round: 87c1609931b76e0a73ade12439f38c842744e1b1

**Accepted, no must-fix.** By reading only; no pod result was seen. Nothing gets past A or B.

- M1 and S1 to S5 are closed. The point left out on purpose appears nowhere: not in any commit's diff (all three read line by line), message, row, comment, doc line or the retire part of `386.md`. `abort` is as in f68c06d: the `service.ts` hunks touch only the settings helpers, `unsettledAccess` and the check in `finish`, whose messages are unchanged.
- List lines: true for an open transfer-back claim, an open rebuild claim, a standing transfer-back shift, and a shift for one issue with a claim for another. The claim's number minus the offset gives the original. The one gap is below.
- The count is unchanged since 380b921: in holding (with `pending:`) plus rebuilt with the original still there.
- The 4 existing lines match `386-test-lines.md`; titles and expected values are unchanged and still true.
- 19 mutants: each old text occurs once, each title exists. `src.patch` and `head.sum` match the worktree.

### Small, does not block

1. A standing `shift` halt from a **rebuild** leaves the record `in-holding` and clears the claim, so the issue is listed as "In the holding repo, and nothing will move them back". That is true for the original, but the rebuilt copy at the halt's `landed` number goes unsaid. `landedBack` reads only `transfer-back`. One more line and a row would name it.
2. The comment on `settingsLeft` says "not restored"; it counts neither restored nor waived.
