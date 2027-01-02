# #385 pull request 2, part B: review 4

Commit: `2c280a54e7f876d28d3851a5d32614d86fd6d5d5` (rows `68dc782`), on `d99bb05b9118e16d56eecdee241f60e26f98dc36`, the round is `e731405..2c280a5`. By reading only; no test was run.

**Verdict: accepted. No must-fix, no should-fix.** Try 2 still has to be in before the merge, as the design says.

## The questions

- **The must-fix is gone.** `unread` is set at the stop and at every failed read of an issue's marks or place. In the case of review 3, A stays `in-holding`, and the old repo isn't searched.
- **More than ten that can't be moved: no dead end.** Each refusal names ten with what to do for each, and the next call names the next ten. One created or renamed label usually frees all of them, and taking the label off works for each one. The lost ones aren't in the remembered order, so every call looks at them first. The refusal therefore also names `scrub retire`, for the case that nobody wants to fix the rest. With exactly ten others, a lost issue that comes last needs one more call, then it is looked up.
- **The place in memory.**
  - After a restart the next call starts at the top, skips the same ten once more, and the one after it goes on. Nothing is lost or counted twice.
  - Two calls at once start from the same place, and the later one's order stays. That costs a repeated look at most.
  - The map is never emptied. It holds one list of ids per chain that ever stopped at the limit, until the restart. That is small and does no harm, because the nonce is the chain's own.
  - `retry` has its old meaning back, so the point about #405 is settled.
- **The flag for the GraphQL limit is right.** "Is this a rate limit?" is still answered in one place, `isRateLimit`. The flag only carries what the read saw. "May this be refunded?" is a different question, and for a failed node read the answer must stay no, because the earlier write may have landed. With `graphqlErrors` on the error, `isRefundable` would have said yes.
- **The rebase.** Nothing of 386l is lost. Every line it added is there, except the two that `nextToReturn`'s new second argument changed. `inOldRepo`, `rivalChains`, `pendingAt` and the command are as in 386l, and both halves of the docs conflict are in. Its two test files are in the pod's list.
- **Rows and files.** The new rows reach the code, and the rate-limit rows now go through the real read. Each of the 16 mutants changes exactly one line. `head.sum`, `src.patch` (against `d99bb05`) and `round.patch` (against `e731405`) match. `casts.mjs` is clean. `existing-lines.sh` shows 12 added lines and none changed. All eight commits are signed, without attribution.

## Small, no new round needed

- `service.ts` 642-646: the comment "Last reserve-refusal audit per connection" now stands above `abortSkipped` instead of `refusalAudits`.
- The comment above `nextToReturn` still says the ones not in `retry` go first "with no read". Their labels are read now, and the ones already passed go last.
- Remove a chain's entry from `abortSkipped` when the abort ends.
- Worth a look during the tries: whether GitHub's type for the used-up limit is always `RATE_LIMITED`. I believe I have seen `RATE_LIMIT` too, but couldn't check it here. The whole broker knows only the first. A miss costs ten skipped issues in this call and nothing else.

---

# #385 pull request 2, part B: review 3

Commit: `32ac0cc1f4b23929663780199dcc7b636c3c574a` (rows `a3e9573`), since `ffc2f27`. By reading only; no test was run.

**Verdict: not accepted. One must-fix, two lines.** The must-fix and the should-fixes of review 2 are done. Try 2 still has to be in before the merge.

## Must fix

### 1. Stopping early lets the search for lost issues record the wrong one as returned

