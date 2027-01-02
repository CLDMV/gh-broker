# Review: #387 steps 2 and 4 (ORDER row 3)

Head `b6ac30a90b22db6c2d136e1a41e85547141f25a2` on `08e49559`, worktree `387b`, clean. By reading only, nothing was run.

**Not accepted yet: three must-fixes.** The check itself is right; what is left is small.

## Must fix

**M1. Two existing tests fail at this head.**

- `tests/scrub-open.test.vitest.mts` 759 now expects `/no unfinished chain of this scrub/`. The source still says `no unfinished chain of scrub ${scrubId} at ${fullName}` (`src/scrub/service.ts` 1797). The source is what's wrong, see M2.
- `tests/scrub-reservations.test.vitest.mts` 1310 (`cancel` with `reservationId: "nope"`) still expects `/no pending reservation with id nope/`. The source now says `no pending reservation with this id` (`service.ts` 4318). The test line has to change to `/no pending reservation with this id/`. **It isn't in 387-test-lines.md, my omission, so it needs the owner's yes** like the other four.

**M2. Three refusals still repeat a value that matched nothing.** All in `src/scrub/service.ts`:

| Line | Case | Says | Should say |
| --- | --- | --- | --- |
| 1797, 1800 | `reserve` `open`, `continuation: true`, no such chain | the sent `scrubId`, owner and repo; the audit `target` too | `no unfinished chain of this scrub — a continuation names an existing chain`; `target` only as `identity?.fullName` |
| 1798 | the same, the chain is another scrub's | `… belongs to scrub X, not <sent scrubId>` | `…, not to the one in "scrubId"` |
| 2642 | batch item, the chain is another scrub's, `scrubId` is new | `… belongs to scrub X, not <sent scrubId>` | the id only where `existingScrub` is set, else `the one in "scrubId"`. scrub-batch 967 pins `not scrub-1` |

`scrubId` has no form, so a code or a foreign token sent there comes back and goes into the audit log. The new file needs a row for each: `MARK` as `scrubId` in a continuation without a chain, in one of another scrub's chain, and in a batch.

**M3. `accept: []` is refused now and was accepted before,** meaning "no losses" (`acceptsTags` on `08e49559`, 990-998). It isn't in the design's list "Accepted today, refused afterwards", and the new paragraph in `docs/scrub.md` says an empty list is refused "where something is needed", which it isn't here. Let `losses` in `actions.ts` take an empty list (its own `is`: a list whose every entry is in `LOSSES`). `acceptsTags` already reads it as none. One row for it among the accepted calls.

## The points asked

- **Every argument through the one check:** yes. `handle` calls `checkCall` first and `run` has no other caller in `src`. Calls, list items, item fields and object names are all covered; `help` is exempt by design.
- **Accepted and valid, refused now:** only M3. Everything else is in the design's list, or a field that was silently dropped (an extra key in `pulls`, `accept` or `pulls` on a step that doesn't take it). The kinds of `restore_waive` cover every kind a failure is recorded under, and `issue_rebuild.body` may still be empty.
- **No value repeated:** the check, yes: unknown names come back only if the list has them, budgets only if they are budgets, `dry_run` is our own constant. The handlers, except M2.
- **Before anything is read, sent or counted:** yes, ahead of the id gate, the store read, the pruning, GitHub and the code. `dispatch` judges entry and inputs before its GitHub reads.
- **Second copies in `service.ts`:** none that can still fire. Session form, package names, budgets, `accept` and the batch's `continuation` are gone. The dead `needs …` checks, the owner/repo test at 2690, and `takes no value` at 11717 go in step 3.
- **Test lines:** the four in `b6ac30a9` and all in `e5850a8e` match 387-test-lines.md, apart from line wrapping. Two are missing from the list: scrub-reservations 1310 (M1) and scrub-argument-list 45 (`"012 345"` moved to the wrong values, in `b3609071`). The second is right, but it is an existing line on the base, so it goes on the list too.
- **The six rows in `red-pass-ok.txt`:** true guards. One compares the test's own calls with the list. Three close the only live session by its right name, which the old code did because it ignored `repo`. Two send only `action`, which the old schema already took.

## Size: +641 instead of about +565

My number was too low, by about 60 lines. The cuts I asked for were made, but merging the two sets of refusals needed a description of what is being checked (`Held` and `each`, about 25 lines), which I hadn't counted. Moved and rewrapped lines make up most of the rest.

What isn't needed is about 10 lines in `check.ts`, optional:

- `Held.known` with its comment and two uses: it always has the same names as `forms`, for the call and for an item. Use `forms`.
- `Held.action`, `label` and `item` can be one ready-made prefix for most uses; only the item number has to stay for `faultOf`.
- "It walks with a list of its own" stands in two comments.

I wouldn't hold the row for these.

## Small, not blocking

- `packageNames`: "a name that matches npm's package-name grammar and be at most 214 characters" isn't a sentence. scrub-npm-ack-names 66 pins "package-name grammar and be at most 214 characters", so: "a name that must match npm's package-name grammar and be at most 214 characters".
- `the issue in "original"'s landing` and `the issue in "issue"'s landing` (11633, 11819): `the landing of the issue in "original" is not recorded`. scrub-walk 966 wants the words `landing is not recorded`, so for `original` only with that test's yes; otherwise leave both.
- `387.md`, "Accepted today, refused afterwards", item 2: add the extra key in `pulls`.

# Second look: `db2c205010043740e5619e674f36aa3fefc689e6`

Commits `052f1705`, `46d943f6`, `db2c2050` on `b6ac30a9`, worktree clean. By reading only, nothing was run.

**Accepted.** Merging still needs the owner's yes to five test lines.

- **M1:** done. The source now says "no unfinished chain of this scrub" (scrub-open 759), and scrub-reservations 1310 expects "with this id".
- **M2:** done. The three refusals no longer hold the sent `scrubId`, and the audit `target` is GitHub's name of the repo or left out. A batch shows the id only where a scrub with it exists. Each case has a row, and each row reaches its refusal in the harness.
- **M3:** done. `losses` takes an empty list, for a call and for an item; a wrong name still gets the same words.
- **`Held.known`:** gone. `forms` holds the same names for a call and for an item, so nothing else is said back.
- **Small notes:** the package wording and the doubled comment are fixed. The "'s landing" wording stays as it was, which is fine.

## 387-test-lines.md

Compared with everything `08e49559..db2c2050` changes in existing test files. The lines the branches below this one change against `origin/next` belong to their own lists and weren't compared here.

- **Complete:** every changed line is on the list.
- **The five that need the owner's yes are marked:** scrub-actions 3193, scrub-walk 926, 930, 934, scrub-reservations 1310.
- scrub-argument-list 45 needs no yes: the file isn't on `origin/next`, it comes with row 2. The list should say that instead of "also an existing line".

**Before and after are exact, except for these, to correct in the list (no code change):**

1. scrub-reservations 1198: the old text is only described. It is `/budget "madeUp" is not one of this broker's scrub budgets/`.
2. scrub-help-arguments 406: the body of the proxy (base lines 408-420) is indented one step further, because `new Proxy(checked, {` stands on its own line. The list doesn't say so. The `h.service.run(…)` call is also wrapped over four lines.
3. The heading "Four more lines … (the last commit on the branch)" is out of date: they are in `b6ac30a9`. Only scrub-reservations 1310 is in the last commit.
