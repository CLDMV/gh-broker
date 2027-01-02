# Row 1 (b2), code review: `1a433a3ab805488bc1ead966d23b58e05cb7896a`

Against `8afa8de8`, with the (b2) section of base-brief.md. By reading only; nothing was run.

**Not accepted yet: one must-fix (M1).** The owner's condition holds: no path was found where a code counts although something wasn't read or had changed. M1 is about an approval that is kept for the wrong reason, with an untrue text.

## Must-fix

**M1. A search that answered but can't tell keeps the approval.** The brief says it voids. In `searchHolding`, `answered` is set after `findTransferredIssue` returns, but that function throws for more than a failed request:
- `theTransferred` throws "which issue came from repo id … is ambiguous" after GitHub has answered;
- a record without a creation time throws before GitHub is asked.

Both now count as `unread`. `repo_delete` keeps the reservation and says "GitHub couldn't be asked where it is (which issue came from … is ambiguous: …)". That is untrue, and trying again never helps; only root's `resolve` does.
- Fix: give those two a mark of their own (an error class thrown by `theTransferred` and for the missing time) and set `unread` only for other errors. Existing tests mock `findTransferredIssue` with plain errors only for `issue_transfer_out`, which doesn't look at `unread`.
- Rows for `repo_delete` with a move out that the lookup by id doesn't find: the search fails with 502 (kept); the search is ambiguous (voided). The new file has neither, so nothing there reaches the new `unread` in `moves.ts`.

## Should-fix

**S1. Growth beside unreadable stops is kept.** `readForUse` throws when only the stops can't be read, before anything is compared. A set with three new releases and unreadable stops is therefore "a failed read": kept, or the item stays ready. The brief has "within one read, a known growth beside an unknown field voids". It isn't forgotten, since the next call compares everything again, so no code can count. But the sentence in base-test-lines.md ("if something new, more or different was read by then, the approval is void") isn't quite true. Compare first and look at the stops after, keeping the gap's text that `scrub-stops` expects. If it is left, say so in the brief.

**S2. A void that says "can't be compared".** `setRefusal` puts the unknown field first, even when something grew. The user reads "forks is unknown, so the set cannot be compared. The reservation is voided", and at a draw root finds that as the halt's reason. The same words keep the approval in the other case. Let `words.grew` win when `still.is === "changed"`; the function gets shorter too. Row 5b then checks for "grew"; today it accepts any error.

**S3. The kept refusal inside `check` is untrue after the code.** `useApproval` runs `check` a second time after the code. If `keepAndRefuse` throws there, the text says "still pending and nothing was spent; give the code again", while the code was used and the reservation is marked as used. It takes a change of the chain by another process at that moment, and nothing was found that makes one, so it is a guard and not a live fault. On the second run the reservation has `spentAt`: use `refuseHere` then, in `openSection`, `repoDelete` and `batchApprove`.

**S4. The text for an open move contradicts itself.** For a move back it reads "Run issue_transfer_out first, then reserve again. … GitHub couldn't be asked where it is (502). The reservation is still pending and nothing was spent; give the code again." The brief asked for today's sentence, but the two ways on exclude each other. Use a sentence of its own when it couldn't be asked: "Issue #9 is being moved and GitHub couldn't be asked where it is (502)."
- When another call settles the move in between, `waits` is `undefined` and the text begins with "undefined". Ask for `unread` only when `waits` is set.
- One of the two `unread` texts is escaped, the other isn't.

**S5. Rows of the brief that aren't there:**

| Row | Missing |
| --- | --- |
| 1 | `session_open`: holding's issues, the marker |
| 2 | `batch_approve`: npm and pull requests of the second item |
| 7 | the crash check with a list that can't be read: voided, a new reserve confirms the delete |
| 9 | two lists that differ (no test reaches "changed between two reads" at a draw), and that the second item can still be drawn |
| 6 | "voids when the move is found still open" accepts any error; name the text |

**S6. Comments and doc that still say the old thing:**
- `approvalRead`: "any failure, a refusal included, voids it";
- `sessionOpen`: "each failure voiding through a short section", "every refusal voids the reservation", "the read's failure voids as before", "must not have a failed read void it for nothing";
- `docs/scrub.md`: "A read that fails … never voids it". One does, as the brief wants: the owner's list in the crash check. Say "before a delete was sent", or name it.

## What was tried and holds

