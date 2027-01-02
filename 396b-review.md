# Review of #396 step 6: a failed read at start

Reviewed: `f607bff85c0766bef9b8032b9f9f013d77661307` on `5692b32`, then `656b5f99710f7791e57d9cae07314f845e07bf05`, which landed during the review and changes only the signed-off test. By reading only: no test, build or script of the branch was run.

**Verdict: `656b5f9` is not accepted yet. The code is right; two texts are untrue (must-fix).**

## Must-fix

1. **`docs/scrub.md`, line 44,** still says "At start such a failed read leaves scrub unavailable until the broker restarts." This branch changes exactly that, and the new paragraph two lines below says the opposite. Remove the sentence, or point to "A failed start".
2. **`reset` and `import` always print "no restart is needed".** That is wrong when the write at start failed. Scrub is then off, its own reason says "fix the store, then restart", and the new docs paragraph says so too. Root is most likely to run `reset` in just that situation, and is then told not to restart. Suggested: `The running broker picks this up on the next call. If scrub was switched off when the broker started, restart it: sudo systemctl restart gh-broker.` The branch's own new row pins the old text and changes with it; no existing line does. The sentence in 400.md needs the same change.

## 1. No grant from before the restart can be used

Right. There are two barriers: the flag, and the grant's connection id, which no connection after the restart has. `batch_draw` and `batch_cancel` both check that id.

- **Every action except `help`** goes through `handle`, which ends the old grants before anything else. A failed read or a failed write refuses the call and keeps the flag.
- **Two first calls:** both run in the store's section, one after the other, and the flag is checked again inside. A grant made by the first can't be ended by the second.
- **Outside `handle`:** the marker timer and the manual queue write the state on with its grants, but use none. A closing socket ends only its own grants. The write guard and `otp_status` don't look at grants. `batch-revoke` only ends one.
- **After the flag is cleared:** `import` ends live grants itself, `reset` leaves none. A daemon call between the move and the write of either sees no file, and the write then brings the ended grants. A file copied in by hand isn't covered by the flag; there the connection id is what stops it, as before.

Low, older than this branch: only grants that are live at that moment are marked. If the clock is ahead at start, an old grant looks expired, nothing is written and the flag is cleared. With the clock put right it looks live again. It can't be drawn, but it can block a reserve for the same repository until it expires. Marking every grant that isn't revoked yet would close it. Fits #396, own step or issue.

## 2. The reservation

True. It survives, lapses after 15 minutes by default, and using it needs a scrub code from after the reserve. The corrected paragraph is true, the `batch_draw` part included: a batch reservation survives and can become a grant after the restart.

## 3. `check`

- One attempt at a time, shared by timer and calls. Waits are 1, 2, 4 … 32, 60, 60. A check started by a call leaves the running timer and its wait alone.
- `service.start()` runs once: after success the timer is cleared, and calls no longer start a check.
- `settleIds` catches every failed lookup, and each has a time limit. A throw in `service.start()` would be an unhandled rejection and end the process, as before. Nothing in it throws today; a `catch` with a log line would be cheap (low).
- **Clock put back:** calls start no check until the clock has caught up, so "call again in a minute" isn't true then. The timer doesn't depend on the clock and still runs, after an hour at most. Low.
- **Shutdown:** the timer doesn't keep the process alive.
- **Can an agent cause more than one a minute?** No. A call starts one only a minute after the last one ended, and only for users in `scrub.agents`. The timer can add its own just after, so two can fall close together now and then. Each check is one lookup per listed repository plus the login.
- The log says when a check fails, but not when one works again. One line there would help (low).

## 4. What is said, and when

- The tool stays listed for a file that is malformed, unreadable or without permission. A call gets the reset and import advice, or "could not be read just now (…); try again". True in each case.
- A failed write at start switches scrub off with the reason, as designed.
- "Changed config or credential needs a restart" is true.
- **A corrected owner still needs a restart** (or a changed file). The refusal is remembered by the file's number, time and size, and `chown` changes none of them. Line 44 of the docs says so correctly. 400.md and its test 29 say the next call works, and there is no such row. Correct the design, or don't remember a refusal for missing permission; the second is the better behavior, since the advice until then is a reset. Not a must-fix here.

## 5. Rows, mutants, docs, commits

