# Review of #480: the holding repo with Issues turned off

Exact SHA `8ec9530bc56299dd4476a9cc1816080ca96de115`, only what is on top of `93daa39`. **Not accepted: one small must-fix.** Done by reading; nothing of the project was run.

## Must-fix: the new wrapper drops GitHub's status

`holdingIssueCount` (`holding-lock.ts` 102-105) catches every error of the second count and throws a new `Error` with the repo's name in front. The new error has no `status`, and `errStatus` doesn't look at `cause`.

The marker clean-up needs that status (`marker.ts` 91 and 236). When the GraphQL request is answered with 401, 403 or 429, the marker keeper now:

- looks again at once, because a missing status counts as worth another look;
- doesn't set `blocked`, so every later action that changes the state asks GitHub again during the wait;
- no longer says "GitHub answered 403" in `session_status`.

`docs/scrub.md` line 32 promises the opposite: after a 401, 403 or 429 the broker waits. The issue list before it is not wrapped and keeps its status.

**Fix:** keep the error and change only its text, for example `err.message = ...; throw err;`. That keeps `status` and `response` and needs no more lines. **Row:** a second count that fails with status 403 rejects with the repo's name in the text and with `status` 403. The current source fails it.

## 1. One check

- Both callers use `expectNoIssues` in `rest.ts`. The moved function is the same line for line, except for `export` and `signal?` in the type.
- No import cycle: `rest.ts` imports only types.
- The texts fit the holding repo, and its name stands in front. There is no link in this text. "Try again" is right at all four places.

## 2. The four places, and what happens while Issues is off

| Place | Result |
|---|---|
| `session_open`, first open | Refused before the code is checked; the reservation is void, as for any failed read here. Reserve again |
| Batch draw of an open | Refused; the item stays ready |
| `lock_release`, `lock-clear` | Refused before anything is written |
| Marker clean-up | The marker stays, `session_status` says why, and the wait doubles up to an hour |

- Nothing gets stuck: with Issues on again, the next call or the next timer run goes through. A scrub that already holds the lock doesn't read the count at all, so its further sessions, returns and `abort` go on.
- **Noise:** nothing goes into `manual.md`. The log gets one line per failed run, at most hourly in the end, plus one for each action that changes the state. That is how every failed run behaves today.
- **Only pull requests:** the second count is asked and decides. 1,000 pull requests or more are refused before it, as before.

## 3. The extra request

One GraphQL request, only when the list shows no issue. It isn't a write, so no budget, pacing or hourly cap changes. It shares the 10-second limit of the list before it, which is enough for at most ten pages in normal conditions. The time windows of codes and reservations stay the same.

## 4. The line in `scrub-verbs`

Needed and right: without it the second count gets a list and throws. The row now looks at the signal of the second request instead of the list's; both come from the same object. No other fake goes red. The other rows that call the real count have an issue in the list or stop earlier, the GitHub fake answers the query since #391, and everything else replaces `holdingIssues` or `holdingIssueCount`.

## 5. Rows, mutants, docs, files

- **Rows:** green by hand. The refusals are red on the old source.
- **Mutants:** all three apply, and each has a row that fails. After the fix, one that goes back to a new `Error` belongs in the list.
- **Docs:** the added sentence is right.
- **Pod files:** `head.sum` matches, and `src.patch` is the diff against `93daa39`. Both change with the fix.
- **Commits:** signed, conventional, neutral.

---

# Round 2: `70e0f89fca797cc814e9e03251d2ad3943cafb7b`

**Accepted for this exact SHA. No must-fix.** By reading; the pod run still has to confirm.

- **Only this changed** since `8ec9530`: the two lines in `holdingIssueCount` and one new row.
- **The clean-up waits again:** the same error is thrown with its status, so a 401, 403 or 429 gets no second look, sets `blocked`, and `session_status` names the status. A timeout is fine too: Octokit wraps it in its own error, whose text can be changed.
- **Row and mutants:** the row is red on `8ec9530` (no status) and green now. `holding-new-error` brings the old fault back and that row catches it; the rewritten `holding-unnamed` applies and is caught as well.
- **Pod files:** `head.sum` matches, and `src.patch` is the diff against `93daa39`. Commits are signed, conventional and neutral.