| Question | Result |
| --- | --- |
| A change behind a failed read, then forgotten | No. Nothing read is kept between calls. Each call reads and compares everything before the code. What `lookBeforeDelete` saves is a move that arrived, which is a fact |
| A change already read, then a later read fails | Voids at once: each comparison sits right after its read. `openSection` keeps the order of the brief |
| An approval that outlives its time | No. The time is checked before the reads and again in the section, and nothing extends it. After slow reads the text can say "still pending" for one that has just ended; the next call says it expired. That was so before |
| The session kept alive | Ends with the reservation; row 12 shows it |
| A code that counts though something wasn't read | No. Every read that fails throws before `useApproval`, and the section asks `said` and the set once more |
| A draw | Identity, owner's list, unknown field, discussions and `said` leave the item ready. Lost id, more than 1,000 repos, growth, another id drop it and halt as before |
| S4 of (b1), discussions | Closed, with a row |
| After the code | `sendDelete` is unchanged: voids and says the code was used |

**Keep or void in more than one place:** the decision itself is one, `still.is !== "changed"`, written in `setRefusal` and in `unsaid`. What follows from it is written out about seven times.

## Size

Source: +127 / −69, so 58 more than before; the brief's 60 fits that. Tests: +256 / −22. Docs: +3 / −3.

**Can go, about 20 to 25 lines:**
- Give `setRefusal` the same result as `unsaid` (`{ text, keeps }`, one type). Then one helper takes either and keeps or voids. That replaces `saidRefusal`, the three `keeps ? keepAndRefuse : refuse`, and the pairs in `openSection`.
- One local function in `batchDraw` for "the item stays ready", instead of three `throw new ScrubRefusal(… whenUnread("draw").tail …)`.
- The unknown-before-grew order in `setRefusal` (S2).
- `stays` in `STAGES` (from commit (a)): no source reads it, only its own test. Use it or drop both.

## base-test-lines.md

**The page is right.** All six changes are shown exactly as in the diff: titles, comments, expectations and the lines around them. `b6974f89` holds these four files and nothing else (13 lines out, 13 in). `existing-lines.sh 8afa8de8 HEAD` shows changes in two more files, `scrub-approval-reads` and `scrub-approval-said`; both are new in this row and not on `next`, so they need no yes. One sentence on the page depends on S1.

## What the pods still have to prove

- `build:ci`, `scrub-unread-keeps`, `scrub-approval-said`, `scrub-approval-reads`, and the four files with changed lines.
- Unchanged and green: `scrub-stops`, `scrub-reads`, `scrub-approval`, `scrub-late-transfers`, `scrub-actions`, `scrub-draw-session`, `scrub-delete-send`, `scrub-otp-busy-delete`, `scrub-crash`.
- Red on (b1), shown once: the new rows, except those the brief calls green before and after.

# Second look: `5a2875edbd6908852a3c0fec7ee3b925605614ef`

One new commit on `1a433a3a`, still on `8afa8de8`. By reading only; nothing was run.

**Not accepted yet: two small must-fixes, one line of code and one sentence on the owner's page.** No way was found for a code to count while something wasn't read or had changed.

## Must-fix

**N1. M1 has a third case.** The search of the holding repo also stops at its page cap: "… has more than 2000 issues as new as that second: the search hit its page cap" (`issuesAtOf`, `pageCap: true`). GitHub answered, and asking again doesn't help; only root's `resolve` does. It is still a plain error, so `repo_delete` keeps the approval and says "GitHub couldn't be asked where it is (… hit its page cap)". A big repo with one unconfirmed old issue can get there. My first review named only the other two cases.
- Fix: throw `SearchCantTell` there too, with `pageCap` kept on it (`src/cli/scrub.ts` reads it). The same for "an issue's list of transfers is full, so there may be more" in `originsOf`, unless something depends on its class.
- Row: the real `findTransferredIssue` gives a `SearchCantTell` for the page cap, for an ambiguous match and for a missing time. Today's row only throws the class from a mock, so nothing shows that the real search throws it.

**N2. One sentence in base-test-lines.md isn't true as written.** "If something new, more or different was read by then, the approval is void." `session_open` reads everything first and compares the set and "is it public" only in its last section. If the set has grown and the next read (holding's issue count, the page's own example) fails, the approval stays. In `batch_approve` the same goes for a rename and for "is it public", which are compared last. The next call reads everything again and voids before any code counts, so it is safe. But the owner decides from this page. In my first review I said each comparison sits right after its read; for these that was wrong.
- Fix the page, not the code: "If the call had already compared something and found it new, more or different, the approval is void; otherwise the next call reads everything again, and finds it before the code counts." The same in the brief ("A change that was already read voids").

## The points of the first review

