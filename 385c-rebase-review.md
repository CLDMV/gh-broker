# #385 pull request 3: check of the fixes, and 385b's new commits

By reading only; no test was run. I applied the 27 mutant edits to a copy of `src`. The review of `7aa7233` is below. `bcc3c0e` is the same `src` and the same tests of its own on 385a's `f71789f`; the only difference is the needless harness line that commit takes out.

## 385c `ea0273ed723a61ec9e8c9e5efd9f15f087a9c15a`: ACCEPTED

- **Both must-fixes are solved.** `ReadSignal` is gone and `pullStates` passes `signal()` like its neighbours, so `request-limit.ts` is the one rule for the time limit. All four places that save a new snapshot use `withSnapshot`.
- **The small points are solved:** the op of a later close, "the notice was created as #N", the same word in the adoption's text, and the comment on `PullState`.
- **Nothing else changed** between `bcc3c0e` and this head.
- **The three new rows fail without the change, each for its own reason:** `maxNumber` stays 40; the text lacks ", so the op stays spent"; the text says "the placeholder was created".
- **Mutants:** each of the 27 changes exactly one line, the right one, and has a row. The adoption's new word has neither a row nor a mutant. It's only a word, so I leave it.
- **`existing-lines.txt` is complete:** 85-86 and 178 of `scrub-help-arguments` are the only changed lines of its own in existing tests. They change lines, so the approved rule doesn't cover them: they need the user's yes.
- `head.sum`, `src.patch` and `round.patch` match the commits.

## 385b `47cebcbbcca773bcd8ae4e6dc99e0049227dbea4`: NOT accepted

**Must fix: the line it removes is needed.** `issueMarks` in `tests/scrub-batch-harness.mts` isn't needed by the row the list named (`scrub-repo-kind`, whose issue list is empty). Other suites on the same harness move a real issue and set no `issueMarks` themselves. Without it the call in `marksWhy` throws, and the move is refused with "the labels and milestone of issue #4 could not be read". These rows then fail:

- `tests/scrub-marker.test.vitest.mts` 646, 664 and 685 (the three rows "13: …" that send a transfer). The marks are read before the holding marker, so the text the first two expect never comes.
- `tests/scrub-save-again.test.vitest.mts`: the rows that use `transfer` (100-111, from 172 and 264).
- `tests/scrub-state-parser.test.vitest.mts` 333 and 372.

Fix: take the commit back, and name one of these rows in `existing-lines.txt`, for example `scrub-marker` "13: a late marker of our own finished scrub doesn't stop the running scrub's transfers". Run these three suites, not only the one the list named.

385c doesn't have this commit yet and still has the line. If the commit gets in by a merge, `scrub-save-again` in 385c's own run fails too.

**There is a second new commit, `2d54763f7cca1960deebf2f5747252e4b5e7629b`,** which the request didn't name. It's fine: in 385b's own `scrub-labels-kept` row, `retry` may be missing or an empty list. Both mean that nothing is recorded, as `scrub-abort-lookup` already checks it.

---

# #385 pull request 3 after the move: third review

Head `7aa72332c509db0215d531f04b5bfd77def3afa3` on the merge `45ce22b9e55307e7c5349b8faa64a791909f473b`. By reading only; no test was run. I applied the 25 mutant edits to a copy of `src` to see what they change. The two earlier reviews are in `385c-review.md`.

**NOT accepted. Two must-fixes, one of them a fault I missed last time.**

## Must fix

### 1. The row for the time limit no longer tests anything, so the pod run can't pass
`tests/scrub-pull-numbers.test.vitest.mts`, "gives each page its own time limit"; `src/scrub/github.ts` 497-501; `src/core/verbs/scrub/rest.ts` 72-73, 260, 268

The base now has one place for the limit, `limitedClient` in `src/scrub/request-limit.ts`. It gives every request its own timer and hands a new combined signal (`AbortSignal.any`) to each. The row counts different signals, so it passes whatever `pullStates` does.

- The mutant `one-page-limit` survives.
- The second red stage expects this row to fail on the round before, and it passes there too.
- The extra code (`ReadSignal`, a signal made per page) now does something else: each page gets its own 60-minute limit for the whole operation, so that limit no longer bounds this list. It is also a second rule for the same question.

**Fix:** pass `signal()` as the neighbours do, take `ReadSignal` out of `rest.ts` and `snapshot.ts`, and remove the row, its mutant and its line in the second red stage. `request-limit.ts` already gives each page the limit.

### 2. A session's open saves a new snapshot without raising the highest number
`src/scrub/service.ts` 5479 (`openConsume`)

`opened` is built with `withSnapshot`, but only its `phase` is used. The save writes `snapshot: recorded` over the old chain, so `maxNumber` stays. The batch open (3412) and the retake (5917) do it right. It was already so at `1664a7d`, and I wrote then that every way goes through `withSnapshot`. That was wrong.

- **Case:** the first open stores 40 and its snapshot fails. Pull request 41 is opened. A further session takes the snapshot, which lists 41, and `maxNumber` stays 40. The delete reserve passes, the code is used, then `sendDelete` (3497) refuses: "highest number grew to 41 since the reserve". Reserving again ends the same way each time. Only a `settings_snapshot` helps, and the text doesn't say so.
- Nothing is deleted and no number is lost, but it costs a code each time. This is fault 3 of the first review by another way.
- **Fix:** `...(recorded ? withSnapshot(c, recorded) : c), sessions, phase`. Add a row: a chain without a snapshot, a further session whose snapshot lists 41, `maxNumber` is 41 and the delete goes through. Add a mutant for it.

## Should fix, small

3. `service.ts` 10136: a later close that fails without a refund (a 5xx, no answer, a 403) still says nothing about its op, which stays counted. Add "so the op stays spent" when `spent` is set.
4. `service.ts` 10083: when the save fails after a notice was made, the text says "the placeholder was created". Use `what`. The same in the adoption's text (about 10019).
5. `src/scrub/types.ts` 135: the comment of `PullState` still stands there without its type.
6. `tmp/pod/existing-lines.txt` is out of date. Line 85 now changes 385a's line into `optional: { accept: ["release.tags"], pulls: { saved: 0 } }`. Make it again before it goes to the user.

## The four questions

1. **The merge: both sets of rules are whole.** The added and removed lines of each side are the same before and after the merge, except in `narrow.ts`. There `secondOf` stays and `errMessage` comes from core, which is right.
2. **The move: intact.** The refund and claim words, the save tried a second time, the lock, the stop checks and `accept` are all there around the pull list and the notices. The time limit: see 1. The builder's new pair is right: a refused close says "and the op is refunded", or why it couldn't be, and the close is saved a second time.
3. **Rows, stand-ins, mutants.**
   - I compared the texts the rows expect with the code and found no wrong one. Row 1 above passes, but for the wrong reason.
   - No stand-in is missing. The list is only read when GitHub counts pull requests, and no existing test reserves or draws a delete with a count above zero.
   - Each of the 25 mutants changes exactly one line. 24 have a row that should fail; `one-page-limit` has none.
   - `head.sum` and `src.patch` match the commits.
4. **Lost numbers or two stand-ins: not found.**
   - A save is tried again only when the first wrote nothing, and it starts from a fresh read, so nothing is recorded twice.
   - If both tries fail after a notice was made, the next number doesn't move and the claim stays. The next call finds the notice by its marker and takes it over.
   - If GitHub doesn't show it yet, a second one lands on another number, and the chain halts instead of going on.
   - A close that isn't saved is only sent again.

