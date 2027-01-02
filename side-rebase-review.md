# Side branches on 386d a269090: 483, 481, 482, 495, 496

Read only, nothing run. Range-diffs against `backup/<name>-r2` (496 against its own two commits, 78d1ba2..3e65864).

| Branch | Head | Verdict |
|---|---|---|
| 483 | 72c4924fbf27ca32bc61123cf288bf956d7af114 | accepted |
| 481 | 3e38dd1dada63b1eb519352694b6e8a3cf5fa89d | accepted |
| 482 | 938e3178db83c54b5095c51273bc0c468eb1f31a | accepted, with S1 |
| 495 | 2421af2b98ded07e6b76ef99a788dab42d7aac66 | accepted |
| 496 | bc7d07f1c9aebe9b91538db5e3a827d460207a72 | accepted |

No way past rule A or B found, and nothing blocks a merge.

## 482

**`signal()` and `givenUp`: right.** Without a caller's signal it is 386d's signal unchanged. With one, either the caller's abort or the 60-minute limit ends the operation, and `limitedClient` joins that with each request's own timer. The abort therefore reaches a request already sent, and one still waiting for the pacer is stopped by `still()`. One wrong text, never shown: after the caller's abort `limited` says "cut off after 60 minutes". `settleSwitch` keeps only the status, and so does 495's audit row.

**`settleSwitch` losing its save: safe in every case found.** The note is removed only by the save itself.

| What happens after the lost save | Result |
|---|---|
| Rest of the same call | the chain's actions, `finish` and `abort` included, are refused; status, closing and cancelling work |
| Next call, or the next start | settled again; switching off twice does no harm |
| No next call | if the switch-off landed, Actions is off and only the note is out of date; if it failed, Actions may stay on until the next call or start, saved or not |
| Root's `retire` | names the repo; the note isn't settled any more |
| Root's `reset` | names the repo from 496 on; on 482 alone it does not |
| The next try fails though the first one landed | says "may still be on", and drops a waive of `actions`: too careful, never too lax |

**What is said of Actions after a lost save:** the refusal says it "may still be on" and asks to switch it off by hand, though it is already off. The line "Actions was switched off" is dropped from manual.md with the refused write; its text goes to the daemon's log if the save got as far as queueing it. The next settling writes it again. From 495 on the audit row says "done".

**S1 (should fix, doesn't block):** this is a save of GitHub's answer, so under 494's rule it belongs in `savingAnswer`. A short clash with another writer now refuses the call and asks for a needless step by hand. Give it `did` only when `ended` is "off" ("Actions was switched off on ..."), and add a row for one refused save and one for two. This was so before the move as well.

**`saveRestore`:** both saves go through `savingAnswer`, keep 386d's `warn` words, and remove the note only when they land. `noteActionsSwitch` rightly stays a plain save: it comes before the write.

## The others

- **483:** only imports, neighbouring docs text and the place of `scrubWords` differ. The dash is looked for before quoting; the printed command matches the rows.
- **481:** only docs context differs. The failed read is saved through `saveRestore`.
- **495:** patches unchanged. The rows are written before the save, so a lost save doesn't lose them.
- **496:** `reset` keeps next's `reportTime` and `reportLost(..., repair)`, then names the notes. The place in the parser rows matches `refuse(place, "switching")`.

**Own issue, low (suspected, from reading only):** `scrub import` of an older copy that has the same chain without the note drops the note silently; only `reset` names it. Not caused by the move.

## Checks

- New rows were read against the real texts and stand-ins, and they fit. All five branches add new test files only; no existing test line changes.
- Heads, clean worktrees, signatures, `head.sum` and `src.patch` match. Every mutant's sed changes its file.

# S1 built: 496 a79c2dd2a6c5e3f490eca3f58c8f6030e30d2c4c (two commits on bc7d07f)

**Accepted.** Read only, nothing run. S1 is solved: the save goes through `savingAnswer`, tries again, and names what GitHub did only when `ended` is "off". No way past rule A or B.

## The memory (`offUnsaved`)

It only chooses the words of a refusal. The note decides whether a call is refused, and every call first settles by looking on GitHub again, so a wrong memory can't let anything through.

| Case | Result |
|---|---|
| Actions switched on again in between | the next call clears the memory, looks, and switches off again |
| Repo deleted or recreated | the settling finds the repo by its new id, never by name |
| Another scrub or chain of the same name | keyed by the old repo's id, so not mixed up |
| Root's `retire` or `reset` | the entry stays behind, but nothing reads it: the chain has ended or is gone |
| Restart | the memory is empty, and the start settles again |

**One false case, very unlikely, words only.** All in one process:

1. Two saves are refused, so the memory is set.
2. Root imports an older copy that has the chain without the note. The entry stays.
3. A new `settings_restore actions` switches Actions on, and its result can't be saved either.
4. Meanwhile a second call is waiting for another chain's settling. It began while the restore was running, so it skipped this chain.
5. That call reads the old entry and says "was switched off" though Actions is on. It is still refused, and the next call settles.

## Simpler: leave the memory out (recommended, doesn't block)

The second try makes the case rare, the log already says "Actions was switched off on ... — this is not recorded", and the next call settles by itself either way. One text without any state is true in both cases: "Actions may still be on in <repo> (...). Call again; if this comes back, switch it off by hand at <link>." A look on GitHub at that point would be worse than the memory: one more request, and a third text for when it fails.

If the memory stays:

- Nothing proves that it is cleared: without `offUnsaved.delete` every row still passes. Add a row (two refused saves, then a next call whose switch-off fails, which must say "may still be on") and that mutant.
- Clear it before the `unsettled` check, or key it by the chain's nonce and the note's time. Either closes the false case above.

## Rows and mutants

- Both rows are red on the old source for the right reason and fit the real texts. Three new mutants apply, and each has a row that fails on it.
- `head.sum` and `src.patch` (against 482) match; both commits are signed; no existing test line changes.
- Nit: the new test file has a stray `/**` with a blank line above its description.

# 496 f963173dc6a4b23b4cfa20f4fd7ba41894661627 (replaces a79c2dd)

**Accepted.** Read only, nothing run. The memory is gone. The refusal says "Actions may still be on in ... (a switch on's result was never saved): call again, and if this comes back switch it off by hand at ...", which is true whether the switch-off failed or only its save was lost. `reset` and `retire` keep `switchLeft`'s words exactly; both texts share `mayBeOn`. The two new rows fit the real texts, and the existing rows on "Actions may still be on in ..." still fit. All six mutants apply; `head.sum` and `src.patch` (against 482) match; both commits signed. Nit: the stray `/**` above the new test file's description is still there.