| Point | Result |
| --- | --- |
| M1 | Closed for the ambiguous match and the missing time; the page cap is left (N1) |
| S1 | Closed. Growth beside unreadable stops voids, or drops and halts; rows for all four |
| S2 | Closed: a growth is said first |
| S3 | Closed. `toVoid` keeps only while the reservation has no `spentAt`; the second run of `check` gets the saved reservation, which has it. The refusal then says the code was used. With a row |
| S4 | Closed: a sentence of its own, escaped, and only while a move is still open |
| S5 | Closed: all rows are there, and the two loose ones name their text |
| S6 | Closed but for one: the comment on `sessionOpen` still says "each failure voiding through a short section" |
| Cuts | `stays` is gone from `STAGES`, one `Refusal` type, one `toVoid`, one `stays` in the draw |

## The stops, now judged in `setRefusal`

- Every use that had `readForUse` now asks `setRefusal`: `session_open` for a first open, `repo_delete`, `batch_approve` and the draw, both for open and delete. A missing `stops` always refuses there, also for an approval saved without stops, as before.
- A further session and an ack are never refused for stops, as before.
- In `session_open` the refusal comes at the end of `check`, before the reservation is marked as used and before the code is looked at. Nothing is saved on that way: the chain and the lock are only built in memory.
- An unknown field is named before the stops, as before. The texts `scrub-stops` looks for are unchanged.

## Existing test lines

**The six changes still match the page exactly.** The four files haven't changed since `b6974f89`. The other changed test files (`scrub-reads`, `scrub-approval-reads`, `scrub-approval-said`) are not on `next`. The page is true but for the sentence in N2.

## Size

Source +205 / −105, net 100. Much of it is each call's own texts and arguments. **Not needed, about 25 lines (an estimate):**
- `r` as an argument of `approvalRead` (nine calls) and the first overload of `toVoid`. These reads always run before the code, so `voidAndRefuse` inside `approvalRead` is never reached. The same for `looked.unread`. A small `keep(text, context): never`, used there and by `toVoid`, is enough.
- `words.repo`: the destruction read always gives a `gap` when `stops` is missing, so a fixed fallback without the name will do.
- `whenUnread` and `STAGES` can hold plain texts now that `tail` is the only field.

**Small:** `SearchCantTell` was put between `GraphqlNoDataError` and its comment. Move it, or the comment describes the wrong class.

None of this holds up acceptance.

# Third look: `8ba9b1807e4fbf873e31754e77975d393df9e1e3`

On base1 `7526b2d38d3123029088afe2ecf9c50374195908`. By reading only; nothing was run.

**Accepted at `8ba9b1807e4fbf873e31754e77975d393df9e1e3`, provided the pod run is green. No must-fix in the code.** One sentence of base-test-lines.md has to change before the owner reads it (below).

| Point | Result |
| --- | --- |
| N1 | Closed. The real search throws `SearchCantTell` for the page cap (with `pageCap` kept), an ambiguous match, a missing time and a full list of transfers. `lookBeforeDelete` alone decides whether GitHub couldn't be asked, for a move out and a move back |
| The gap for a move back | It was real: a failed listing there ends as `unreachable`, which kept the approval whatever the reason. Closed, with rows that run the real listing |
| `SearchCantTell` as a kind of `GraphqlReadError` | Changes nothing for the callers that catch that class: they reword a full list as before, and the page cap doesn't pass through them |
| Cuts | All in. `keep` is the one place that says nothing was spent, and it is only reached before the code: `toVoid` guards it with `spentAt`, the two other callers run before the approval is used |
| Leftovers | The comment on `sessionOpen` and the place of `SearchCantTell` are right now |
| Size | Source +204 / −122, net 82. Nothing more that has to go |

## base-test-lines.md

- **The corrected sentence (N2) is true.** The brief still has the old one ("A change that was already read voids"); correct it there too.
- **The new sentence is true.** A delete, alone or in a list, isn't reserved while the snapshot's environments can't be read; today that shows only at the restore, after the delete.
- **One other sentence is no longer true:** "for commit (b1) … none was found that has to change". The run found two, in base-b1-test-lines.md. Point to that page instead. "Nothing was run" at the end may be out of date as well.
- The six changes still match: the four files haven't changed since `b6974f89`.

## base1 at `7526b2d38d3123029088afe2ecf9c50374195908`

**Confirmed and accepted, provided the pod run is green:** four commits since `8afa8de8`, only `scrub-approval-said` and `scrub-one-action`, no source and no docs.

- **The wrong row** ("that has landed is confirmed …"): right now. The repo is there at the first look and gone at the crash check, and the call ends with the refusal that names the recovery.
- **The two rows in `scrub-one-action`:** both follow from the design, as a lone ack now compares id and name before the code. The first (`elsewhere(h)`, as in its two sisters) is on `origin/next` and needs the owner's yes; the table `CONTROL` isn't there. The page shows both exactly.
- **The row "counts …":** it asks for `delete the original` without `repo_delete`, and for `comment_rebuild` in `created`. That is what the two conditions in `session-text.ts` decide. Whether the mutants die only the run can show.
