# Review of three small scrub fixes, stacked on #386's first part

Base `e0ba0bf8b52782432beb04105c909d2cf4d10e3b`. By reading only: nothing of the project was run. The GitHub issues weren't opened; the fixes are compared with L1 and L2 in `440-review-3.md` and with `386-pr1-review.md`.

| Issue | SHA | Result |
|---|---|---|
| [#449](https://github.com/CLDMV/gh-broker/issues/449) | `f5dbdee6aac7d6a26c3345600730798e715c6954` | **Not accepted**: one text, M1 |
| [#450](https://github.com/CLDMV/gh-broker/issues/450) | `2fbcbb14a6c3039a236526bc026c32353d259c80` | Accepted |
| [#460](https://github.com/CLDMV/gh-broker/issues/460) | `bb3e744a97ae4201bde808bcc419c269c32971eb` | Accepted |

The last two are stacked on the first, so their SHAs change with its fix. Only the rebase needs a look then.

**Past A or B: NO.** Line numbers are those of `bb3e744`.

## #449: a draw whose session runs out during the reads

The check is right: `startSessionLive`, the existing function, in the section that marks the item drawn, after the last read and after the wait for the write slot (2775). It covers `delete` and `npm_ack`. A closed session was already caught by `sameGround`, just above. An `open` draw is left out, rightly. A delete already sent is not touched, because a drawn item never gets here.

### M1, must-fix: the refusal leads into a halt

The text is "the chain at X has no live session anymore — the item is not drawn". It names no way on, and the obvious next step undoes the fix:

1. The session runs out during the reads. The item stays `ready`.
2. The agent draws again.
3. The first session check (2672, or 2699 for the ack) now finds no live session and goes to `bucket4`.
4. The item is dropped and the chain is halted `batch-refused`. Only root's `resume --after-batch` clears that, and the approval for this repo is gone.

A way out exists: a continuation's reserve isn't blocked by the ready item (`checkGrantHolds` runs only for a first open), and after its `session_open` the draw goes through, as long as the grant is still live.

**Fix:** say so, for example "… has no live session anymore. Nothing was drawn; the item stays ready. Open a continuation session first, then draw it again: a draw without a live session drops the item and halts the chain." Match the new words in the test row.

### Low

- **L1:** the item can still be used up when the session runs out after the mark, during the last reads of `sendDelete` or the second registry read of the ack. No DELETE is sent. The window is much shorter, and this is the place `440-review-3.md` asked for. Own issue if wanted.
- **L2, older:** when the session is *closed* during the reads, `sameGround` says "draw it again if the item is still ready". That leads into the same halt. Own issue, or the same line while M1 is fixed.

## #450: no reserve after the last session was closed

- **Paths:** checked before the npm, issue and destruction reads (1414) and again in the section that saves the reservation (1516), so a close during the reads is seen. After a restart it still holds, because `closedAt` is in the file. After a continuation the last session is the new one, so the reserve works again.
- **Nothing refused that has to work:**
  - A session that only ran out can still be reserved for, and the reservation keeps it alive.
  - A delete already sent whose reserve only confirms it is settled earlier (from 1290) and never reaches the check. If the repo is still there, the one retry needs a continuation first, which the text says.
  - `abort` is not touched.
- **One function:** `refuseClosedSession` serves the reserve, its section and the two calls that use the code. `sessionLiveUntil` stays the rule for "live".
- **Text:** continuation, then reserve again. With a reservation pending it also says to cancel that first, which is needed because it holds the one slot. This works.

### The open point: a batch reserve still accepts a closed chain

**Right, not a gap.** Its code can be used: the draw looks at the session when it runs, and a continuation can be opened while the grant is live. `docs/scrub.md` line 174 says a `delete` list can be approved before any chain has started. A refusal here would break that way of working.

What is missing is a hint. A draw without the continuation drops the item and halts the chain. A line in the batch reserve's answer for each chain whose session is closed would help. Low, own issue.

### Low

- **L3:** the four "closed or ran out" refusals (3118, 3295, 5855, 5988) don't name the continuation. No longer a trap for the single calls, because the next reserve says it.

## #460: the phase is checked again before a write

- **Paths:** the check is in `spendInAction`, in the section that spends the budget, before anything is sent. That covers `issue_edit`, `relink`, `comment_rebuild` and `dispatch`, the four a waiver can move out of their phase. The other callers (`settings_restore`, `secret_access`, `placeholder_delete`, `holding_delete`) are checked too. For all but `placeholder_delete` the phases a waiver leads to are allowed, so nothing new is refused. A chain with a placeholder left can't leave `created`.
- **A write already sent** is saved through `resolveSentScope`, which has no phase check. Unchanged.
- **One function:** `requirePhase`, and `dispatchRefusal` for a dispatch, asked twice through one small closure. The onboarding entry still runs in a later phase.
- **After the spend** a write can still wait for its slot while root waives. `docs/scrub.md` line 180 says a write already counted against the budget goes out, so this is as documented.
- **Low, L4:** the dispatch refusal in the section doesn't add "Nothing was sent to GitHub by this call", as the others do.

## Tests and scripts

- Three new test files. No existing test is changed.
- **Existing rows** in `scrub-one-action` that end the session at every wait still match by reading: the new draw text matches `/no live session/`, and the `reserve` row accepts a chain left as it was.
- **Red:** every new row fails on an assertion without its fix, except the ones `red-pass-ok.txt` lists: two for #450 (a session that only ran out) and one for #460 (the onboarding entry).
- **Mutants:** 3, 4 and 3. Every old text occurs exactly once, all are valid code by reading, and each can die on an assertion in the row it names.
- **Scripts:** the sum is checked first, then the targeted files, then the stages. All three `head.sum` match, and each `src.patch` is exactly the diff from its own base.
- No row draws again after the refusal of #449. A row for refusal, continuation, second draw would prove M1's text.
- Commit subjects are conventional, each issue has its closing keyword, and there are no real names or addresses.

## Second look

By reading only; nothing was run.

| Issue | SHA | Result |
|---|---|---|
| #449 | `1ca86ae1007c41e92c7bab1dbcdead79c3950f7e` | **Not accepted**: an existing test row goes red, M2 |
| #450 | `f2c3c756fac33605bf2c2824dc431ccfdcb9ccb6` | Its own three commits are accepted. The tree has the red row from #449 |
| #460 | `7ac8607d1fc307faf73f47811baf823928a3826d` | Same |

`git range-diff` shows all three commits of #450 and all three of #460 as identical (`=`) to the ones accepted before. After M2 they need a rebase and the same check.

**Past A or B: NO.**

### M1 and L2 of the first look: done

One function, `requireSession`, gives one text. It is called at the mark (session ran out) and in `sameGround` (session closed). The way out is right for both:

- the item stays `ready` and nothing is halted;
- a continuation's reserve isn't blocked by the ready item;
- the next draw finds the new session.

### M2, must-fix: the new text breaks an existing row

`tests/scrub-one-action.test.vitest.mts` line 878 expects a `batch_draw` whose session is closed during a read to answer `/nothing was saved|closed or ran out/`. The row is "batch_draw: X's session is closed and Y's made live at every wait", checked at line 1072.

1. The row draws a `delete` item, parks each read before the DELETE and closes the session.
2. `sameGround` used to answer "… nothing was drawn and nothing was saved …", which matches.
3. It now calls `requireSession` first, and that text has neither phrase. The row fails.

**Fix in the source, not in the test:** "nothing was drawn, nothing was saved and the item stays ready". Change `WAY_ON` in the new test to match. The row at line 1554 still matches (`/no live session/`). This file is in the targeted list of `run-all.sh`, so the pod run would have shown it.

### Where the text isn't quite true (low, none blocks)

- **The grant is near its end.** The mark checks that the grant is live, but the continuation takes a reservation and a code. If the grant expires meanwhile, the next draw says "grant … expired — nothing was drawn". No halt and no dropped item, but the continuation's code didn't help this draw. "while the grant is still live" would cover it.
- **The session name.** The next draw has to use the name the grant was approved under. Drawing under a new name of the continuation revokes the whole grant. The docs say so, the text doesn't.
- **A chain already halted** is told so before any read. If a halt and a close both land during one draw's reads and the item is still `ready`, the text sends the agent to a continuation; its reserve then names the halt before any code is given.
- **The repo is gone or renamed** and the session was closed during that same read: the text points to a continuation first, and the draw after it ends the grant. Rare.

### Tests and pod files

- The four rows (`delete` and `npm_ack`, ran out and closed) go the whole way: refused with the new words, still `ready`, no halt, a real continuation reserve and `session_open`, drawn again. By hand they pass.
- All four fail on an assertion without the fix, so the empty `red-pass-ok.txt` is right.
- **Mutants for #449:** 4. Each old text occurs once, and each dies on the text assertion of the row it names. Those of #450 and #460 are unchanged and still match once.
- All three `head.sum` match their trees. Each `src.patch` is exactly the diff from its base (`e0ba0bf`, `1ca86ae`, `f2c3c75`).
- `Resolves #449` is in `f5dbdee`, which is still in the branch.

## Third look

- **Accepted, no must-fix:** #449 `880f7fb55ceee8e098e6cf8f5bfe72c854ec275a`, #450 `c9069dd9393282a147904286d0f7073f73b142ce`, #460 `71f4da6fe93ac5bb3a1747a5ba2f567cb1f5a223` (both rebases all `=` in `range-diff`). By reading; the pod run still has to confirm it.
- The name rule is true (`batch_draw` revokes the grant when the name isn't `grant.session`). Existing rows match: 878 on "nothing was saved", 1200 on the old words because its session stays live, 1554 on "no live session". Every mutant's old text occurs once, and all three `head.sum` and `src.patch` are right.

## #461 and #462

By reading only. #461 is `08996519d1f405dc4cd90246cb2e243c2618f60c`, #462 is `7caeb9f23b48f381cbb16450f46d769d5ccbed52`.

**Can one approval lead to two deletes, or to a delete nobody approved in that form: NO.**

An item becomes `ready` again in one place only, `putBack`. For a delete it runs in the same store section that would otherwise write `attempted`, after the check that `attempted` is still what the call saw (always empty for a draw). So nothing has been sent when it runs.

| Case | What happens |
|---|---|
| Crash after the mark, before the section | The item stays `drawn`, used up. Nothing was sent. |
| Crash or failed save while putting it back | Either still `drawn` or `ready`. Nothing was sent. |
| Crash after `attempted` was saved, before or after the DELETE | The item stays `drawn`. Even a `ready` item would be refused, because a draw refuses a chain with `attempted` set. |
| The same item drawn twice in parallel | The first holds the repo's in-flight entry until its draw ends. The second is refused at the mark, or finds the item `drawn`. Drawn after the put-back, it runs every check again. |
| A DELETE with no answer | Fails after the section. The catch only adds a reason. The item stays `drawn`. |
| The retry of a sent delete | Single path only, with its own reservation and code. It never reaches `putBack`. |
| Grant expired, revoked or cancelled as a whole | `sendDelete` refuses before the session check, and `putBack` checks again. The item stays used up. |
| Drawn again after the continuation | Compared with the approved destruction set, id and name again. Same as an item that was never drawn. |

**With #383 (`5e954a908bd6637416a8dacfa5a9c2bc52a9b54f`): still NO.** Its `deleteSent` entry is written in the same save as `attempted`, after the put-back. Its own waits (an open transfer, too many issues in holding) come before the session check and leave the item used up. A trial merge has one conflict, at the mark: `requireSession` and `moveWaits` were added at the same spot. Both must stay. That conflict comes from #449, not from #461.

### #461

- **Must-fix, one sentence:** `docs/scrub.md` line 192 still says "A step that fails after its draw stays drawn, so retrying it needs a per-repository reservation". That is no longer true for a session that ended before anything was sent or recorded. The comments on `batchDraw` and in `drawStep`'s catch say the same.
- **Low, own issue: a cancel of one item during its draw is lost.**
  1. A grant has X and Y, and X is being drawn.
  2. `batch_cancel` names X. X is `drawn`, so it isn't dropped. The answer shows it as `drawn`, with `dropped` empty.
  3. The session ends and X goes back to `ready`, because Y keeps the grant alive.

  Before #461 X was used up at that point. X is deleted only if the agent opens a continuation (with a code) and draws it again, and a second cancel works. Not past A or B.
- **Low:** while X is `drawn`, a second batch for the same step can list it. After a put-back it can be `ready` in two grants, each with its own code. Still one delete: the second draw finds the repo gone, ends its grant and halts the chain.

### #462

- **Must-fix: the batch note should also name run-out sessions.** The draw treats both the same: item dropped, chain halted, and only root clears that. In a mixed list, a note that names A says by its silence that B is fine. Use the draw's own test, `sessionIsLive` on the last session, and say "no live session at …". The new row's text (`closed at …`) changes with it.
- **The other texts are true on every path.** The single refusals void the reservation, so "a continuation session first, then reserve again" is the right order. The dispatch text is used only before the write.
- **Low:** the `npm_ack` draw still has its own copy of "the session this call started in was closed or ran out …" as the fallback. `sessionEndedText("the ack write refuses")` gives the same text. It appears only when the grant is over.
- No way out leads into a halt. The note's `detail.note` doesn't collide with an existing field.

### Rows, mutants, pod files

- **Existing rows still match:** one-action 875, 876 and 1554 on "closed or ran out" or "no live session", 878 on "nothing was saved", actions 3168 on its full text. Phases 101 and advance 208 are refused at the first check, which has no suffix, and both compare a part of the text anyway. The rows in `scrub-batch` that expect `drawn` after a refusal have other causes (attempted, revoked, halted) and stay right.
- **New rows:** by hand they pass, and fail on an assertion without the fix, except the three listed in `red-pass-ok.txt`. Those three rightly pass both ways.
- **Mutants:** 4 and 4. Each old text occurs once, and each dies on an assertion of the row it names.
- **Pod files:** both `head.sum` match their trees over `src` and `tests`, and each `src.patch` is the diff from its base.
- The pod run still has to confirm all of this.

## #461 and #462, round 2

By reading only. #461 is `0cb05c508538ede564d996f320fe510ec0f7e752`, #462 is `814fc5a36d91c590dcc64351fb06efb09a6dc9a8`. Neither is accepted yet. **Two deletes, past A or B: still NO.**

**Correction to my last section:** I wrote that the new rows of #462 fail on an assertion without the fix, and that its mutants die on one. That was wrong for the batch note rows. See must-fix 1 of #462.

### Can a canceled item become ready again: no, on every path

`putBack` is still the only place that sets `ready`, and it refuses an item whose reason is `cancelled`.

| When the cancel comes | Result |
|---|---|
| Before the mark | The item is dropped. The mark finds it isn't `ready` and refuses. |
| Between the mark and the refusal, by name | The mark and the in-flight entry are set in one section, so the cancel always sees the running draw. The reason is kept and the item stays `drawn`. |
| The same, whole grant or no other item ready | The grant is revoked as well. The item stays `drawn`. |
| After the put-back | The item is `ready`, so it is dropped, also while the draw is still ending. |
| Named in another case | Compared in lower case. |
| Crash after the cancel was saved | The item is `drawn` with the reason. Nothing puts it back after a restart. |
| The cancel can't be saved | The call fails, so nobody is told it worked. |

No field was added: `reason` already existed and is an optional string. An older file parses as before, and an older broker reads the new one and never puts anything back.

### #461, must-fix

1. **The new row "delete: a cancel of the whole grant leaves the item used up" fails on the finished code.** The cancel revokes the grant. `sendDelete` checks the grant before the session and refuses with "the grant is no longer live (revoked: cancel or expired) — the attempted write refuses". The row expects "closed or ran out while the call ran". The `npm_ack` row is right, because that step doesn't check the grant first. The delete row needs its own text. Its line in `red-pass-ok.txt` is wrong for the same reason.
2. **The two "cancel of one item" rows stop the red stage.** On the old code `note` is missing, and vitest's `toMatch` throws a `TypeError` for anything but a string. The red stage accepts only an `AssertionError`, and `red-exempt.txt` is empty. Use `expect(answer).toMatchObject({ note: expect.stringMatching(…) })`.
3. **The answer of `batch_cancel` isn't always true.** "That step is running and is not stopped" is wrong when the cancel ends the grant: a delete that hasn't been sent is then refused, as row 1 shows. "It may still finish" is true in both cases.
4. **A finished delete is shown as canceled.** If the step succeeds after the cancel, the item keeps `drawn` with the reason `cancelled`. `pending`, `session_status` and the next draw ("is drawn (cancelled)") then suggest that nothing happened, though the repo was deleted. A reason of its own, such as "cancel came while it was being drawn", is true either way, and `putBack` can check for that.
5. `src/scrub/types.ts` line 315 still says "drawn never moves back".

**Low:** the running check compares only the repo name. A cancel in grant B, where X was drawn earlier, while grant A is drawing X, overwrites B's recorded outcome and says X is being drawn there.

Docs line 192 and the comments in `service.ts` are right.

### #462, must-fix

1. **The four batch note rows stop the red stage, and two mutants don't count as killed.** Same cause: `expect(out.detail.note).toMatch(…)` with no note is a `TypeError`. It affects both "last session was closed" rows, "ran out" and the mixed list, and the mutants "the batch names no chain" and "a run-out session is not named". Use `expect(out.detail).toMatchObject({ note: expect.stringMatching(…) })`.

**The source is right.** The note uses the draw's own test and names closed and run-out sessions, in mixed lists too. The ack fallback now comes from `sessionEndedText`.

### Pod files and range-diff

- `range-diff`: the four earlier commits are all `=`. Two new commits in each branch.
- Both `head.sum` match, and each `src.patch` is the diff from its base (`71f4da6`, `0cb05c5`).
- Every mutant's old text occurs once: 6 in #461, 5 in #462. All of #461's die on an assertion. In #462, the two named above don't.

## #461 and #462, round 3

**Accepted, no must-fix:** #461 `fddceebb82f547fc711ddbf57f99c2876e032d1b`, #462 `44f92a8a4a7ae36951459118c5cb45aa273af612`. By reading only; the pod run still has to confirm it. Two deletes, past A or B: still NO.

### My points

- **The cancel's reason:** "cancel came while it was being drawn", one constant for the cancel and `putBack`. It stays true when the step finishes. A failed step replaces it with its own outcome, and by then nothing can put the item back.
- **The answer:** "That step may still finish; the item is not put back to ready" is true with and without a revoked grant.
- **The low point:** the in-flight entry now carries the grant's id, and the cancel compares it. Only a draw sets it, so dropping the check on the action's name loses nothing.
- **`types.ts`:** both comments are right.
- **The `!` in the range-diff:** context only. `CANCEL_MIDWAY` and `REOPEN` are both kept, and the changed lines are the same.

### Rows, in the order of the checks

**#461** (red base `71f4da6`)

| Rows | On the finished code | At red |
|---|---|---|
| Session runs out or is closed, 4 rows | Refused, `ready`, continuation, drawn once | Old refusal text, AssertionError |
| Grant revoked meanwhile | `npm_ack` doesn't check the grant first, so the session text comes | Passes, listed |
| Refused for another reason | The issue count comes before the save | Passes, listed |
| Cancel of one item, 2 rows | The second item keeps the grant alive, then the session text | No `note`, `toMatchObject` gives an AssertionError |
| Whole grant, 2 rows | Delete: the grant check comes first. `npm_ack`: the session text | Pass, both listed |
| Step finishes after a cancel, 2 rows | Delete and ack go through, the reason stays | Reason is missing, AssertionError |
| Cancel in another grant | That grant's outcome stays | Passes, listed |

Five rows pass at red and five are listed.

**#462** (red base `fddceeb`)

| Rows | On the finished code | At red |
|---|---|---|
| Single calls, 3 rows | Two refuse where the code would be used, `maxIssueNumber` in the save before the DELETE | The way on is missing, AssertionError |
| Batch note, 4 rows | The note names the closed and run-out chains only | No `note`, `toMatchObject` gives an AssertionError |
| No note while live | No note | Passes, listed |
| Dispatch | The suffix is there | The suffix is missing, AssertionError |

### Mutants and pod files

- 7 in #461 and 5 in #462. Each old text occurs once, and each dies on an AssertionError in the row it names.
- Both `head.sum` match. Each `src.patch` is the diff from its base. `run-stages.sh` and `mutate.mjs` are the same as for #460.

## #465

**Accepted, no must-fix:** `16442b5b3c5e0a7de599b94cea4f7a0d29336800`, by reading only. The builder is right: for a batch `npm_ack` the reserve never reads the set, the summary shows only the packages, the detail leaves the set out, and the reservation and the grant hold an empty placeholder. The new sentence is true, and nothing is lost: a single delete compares at its call, a batch delete at the approval and at the draw, each with the set its own reservation showed. The row is green by hand, its mutant matches once and dies on `not.toHaveBeenCalled`, `head.sum` matches, and there is rightly no red stage.

**Low, older than this change, own issue or left alone:** two neighbouring sentences in `docs/scrub.md` are too broad for `npm_ack`. Step 2 says the approval is void if a repo "would now lose more", and step 3 says a draw makes every check of the per-repository call.

**Follow-up, accepted:** `fb1c64aefff87c06b1c2cf3b3ed0794bbc5b9bf0`. Only steps 2 and 3 in `docs/scrub.md` changed, and both are now true for all three steps. For `npm_ack`, `batch_approve` checks the repo's id, halts and an unproven create again; the packages are checked again at the draw.

**On `origin/next` (`8910d7c`), accepted:** `60178888fe90a3b033405bc74799df23a1610f47`, by reading only.

- **Docs:** the batch list has #377's text and all three #465 changes. Nothing is lost, and every sentence is true on `next`.
- **Row:** test and harness are unchanged from `fb1c64a`, and the row is green by hand without the stack. The reserve and the draw of an `npm_ack` don't read the set there either, the single `npm_ack` does compare it, and the fixture has no recorded ack.
- **The pod files are stale and must be remade before a pod run:** `head.sum` is still the old tree's, the mutant's old text (`packagesLeftOut`, from #386) doesn't occur on `next`, and `run-all.sh` names `scrub-npm-ack-renewal`, which isn't there.
