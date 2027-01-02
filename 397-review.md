# Review of 397.md

Read against the code at 1c89de5, all issues with their comments, and `382.md`, `383.md`, `384.md`, `386.md`, `387.md`, `400.md` and `414.md`. Nothing was run, and nothing was tried on GitHub. `383.md` and `400.md` were still changing.

**Verdict:** ready to build in the order given, with the corrections below, once the test lines are signed off. Findings 1 to 3 should be settled before their part is built. None of them holds up another part.

## Open findings

### 1. MEDIUM, part A: an answer without `hasIssuesEnabled` counts as "Issues is on"

`expectNoIssues` throws only when the field is `false`. If GitHub leaves it out, an empty list passes and the delete goes on. #382's rule is that a missing answer is an error, and this is the check right before a repo is deleted.

**Fix:** throw unless the field is `true`. It costs existing test lines: the answer in `scrub-unknown-counts` 83 and probably the GitHub fake need the field. They would join the list for sign-off. Recommended.

### 2. MEDIUM, parts B and 383: a late DELETE after the 10-second limit

The limit makes an unanswered DELETE much more common than today, where only Node's 5 minutes end it. So findings 1 and 2 in `383-review.md` (a late first DELETE hits the new repo; GitHub finishes after `abort`) weigh more once it lands. `383.md` also says under "Not verified" that the client gives up after 10 seconds. For the DELETE that isn't true yet.

**Fix:** settle those two findings before the DELETE gets its limit, and correct that sentence in `383.md`. A longer limit for this one request, for example 60 seconds, would be a cheap extra.

### 3. MEDIUM, part C: a partly mapped environment can only be waived by root

Today such an environment counts as restored. From now on the scrub stops until root waives it. That is right, because the environment is less protected than before, but it means a trip to the host for each one. The new test line for `scrub-restore` 660–662 stands for this change, so it should be named when the lines go to sign-off.

### 4. LOW, part B: the open can lose its reservation during a long snapshot

`lapse` clears an expired reservation, also one whose code was already used. If the snapshot runs past the expiry and another call comes in, the open fails with its code gone. Finding 5 in `383-review.md` is the same for a delete.

**Fix:** `lapse` leaves a reservation alone while its action is running, for an open as well.

### 5. LOW, part C: `finish` will often say that labels differ

Labels that GitHub adds and the original didn't have stay, so `labels` differs for every repo that had removed a default label. A line that is nearly always there gets ignored.

**Fix:** `settings_diff` reports extra default labels apart from real differences, or `docs/scrub.md` says why it happens.

### 6. LOW, part E: a refusal without a scrub context changes its row

`handle` sets `scrub.action` on every `ScrubRefusal`. The router writes `deny` when there is a context and `error` when there isn't, so refusals that had none change from `error` to `deny`. That is more correct, but it should be on purpose and in test 26.

### 7. LOW, part F: some refusals of the write guard name no repo

The design says each reason already names the repo. "The scrub guard cannot resolve the sub-issue id (no GitHub seam)" doesn't. Nothing is lost, but the text should then say that a scrub is running.

## The code's time

**Recommendation: compare with the arrival time, as designed, and never before #383 step 1.**

- **Age:** at most the life of the reservation, 15 minutes by default. Without #383 step 1 there is no limit for `repo_delete`, `npm_ack` and `batch_approve`, because only `session_open` checks the expiry.
- **Twice or for two actions:** no. The accepted step is saved, and the reservation is single-use and bound to its kind.
- **Held open:** no gain. The code is fixed on arrival, and `cancel` or the expiry ends the call.
- **Clock:** the design didn't say which clock or what happens when it goes back. Now the earlier of arrival and present counts, from the real clock.
- **Lockout:** counted and checked at the present time.
- **Other tools:** not touched. Only `authorizeOnce` gets the value, and only scrub calls it.
- **Code first, reads after:** simpler in the gate, but each failed read or grown set would cost a code, against what #382 and #383 promise.
- **Splitting the reads:** the short check still needs requests for each repo, and weakens the promise that nothing grew.

## What was changed in 397.md

1. **The DELETE's limit waits for #383 step 3** (was HIGH). Before that, a DELETE that finishes late would be reported as "nothing was written", and `abort` could move issues back into a repo that is about to go. The build order, the size and test 8 follow.
2. **`holdingIssueCount` would have frozen the limit for all its pages.** It copies the signal into a new object. Now a fourth thing that has to follow.
3. The arrival time: which clock, where it is noted, the earlier of the two, the hard order after #383 step 1, what it allows, and the alternatives. Tests 10, 10a and 10b.
4. **`shownReason` wasn't the same when run twice.** The `…` and the escapes made the text longer than 500, so the second run cut it again, and every reason goes through it twice. Now: mask, escape, cut, with the `…` counted.
5. Part A's check runs for batches of opens only. As written it also ran for batch deletes and acks, but not for the single ones.
6. An environment's variables and policies that are already restored aren't sent again. A second run would have recorded a 409 for each.
7. A further session's reserve now refuses a different repo, so one line of #386's approval text and its test case go.
8. Root's `resume` and `resolve … claim` write lines without the scrub id too.
9. Smaller: a `batch_approve` that the client gave up on is also found through `session_status`; `session_open` makes about 15 requests, not 17; "no limit" is Node's 5 minutes; #365 and test 23 match the present `383.md`.

`397-test-lines.md` wasn't changed.

## What was checked

