# #536 piece 4b: `finish` waits until what is back has been searched

Read: `6cb985a1`, `be7082be`, `b439fe8c` on `a700ce41`, in `tmp/worktree/search-finish`. By reading only, no test was run. Line numbers are of `src/scrub/service.ts` at `b439fe8c`.

**Not accepted at `b439fe8c71c1d3947ddf3a3952e6686ea5bf8d67`: four must-fixes.** The check itself is right: it stands after the look, it uses the place, node and list in force, and a result from before the return doesn't count.

## Must-fixes

### M1. A lookup that never succeeds blocks `finish` for good (question 1)

`findLanded` (10845 on) skips every failed match and every failed read alike, and leaves no trace. `finish` then says "call issue_search until all are searched", and `issue_search` says "1 can't be looked up". The two texts send the agent in a circle.

- `resolve … --gone --reason` doesn't end it. `resolveGone` in `src/cli/scrub.ts` takes only `in-holding` and `rebuilt-pending` records; a `transferred-back` or `rebuilt` one gets "there is no record of issue node … in the holding repo". For a `rebuilt-pending` one it speaks about the original in holding and only turns the record into `rebuilt`, which is still searched. The refusal doesn't name it either. Only `retire` is left.
- The same facts are treated the other way where the node is known: `entryAfter` records "GitHub shows no issue there" and "the issue isn't in the repo it should be in" as `unreadable`, which doesn't block and is named in `finish`, `session_status` and `manual.md`.

**Smallest right way out: the lookup records the same `unreadable` for the same facts.** GitHub answers "missing" (`unread.why === "missing"`), or the answer is another repo's issue or one of another second: save `unreadable` with its reason and without a node (`SearchMark.node` optional; `resultFor` compares it already). This is the broker's finding from GitHub's answer, not the agent's word, and no new command is needed. The lookup still runs on every call, and once a node is found the mark no longer fits, so the issue is searched. A read that failed for any other reason (limit, token, forbidden, no answer) records nothing and still blocks; `issue_search` should then say why the lookup failed, as `Paused` does for the others.

A root command (`waive <chain> search <number>`, like the one for a lock) would work too, but is larger, and makes the owner decide something GitHub already answered.

An empty `createdAt` belongs here: `""` isn't `undefined`, so `secondOf("")` throws, which reads as a failed read on every call. Use `recordSecond(record)`, the function that already answers "does this record have a time". An unreadable time counts as none.

Rows:
1. The number isn't there: `issue_search` names issue 1 as unreadable, `finish` goes through, and its answer and `manual.md` name it.
2. The same for another repo and for another second. This changes two cases of the new test "stays unsearched on …"; the failed read stays as it is.
3. After row 1 the lookup finds the node: the issue is searched, and the unreadable mark no longer counts.
4. A limit or no answer: `finish` still refuses, and `issue_search` gives the reason.
5. `createdAt: ""` is looked up like a missing one.

### M2. A list that isn't approved traps the scrub at this head (question 3)

It isn't so that nothing can send a list. `issue_search` with `words` is open from `snapshotted` on, and the docs tell the agent to send it there. Every list gets `approved: null`, and nothing in `src` sets it to anything else. Before the chain's own delete such a list is in force; after it `wordsInForce` gives nothing. So the normal order (send, search, delete, recreate, walk) ends in `finish` refusing, with only root's `retire` left. An empty list with a reason is caught as well. The refusal names no way out, and the one in `issue_search` (a continuation with a code) doesn't approve anything yet.

**Fix: move the four lines of this refusal, and their row, into piece 8**, which brings the approval. Until then a chain whose list isn't approved finishes as one without a list does, as 536.md already says for 4a and 4b. Piece 8's list gets two rows:
- `finish` refuses while the list isn't approved, and names the way in the same words as `issue_search` (one text, used by both).
- In `actions-on`, a continuation approves the list, and `issue_search` and `finish` then go through.