`src/scrub/service.ts` 4851 (`break`), 4843-4846 (a failed read of an issue's marks), 4884-4896 (the search).

The search matches lost records with issues in the old repo by counting both for one second. That is only right when every issue still open was looked at. `unread` exists for that: one failed read puts the search off. The new stop doesn't set it, and neither does a failed read inside `movable`.

- **Case.** Issues A and B were created in the same second; both are in `retry`. A was deleted in holding. B was moved back by hand and has a new id. `retry` is A, then ten issues that lack a label, then B. The call finds A lost, skips ten and stops before B. The old repo has one fitting issue (B's), and there is one lost record (A). They match, so A is written down as `returned` with B's issue.
- **Result.** A is gone but counts as returned, and nobody is told. B can't be matched afterwards, because its issue is taken, so it ends in "retire". Without the stop both are lost, two records face one issue, and it refuses, as it should.
- The same happens when B is not in `retry` and reading its labels fails. That came in with the second round, and I missed it there.
- **Fix.** Set `unread = true` when the loop over `retry` or `fresh` stops at the limit, and when a read in `movable` failed. The lost ones then wait, with the text there is today.
- **But they must get their turn.** With more than ten skipped issues every call stops at the limit, so the search would never run. When nothing else can be picked, say in the refusal that the lost ones are looked up once ten or fewer others are left to skip.
- **Rows.** The case above, and the one with the failed read.

## Should fix

### 2. A rate limit on the read of one issue usually isn't recognised

`readIssueNode` (`src/scrub/github.ts` 1336-1348) throws a plain error for GraphQL errors and keeps neither the type nor a status. GitHub answers a used-up GraphQL limit with status 200 and `RATE_LIMITED`. `isRateLimit` needs one of the two, so it says no. The call skips ten issues and moves them to the end of `retry`. The row passes because its fake throws a 429.

It is bounded at ten and nothing is lost, so it isn't a must-fix. **Fix.** Put the `graphqlErrors` on that error when one is `RATE_LIMITED`, and let the row use that form. A 429 or a rate-limit 403 does stop the call.

### 3. `retry` now also holds issues that were never sent

Up to now it meant "sent back, no success". In the code of this commit nothing counts it, so nothing breaks here. But review 1 of #405 asks that the approval text count `retry` as "not confirmed". With this change it would call hundreds of issues unconfirmed that are plainly in holding. **Fix.** Tell #405's builder. Or keep the skipped ids in a list of their own, which leaves the old meaning alone.

## Small

- When the read of the old repo fails while the labels are asked for, `halt` runs twice, and the text says "abort stopped and sent nothing: the labels of … could not be read (abort stopped and sent nothing: …)". Pass an error that is already `stopped` on unchanged.
- `skipped: { count, first }` doesn't say that it counts this call only; neither does `docs/scrub.md`, which says abort "names those it skipped". It names three. Say "skipped by this call, the first three named". Several lost issues in one group count as one.
- With only skipped issues left, the text always ends with "run abort again for the next ones", also when all ten were seen before.

## The questions

- **`retry` elsewhere.** The resend reads where the issue is before sending, so an issue that was never sent is handled right, and it gains the "do it by hand" text. `landedNode` isn't touched. `refundBudget` puts back the list as it was after the skipped ones were moved, so their order stays. For #405 see 3.
- **Everyone's turn.** Yes. 500 skipped and one good at the end: 50 calls refuse, spend nothing and move ten each, then the good one goes. Fewer than ten skipped ones are looked at again each time, which is cheap.
- **Way out from "only skipped ones left".** Yes: each refusal names ten with what to do for each, and the next call names the next ten. `retire` is named when an issue is gone or in another repo.
- **`queueOnce`.** Looking and saving happen without a pause between them, so nothing in the daemon gets in between. A command run by root is caught by the check before the write; the line is then kept and logged. At worst a line is there twice, never lost. If root changed or removed the line in `manual.md`, it comes back once with the next skip. That is right while the label is still missing. No existing function does this. `queue` is the closest, and it is reused.
- **Rows and files.** The rows reach the code, apart from 2. Each of the 12 mutants changes exactly one line. `head.sum`, `src.patch` and `round.patch` (against `ffc2f27`) match. `casts.mjs` is clean. `existing-lines.sh` shows 12 added lines and none changed. Both commits are signed, without attribution.

---

# #385 pull request 2, part B: review 2

Commit: `ffc2f2757b947f77ca75333c2b915d44f76796c8` (rows `3ee0db7`), since `f68b8b0`. By reading only; no test was run.

**Verdict: not accepted. One must-fix, in the new skipping.** The three must-fixes of review 1 are gone. Try 2 still has to be in before the merge, as the design says.

## Must fix

### 1. One abort call can now run through every issue, and writes the state file for each

`src/scrub/service.ts` 4788-4806 (`movable` and the loop over `fresh`).

- **Case.** 500 issues are in holding and the old repo's label `bug` was deleted or renamed. One `abort` call reads the marks and the label list and asks for the old repo's id, for each issue: about 1500 requests one after the other. It then refuses with 500 sentences. It also queues 500 lines for `manual.md`, and each one is a full write of the state file. The next call does all of it again. Three or four calls use up the hourly limit, and `manual.md` grows by 500 lines each time.
- **With some movable issues it adds up:** 100 that lack a label and 100 that don't make 100 calls, each of which first goes through the 100 skipped ones. That is about 10,000 lines.
- **A rate limit or an outage** counts as "can't be read, take the next one", so the call keeps sending requests for every issue left. GitHub asks clients to stop then.
- **Fix.**
  - Read the old repo's id, labels and milestones once per call, not once per issue.
  - Stop at a rate limit (`isRateLimit` exists) or any failure of those shared reads, and refuse. Skip only when the marks of that one issue can't be read; stop after a few of those in a row.
  - Write the `manual.md` line once per issue and text, not on every call.
  - Name the first ten or so issues in the refusal, then a count.
- **Row.** Three issues that lack the label, two calls: one read of the label list per call, and three lines in all. And: a rate limit on the first issue sends no second read.

## Should fix

### 2. A successful abort doesn't say what it skipped

`next.skipped` is used only when nothing could be picked. While other issues go back, the answer is just `returned: 2`. An issue whose marks can't be read isn't in `manual.md` either. **Fix.** Put `skipped` in the result.

### 3. A label in another case has no automatic way, and the texts name one that does nothing

`holding_labels` gives only milestones the exact spelling. Labels are still compared without case and passed over (5613). `restoreLabels` does the same.

- **Case.** Repo A has `bug`, repo B of the same scrub has `Bug`, or the holding repo still has `bug` from an earlier scrub. B's issues are refused with "rename it … Run holding_labels first". `holding_labels` answers `created: 0`. On the way back, GitHub's own `bug` in the new repo does the same with `settings_restore`.
- Nothing is lost, and one rename by hand solves it for all issues. But a rename in holding also renames the label on A's issues there, and A's way back then refuses.
- **Fix.** When the name is there in another case, say only "rename it by hand", and for the holding repo "after the other repo's issues are back". Renaming automatically isn't needed.

## Small

- The restore's failure is recorded as `the restore of milestones "v1" failed with 422 — waivable with restore_waive`. That is true, but it doesn't say that the date is the reason. The refusal on the way back does say it, with both dates. One more word here would save a look.
- `create()` still says "could not be created" when a change failed.

## The questions

- **Does a skipped issue stay?** Yes. It stays `in-holding` and isn't put in `retry`, so each call looks at it again first. The abort can't end while it is there: both places that write `aborted` need no `in-holding` record left. With only skipped ones left, the refusal names each one with its reason and the way out, and spends nothing. What is missing is 1 and 2.
- **A gone issue.** The failing call spends nothing in the end: `NOT_FOUND` gives the operation back. The issue stays in `retry`, which means "read it first". That is intended and is no unanswered record. The next call takes the others, then looks it up in the old repo. If it is nowhere, the refusal names `scrub retire`.
- **The exact spelling of a milestone** has the same protection as the date: no open or closed issue uses it, and no chain that still has issues to move has exactly that title and day in its snapshot. The one weak spot is a milestone that isn't in the other repo's snapshot, because it was added later. That repo's move is then refused, not lost. Labels aren't renamed at all.
- **The restore.** What is recorded is true. It can be waived by the agent (422), or fixed: change the date by hand and run `settings_restore` again, which counts it as applied and clears the failure. A waive alone doesn't let issues with that milestone move back; they need the date or have to lose the milestone.
- **Protected dates.** A halted chain keeps its phase, so it is included. A retired one is included while its records say `in-holding` or `rebuilt-pending`; the open and closed counts protect it as well. Issues stranded for good therefore keep that date blocked for the rest of the scrub. That is a refusal, not a loss, and right.
- **My point 7** (out and back writing to `manual.md`): **not needed for this pull request.** The refusal names the exact label or milestone and says to note it down, and nothing is lost without somebody taking it off. It would be a convenience. If it is added later, it needs the "once only" rule of 1.
- **Rows and files.** The rows reach the code. The second red stage checks three named rows, for points 1, 3 and 5. Each of the 8 mutants changes exactly one line. `head.sum`, `src.patch` and `round.patch` match the commits. `casts.mjs` is clean. `existing-lines.sh` still shows 12 added lines and none changed. The boundary test and `scrub-restore` are in the list now; `scrub-e2e` and a lint or build step still aren't. Both commits are signed, without attribution.

---

# #385 pull request 2, part B (labels and milestones): review

Commit: `f68b8b01ad73e265fcbafda7c90d0049bb02d0b9` (rows `f40c187`, base `a0a2119c57a7d4657816ed0c4a17e3fba236ecf1`). By reading only. No test was run, so what I say about test results comes from the code.

**Verdict: not accepted. Three must-fixes.** No security hole in released code found.

## Must fix

### 1. Abort gets stuck for good on an issue that is no longer there

`src/scrub/service.ts` 5931-5947, with `nextToReturn` (4781-4785) and `issueMarksOf` in `src/scrub/github.ts` (1412).

- **Case.** Issues 1, 2 and 3 are in holding. Somebody deletes issue 1 there, or its old node id stops resolving after a move by hand. `nextToReturn` picks 1 without reading it, because it isn't in `retry` yet.
- **Before this PR:** 1 was written to `retry`, the transfer failed with `NOT_FOUND`, and the budget was refunded. The next call took 2 and 3 first, then looked 1 up (`lost`, `inOldRepo`) and said what to do.
- **Now:** `issueMarks` throws `the issue is not there to read`. The old repo is there, so the catch rethrows. This happens before the section that writes `retry`, so every later abort picks 1 again and refuses again. Issues 2 and 3 never go back, and the lookup for lost issues is never reached.
- **The advice is wrong too:** the text only says the marks could not be read. There is no way out in it.
- **Fix.** Let `issueMarks` return `undefined` when GitHub proves there is no such node (`readIssueNode` already tells that apart from a failed read). Abort then goes on to the transfer as before. The way out keeps refusing. The way back already skips the check for a missing node (9196), so it can use the same answer. A failed read still refuses.
- **Row to add.** Two issues in holding, the first one gone: the second call returns the second issue. The `issueMarks` stand-in in the abort helpers always answers "no marks", so no present row can see this.

### 2. `src/core/verbs/scrub/marks.ts` breaks the core boundary test

Lines 20-21 import `../../../escape-text.ts` and `../../../scrub/narrow.ts`. `tests/core-boundary.test.vitest.mts` allows no import that leaves `src/core/`, and pins its list of exceptions as empty. Neither target is a pure re-export, so neither is let through. On the base, no file in `src/core` has such an import. That test must fail in CI; it isn't in the pod's list, so the pod run can't show it.

**Fix.** Move the file to `src/scrub/marks.ts`. Only `service.ts` and `github.ts` use it. Change the path in `run.sh` and add the boundary test to its list.

### 3. A label or milestone in another case may be lost without a word

`marks.ts` 29 (`sameName`), used by `lackedMarks`.

- **Case.** The issues carry `Bug`. The recreated repo has GitHub's own `bug` (`restoreLabels` counts that as restored). The check says "there" and the issue moves. If a transfer compares names exactly, `Bug` is gone from every such issue: no refusal, no line in `manual.md`. The same holds on the way out and in abort, and for a milestone `V1` / `v1`.
- **Nobody has tried it,** and the comment says so. Try 2 as written in `TRIES.md` doesn't try it either: it uses the same spelling on both sides. A row pins the unproven answer ("whatever the case of the names, so it moves").
- **Fix, one of two:**
  - Compare exactly before a move and refuse. The text then has to name the spelling that is there and say "rename it to `Bug`", because GitHub may refuse to create a second one that differs only in case. `holding_labels` and the restore may go on ignoring case for "don't create it twice".
  - Or add the case question to try 2 and merge only after it came out as assumed. The design lists this PR as waiting for try 2 anyway, so the rest of try 2 has to be in before the merge either way.
- **The day** has the same kind of assumption: a transfer compares name and date, and the code compares the first ten characters. GitHub sets the time of day itself, so I expect no harm. Put one dated milestone on both sides into try 2; today's steps have none.

## Should fix

### 4. The restore decides "same milestone" by title only, so the way out it is named for doesn't work

`restoreMilestones` (`service.ts` 8804-8811) counts a milestone as restored when the title is there. The way back then wants title and day.

- **Case.** The recreated repo has `v1` with another date, made by hand. The refusal says "Run settings_restore for labels and milestones, or create it there by hand". The restore says it is applied and changes nothing, and GitHub doesn't take a second `v1`.
- It isn't stuck: a person can change the date. But the text doesn't say that.
- **Fix.** Use `sameMilestone` in the restore and record a same-named one with another date as a failure that says "set its due date to …". In `requireMarks`, say "change its due date" when the name is there, and "create it" only when it isn't.

### 5. A chain in `moved-out` can still move issues, but its dates aren't protected

`service.ts` 5615-5617 looks only at chains in `snapshotted`. `issue_transfer_out` also runs in `moved-out`, for a late issue.

- **Case.** Repo A is in `moved-out`; nothing in holding uses its `v1` of January. Repo B's `holding_labels` sets it to February. A late issue of A with `v1` is then refused with "Create it there by hand", which isn't possible, because the name is taken. `holding_labels` doesn't run in that phase.
- If B's change falls between A's check and A's transfer, the milestone is lost quietly. That window is very small.
- **Fix.** Count `moved-out` too, and correct the doc sentence ("is still moving issues with it" is then true).

### 6. The refusal of `holding_labels` tells people to lose the milestone when waiting would keep it

Text at 5638. Two repos of one scrub that both have `v1.0` with different dates is an ordinary case. The text says to take it off the issues. Nothing would be lost by finishing the other repo first: once its issues are back, the milestone is unused and gets the new date. **Fix.** Name that way first, and give both dates in the text.

### 7. Only abort writes down what is taken off

Out and back also tell the agent to "note it down, take it off", but nothing is kept: the retaken snapshot and the archive are read after the label is gone. **Fix.** Pass the same `told` line there. Abort adds the same line again on every repeat; once is enough.

## Small

- `create()` says "could not be created" when a date change fails. Say "changed".
- `row = now.find(sameName)` looks at one row only. If GitHub keeps titles that differ in case apart, a used `V1` hides a free `v1`. It refuses, so nothing is lost.
- The new texts go through `escapeText`; the two older ones in the same function (`the label "${name}"`, `the milestone "${title}"`) don't.
- A changed milestone keeps its old description and its open or closed state. That matters only in the holding repo.

## The questions

1. **Quiet loss.** Out, back, abort and a retry all pass the check, and there is no fourth caller of the transfer. Left over: case (3), the small windows between check and move, and 5. More than 100 labels refuses. A rebuilt issue isn't transferred; `relink` puts its labels on and refuses missing ones.
2. **Stuck.** Abort, see 1. Renamed or deleted label, and a milestone without a date: a person with write access to that repo can create it, rename it or clear the date. The agent's scrub actions can't. 4 to 6 are about the texts.
3. **The PATCH.** Later phases, a halted chain and a retired scrub are safe while their issues are in holding: open and closed ones are counted, and the count is read again right before the write. Other scrubs are kept out by the lock. The gap is `moved-out` (5). A crash in between is safe to repeat. One operation is spent per call and given back when nothing was written. The permission is Issues read and write, which `docs/scrub.md` already asks for; nothing new.
4. **Reads.** A failed or short read refuses with nothing spent, on all three ways. It isn't one extra request but up to three per issue (marks, labels, milestones), and more when a list has over 100 entries, because such lists are read twice. An issue with neither costs one. For thousands of issues that is a noticeable share of the hourly limit. A limit hit in the check refuses and spends nothing, so it costs time only.
5. **If the assumption is false:** quiet loss for case (3). For the day, most likely a refusal.
6. **One function.** "Same label" is also decided in `restoreLabels` and in `relink` (both ignore case). "Same milestone" is also decided in `restoreMilestones` and `relink` (exact title, no date). The restore should use the new functions (4). `relink` picks by the title the agent gives, which is another question.
7. **Rows and files.** The rows reach the code. Each of the seven mutants changes exactly one line. `head.sum` and `src.patch` match the commit. `casts.mjs` is clean. Existing test files: 12 lines added, none changed. Both commits are signed, with proper subjects and no attribution. The pod run lacks the boundary test, `scrub-e2e` and `scrub-restore`, and has no lint or build step, though helpers of both test files changed.
