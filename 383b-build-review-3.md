# Third review of #383's second part: look, then ask again

Head `229ab825fd04bdcce455e30bf961f07920759ac7`, base 386l `d99bb05b9118e16d56eecdee241f60e26f98dc36`. Done by reading. Nothing was run, so what a row or mutant does is followed through the code by hand.

**Not accepted at this head.** One possible case gets past rule 2 (A). One case breaks the flow (B). One row should be red at this head (C).

## A. For the owner first: a move that happened can count as "clearly refused"

An entry goes when the first request is clearly refused. "Refused" is decided by the error's type only.

- `transferIssueOf` and `transferNodeBack` (github.ts 1262, 1290) throw whenever the answer has `errors`, also when it carries data.
- `isRefundable` takes it as a refusal when every error is `NOT_FOUND`. `isForbidden` (service.ts 4970) does so when *any* error is `FORBIDDEN`.
- Neither looks at the error's `path`, or at whether `transferIssue` itself has data.

Steps:

1. `issue_transfer_back` sends #4 to the new repo. GitHub moves it, but can't show the moved issue yet. The answer is `transferIssue: { issue: null }` with a `NOT_FOUND` at `transferIssue.issue`.
2. The broker says "nothing was written", removes the entry and the claim, and refunds the operation.
3. `issue_rebuild` for #4 now finds no open move. If the next number already shows the original, the chain halts as `foreign`. If it doesn't yet, the cleaned copy is created beside the uncleaned original.

For a move out the issue sits in holding with no record. The count before the delete finds one too many and refuses, so it isn't lost.

**Not proven:** nobody has seen GitHub answer like this. The error types are older than this PR, but the PR now lets them end an open move. The try in #404 can't rule it out either.

Fix: it is a refusal only when `transferIssue` has no data, every error is about the mutation itself (path `transferIssue` or none), and every error is one of the refusing types. Everything else is "no answer", so the broker looks. One row for each of: an error below the mutation, and `FORBIDDEN` beside another error.

## B. Must fix: `issue_transfer_back` doesn't look first

`preCheckNumber` runs before the look (service.ts 9555). It knows the issue only by its old id (9470). It is a second decision about an open move, and the design lists it under "falls away".

Steps, when a moved issue gets a new id:

1. `issue_transfer_back` sends #4. No answer. The list doesn't show it yet, or the broker restarts.
2. #4 arrives as #4 in the new repo, under a new id.
3. The next call reads number 4, sees another id and halts: "issue #4 in the recreated repo is not ours (a foreign issue took the number)".

That is untrue, and it invites root to delete the original. If root accepts the shift instead, the next call finds #4 behind the expected number and halts again. A second `--accept-shift` then puts the numbers right.

`issue_rebuild` does it in the right order: look first, then the number.

Fix: with an open move, look first. Read the number only when the look says "still in holding". Remove the adoption by id from `preCheckNumber` for a move back. Row: a new id, found by the *next* call. Every row of this action at service level keeps the id, so none sees this.

## C. Must fix: `abort` writes the late-delete line twice, and a row should fail

"is not written again by a retry after a transfer with no answer" (`scrub-late-delete-chain` 600) has two issues in holding. The first `abort` gets no answer for #1 and writes the line. The second `abort` takes #2 first, because open moves go last since #386. The check at service.ts 6385 asks only about #2's own entry, so the line is written again. The row expects one and should get two.

Fix: ask whether this chain has sent any move back before, not whether this issue has. The condition as it stands is never false for the issue it asks about: one with an entry has already left the function.

## 1. Is `settleMoves` the one decision?

"What is open" is: every place asks `openMoves`. "What follows from it" is not.

| Place | What it decides itself | |
|---|---|---|
| `preCheckNumber` | whether a move back has arrived | B, must fix |
| `standing()` (cli 884) | "may be back" only from the claim, never from an entry | must fix |
| `nextToReturn` | its own loop over open and failed moves, and its own grouping by second | duplicate |
| `issue_transfer_out` and `issue_transfer_back` (twice) | write an arrival themselves, beside `recordArrival` | duplicate |
| `deleteWaits` | counts `pending:` itself before it asks `openMoves` | duplicate, harmless |
| `proveAdopted`, `proveNotTransferred` | use `sourcePlace` directly, though the design wants the shared decision | duplicate |
| `resume --after-squat` | own loop, but only asks `lookById` for "still in holding" | fine |

`standing()` makes `retire` contradict itself. After an `abort` whose move back got no answer there is no claim. `retire` then prints "In the holding repo, and nothing will move them back (1): #4" and, a few lines later, "It is in one of these two repos."

By the standing rule the duplicates belong in this round too. The arrival write matters most: three copies of what a record looks like.

For deletes there is one answer: `openDeletes` for "still open" and `deleteWentUnanswered` for "ever". The CLI uses both.

## 2. Moved twice, counted twice, falsely arrived, lost

| Case | Result |
|---|---|
| Late landing, a stop at any save | Holds. The entry is on disk before each send, and the next call looks. Exception: B |
| Lagging list | Nothing is sent, the entry stays. See texts |
| Several open moves | All are looked up, at most one is sent |
| Sends and looks | At most 2 sends and 3 looks *per move*. With several open moves a call makes one look for each |
| A second chain of the same old repo, recorded nodes | Holds: `recordedNodes` covers all chains |
| Two calls at once | Refused by #440's register |
| Root beside the daemon | Root's save fails when the file changed. A chain retired during a send keeps its record and its line |
| Counted twice | Holds: `refuseRecordedTwice` reads each matching record by id |
| Lost before a delete | No case found. The look, the last save and the holding count each stop it |
| **Recorded as arrived when it isn't** | **One case, below** |