Row for 4b: a list sent before the delete and never approved doesn't stop `finish`. The present row "is refused while the list isn't approved" moves to piece 8.

If you would rather keep the refusal because all pieces ship together, that is your call, but then the statement "no state in between may trap a scrub" isn't true at this head.

### M3. `landedFor`'s fallback can now pin an issue in the holding repo (question 4)

`landedNode` has one reader: `relink` with `pin` (12257). Every other use takes `landedNumber`: `relink`'s type, labels, milestone, state and lock, the sub-issue's child (read by number, its `id` used), and `issue_edit`. For those the fallback does nothing.

For `pin`:
- **Moved back:** harmless. The old id leads to the same issue or to nothing, never to another one. An existing row (`scrub-walk`, "the landed node") uses it.
- **Rebuilt:** wrong. The key is the **original's** node, which lies in holding until `holding_delete`. Before this piece, `rebuilt[…] === ""` gave `""` and the pin failed. `landedNodeOf` turns `""` into `undefined`, so the key now steps in: the original in holding gets pinned, and the answer says `applied: true` for the copy.

**Fix:** no fallback for a rebuilt record. `pin` then refuses before the spend and says that GitHub's id of the issue isn't on record. Better, and small: let `pin` use the same one-issue lookup as `findLanded`, so that it works without a word list too.

Row: rebuilt with `""` stored, the original in holding, `pinned: true` in the snapshot: `pinIssue` is never called with the original's node, and no budget is spent.

### M4. The `manual.md` lines can send the owner to the wrong issue

`backLines` names the original number: "Issue #1 is back and holds a listed word in: comment. Look at it before you make the repo public." After an accepted shift, issue 1 is `#2` in the new repo, and `#1` there is somebody else's. The owner looks at `#1`, finds nothing and makes the repo public. This line is the only thing that stands between a hit and that step, because a hit doesn't block.

**Fix:** name the landed number where it differs: "Issue #1 (now #2) is back and …". The records have `landedNumber`. The results of `finish` and `session_status` may stay by original number, as `issue_search` does.

Row: landed on another number with a hit, and one that can't be read: both lines name the new number.

## Question 2: can number and repo alone find the wrong issue?

No, not with the numbers on record. `landedNumber` is written only after the issue has landed: from GitHub's answer to the move or the create, from an adoption that was proven (marker and author, or the transfer's source), or from a halt that holds such an answer. The repo's id is checked too. GitHub gives a number out once; the code relies on that elsewhere (a deleted issue "keeps its place", 410). Somebody else's issue can take a number *before* ours lands, but then ours lands on another one, and that one is recorded.

So the second is an additional check, not the proof, and a rebuilt issue needs no marker check here. That reasoning belongs in the comment at `createdAt`, which now says only that a rebuilt issue has a time of its own. No row needed.

I didn't confirm GitHub's rule on numbers against its documentation; I took it from how the code already treats a deleted number.

## Smaller, not blocking

- **S1. Time.** `findLanded` runs before the minute starts and reads one issue after another. An old state with some hundred returned issues makes one very long call. Start the clock before it and stop there as well; each find is saved, so the next call goes on.
- **S2. `saved =`** is overwritten in each round. `saved ||= …` can't be used as it would skip the save, so keep the result apart. It only matters when the chain ends meanwhile.
- **S3. `session_status` before the delete.** `standing` counts only moved issues. In `snapshotted` it says `notSearched: []` while no issue of the old repo has been searched. Show it from `created` on, or leave `notSearched` out before.
- **S4. Wording.** "issue #1, #2 has not been searched since it came back" is wrong for more than one. "Not searched since they came back: #1, #2. Call issue_search until …" fits both.
- **S5. Docs.** Phase 7 in `docs/scrub.md` lists what `finish` waits for; the search is missing there. The removed half sentence about reading again before a move back has to return with piece 5: put it in that brief.

## What could go