- **Points:** every point of #391, #395, #397, #398, #399, #365, #378 and #381 is in the tables. Those checked in the code are true. The count of 13 places without a scrub id (#398, point 3) wasn't recounted.
- **"Covered by":** #386 steps 2, 4, 7 and 11, #384's queue and #383 steps 1 and 2 do what the tables say.
- **Twice or against each other:** only point 7 above. `transferNodeBack` asks for the id in both #386 step 7 and part D; the order settles it.
- **Numbers in #395:** right, apart from the one corrected.
- **Separate PRs:** yes, B in two. In D the first two points can go ahead of the rest.
- **Test lines** (at that time still with scrub-crash 498, which has since gone): all 14 changes are needed, and the old text and line numbers match. No 15th was found by reading. The lost guarantees and their tests:

| Lines | Kept by |
| --- | --- |
| scrub-verbs 560 | the line after it, and 8 |
| scrub-open 262, scrub-delete 949 | the same four values are still checked; 9 to 10b |
| scrub-restore 639, 660–662 | the line after them, and 14 |
| scrub-batch 482, 942, 1298, 1309 | 30 |
| scrub-batch 938, 1940 | 33 |

## Simpler?

- Part E: once `handle` sets the action, the 30 hand-written ones could go. Leaving them is fine and changes less.
- The getter for the limit is small but easy to break by copying, as point 2 shows. A function `withSignal(limit)` that takes the time and makes the signal itself would be safer, but touches every reader and two tests that pass a signal in. Test 8 is enough.

# Second review: the parts that changed

Only the changed parts, against the code at 1c89de5, origin/next at 4217d8e and the present `383.md`. Nothing was run. Findings 1 to 7 above are worked in.

**Verdict:** ready to build in the order given, once the test lines are signed off (15 changed then, 14 now, and 7 added).

## The refused environment

**Real.** When `createEnvironment` fails, `restoreKind` records only the environment and goes on to the next one. `restoreItemsOf` also counts its variables and branch policies, so `restoreCompleteOf` stays false. The agent's `restore_waive` and root's `waive` both refuse an item without a recorded failure, and #386 step 4 keeps that rule. Only root's `retire` is left. That a reviewer who left the organization makes GitHub refuse is likely but untested.

**The fix is right and about as small as possible.** Letting a waiver of the environment cover its parts would save waivers, but would also hide a variable that failed for another reason. The price: one waiver per variable and policy. After a 422 the agent can give those; only a protected environment itself needs root.

## Checked

- **Unknown issues setting:** right. The count comes first, so existing texts stay. A recreated repo keeps Issues on while the broker quiets it, so `repo_create` isn't blocked.
- **15 places without a scrub id:** all 15 found at the lines given, no 16th.
- **The text on the OTP change:** true once #383's first PR is in, and understandable without the code.
- **#383:** the dependencies fit. Its first PR brings the expiry check and the running calls, its second the wait and the archive that the DELETE's limit needs.
- **Test lines:** compared by script. Every old text is at its line at 1c89de5 and on origin/next, with two exceptions that are expected: `scrub-unknown-counts` doesn't exist on origin/next, and the old line for `scrub-crash` 498 comes with #382. The insertion points match on both. No other existing test was found that has to change.

## Changed

1. Parts of a refused environment that were restored earlier aren't recorded as failed. The row about variables and policies no longer contradicts the one about a refused environment.
2. Five reasons of the write guard come from a failed lookup, not four.
3. The OTP text says that 15 minutes is the default setting, and that #383's first PR has to come first.
4. Any chain that is kept longer than 30 days gets no date in `finish`, because finding 10 in `383-review.md` may add a second case.

## Open findings

### 8. LOW: many waivers for one refused environment

An environment with ten variables needs eleven waivers. Accept it, or let the refusal list the commands.

# Third review: #419 and part A

Only these two parts, against the code at 67180e8. Nothing was run. GitHub's two pages on environments say what the design says they do.

**Verdict:** ready to build, once the 14 changed and 7 added test lines are signed off.

## Checked

- **`finish` can be reached.** The switch to public comes before Actions, not after `finish`. The same chain, session and approval still restore, so nothing has to happen after `finish`. An expired session needs one more code.
- **Never made public:** the scrub stays at `walked` and keeps the holding lock until root waives or retires.
- **Private from the start:** not affected. If GitHub refuses the rules, that is a recorded failure.
- **Another plan:** the rule doesn't ask for the plan. See 9.
- **Actions in between:** they stay off, and the environments don't exist yet. Only a person can switch Actions on by hand, as today.
- **Waive:** works for root, never for the agent.
- **Size:** I found nothing smaller that keeps the protection. A line in `manual.md` alone would lose it for good.
- **Part A:** true until #420, and easy to take out.
- **Test lines:** no other existing test was found that has to change. The restore tests' stub gives no `private`, so environments are sent as today.

## Changed

1. "Was public" means `meta.private` is `false`. The restore tests' snapshot has `private: true` with `visibility: "public"`.
2. Waiting replaces an older failure. Otherwise a 422 from before would let the agent waive a variable.
3. An environment that is already restored isn't recorded as waiting. It can't be waived either, and the design now says what to do.
4. The refusal of `actions` said "don't waive", with no way out for a repo that stays private. It now names one.
5. The scrub blocks other scrubs while it waits. That is now said.
6. Part A lists what #420 takes out.
7. scrub-crash 498 is gone from `397.md`, `382.md` and `personal-repos.md`.

## Open findings

### 9. LOW: a private repo whose plan went down

A repo that was private on Enterprise and is now on Team may get rules that GitHub accepts and ignores. The original has the same fault, so nothing gets worse. Accept it.

### 10. LOW: finding 8 grows

For a repo that stays private, root has to waive every variable and policy of a waiting environment, one command each. Let the refusal print the commands.