`nextToReturn` calls `lookById` with `open = false` for an issue that only stands in `retry`. The old repo under the *recorded* number then counts as "back". Numbers aren't given back, so that can only be an old read. `abort` would record it as returned and could end the chain with the issue still in holding. It is unlikely, and the holding count and `lock_release` notice it later. **Must fix, one line:** apply the old-read rule always. The `open` parameter then goes.

## 3. Who sends

Only `issue_transfer_out`, `abort` and `issue_transfer_back` pass a sender. The delete reserve, `repo_delete`, the draw, `issue_rebuild`, `placeholder_create`, `repo_create`, `finish` and root's commands only look. The last save before a DELETE reads the disk only. `retire --strand` works without GitHub.

## 4. The deviations

| Deviation | Verdict |
|---|---|
| `lookById` and `lookListed` instead of `moveState` | Right |
| The pre-check still recognises a landing | Not right, see B |
| A call that sends a pending move ends there | Right, and easier to follow |
| `resolve claim` adds an entry for an old claim | Right. Without it the move would be forgotten |
| `root()` in `scrub-resume-kinds` | Right. `--after-squat` now reads GitHub, so the helper needs those reads |

## 5. The earlier must-fix points

All six are done: the open move back and the double record, the order in `resolve delete`, the table with stated controls, the docs, the 90 days in one place, and "reserve again". `until`, the 10 minutes for moves, `moveWaits` and the time drop are gone. Still there, though the design drops it: the adoption in `preCheckNumber`.

## 6. Texts

Must fix:

- **No way out.** "GitHub still shows issue #4 in … under its number from before it was moved out, which can be an old read." Nothing follows. It should say to run the action again in a few minutes. This is the likely answer right after a move back.
- **`retire` offered too early.** A move back that isn't found yet, or is still shown in the deleted repo, names only `retire`, after as little as five seconds. `retire` can't be undone. Say first: run the action again later; only if it stays, `retire`.
- **`abort` advised for a slow list.** If the old repo's list still shows an issue that has just moved and kept its id, `issue_transfer_out` says "Run abort, which puts the recorded issues back". That ends the scrub for a delay of seconds. It also happens in the call that has just recorded the arrival, because the check by id ignores `known`. Name "run it again" first.

Low: printed commands without quoting in `askRootForDelete`, `goneByEarlierDelete`, `archiveBeforeMoveBack`, `restartRefusal` and both claim texts. `finish` doesn't name `issue_transfer_back`. `abort` recognises "the old repo is gone" by the start of an error text.

docs/scrub.md matches the code except for A and B ("the next call starts with a look"). No camelCase in anything a caller types. The wording is neutral, with no real names.

## 7. Rows, mutants, changed lines

- **Row 11 for `placeholder_create` never calls it.** The call is inside `if (action === "issue_rebuild")`. The table in `scrub-one-action` does cover the pair.
- **Rows the design lists and that are missing:** `FORBIDDEN` as a first refusal (16); two different issues of one second with and without `landedNode`, and the failed read (9); a session that ends, or a halt, during the pause, through the service (8, now only with a mocked `again`); a new id in the new repo for the next call (B).
- **Mutant 66 survives.** It replaces the check for the *same* id, but its row uses a different id (`old-4` and `n9`). The check has no row of its own.
- **Mutant 62 is reported as surviving.** `abort` then throws a `ScrubRefusal`, and the script accepts only an `AssertionError`. It needs an `error` field.
- **Mutants 25 and 65 are the same change,** so there are 74.
- **The mutant for C (45) proves nothing:** its row fails with and without it.
- Every other old text occurs exactly once.

Changed existing lines: the ones for moves in `scrub-walk`, `scrub-actions`, `scrub-abort-lookup` and `scrub-resume-kinds` are those the design lists, and each is needed. The rest only add `response` to a hand-made error, as judged before. The design's change of the walk row still needs the maintainer's yes.

## 8. Scripts

`head.sum` and `src.patch` match this tree.

- **`targeted1` and `targeted2` can pass with skipped tests.** They look at the exit code only. Print and check the number of files and passed tests, and fail on any skipped one or on a file without a summary. Whether the runner fails when a file name matches nothing was not checked.
- **Red** needs failed tests, and a summary line for every file except `scrub-one-action`, which is held by `red-table.txt`. It doesn't notice skipped tests.
- **Mutants** need a named failed row, so a skipped row counts as surviving. But nothing shows that the row passes *without* the mutant. A row that is already red, as in C, counts as a kill. Run the named files once unchanged first.
- `scrub-move-retry` isn't in red, because its module doesn't exist at the base. Its rows rest on mutants alone, so the two broken ones matter.
- The 386l files that test this lookup (`scrub-abort-listing`, `scrub-earlier-scrub`, `scrub-adoption-rival`) aren't in the targeted lists. Add them.

## Must fix

1. A: what counts as a refusal.
2. B: look before the number, with a row for a new id.
3. C: the late-delete line.
4. The old-read rule for `retry` too.
5. `standing()` asks `openMoves`.
6. The three texts.
7. Mutants 62 and 66, the empty row 11, the missing rows.
8. Scripts: count passed and skipped tests, and an unchanged run before the mutants.
9. By the one-function rule: one writer for an arrival, and one loop for open moves.