- The case "returned to the old repo" and `repoId = returned ? oldId : newId`: `recordArrival` writes no `landedNumber` for a `returned` record, so the lookup never reaches one; the test sets it by hand. `finish` never sees such a chain either. About two lines and one case.
- Nothing else. `landedNodeOf`, `waitFor` and `countsBefore` each replaced a second copy, and `Paused` got simpler.

## Checked and in order

- Something changing between the check and the save: `comment_rebuild`, `relink` and `issue_edit` don't run in `actions-on`, and a new list after the approval is only a proposal. So no issue can become unsearched while `finish` runs.
- `session_status` shows only the caller's own chains. No answer, line or refusal holds a word.
- Unresolved and pending records are refused before the search check, so `notSearched` holds only issues that are back.
- The time given for a second read uses the same function that later decides whether the read is believed.

# Second look: `5d9811d5` and `fd50c929` on `256a3773`

By reading only. Line numbers are of `service.ts` at `fd50c929`.

**Not accepted yet: one must-fix, M5.** M1 to M4, S1 to S5 and the cut are in and right. The mark without a node is accepted by the state's reader for `unreadable` only; a `result` still needs one.

## M5. A repo the token can't see passes `finish` (your question 1)

Nothing in `finish` catches it on every path:
- `look` reads only for open moves, and by then there are none.
- `onboardingOk` reads the run in `run.repo`, which can be another repo.
- `payLocks` reads the repo's identity only when a lock is owed.

`issue_search` doesn't read the identity either, and it does save wrong findings. GitHub answers "not found" for everything in a repo the token can't see. Each lookup is then saved as "GitHub shows no issue there", and so is each issue **with** a known node, through `entryAfter`. That second path was there before this fix (4a), so guarding only the lookup isn't enough. `finish` then goes through with every issue "unreadable".

**Fix: `requireNewIdentity` (11304) already answers the question. Call it in two places:**
1. In `issue_search`, once the chain has a new id and the list has words, before `findLanded` and the reads. One read per call; it refuses and saves nothing.
2. In `finish`, where `standing` gives a search, before the result is used. The findings may be from an earlier call, and the repo may have gone out of sight since. A chain without a list stays as it is, so the existing `finish` tests aren't touched.

Rows:
- The repo isn't visible, one issue has a known node and one has none: `issue_search` refuses, and `search` in the state is unchanged.
- The same when another repo is at the name.
- All searched, then the repo isn't visible: `finish` refuses and the phase stays `actions-on`.
- The repo is visible and one number isn't there: goes through as now (the existing row).

If the repo goes out of sight in the middle of a call, wrong marks can still be saved. They stay named, `finish` refuses while the repo is out of sight, and the next `issue_search` reads them again. That is enough.

## Your other questions

**2. A saved "not there" stands when a later lookup fails: right.** A failed read says nothing, so it may not wipe out what a good answer said. The issue stays named in `issue_search`, `session_status`, `finish` and `manual.md`. A later good answer saves the node, the mark no longer fits it, and the issue counts as not searched until it is read. A new list voids the mark too. This holds only with M5, because otherwise the first finding itself may be wrong. No row covers "not there, then a failed lookup": worth one, not required.

**3. `relink pin` doesn't save the id: fine.** Both places use the one function `lookUpLanded`, so nothing is decided twice. A second lookup costs one read, and GitHub allows only a few pinned issues per repo. Saving there would add a second place that writes the record. `relink` has also checked the repo's identity before it looks.

**4. What can go: little, and none of it blocks.**
- The `saved` flag in `findLanded`: read the chain again with `current()` in every case, and return only the reason. About four lines.
- `if ("gone" in look && known?.why === look.gone) continue;` only avoids saving the same finding again. One line.
- `let node` with `const pinned` in `pin` can be one `const`.
- Keep the order (unknown ones first) and "The lookup stopped after a minute": without them a call could spend its minute on the same lost issues, or not say that another call is due.

Wording in the docs: "With a list that is searched with" reads badly. "With a list in force" says the same.
