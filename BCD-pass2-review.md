# 405, 424, 386m, 386n (pass 2): review

By reading only. Nothing was run.

| Branch | SHA | Result |
|---|---|---|
| 405 | b8416a8dd0acf898f023e0b76c25601d18ebaa2b | accepted |
| 424 | 7025f564a30efd520590dd180c62652a2ec97aa2 | accepted |
| 386m | 5b5521358c8d38b60575f1f9c29a33fb8da5c3e3 | accepted, but its pod script will fail on one mutant (P1) |
| 386n | 47665fe2f25321324ca265fed0c2d1c73d42da8f | accepted, but its pod script will fail on one mutant (P2) |

No way past rule A or B.

**The order isn't what the brief says.** None of the four stands on 383b e9cde86c167e4d3ab009b80e4764a48909ff3216. 405 is on 386l 102b1d3d75f18f348b9fbade36b7d3a12265e7c5, then 424 on 405, 386m on 424, 386n on 386m. 383b is beside them on the same 386l. Accepted here means accepted on that base. The merge with 383b is still to do and has two traps (M1, M2).

## Before the pod runs (files in tmp/pod only, no SHA moves)

The stage counts a mutant as killed only by an `AssertionError`, unless `mutants.json` gives an `error`. Two mutants fail in another way, so the stage would print SURVIVED and end in "RESULT bad".

- **P1, 386m, "an older record stops the delete".** The row does `if (sent) await send;`, so the refusal itself comes out, a `ScrubRefusal`. That is the right reason. Add `"error": "ScrubRefusal: root recorded an issue"` to the mutant.
- **P2, 386n, "a rebuilt one is removed".** The record is gone, so `movedOut["node-1"]!.resolution` is a TypeError and no check fails. Change the mutant instead: old `{ ...entry, resolution: "rebuilt" }`, new `{ ...entry }`. The row's own check then fails. Or write `?.resolution` in the row, which does move the SHA.

## At the merge with 383b

I merged 386n with 383b in a scratch object folder. Conflicts: `docs/scrub.md`, `src/cli/scrub.ts`, `src/scrub/service.ts`. The first two points below would lose a guard.

- **M1. `--gone` doesn't know 383b's open moves, and git shows no conflict there.** `resolveGone` refuses for a `pending:` record, for `retry` and for a young claim. 383b keeps a sent move in `transfers`, also after root cleared the claim.
  1. `issue_transfer_back` for #4 gets no answer. Its entry stays in `transfers`.
  2. Root runs `resolve <chain> claim`. The entry stays, as 383b means it to.
  3. Root runs `--gone` for #4 while no read finds it. It is recorded as lost.
  4. The issue arrives.

  386.md lists this for 9b. It has to come with the merge, not after it: refuse when `openMoves` has the record, in place of the claim check. Row: an entry in `transfers` and no claim. `--adopted --reason` also has to drop the entry with `withoutTransfer`, as 383b's `resolve` does.
- **M2. `archiveHolds` counts 383b's copies as proof.** 383b marks an archive entry written before a move back with `movedBack`, and `holding_delete` skips those. 386n moved that same check into `archiveHolds`, without the mark. Taking 386n's side makes `holding_delete` record an original as deleted that it never deleted. Put `i.movedBack !== true` into `archiveHolds`; `--gone` then has it too. The conflict in `holding_delete` shows the line. Row: an archive that holds only a `movedBack` entry, for both callers.
- **M3. 424's last look has to sit in `moveRequest`'s `prepare`,** before `markTransfer`. 383b can send a second request, and it has to be looked at too. `held` then has to be known where `abort` decides about `retry` and the steps by hand.
- **M4. One copy each:** `claimStale` and `CLAIM_STALE_MS` are in `moves.ts` (383b) and `reservations.ts` (386n). `repoIssuesAt` (386n) and `issuesAt` (383b) are the same dependency.
- **M5.** `resume --after-squat` needs both sides: 386n's `requireOffOwnerList` and 383b's look at the moves into the repo that is gone. `resolve <chain> delete` has to stay beside `--gone`, and should refuse `--gone` and `--reason` like `claim` does.
- **M6.** 386.md also has the root commands refuse while a delete in `deleteSent` is younger than 10 minutes. That belongs to 9b.

## The questions

**1. Conflicts.** The range-diffs show:

| Branch | Against the last backup |
|---|---|
| 405 | the same, 9 of 9 |
| 424 | one hunk: abort's refused transfer back, `wasRefunded(refund)` in the condition and `way` after `retireWay`. Both right |
| 386m | the same, 7 of 7 |
| 386n | the import list only, both sides kept |

Against the first backups everything else that differs is next's own text, `unreadable()`, `refuse(place, …)`, `cleanHaltText` or the refund and claim words. The dropped commit cb0d72e is in 386f.

**2. The rules below.**

- **Save-again (494):** none of the four adds a save of an answer from GitHub outside `savingAnswer`. The save before the DELETE is not one, and it isn't tried again. A second try reads the state again, so a root record made meanwhile stays.
- **Lock:** root's saves go through `saveChain` or `saveRootRecord` to `saveWithLine`, with the signature taken before the first read. A broker save during the GitHub reads refuses the command. The other way round the broker's save is refused and reads again.
- **Can a lost record hide an issue that is still there?** On this base only as accepted in the first review: the token can't see the repo, two are missing and one turned up (now shown in the approval), or a creation time that changes on a transfer (#404). With 383b also M1.
- **Can an adopted one?** The named node must be in holding, on no record, and not known to come only from other repos. What GitHub couldn't show is in the approval. A wrong match also takes that issue out of a later `--gone` search, because it then counts as accounted for. Both are root's word, and both are shown before the delete.
- **Can an old approval live on?** No. A waiting reservation is voided, a ready batch item dropped, a code in use refuses the command, and a drawn item is stopped at the save before the DELETE, equal times too. An item put back keeps the grant's time, so it is stopped as well. A batch that is still reading shows the record, because the text comes from the state in its save.

**3. The same decision twice.** Nothing that can disagree today. Low:

- `unfinishedChain` (386m) writes "finished or aborted" out again; `chainOver` is there.
- "in holding or rebuilt-pending" is written out twice in `src/cli/scrub.ts`; `issuesInHolding` has it.
- M4 above.

**4. Rows and mutants.** The four new test files are the same as before the move. 18, 17, 22 and 22 mutants, every old text once, every title found ("without a creation time as missing" comes from an `it.each` name). None is a parse error. All are killed by a check that fails, apart from P1 and P2. The rows in `red-pass-ok.txt` pass on the old code for a good reason. `head.sum` and `src.patch` match in all four.

**5. Existing test lines.** 405, 386m and 386n change none. 424 changes:

- **On origin/next, the same six as before:** `private: true` in five mocks (`scrub-actions`, `scrub-delete`, `scrub-one-action`, `scrub-walk`, `helpers/scrub-advance-harness`) and `identity#1` to `identity#2` in `scrub-one-action`. All needed and right. They need the owner's own yes. `existing-lines.txt` shows the `scrub-actions` line in one line, the commit has it over three.
- **In files not on next yet:** `private: true` in `scrub-abort-listing` and `scrub-abort-lookup`, and the sentence about a fork in `scrub-hand-steps`. Needed and right. `existing-lines.txt` doesn't list them.

All commits are signed.
