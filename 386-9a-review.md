# #386 step 9a: review

- A: b1f22c33e9c4dc0a019fdca6c459a7552cdc8766 (`--adopted --reason`), on 424 c8d19e899116c35d33f93f708d15812ec122e9be
- B: e32bc6eca97d5f279932dc0c63c3ee97363e19e5 (`--gone`), on A

Read only, nothing was run. **Not accepted yet: two must-fixes in A, three in B.** Nothing found gets past rule A or B of the scrub rules.

# A

## Must fix, blocks the merge

**M1. A batch delete can be approved without the record being shown.** `batchReserve` reads the state once, before its loop over the items, and takes the "recorded by root" text from that old read. The save at the end reads the state again but doesn't rebuild the text.

1. A batch delete reserve starts. The chain has no root record. Its GitHub reads run.
2. Root saves `--adopted --reason`. There is no reservation or grant yet, so nothing is voided.
3. The batch saves its reservation and shows the list without the record.
4. The person enters the code. The grant is newer than the record.
5. The check in `sendDelete` sees an older record and lets the delete through.

The person never saw the reason. The single reserve is right: it builds the lines from the state in its save. Fix: do the same in the batch's save. Row: a record written while the batch's reads run, then the text of the reserve.

**M2. `tmp/pod/run-stages.sh` can't run.** It needs `src-7b.patch`, which isn't there, so it stops at once. It also still has the 7B stage. Same fault as in 424's first round.

## Should fix

- **S1. Contradicting evidence isn't shown.** With a reason:
  - When the listing has exactly one issue that fits, and it is not the named one, only "not among the issues of that second" is stored. Name the issue that does fit.
  - Without a creation time the function returns before it looks for other pending records.
  - `unchecked` is stored, but nothing prints it. Print it after the command and in the delete approval, or root and the approver can't know what was skipped.
- **S2. The time of the record** is `d.now()`. The approvals use the store's clock (`effectiveNow`), and the design says the record should too. If the system clock was set back, a record made after a draw took its item can look older than the grant, and then the delete goes out. Rare; one call fixes it.
- **S3. `recordedByRoot`** in `session_status` and in `finish`'s result is a camelCase public name. Nest it, for example `root: { records: [...] }`. Changes one expected value in each new test file.
- **S4.** The comment "One chain: the source repo's identity …" in `src/scrub/types.ts` now sits above the new interface instead of `ChainRecord`.

# B

## Must fix, blocks the merge

**M1. An unanswered `issue_transfer_back` isn't refused.** `docs/scrub.md` says a transfer without an answer, "of the walk or of `abort`", is refused. The code refuses only `pending:` and `retry` records. For a claim with the intent `transfer-back` it drops the claim and records the issue as lost, however young the claim is. The row "drops the unanswered claim" does it with a claim one second old.

1. `issue_transfer_back` for #4 saves its claim and sends the transfer.
2. Root runs `--gone`. The old node is no longer found, and the new repo's list doesn't show the issue yet.
3. #4 is saved as lost and the claim is dropped.
4. The issue lands in the new repo. If the call is still running, its save adds `transferred-back` next to the lost record. If the answer was lost, the walk finds an unknown issue on that number.

Nothing is deleted by this, but root has written off an issue that exists. Step 2 needs a short gap at GitHub, which I can't prove from the code. Fix: refuse while a claim on that number is younger than the 10 minutes `claimStale` uses, whatever its intent, and name the time. Use that same rule, not a second one. This doesn't need 9b.

**M2. The count of records without a place is too high, so an issue that turned up can be written off.** The refusal needs `found >= unplaced`. `unplaced` also counts:

- **every `pending:` record of that second, without looking where its issue is.** It may never have left the old repo;
- **every record without a creation time** whose node isn't found, although its second is unknown.

Sequence:

1. #4 and #5 were created in the same second. #4 is in holding. The transfer of #5 got no answer, and #5 is still in the old repo.
2. Someone moves #4 out of holding and back by hand, and it gets a new node id.
3. Root runs `--gone` for #4. The search finds the new #4: one candidate.
4. #5 counts as well, so `unplaced` is 2, and the command records #4 as lost.

Fix: count a `pending:` record only when its source node isn't found, and only records known to be of that second. `mayBeOf` is right where counting more means refusing. Here counting more means allowing. Add a row for each.

**M3. The pod script can't run,** as in A. Also, `red-pass-ok.txt` is empty, but the row "takes no a reason for --not-transferred" already passes on A, so the red stage would fail. List it, or drop it here since A has the same row.

## Should fix