- The new rows are green by reading and reach their point. The reservation row is a guard, green before too.
- All 15 mutants fit the source and each has a row that kills it. None removes the line from only one of `reset` and `import`; the row checks both.
- `656b5f9` changes the existing test exactly as in `signoff-396b.diff`, nothing else. The existing row for a failed write at start is unchanged and still holds.
- `head.sum` and `src.patch` (against `5692b32`) match, and there is no `dist/`. With both steps in one PR, the red stage covers step 6 only; step 5 had its own.
- Commits are signed and neutral. The tree is clean.

# Second review: steps 5 and 6 together, `2cbad08`

Head `2cbad087b012903bf161b17b4e92028e869975cf`, base `dc339cc`. Only the change since `656b5f9` and the pod files. By reading only; nothing was run.

**Verdict: accepted, no must-fix.** Both pod scripts and CI still have to be green.

- **The two texts are fixed.** `docs/scrub.md` points to "A failed start". `reset` and `import` name the restart for the case where scrub was switched off at start, and the unit name is right. The branch's own row follows; no other code, test or existing line changed.
- **Pod files.** `head.sum` matches the source, and `src.patch` is exactly the diff from `dc339cc`, so the red stage takes both steps back. Both scripts run the rows of both steps red and green. `run.sh` has 18 mutants of step 5, `run2.sh` all 15 of step 6, each with the test files they had before.
- **The dropped mutant (`start-ignores-busy`) is void.** It removed `throw new Error(busyReading(read.busy))` from `setup.ts`, and step 6 took that line out. What it guarded, old grants left live after a failed read at start, is now guarded by `done-unread` and `no-settle-at-call`.

**Can a grant that looked expired at start, with the clock ahead, be used once the clock is right, without a new code? No. It stays low.**

- `batch_draw` compares the grant's connection id with the caller's before anything is drawn. The id is 16 random bytes made per connection, never told to the agent, and none from before a restart exists afterwards. A call that doesn't match revokes the grant instead.
- `batch_cancel` has the same check. The later looks at the grant (marking it drawn, putting it back, the attempted delete) belong to a draw that already passed it, and no draw outlives a restart.
- What remains: until it expires, or a draw attempt revokes it, the grant is shown as not revoked and can block a reserve for its repositories.

# After the pod's first run: `47128db`

Head `47128db33cefd46219b1fcd5fe9b40cc9fdfe9a5`, on `a8bbc41`, since `2cbad08`. By reading, no tests run here.

**Verdict: accepted, no must-fix.** The pod run and CI on this commit must be green. My earlier review missed that the fixture's `protectedRepos` lacked the holding repo, so I followed every row to its last line this time.

## The await

Right. `createScrub` always passes `settleStart`, so in the broker every action but `help` still waits for it. No call can get past it:

- `createScrub` tries it once itself before the service is handed out.
- After that each call waits for it before the retention sweep and before the action.
- Two calls at once go through the store's lock. The second finds it done.
- A failed read or write refuses the call and leaves it to do for the next.

Only a service built without `settleStart` skips it, which is tests only. Those calls now take the same steps as on `next`, so the raced create in `scrub-actions` has its old order. In the broker each call still takes the extra step, the same for all of them.

## The rows

- **The fixture:** the id check needs the holding repo in `protectedRepos`, and `docs/scrub.md` shows it that way. That check is the same on `next`.
- **Id checks:** `infra` is looked up once per check, so the counts hold. The waits come out as 1, 2, 4 … 60, 60. Ten refused calls start one check, and its success clears the timer.
- **State file at start:** all five rows get past the id check now and match their texts. The one-time failed write and the second read both hit `settleStart`, as meant.
- **Reservation:** see below.

All rows are green by hand.

## A refused call and its reservation

This is the behaviour on `next`; step 6 didn't change it. The approval is marked as used before the code is looked at, and any refusal but "busy" voids the reservation. A missing code is such a refusal. The corrected row is right: the reservation survives the restart, and after the refused open there is no chain.

Low: the row could also expect that the reservation is gone at the end.

## Pod files

`head.sum` matches. `src.patch` is the diff from `dc339cc`. No `dist/`. The edits of both scripts still match the changed line; `no-settle-at-call` removes it whole. Commits signed and neutral. No test line from `next` changed.
