# Review of the first PR of 383.md (steps 1 and 2)

Branch `fix/scrub-approvals`, head `0ee8f22fff7ff15f1449842b6a66834e40fc272a`, on 52508ea. By reading only. No test was run.

**Not accepted yet.** The approval and the send are built as designed. One HIGH is wording only, but the wording leads to a deleted repo. The pod run will also end with `RESULT bad` as it stands.

## HIGH

### 1. The text after a failed DELETE sends people into the late-DELETE hole

`sendDelete`, the `if (gone)` branch (service.ts 2932-2949).

- **Retry used, no answer.** The text says "GitHub may still finish it. Don't delete, rename or transfer the repo by hand now." and then "The one retry is used: delete the repo on GitHub, then reserve the delete, which confirms it." Those contradict each other, and no time is given. Following the second sentence confirms the delete, `repo_create` runs at once (step 5 isn't there yet), and the late DELETE goes to the new repo, because it is addressed by name.
- **First DELETE without an answer, retry refused with 404, 422 or 429.** The text says "nothing is on its way". That is true only for the retry. The first DELETE can still be open.

Fix:

- Say "nothing is on its way" only when `a.saw === null`.
- In every other case give the time, also with the retry used: `The one retry is used. Reserve the delete after <time>: if the repo is gone by then, that confirms it. If it is still there, delete it on GitHub and reserve again.`
- Add "and don't run abort before then". `abort` has no stop in this version, and it would move issues into a repo that may be about to go.
- Ten minutes is not proof. Until step 5 the text should also say to look at the repo before `repo_create`.
- Add both cases as tests. Test 11 covers only the first attempt without an answer.

The hole itself is older (#383) and not larger than before. The problem is that the new text gives the instruction.

## MEDIUM

### 2. "gone before the delete — the crash recovery confirms it" is no longer true

service.ts 2856. `attempted` used to be saved before this read, so the next reserve confirmed it. Now nothing is recorded on a first attempt. The next reserve then goes to the coverage proof (1096) and refuses with "the old id is not visible in a complete owner list". `abort` has nowhere to move issues to. `repo_create` needs the phase `deleted`. Only root's `retire` is left.

Recording nothing is right, because this call didn't delete the repo. The text has to change: it wasn't this call, find out whether the repo was deleted or moved, and otherwise root's `retire`. For a retry (`saw !== null`) today's text is right.

### 3. #365 isn't complete: some failures after the code lose its result

These throw a plain error, so the router writes the audit row without `otp`:

- The save that writes `attempted` fails (disk full, or the file changed): 2899. `npm_ack` and `batch_approve` wrap the same case, `repo_delete` doesn't.
- The `confirmed` save fails: 2972.
- `voidHere` can't save after the code was refused (4392), or in `refuseSave` (2862).
- The last `mustRead()` in `useApproval` fails after the code (4395).

Wrap them and add `repo_delete` to test 7a's "the write after the code fails". Until then `Resolves #365` is too early. The attempted save matters most, and its text should say that nothing was sent.

### 4. The pod run can't be green

- **Red, passes.** `red-pass-ok.txt` lists 3 tests, but by reading 10 pass on the old code, all in `scrub-approval`: the three under 5; 7 for all four actions (the old code had the same `spentAt` check); 7b with a cancel; 7b with someone else's reservation; and 7c (the old last save didn't look at the reservation). The three guesses are right as guards. The other seven are guards too and need their lines.
- **Red, error type.** On the old code test 12 stops in its second `reserve()` with a `ScrubRefusal`, not with a failed assertion. `red-exempt.txt` is empty, so that is `RED UNEXPECTED`. Catch it with `expect(...)`, or list it.
- **Mutant "lapse clears a running reservation" survives.** In 7c the other call is a `reserve`. `checkSlotFree` (1053) refuses it before `lapse` is reached, because that check also looks at `running`. So nothing tests the line in `lapse`. Use a call that lapses first, for example `cancel` with a wrong reservation id.

## LOW

1. **A change by root during the code check is overwritten by an open.** `openSection` works out `record` on the first read. `useApproval` reads again after the code, so the store's check for a changed file passes, and the older `record` is written over it. A `retire` or a reset by root in those milliseconds is undone. The old single save refused that. Compare the scrub with what the check saw and refuse if it differs. For an ack or a batch approval, a halt in the same moment is also not seen; the draw checks again.
2. **`abort` doesn't know about running calls.** `refuseDeleteInFlight` (5155) looks only at the expiry. The delete now keeps its reservation past the expiry, but `abort` stops waiting at the expiry. It was so before. Adding `|| this.running.has(reservation.id)` closes it for the single delete.
3. **The open's last save can shorten a cooldown.** If the reservation was cleared by a repeated call and somebody else has reserved and cancelled meanwhile, `cooldownUntilMs` goes back to now plus the cooldown. Use the larger of the two when the reservation isn't its own.
4. **`running` can keep an entry in `repo_delete`.** `useApproval` runs outside the `try/finally` (5408). If its last read fails, the entry stays until a restart. Move the call inside, as `session_open` does.
5. **docs/scrub.md** promises more than the texts do:
    - "If one of them fails or shows a change … the refusal says so": the four "shows a change" refusals don't say that nothing is recorded as sent.
    - "A refusal after the code says that the code was used": those four and the failed-DELETE text don't.
    - "names the time ten minutes after the attempt": not with the retry used.
    - "the refusal says nothing is on its way": see finding 1.
6. Both new test files have `@Filename: tests/scrub-batch-approve-audit.test.vitest.mts` in the header.
7. The mutant "the retry is counted on every send" really never counts it. Rename it. A mutant that always counts is missing.
8. Test 5 covers three of the design's checks. The lock, the marker and the holding count are missing. The open already checked those after the code in the old version, so they would be real red rows.

## Checked and fine

- **Nothing counts twice.** The checks, the used mark and the code run without an await inside one locked section. The mark is on disk before the code is checked. Two calls at once: the second sees `spentAt`. A crash after the mark costs one approval and nothing else. A failed mark checks no code. The delete save checks that the reservation is still its own, so a cancel or a repeated call before it stops the delete.
- **Halt or expiry between the checks and the code:** both are checked again in the section, and halts once more in the delete save.
- **A draw that fails halfway** stays drawn. The wait for the write slot comes before that. A draw never goes over an earlier attempt. A draw and a single delete at once: the save compares `attempted`, so only one goes out.
- **`session_open`'s two saves.** A crash between them leaves `spentAt` and no chain. `cancel` works, or the expiry; after the cooldown a new first open works. After the second save it is a continuation, as before.
- **The retry** is counted in the delete save, only over an earlier attempt. The reserve still refuses a second one.
- **One DELETE.** `github.repoDelete` is called in one place (2916).
- **`abort` during a draw's last reads** can still put an issue into the repo. The old code had the same gap (it cleared `attempted` and moved the issue). It belongs to step 3.
- **Test lines.** Exactly the 31 agreed old lines, with the agreed new text. One new line is wrapped by the formatter. No other existing line changed.
- **Checks.** None lost. `npm_ack` gained the halt and the "already recorded" check in its section.
- **Pod scripts.** They use no git. `src.patch` equals the diff of `src`, `head.sum` fits the tree, all nine mutants match exactly once, and every named test file exists. The other eight mutants should be killed.
- **#403** is done: all four actions check the expiry at the start and right before the code.
- All seven commits are signed, and the wording is neutral.

# Second review: 5fef5239e60f29424522d6ae5f4b8b6500c7d72f

On be3d5e4 (#384), which is on 9c06b20. By reading only. No test was run.

**Not accepted yet.** The busy path is sound. One false text is left, **a new broken case in the same place as finding 1**, and the pod run still can't be green.

## MEDIUM

### 1. A refused DELETE can still be told "nothing is on its way" and "the one retry covers it" when both are wrong

The condition is `refused && a.saw === null`. `saw` is also null after an `abort`: it clears `attempted` with the first issue it moves back, and keeps `retries`. The way there: a DELETE without an answer, the retry without an answer (`retries` 1), `abort` moves one of several issues back, the issue is moved out again, the delete is reserved, and GitHub answers 422. The text then promises a retry, but the next reserve refuses ("already retried once"). It also says nothing is on its way, although the earlier DELETEs were never settled.

Fix: `refused && a.saw === null && !sent.retriesUsed`. With `retries` at 0 the same can happen after one unanswered DELETE and an `abort`, and this version can't tell that apart. So the text for a refused first DELETE should say only what is known: `GitHub refused this delete. Reserve the delete again: the one retry covers it.` "Nothing is on its way" can come back with step 5's `deleteSent`. Add a test with `delete: { attempted: null, confirmed: null, retries: 1 }`. docs/scrub.md has the same sentence.

### 2. The pod run ends with `RESULT bad`

- **The mutant "the save doesn't compare attempted with what the call saw" now survives.** Its test changes `attempted` while the code is checked. The new second run of the checks after the code already refuses that, with the same text. The mutant needs a test that changes `attempted` during the last reads.
- **Red, error type.** `red-exempt.txt` is empty, but on the old code these don't end in a failed assertion:
    - the three "running entry is not left behind" rows (open, delete, and the one in `scrub-delete-send`): `running` doesn't exist there, so a `TypeError`;
    - "a cooldown set meanwhile by someone else stays": the first open refuses, so a `ScrubRefusal`.
- **Red, passes.** "a retry keeps the crash-recovery text" passes on the old code. `red-pass-ok.txt` has no line for `scrub-delete-send`. The ten lines for `scrub-approval` fit.

## LOW

1. **DELETE failed, and the read after it failed too.** The text is only "the delete's follow-up read failed (…) — the record stays attempted". This is the least certain case, and it has no time, no "no abort" and no next step. Give it the same text as an unanswered DELETE.
2. **The repo already gone at the first last read.** That is where it is normally noticed, and it still says "the live repo is not the reserved id … anymore". The new text comes only at the fourth read. docs/scrub.md promises it for all.
3. **`acquired` isn't reset.** The open's checks now run twice, and `acquired` is set outside them. If the scrub got its lock between the two runs, the second run writes over it. Set it to false at the start of the check.
4. **Two "running entry" rows test nothing.** A wrong token refuses before an entry is made. Use a snapshot read that fails, and a refusal after the code. The row in `scrub-delete-send` is real.
5. **Busy, and the mark can't be taken back.** The text says "send it again" and then "this reservation can't be used again". Leave out the first part.
6. **Not tested or written down:** busy for `batch_approve`, a mark that can't be taken back, and a mutant without the taking back. docs/scrub.md doesn't mention busy.

## The busy path

- **Only for a code that wasn't counted or used.** `busy` is set in one place, `underLock`, when the lock wasn't got. The locked run of the decision hasn't started then. The run before it stops at the first write, before anything is changed. An error from inside the locked run, a lost lock or a failed save included, is never `busy` and voids the reservation.
- **No extra tries.** A right code and a wrong one both answer busy, so nothing can be learned about a usable code. A spent or too early code is still told as such, as before, and voids the reservation. When the lock is free again, the first wrong code counts and voids. The expiry and `createdAt` stay, so a busy lock doesn't prolong anything. A locked user is refused before the lock is asked for.
- **No second use.** An accepted code is saved as used before the gate returns, and that way never ends in busy.
- **Nothing gets in between.** The mark, the check and the taking back run without an await in one locked section.
- **A crash before it is taken back** leaves `spentAt`: one approval lost, the way out is `cancel` or the expiry.
- **Taking it back fails:** the reservation is voided. If that fails too, `spentAt` stays on disk and every later use is refused. If root changed the file meanwhile, the save refuses and root's change stays.

## The earlier findings

- **1:** done for the cases named then. The retry-used text has one step at a time and the time. Open: MEDIUM 1.
- **2:** done, but see LOW 2.
- **3:** done. The `attempted` save, the `confirmed` save, `voidHere` and the last read carry the code's result. `Resolves #365, resolves #403` is right now.
- **4:** the ten lines and the `lapse` mutant are right. The new tests bring new gaps, see MEDIUM 2.
- **LOW 1 to 8:** done. Running the checks again after the code sees a halt, a retire or a reset by root, and the refusal carries the code's result.

## The rebase

- `git range-diff` shows five commits unchanged. The first fix has the busy branch added, the other only its context.
- #418's two busy branches are replaced by the one in `useApproval`, which all four actions use. #389's archive code in `service.ts` is untouched.
- Still exactly the 31 agreed old lines, with the same new text as before.
- `src.patch` equals the diff of `src`, `head.sum` fits, and all ten mutants match once.

# Third review: 0b3faeb170dd147ea8b650c941cb5e267b86db74

The diff since 5fef523, by reading only. No test was run.

**Not accepted yet. There is another wrong case in the failed-DELETE message.**

## MEDIUM

### 1. Wrong case: GitHub refused the DELETE and the read after it fails

service.ts, the `catch (readErr)` in `sendDelete`. This branch never looks at `err`, the DELETE's own error. After a 404, 422, 429 or a rate-limit 403 it says "GitHub may still finish the delete", names a time and forbids everything until then. What is known is the opposite: GitHub refused this delete. The refusal itself isn't shown at all. This is not exotic: at a rate limit the DELETE gets the 429 and the read right after it does too.

It is safe, because it only makes people wait. But it isn't true, and it breaks the decided rule.

Fix: work out the lead and the next step from `isRefundable(err)` and `retriesUsed` once, for both places, and let the read only change the part about the repo:

| DELETE | Retry | Lead | Next step |
| --- | --- | --- | --- |
| refused | unused | `GitHub refused this delete.` | reserve again, the one retry covers it |
| refused | used | `GitHub refused this delete.` | the wait text |
| no clear answer | either | `GitHub may still finish it.` | the wait text |

When the read failed, replace "the repo is still there" with `the repo could not be read afterwards (…)`, and always show the DELETE's error. Reserving again is right there too: if the repo is gone, the reserve confirms it. Tests: a 429 on the DELETE and on the read, with the retry unused and used. docs/scrub.md: "whose follow-up read fails too gets the same text" has to follow.

### 2. The pod run can't be green, because the two rows of `scrub-otp-busy-delete` aren't expected anywhere

They fail on next itself: the fixture's snapshot has no `format`, so the reserve refuses it as an old snapshot. The file is the same as on 9c06b20. It isn't this branch's fault, but the scripts don't say so:

- `run-all.sh` has the file in its first stage. Any failure there ends in `RESULT bad (the targeted files failed)`, before the red stage and the mutants run.
- `full-b-expected.txt` is empty, so the full run reports both rows as unexpected.

Best: add the `format` line on next, with the owner's yes for the existing test, and rebase. Otherwise take the file out of the first stage and write both rows, with their full names, into `full-b-expected.txt`. Until the fixture is right, `repo_delete` with a busy gate is covered only by the new row in `scrub-approval`.

## The message in the states that reach it with the repo still seen

| `attempted` before | `retries` | DELETE | Text | True |
| --- | --- | --- | --- | --- |
| none | 0 | refused | refused, reserve again | yes, also after an `abort` cleared an unanswered attempt: nothing is claimed about that one |
| none, cleared by `abort` | 1 | refused | refused, the retry is used, the wait text | yes |
| set | 0, so 1 after the save | refused | refused, the retry is used, the wait text | yes |
| any | 0 | no answer | may still finish, the wait text, reserve again | yes |
| any | 1 | no answer | may still finish, the wait text, the retry is used | yes |

The single delete and the draw share the text. docs/scrub.md says the same for these.

Older and not from this PR: when the DELETE failed, the name reads as gone and the owner's list still shows the id, the text starts with "the delete landed" and goes on with "the delete's outcome is not settled". The first part isn't known there.

## MEDIUM 2 and the six LOW of the second review

- **MEDIUM 2:** fixed. The `attempted` mutant has a test during the last reads and dies. The three `TypeError` rows and the cooldown row are exempt with the right names. The guard in `scrub-delete-send` is listed, and so are the four new busy rows. By reading, 14 and 1 pass on the old code, as listed. The new busy mutant dies.
- **LOW 1:** changed, but it brought MEDIUM 1 above.
- **LOW 2:** done, a repo that is gone gets the new text at both identity reads.
- **LOW 3:** done, `acquired` starts at false in each run.
- **LOW 4:** done, both rows now refuse after the code.
- **LOW 5:** done.
- **LOW 6:** done: busy for all four actions, a mark that can't be taken back, the mutant, and the docs.

## The rest of the diff

Nothing else new. Exactly the 31 agreed lines. All commits signed. `src.patch`, `head.sum` and all eleven mutants fit the tree.

# Fourth review: 56303f11a03dd4fbccd7b0d2cf1c9c41a84f0192

The diff since 0b3faeb, by reading only. No test was run.

**Not accepted yet. The message can still say something untrue, and one path beside it does too.**

## MEDIUM

### 1. "GitHub answered 500." when GitHub never answered

service.ts, `notDone`: `errStatus(deleteErr)` decides between "GitHub answered <status>." and "No answer came from GitHub.". But Octokit puts status 500 on its own network errors: in `@octokit/request` 10.0.16, `dist-src/fetch-wrapper.js`, a rejected `fetch` becomes `new RequestError(message, 500, { request })`, and an `AbortError` gets `error.status = 500`. The broker's own 10-second limit (`GH_BROKER_SCRUB_TIMEOUT_MS`, `AbortSignal.timeout`) ends there too. So every timeout and dropped connection reads "GitHub answered 500.", and "No answer came from GitHub." practically never appears. The step after it is still safe. docs/scrub.md is right about the intent, the code doesn't do it.

A real answer carries `err.response`, Octokit's own error doesn't. Fix: say "GitHub answered" only when `err.response` is there, and take the status from it.

The table test misses this, because its "no answer" row throws a plain `Error` without a status, which the real client doesn't do, and its status rows have no `response`. Build the rows like the client: a status error with `response`, and a network error and a timeout with status 500 and no `response`, both expecting "No answer came from GitHub.".

### 2. A failed DELETE with the name gone and the list not settled: "the delete landed", and a reserve that refuses

After a failed DELETE whose read shows the name gone, `sendDelete` goes on to the owner's list. If the list still shows the id or isn't complete, the text is "the delete landed, but the delete's outcome is not settled …". That it landed isn't known; the repo may have been renamed or transferred. GitHub's answer isn't shown either.

The next step can be wrong too. `unconfirmedDeleteWhy` gets only three arguments here, not `currentFullName` and `retrySpent`, so it always says "the recovery is a fresh delete reserve". If the list still shows the id, a reserve under the old name refuses; with the retry used, one under the current name does too, and the recovery is root's. The helper already has both texts, the other three callers pass the arguments.

The text is older than this PR (it is on next), but it is a DELETE that didn't clearly succeed. docs/scrub.md now says that here "the delete is confirmed … as usual and no message is written", which isn't so when the list doesn't confirm it. Fix: say "the delete landed" only when the DELETE itself succeeded, otherwise give its answer; pass the name and `sent.retriesUsed`; correct the docs sentence. An existing row in `scrub-delete.test.vitest.mts` (line 1043) pins the current text, so check whether it needs a sign-off.

## LOW

1. The table test compares with `startsWith`, so anything wrong after the text gets through. Compare the whole message: single ends in " The reservation is voided.", a draw in nothing.

## What holds

- With a real answer from GitHub (any status), the repo still there or unreadable, the retry used or not, also after an `abort`, single and draw: every sentence is true. With the retry unused, a reserve after the time either confirms or gives the one retry. With it used, the text sends people to delete the repo on GitHub before the second reserve. The reserve's cooldown is shorter than the ten minutes.
- A different id at the name has its own refusal, and it is true.
- No old text and no choice by `isRefundable` is left in this path or in docs/scrub.md.
- The 31 agreed lines are unchanged: since 0b3faeb only `scrub-delete-send.test.vitest.mts` changed among the tests.
- `run-all.sh` is honest now. The rebased branch (8aa9a96) differs from 56303f1 only by the `format: 1` line, which the two red rows needed, so stage one and the empty `full-b-expected.txt` fit. `src.patch` and `head.sum` fit that tree, and all twelve mutants match once.

# Fifth review: 5ee7cd562206d2c65b4a0d5e47ed799c4d154ae3

The diff since 56303f1, on 11ab008, by reading only. No test was run.

**The message is right in every state now. One docs sentence is not true, so not accepted yet.**

## MEDIUM

### 1. docs/scrub.md says the "delete landed" text "doesn't claim more than the list showed"

It does: it says the delete landed, after a DELETE that failed and while the list still shows the id or is incomplete. That is what #435 is about. Fix: drop the clause and end the sentence at "which is not the message above". If the docs should say more: "that text can say more than is known (#435)".

## LOW

1. **`@octokit/request-error` in the tests: make the error through the direct dependency.** Use `new Octokit({ request: { fetch } })` from `@octokit/core` with a `fetch` that rejects (`TypeError` with a cause), one that waits on a real `AbortSignal.timeout`, one that is aborted, and one that returns a `Response` with the status, and catch what `request("DELETE /repos/{owner}/{repo}", …)` throws. That needs no new dependency, and the errors are the library's own. Now `network`, `timeout` and `aborted` copy fetch-wrapper by hand, so a library change would go unnoticed. A dev dependency would only fix the import, and could drift to a different version than the client uses.
2. **383-status500.md** has every place in scrub where a 500 without an answer gives an untrue text: `marker.ts:241` and `service.ts:6568`. Four harmless ones are missing: `github.ts:609` (404), `service.ts:5894` (422), `7196` and `7428` (404). Outside scrub, `src/core/verbs/merge-recovery.ts:374-387` has the same fault ("returned HTTP <status>"); it belongs in the same issue.

## What holds

- **`answerStatus`:** a real answer has `response.status`, also when its body can't be read. A network error, a timeout and an abort have no `response`. Errors before the request (the name, the credential) have none either. A GraphQL error's `response` has no numeric status. Nothing in this path wraps an error; a wrapper without a `response` would read as no answer.
- **The table** compares the whole message with `toBe`, with the void sentence for a single delete. The new mutant (`errStatus` instead of `answerStatus`) dies on three kinds of row.
- **Nothing in 383-status500.md belongs to this PR.**
- `service.ts` differs from 56303f1 by two lines only. The four changed existing test files are identical to 56303f1, so the 31 agreed lines stand.
- All commits are signed. `src.patch` and `head.sum` fit the tree, all thirteen mutants match once, and the `format: 1` line is there, so the empty `full-b-expected.txt` is right.
