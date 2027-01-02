# Latest heads: short check of differences

By reading only. No test was run by me. The earlier rounds are below.

- **385b `93619817fe0de324e251387a4772185cc557fbfc`: ACCEPTED.** On 386l `102b1d3`. The row names the exact place for each way, and the texts match `service.ts` 5915. The other commits are unchanged. The conflict in `saveOrRefund` is resolved correctly: `unreadRefusal` stays around the text, so a state file that is gone for a moment is still tried a second time, and `written` still picks "started" and gives nothing back. The section may run twice; `relied` is then just set again.
- **385a `ee6b48c945f7f3cc1294d20bdef29c23cb28bbb7`: ACCEPTED.** On 494 `7809840`. The eight earlier commits are unchanged. `archived: false` is gone and the fake's defaults still answer it. The row fix is right: using a code starts the pause, and `reserve` refuses during it before it looks at the stops. The row sets `cooldownUntilMs: 0`, as other tests do. The refusal it checks is unchanged.
- **397e `1c0c290b056db89fc3e28171d140f242d49c8fb2`: ACCEPTED for the last commit.** `chainOver` is the same condition (finished or aborted). The two commits before it are unchanged by the move; I did not review their content.

`tmp/pod/existing-lines.txt` of 385a is out of date: it still lists `fake-github.mts` 1110 (`archived: false`). Make it again before it goes to the user. The sorting of the added lines below still holds, apart from that line.

---

# #385 pull requests 1 and 2: check of the fixes

By reading only. No test was run. Line numbers are from the two heads. The earlier review is below.

## 385a: `f902f256b1e1f40ee39467e01891e8039ddcf102`: ACCEPTED

- The must-fix is solved: `scrub-start-read` 72 and `scrub-clock` 157 now have `stops`.
- The should-fix is solved: `readStops` shows GitHub's status, or the error's own text, escaped.
- `answerStatus` and `errMessage` moved to `src/core/verbs/scrub/rest.ts`, and `narrow.ts` passes them on. They behave the same, and core imports nothing from outside.
- I compared the texts the new rows expect with the code and found no wrong one.

Its added lines still need the user's yes (see below).

## 385b: `bebe1e050c48474aff6863bef7ef143fe0496513`: NOT accepted

**Must fix: one more row that can't pass.** `tests/scrub-labels-kept.test.vitest.mts`, "names that differ only in case are not equal, and are named", case "out".

- It expects `rename it by hand in [^ ]+ to "Bug"`, so a place without spaces.
- On the way out the code (`service.ts` 5915) says `in <holding repo> (once no other repo's issues there carry it) to "Bug"`.
- Fix: put the exact place into the table, one text per way. The code is right. "back" and "abort" match.

I found no other row like it. For the rows that go through a whole abort I followed the main path, not every write.

**The code is fine:**

- The must-fix is solved by one function, `counted()`. It gives the op back only when nothing was created, and says so, or says why it couldn't. After a creation it says the op stays spent.
- The should-fix is solved: the save goes through `saveOrRefund`. With `written` it never gives the op back. The other two callers (snapshot, `holding_delete`) don't pass it and behave as before.
- No op is given back although GitHub changed something.
- An op can still stay counted without a word in two cases, both as on next today. First, a create that ends in a 5xx, a time limit or a 403 passes on GitHub's error alone. Second, the session has ended or the chain is gone by the time of the save. Minor, not for this pull request.

## When the two meet, new since the last review

- `src/scrub/narrow.ts` now conflicts. **Keep `secondOf` and drop `errMessage`**: 385a moved it and passes it on from the same file. Taking 385a's side whole loses `secondOf`; keeping all of 385b's side declares `errMessage` twice.
- `service.ts` has a fifth conflict, in `saveOrRefund` (it also appears between 494 and 385b alone). Keep 494's `unreadRefusal(read, …)` around 385b's `unusableState(read, texts.written === undefined ? "unsent" : "started")`.
- The other four are the ones listed below.

## The added lines and the approved rule

**No line is covered yet.** Condition 5 wants the builder to have seen each failure, and both lists say "Checked by reading only, not run".

**Covered once a run has shown the failure:**

- 385a: `fake-github.mts` 811 (`immutable: false`).
- 385b: `issueMarks` in `scrub-advance-harness` 162, `scrub-restore-harness` 176, `scrub-actions` 204, `scrub-batch-harness` 148, `scrub-delete` 120, `scrub-one-action` 253, `scrub-walk` 176.

**For the user:**

- 385a, the twelve `stops:` lines: `format: "sha1"` isn't one of the allowed values (3). They are `scrub-advance-open-harness` 55, `scrub-actions` 62, `scrub-batch-harness` 62, `scrub-batch` 74, `scrub-clock` 157, `scrub-delete` 61, `scrub-one-action` 61, `scrub-open` 67, `scrub-otp-busy-delete` 58, `scrub-otp-busy` 55, `scrub-reservations` 74, `scrub-start-read` 72.
- 385a, `fake-github.mts` 940: checks only the first part of the path (4), and `sha1` again (3).
- 385a, `scrub-help-arguments` 85: an argument, not an answer (2).
- 385b, `fake-github.mts` 1187: a count above zero (3). 1188, `milestone: null`: the fake's issues can have a milestone (3).
- 385b, `scrub-e2e.mts` 219 and 220: a new step and a condition (2, 4).
- 385b, `scrub-refund-words` 187: checks refusals by pattern, not exact text (6). I see no harm.

