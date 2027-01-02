# Review: 396f, 487 and 494, moved onto #506

Only what the move changed and how it fits. By reading (`git range-diff` against the old states), no tests run here, plus `casts.mjs` (exit 0) and `existing-lines.sh` (no existing test line changed) in all three. `head.sum` and `src.patch` fit, every mutant pattern matches. The run's results weren't seen here.

## 396f: `21da1270cc9de0d27d149846b4ce3361600cb7d3`

**Verdict: accepted at exactly this SHA.** No must-fix.

- **`requireLock`:** the OTP commands and the broker's OTP state keep their messages word for word. It is a plain error as before, so the exit code stays. The scrub commands and the broker's scrub write use the same function.
- **Lock refused:** all words come from `heldText`. A root command throws `StateBusy`, "Nothing was changed, run the command again": true, since every root write comes before anything else is done, and `reset`/`import` take the lock before the file is moved. The broker says only that the state wasn't saved, which is right after a GitHub call.
- **No lock possible:** nothing is written any more, both sides say why, one row each.
- **`syncDir: true`:** only warns, after the rename and still under the lock.
- **Same decision twice:** no. Held or not is decided in `withLock`, lost in `requireLock`.
- The link row's own file holds the same row as before.

**Low, all three `run.sh`:** the mutant stage counts any failing exit as killed, also a run without tests. The fix from 505/506 can't be copied as it is: these runs use `--bail=1`, which can leave tests skipped, and `ran` refuses skipped ones. Drop `--bail=1`, or check only for a failed count.

## 487: `c6cad5454f3bdadafd170b0f914ffb0652ea55a5`

**Verdict: accepted at exactly this SHA.** No must-fix.

- Unchanged: the four commits have the same code and rows as before; only the paragraph beside them in `docs/scrub.md` differs.
- It fits the new base: the list of changed chains is printed after `swapState` has returned, so a refused lock prints none of it.
- The low on `run.sh` holds here too.

## 494: `b71584b5509eb2bc5c1bbb218907ca492a1a56d9`

**Verdict: accepted at exactly this SHA.** No must-fix.

- **Run twice:** read in all callers. Each section writes once, as its last step, and a second run comes only after a refusal that wrote nothing. It starts from a fresh read, under the lock, with all checks again. Lines for `manual.md` go with the refused write and are queued anew. So nothing is counted, appended or refunded twice. The archive isn't written twice: its errors aren't retried.
- **Snapshot:** `skipped` and `accessGranting` start over, and what was read stays as it was.
- **Second try after the refund:** not possible. The refund starts only once both tries are over.
- **Can't be made:** not retried. Held, changed, or gone for a moment: one more try. That is decided in one place (`SaveRefused`).

**Low**
1. The comment on `savingAnswer` says the second try "waits for that writer". Not for a holder already waited for in vain: `withLock` then tries once without waiting. That keeps the stop at half a second; only the comment is off.
2. Older, not from this PR: in `issue_transfer_out`, `phaseChanged` is set before the write. If that save fails, the error is only logged and the answer still says `moved-out`. Its own issue.
3. The low on `run.sh` holds here too.
