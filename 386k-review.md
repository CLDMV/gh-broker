# #386 step 7A review, f05c48e337f140af77915bf8082c43e32e749482

Base 5b144543f121553f92a95666ec0f276bac063709, rows f98c051. By reading only; nothing was run.

**Verdict: accepted. No must-fix. Nothing gets past owner rule A or B.** One condition: don't release it without the second half of step 7 (the listing), see S1.

## Small, none blocks

- **S1. A returned issue whose old node id no longer resolves is skipped, not recorded.** Whether GitHub keeps the id through a transfer is still open (#404). If it doesn't, an issue that is home (after a lost answer, or after the person's own transfer) reads as "not found by GitHub", and the refusal names `retire`. No issue is lost and nothing wrong is recorded, but two sentences then promise too much: "Run abort again. It finds the issue there and goes on." and the commit's "the next call finds the issue in the old repo and records it". The design's listing covers this. Until it is in, the "not found" reason could say to look in the old repo before retiring.
- **S2. A refusal that isn't refundable never gets the hand steps.** A 403, or a GraphQL `FORBIDDEN`, spends the op and throws GitHub's raw error on every call, although the issue was just read in holding. The steps sit inside `if (this.isRefundable(err))`. The issue stays recorded and the others go first, so it is a missing text, not a lost issue. Fix: give the steps for that refusal too, without "refunded". Can be its own issue.
- **S3. A rate limit or a missing old repo, when the chain was halted or retired meanwhile.** The new save that restores `retry` runs before the refund and uses `resolveSentScope`. If that refuses, the caller reads "what this call did on GitHub is not recorded in it" although nothing was done there, and GitHub's error is hidden. For a halted chain the refund is lost as well; before, it was given. Fix: restore `retry` in the same save as the refund.
- **S4. A failed read ends with "To go on, retire the chain".** For a passing 502 the next step is only "run abort again". When every skipped issue is a failed read, leave the retire command out. The design asks for the command in general and the new row expects it, so that row would change.
- **S5. GitHub's error text goes unescaped into the numbered steps and the skip list.** A line break in it would look like a step. `escapeText(errMessage(err))` in both. The other refusals of the service are raw too.
- **S6. `isRateLimit` now also covers a rate limit in a GraphQL answer, and four other callers use it.** A restore or a secret grant that meets one now stops instead of recording the item as failed. That is right, but the commit text doesn't say it.
- **S7. The section in `abort` still sorts `pending`,** though the order is now decided only by `nextToReturn`. Drop the sort.
- **S8. Rows missing:** a malformed `landedNode`; a 403 on the second send; two skipped issues named in one refusal.

## The questions

1. **Lost or skipped.** The chain ends only when no record is `in-holding`.

| Issue | What happens |
|---|---|
| refused | goes last and takes turns with other refused ones; hand steps from the second refusal (not for a 403, S2) |
| unanswered | stays in `retry`, read before it is sent again |
| already back, or back under another number | recorded without a transfer or budget, also when the budget is 0 |
| gone, or in a third repo | skipped with its reason; the others go on; when only such ones are left, the call refuses and sends nothing |
| budget used up | refused before the save, nothing sent; `retry` is kept for the next session |
| rate limit | refunded, `retry` as it was before |
| old repo gone | refunded, `retry` as before, names `retire` |
| crash after the save, before the send | in `retry`; the read finds it in holding and it is sent |
| crash after the send, or a restart | in `retry`; read first |

2. **The double send.** A transfer moves the one issue, so there is no second copy. If the first arrives before the second is answered, the second fails, its op is refunded, the first stays spent, and the text says "when this call read it", which is true. What GitHub answers to the second is not documented. The last sentence depends on S1.
3. **`retry` and `landedNode`.** Parser and writer are in one commit. Missing ones load. A malformed one rejects the whole file as corrupt, like its neighbours; the place isn't named, because that is #400's part. An older broker ignores and drops both: it then sends without a read, as today.
4. **One function per rule.** "Where is it" is `sourcePlace`, shared with the adoption and `resolve`. "Which is next" is only in `nextToReturn` (S7 aside). Recording a return is only in `writeReturned`. `issue_transfer_back` asks another question (is it in holding), and `retire` lists from the record. `recordedNodes` rightly leaves `landedNode` out: that node can go out again.
5. **Refund.** Only for answers that prove nothing was written, by the unchanged `isRefundable`. A lost answer or a 5xx stays spent. The case of data and errors in one answer is as before this change.
6. **Texts, rows, files.** The retire command is quoted. Each row reaches its code. The four rows that pass on the old code are the four listed. The seven mutants' old texts occur once each and their titles match rows. `head.sum` and `src.patch` match. No new cast or `!` in `src/scrub`. No existing test line changed, and I found none that should go red. Both commits are signed and neutral. Not in the targeted list although they import the service or `github.ts`: `scrub-unknown-refusals`, `scrub-session-status-outcomes`, `scrub-rest-routes`, `scrub-owner-list`, `scrub-waive-phase`; I expect no change there.

## The three heads

- 386i 6dd481946bf9a98a3e52aa975b7a84229a747c29: my accepted commits plus the test fix (two lines in `scrub-adoption-rival`, a comment and the holding id). Fine.
- 386j 5b144543f121553f92a95666ec0f276bac063709: all 11 commits identical to the accepted f559f88.
- 486 409a88a65b44af674736bf6a677872d56a699225: all 5 commits identical to the accepted c7aae59.

---

# Second round, 8bb3dc0a1945a416f5fb590f3fc672736bf71413 (since f05c48e)

**Verdict: accepted, no must-fix.** By reading only. S2 to S8 are done; S1 is the listing half (386l-review.md).

- **`refundBudget`:** the new last argument is optional, and only `abort` passes it. The other 18 calls are unchanged, and without it the save is the same as before. The retry list and the refund are now one save, which doesn't stop at a halt, so a halted chain gets its op back and the caller sees GitHub's error.
- **403 and `FORBIDDEN`:** the hand steps are printed only after a read put the issue in holding, the op stays spent, and the text doesn't say "refunded". A rate-limit 403 is excluded. On a first try GitHub's error comes through as before.
- **Failed reads only:** no retire command. One issue that is gone or in a third repo brings it back.
- **Escaping:** in the steps and in the skip list. The plain "failed (…), refunded" line is still raw, as it was.
- **Sort:** gone; `find` doesn't need it.
- **Files:** 9 mutants, each old text once, titles match rows. Five rows pass on the old code and five are listed. `head.sum` matches, and `src.patch` is the diff from 5b14454. The three changed rows are this PR's own, no older test line changed. No new cast. Commits signed and neutral; the text now names the GraphQL rate limit.