**Better removed: 385a, `fake-github.mts` 1110 (`archived: false`).** The fake already answers `archived: false`: it fills in every required field of GitHub's repo description, and `archived` is one. The list says the read fails without the line, and that isn't so (5). I had this line under "fits by content" last time, which was wrong.

---

# Earlier review, of `b1491f6` and `6bac809`

# #385 pull requests 1 and 2 on the current code

By reading only. No test was run. Line numbers are from the two heads.

## 385a: `b1491f6c051d24b2d025a465504198b2fefe1aef`: NOT accepted

**Must fix: two existing tests should now fail.** Their stand-ins return a destruction set without `stops`, so `reserve` refuses with "The stops of example-org/repo could not be read".

- `tests/scrub-start-read.test.vitest.mts` 84: the reserve at 326 throws, before what the row checks.
- `tests/scrub-clock.test.vitest.mts` 164: the second `reserve` of the first row expects success.

Both came to next after the old base. Fix: add `stops` to each `READ_SET`, as in the start-link file. These lines need the user's yes (see below).

**Should fix.** `src/core/verbs/scrub/destruction.ts`, the `catch` in `readStops`: a time limit becomes "(no answer)". The new text of the request limit (which request, how long, which setting) is lost. Use the error's own text, escaped, when it has no status.

The rest is fine. The time limit applies. The six commits are unchanged except for context and the new fixture commit.

## 385b: `6bac8091a157ebdff633730752ebe45ea23571d3`: NOT accepted

**Must fix: two refusals don't say what happened to the op.** `src/scrub/service.ts` 5850 and 5877 throw away the answer of `refundBudget`. Since #401 it never throws: it returns "the op is refunded", or why it isn't.

- Case: the holding milestone is in use, nothing was created, and the disk is full. The refund fails, the op stays counted, and nobody is told.
- Fix: put the returned words into both messages, and "so the op stays spent" when something was created. Add rows for a refund that is saved and one that isn't.

**Should fix.** Line 5854: `mustRead()` runs after the op is counted. If the state can't be read there, the call ends with no refund, though GitHub may be unchanged.

The rest is fine. The new reads and the date change carry the time limit. Marks are read before anything is spent. "Rate limit?" and "lacks a mark?" are each decided once.

## When the two meet

Only `src/scrub/service.ts` conflicts, in four places: `savingAfter`, the save after `abort`, after `settings_restore`, and after `secret_access`. All four come from the bases (494 and 386l). The two bases alone give exactly the same four, and none has a line of 385a or 385b.

Keep both sides there: `savingAnswer` from 494 around 386l's `writeReturned`, `saveRestore` and `save()`. Taking 386l's side loses the second save, and taking 494's loses 386l's rules.

Neither rule gets lost: the stops act at reserve, open and delete, the marks at moves. The test files merge without a conflict. 494's new `scrub-save-again` test does a transfer, and gets its `issueMarks` from 385b's line in `scrub-batch-harness.mts`.

## Added lines the approved rule does NOT cover

**Clearly not:**

- `tests/helpers/fake-github.mts` 1187 (385b), `labels`: a count above zero, in the answer to every issue read (2, 3).
- `tests/helpers/scrub-e2e.mts` 219-220 (385b): a new step and a condition (2, 4).
- `tests/scrub-help-arguments.test.vitest.mts` 85 (385a): an argument, not an answer (2, 3).
- `tests/helpers/fake-github.mts` 940 (385a): checks only the first part of the path (4), and `sha1` isn't "none" (3).
- `tests/scrub-batch.test.vitest.mts` 157 (385b): the test never asks; only the type check needs it (5).

**In doubt, so not:**

- All ten `stops:` lines (385a), and the two missing ones: `format: "sha1"` isn't one of the allowed values (3).
- `fake-github.mts` 1188 (385b), `milestone: null`: the fake's issues can have a milestone (3).
- The other eight `issueMarks` lines (385b), **`scrub-refund-words` 187 included**: the content fits, but nobody saw the failure (5), and I found no list with file, number and text (8). Refund-words also checks refusals by pattern, not exact text (6). A marks refusal can't match those, so I see no harm.

**Fits by content, only 5 and 8 open:** `fake-github.mts` 811 and 1110 (385a). `scrub-start-link` isn't on origin/next, so the rule doesn't apply.

## The try-outs

**385b fits try 2.**

- A move is refused before anything is spent when the other side lacks a label or the milestone, or when they can't be read. This holds for the way out, the way back and `abort`.
- `holding_labels` changes the date of the milestone that is there and never creates a second one of that name. It refuses when issues use it or another repo of the scrub still needs the old date.
- Names are compared exactly for a move, so a different spelling is refused, not lost.

Try 10 in `answers.txt` is about workflows and fork approval. It says nothing about labels or milestones, so it neither supports nor contradicts 385b. The 422 is in try 2.