- **S1.** When one candidate could be either of two missing issues, the command goes through and says nothing. Print the candidates, so root sees that one of the two exists.
- **S2. An issue in another repo:** the refusal says to move it into holding "then go on". If GitHub gives it a new id there (still open in #404), the record points to nothing: `--gone` refuses because it turned up, `--adopted` only takes `pending:` records, and only `retire` is left. Say so in the text, or make it a point of 9b.
- **S3. `retry` after the delete:** the refusal says to run `abort` again, which isn't possible once the delete is confirmed. Name only `retire` then.
- **S4. The `resume --after-squat` text** says "if not, retire the chain" and then "If it isn't there: …" with two other ways. Put `retire` last. The repo name in its first two commands isn't quoted; in the new one it is.
- **S5. `docs/scrub.md`:** "one whose original the delete took before it was rebuilt" is wrong. It is an issue that was rebuilt and whose original is missing from holding.
- **S6.** With an archive from this scrub, a missing original isn't lost: `holding_delete` records it by itself. `--gone` should point there.

# The questions

**1. Can root write off an issue that still exists?**

| Case | Answer |
|---|---|
| In holding, the old, the new or a third repo, node found | refused |
| Repo renamed | the list is compared by repo id, so it is still searched |
| List capped, partial or failed | refused |
| Unanswered transfer out, or `abort`'s | refused |
| Unanswered transfer back | **yes, B M1** |
| Turned up under a new id | refused, except **B M2** |
| Moved to a repo the token can't see | yes. GitHub answers as for a deleted issue, so this rests on root's word |
| Creation time changes on a transfer | the search by second would miss it. Open in #404, to settle before B is released |
| The daemon saves during the command | the save is refused |

**2. Can `--adopted` name a wrong issue?** One already recorded in any chain, one that came only from other repos, one outside holding and a pull request are all refused. A foreign issue with a hidden source goes through on root's word, as designed. See A S1 for what isn't shown.

**3. Are earlier approvals void?**

| Approval | Result |
|---|---|
| Single or batch, waiting for its code | voided |
| Ready batch item | dropped, other repos' items stay |
| Item already drawn, also when put back | refused at the save before the delete (but see A S2) |
| Code entered, not yet used | the command refuses until the reservation expires |
| Running session | it holds no delete approval of its own |
| Batch reserve still reading | **not covered, A M1** |

The reason is escaped and at most 300 characters. It is in every single delete approval, and in batch ones except for A M1.

**4. No creation time:** B refuses and names `retire`, which works. A accepts it with a reason. 9b's leftovers: the open `transfers` entry is unsafe to leave out for the transfer back (B M1). The others are only gaps.

**5. Is A complete alone?** Yes, once M1 is fixed. It names no `--gone`. B needs only A.

**6. The refactor:** `resolve`, `retire`, `resume` and `waive` find and save the chain as before, with the same messages. Finding, saving and voiding are each in one place. `show-snapshot` keeps its own search, which answers another question.

**7. Files.** 16 mutants each, every old text once, titles exist. None for M1 in A, or for M1 and M2 in B. `head.sum` and `src.patch` match in both. No test file that exists on origin/next changed; `scrub-retire-strand` is new there. New commands quote the repo and node. No new cast or `!` in the source by grep; `casts.mjs` not run. Signed commits, proper subjects, no attribution. All say `Refs #386`, which is right.

# Second round

386m `e0300202c21266261c222939a9fc51ea5342f822`, 386n `805752dc71eae8879b1adbf281ebfbf478385770`, both on 424 `61e51807ee982fe360db4481c6e94b42b444327b`. Read only, nothing was run.

No way past rule A or B. No must-fix in either branch. All must-fixes and should-fixes of the first round are in.

**386n, should-fix (doesn't block, can be its own issue).** With fewer candidates than missing records, `--gone` goes through and prints the candidates only after the save. There is no undo, and the next delete approval shows only "written off as lost" with the reason. Smallest change: keep the candidates in the `lost` record as `unchecked`, as `confirmed` does, and let `rootRecords` add `uncheckedNote`. The approval then shows what could still be the issue.

**1. Order of record and delete.** I found no order in which a record goes unseen and the delete goes out.

| Root saves | Result |
|---|---|
| Before the reserve's save | listed, single and batch, because the save's own state is read |
| While the reservation waits | voided |
| While the code is being used | the command refuses |
| After the grant, item ready | dropped |
| After the item was drawn, before the delete's save | refused by time, equal times too |

A single reservation can be dated up to 30 s ahead. That leaves no gap, since it is voided while it waits.

**2. "Missing".** Only this record, and records known to be of that second whose source or node isn't found, count. Undated ones never do. One existing issue can still be written off when two are missing and one candidate is there: GitHub can't say whose it is, and 386.md accepts that. A truly lost issue stays refused when it has no creation time, or when a candidate that isn't its own (hidden source, or left over from another record) equals the count. `retire` is the way out and is named.

**3. `resolve <chain> claim`, then `--gone`.** Acceptable as root's two deliberate steps, no change. The refusal gives the time to wait for and doesn't suggest clearing the claim, and the broker's own text says to clear one only when its holder is gone for good. The worst case is an issue recorded as lost that then arrives in the recreated repo; the original is already deleted by then, so no repo delete depends on it. Going by the last sent request needs a time nothing stores today; that is #383's `transfers` in 9b.

**4. The store's clock.** Right. With 396e at `23e60ff286fea242b3ab48e3eef37df34285b218`, `import --clock` lowers the recorded time, but `atTheClock` doesn't touch `lost` or `confirmed`. A record dated ahead then refuses every delete of that repo until its date. It fails safe. Whichever of the two lands second must set those `at` values to now, with a row.

**5. The rest.** `root.records` is in the answers, rows and docs; `recordedByRoot` is gone. 22 mutants each, every old text once, every title found ("without a creation time as missing" comes from an `it.each` name). `head.sum` and `src.patch` match.

**386n final head** `970e159294862fa8fd9cb3ab19cd5f91530bb9ef`: the should-fix above is in, confirmed. `head.sum`, `src.patch` (against 424) and the 22 mutants match.
