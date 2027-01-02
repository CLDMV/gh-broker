# #383 PR 2: build review 4

Head `497df36d7862577580a1bd6c7f6e1b48703cc531`, base `d99bb05b9118e16d56eecdee241f60e26f98dc36`, last look at `229ab82`. Read only. No test, script or pod was run.

**Verdict: the code is accepted at this SHA.** No new case gets past either rule. Nothing found is a must-fix for the owner. One test-tool line has to be repaired before the pod run, or part 4 of the mutants ends bad.

## Before the pod run

**Mutant 77 changes nothing.** In `tmp/pod/mutants.json`, "the data of the mutation is not kept" has the same text as `old` and `new`. The test then passes, `run.sh` prints SURVIVED and `PART=mutants4` ends with `RESULT bad`. Make it drop `data: envelope?.data` in the move out. `mutate.mjs check` should also refuse a mutant whose `old` equals its `new`.

## 1. The nine points

| Point | State | Row |
|---|---|---|
| A, refusal of the whole mutation | Fixed as decided, in `moveRefused` and `refusedWhole` | "what counts as a refused move": four no-answer rows, four that end the entry |
| B, look before the number | Fixed for the reported case | "a move back that arrives under a new id"; mutant 74 |
| C, late line once | Fixed for the reported case | "is not written again by a retry"; mutant 45 |
| 4, old read | Fixed, the rule has no switch any more | 13 |
| 5, `standing()` | Fixed, it asks `openMoves` | 14; mutant 75 |
| 6, texts | Fixed: run it again first, `retire` second, commands quoted | "asked for again later before retire is named" |
| 7, rows and mutants | Rows are there. Every `old` text occurs exactly once, no two mutants are the same. 77 is empty, see above | |
| 8, scripts | Fixed | |
| 9, duplicates | Fixed: `lookEach` and `writeArrival` | |

By reading, each row would fail without its fix. No run has shown it yet.

## 2. The builder's notes

- **Adoption by number only with no open move:** right. An open move is looked up by every means first. With no entry, the number is the only trace, and the two walk rows cover that.
- **`proveAdopted` and `proveNotTransferred` stay apart:** right. They answer different questions and share `sourcePlace` for the common one.
- **A lone `FORBIDDEN` ends the entry and keeps the operation spent:** right. Nothing moved, so nothing is open. The missing refund is the older rule for a missing right.
- **Delete, pin and unpin use the same check:** right and small enough for this PR. It is the same decision, so a second version would be a duplicate.

## 3. The two rules and the flow

No new case found. A second request goes out only after a look shows the issue where it was. A mixed answer with `FORBIDDEN` leads to a look and then stops. An unreadable or unclear look sends nothing.

## 4. Other writes that could read a wrong "refused"

Line numbers are those of this head.

| Line | Real? | Why |
|---|---|---|
| 3516, `DELETE` of the repo | No | One REST request, no retry of the broker's own. 404, 422, 429 and a rate-limit 403 are answers that nothing was deleted. A network error or timeout has status 500 and stays open. Only this request's own entry goes: after a retry answered 404 because the first DELETE finished, the first entry stays. **Rule 2 holds.** This code is new in this work, not in `origin/next` |
| 9768 and 9986 creates, 9894 comment, 8858 dispatch, 7194 repo create, 10581 edit | No | One REST write each. The refusal covers all of it |
| 5956 holding labels and milestones | No | It refunds only when nothing was created yet |
| 7794 `settings_restore` | Yes, small | A rate limit after earlier items landed refunds the operation. The items are recorded, so only the budget count is wrong |
| 8738 `secret_access` | Yes, small | The same, after earlier grants landed |
| 10428 relink | Was real for `pin` only | GraphQL with data beside the error. Fixed here. The other fields are single REST writes |

7794 and 8738 are in `origin/next` as well. They are the ones for the issue. No issue, repo or open request is affected. Line 5956 already has the right rule: refund only when nothing was written.

The "No" rows rest on GitHub's status codes meaning what they say. No case against that is known.

## 5. Texts, docs, scripts, changed lines

- `head.sum` matches the tree and `src.patch` matches the diff to the base.
- A named file with no summary, no passed test or a skipped test fails the targeted parts. The mutants run their files unchanged first, with the same check. The red part fails on skipped tests.
- `ex-386l-2.txt` is identical to the earlier list, so no further existing line changed since the last look.
- `docs/scrub.md` still fits, apart from the first low point.

## Low

1. **One look more than the docs say.** `issue_transfer_back` on an open move can look four times: before the number, after it, and after each of two requests. The docs say at most three.
2. **A wrong "foreign issue" halt is still possible in a narrow window.** Steps: a move back got no answer and lands under a new id; the next call reads the old id from stale data as still in holding; the read by number already shows the new id. The chain halts as `foreign`. Nothing is sent and nothing is lost, but root has to `resume` and the text is wrong. With an open move, "not confirmed yet, run it again" would fit better for an issue that came from holding.
3. **The late-delete line can be missing.** Steps: `abort` is refused for an issue, which stays in `retry`; the scrub goes on to a delete that gets no answer; root releases it; `abort` runs. `retry` isn't empty, so the line for `manual.md` is not written.
4. **It can also be written twice,** when the first move back was refused by a rate limit, because `retry` is put back.
5. **No row for the kept `data` in the move back** (`transferNode`). The code has the same shape as the move out, but its own copy.
6. `writeArrival` in `issue_transfer_back` ignores a halt from `recordArrival`. The number is compared just before, so no way to reach it was found.

---

# Second look at 449eb3d09ded4e160f0de7a95368c3adff63a6b3, after the red pod run

**Not accepted.** One must-fix in src, three things that turn the next pod run red. Read only; nothing was run. The acceptance of 497df36 was by reading and missed faults in the test setups, so "expected" below means expected, not proven.

## Must-fix

1. **`stayed` in `lookEach` can credit an issue to the wrong record.** Steps:
   - One chain has two open moves out, A and B, whose issues were created in the same second.
   - The look finds nothing under A's id. It reads B as still in the old repo, from old data or just before B's request finishes.
   - B arrives in the holding repo under a new id. A's own issue is not listed there yet.
   - The search for A finds one issue, B's, and no longer counts B as a rival. It is recorded under A's number.

   If A's issue is listed too, there are two hits and the answer is "ambiguous", which is safe. Records of other chains still count as rivals.

   Reach: `issue_transfer_out` settles every open move before it starts one, so the current code leaves at most one open move out per chain. No sequence of current calls was found that gets there; a state file with two `pending:` records does. The row in `scrub-adoption-rival` (from 386l) wants exactly this credit, and has such a state.

   A narrower form that keeps the row: after a hit, read the `stayed` moves again and count each one as a rival unless it is still in the old repo. That closes the late arrival, not a read that is old twice. Closing that too means refusing, which changes the 386l row, so that is the owner's decision.

## Before the pod run

2. **`tmp/pod/head.sum` is the sum of f63ff39, not of 449eb3d.** The last commit came after it was written. The red part and all mutant parts stop at once. The sum for this head is `09e20fa2865900a8d68c16cbaeb570ddfa4bfc8161113ec663f2d50b1148fc0a`.
3. **Five rows in `scrub-one-action` still fail:**
   - `the table covers every action in the code's list` (#383 part, line 2000) sorts `SCRUB_ACTIONS`, a list of objects. It needs `.map((a) => a.action)`, as line 515 has.
   - `relink` with a move out, a move back, the own delete, and a taken-over delete with the repo there: the table gives `value: "bug"` (line 418), and labels need a list, `["bug"]`.
4. **Five rows in `scrub-resume-kinds` still fail;** the file is unchanged since 497df36. The `repo_create` row creates id 43 while the `repoFacts` stub reads 42. The four `root's read of the owner's repo list` rows have a config without `owners`. `SLOTS.md` lists them as red on 386e's own branch and postponed. `targeted2` and `mutants4` both run this file, so both end red.

## `settleMoves`

- "nothing was spent or sent" is used for the first look only. Every caller runs `settleMoves` once per call, before it spends a code or sends a request, so the sentence is true on every path read. After a request the text is "what this call did on GitHub is not recorded in it".
- With no open move the halt is no longer noticed there. Every caller refuses a halted chain in its own next section, so no path past a halt was found.
- Low: the first looks in `nextToReturn` and `issue_transfer_back` still use the second text although nothing was sent.

## Changed rows

- None got weaker. `manual-queue` 22b/22c: `settings_restore` has always recorded a failed item and answered with `failed`; the rows now also check the status. `marker` 11: a failed marker write is tried once more, so two errors are needed. `retire`: one line replaced by its exact new text. `resolve not-transferred`: the issue now is in the old repo, as the call requires. `reserve`: one chain, so the write share fits.
- Low: `move-retry` row 8 follows the code's text. "What this call did is not recorded" is slightly untrue there, because the open request is recorded.
- The new lines in `red-exempt.txt` and `red-pass-ok.txt` fit. The exemption for `reset` ("changed while this command ran") is no longer needed.
- **Cause of "reset says what it forgets":** a fault of the stub. `reset` moves the state file aside with `rename`, then writes a new one that must not exist yet. The stub's `rename` did nothing, so the old file was still there and the write refused. The real `renameSync` fixes it.

## `issueOrigin` in `scrub-actions.test`

- The read is needed: `refuseRecordedTwice` is new in this PR and asks it when a recorded issue in holding has the same creation second. The pacer row serves the same issue twice, so it gets there.
- `from: []` means "did not come from holding", so the move goes on. Nothing else in that file reaches the call, so no other row changes meaning.
- It is a changed line in an existing test file, so it needs the owner's yes.

## The other rows

- Of the 25 to 32 failures in `scrub-one-action`, about 21 have a proven cause: 16 are fixed by the new setups, 5 are the ones above. The log shows only the tail of the rest, so their result is not known.
- `scrub-one-action` is in neither targeted part. Its first run at the head is the unchanged run in the mutant parts. A separate run of that file first would show the rest.

---

# Third look at 587bab08d916110b31a3e89a561609c337eab0a1 (diff to 449eb3d)

Read only; nothing was run. **src accepted. The head is not ready for the pod run: four rows are still expected to fail.**

1. **`scrub-resume-kinds`, the four `root's read of the owner's repo list` rows.** `owners: {}` gets past the first loop of `validateRefs`, which then calls `credName(config.scrub.otpSeed)` (`src/secrets.ts:122`). The config of the rows has no `otpSeed`, and root passes the raw file without validation, so `undefined.startsWith` throws. The rows need for example `otpSeed: "cred:scrub-otp"` in `scrub`; only its form is checked, it is never read. `targeted2` and `mutants4` run this file.
2. **The second read of `stayed` is right.** `searchHolding` is the only place that credits a search hit for a move out. Its other caller, `lookAt`, passes no `stayed` moves, so there every other open record counts as a rival. Any second answer but "there" refuses, an unreadable one included, and nothing is saved. Without the line the new row fails, because the hit is credited; a mutant covers it.
3. Low: a `stayed` move of another second also refuses when its second read isn't "there", though it is no rival. That is safe, and the next run settles it.
4. The `repo_create` row should pass: id 43 and the create's own description are now what the check reads.
5. `scrub-one-action`: the action list and the four `relink` rows are right. No other row is known to fail; the cut log leaves some unknown. `targeted3` now runs it first.
6. `head.sum` and `src.patch` fit this head. All 82 mutants match exactly once.

---

# Fourth look at 03f80a79f38bdf8308ab69e9edcf6f42881c7529 (diff to 625c2d1)

Read only; nothing was run. **src accepted.** No must-fix in the code. **One thing before the pod run:** `head.sum` is the sum of 42b34ec, the commit before. The red and mutant parts stop at once. The sum of this head is `2862308f49139150e2f2440cd4b57600518e635c0676585678c1f0e9a70fd20c`. `src.patch` fits, and all 83 mutants match exactly once.

The two faulty saves were visible in the earlier diffs (`patchChain` took a scrub id and an old id), and the earlier looks here missed them.

## 1. Every write to a chain

**Through the started chain (scrub id, old id, nonce, new id):** all saves after a wait in the walk actions, `abort`, `repo_create`, the restore, `finish`, the refunds, the undo, the halts, the claims, `session_close`, the arrivals, the confirm after a DELETE, and now `patchStartedChain`. `moves.ts` writes nothing itself; it saves through its host.

**Replaced by old id in the last step** (`writeChain`, and the direct writes in `sendDelete`, the draws, `npm_ack`, `session_open`): the section has found the started chain first, under the same lock, and a scrub has one unfinished chain per repo. The old id can't mean another chain there.

**Found another way:**

| Place | How | Can a replaced chain get there? |
|---|---|---|
| `reserve`, last section | id or name, then the nonce is compared | No, refused |
| `reserve`, after its first read | id or name, on purpose from the fresh state | It starts on that chain; nothing was decided before |
| `batch_draw`, halts and the drawn mark | id or name, then the item and the whole chain are compared with the first read (`sameGround`) | No, refused |
| `reserve` batch, owner types | old id and nonce | No |
| `session_open`, continuation | id or name, then the nonce | No, refused |
| `abort`, before the archive (`service.ts` 6317) | **the caller's live session**, not the started chain | See below |
| `src/cli/scrub.ts`, every command | the record read, by identity | No: the save refuses when the file changed since it was read |

**Low, `abort` at 6317:** `resolveActionScope` takes whatever chain the caller has a live session in. It goes on only when that chain records the same issue, and a new chain starts with no records, so no real way there was found. At worst one more archive copy is written; the next section refuses and nothing is sent. `resolveStartedScope` belongs there, so that the class is closed.

## 2. `startedChain` and the new refusal

- It can't take a chain of another scrub: it looks only under the scrub id of the start, and the nonce is random per chain. A chain whose recreated repo was started over is refused too, when the call began with a new id.
- It does take the same chain in a later phase. Its callers check the phase where it matters.
- `issue_transfer_out`: the refusal goes to the undo, which finds the chain gone and says nothing was written on GitHub.
- `abort`: no claim is held; the refusal is thrown as it is.
- An open move that is sent again: the entry stays, which is right, because the earlier request may still be out.
- `issue_transfer_back`: `releaseClaim` throws first.
- Where root retired the chain, the op and the claim end with it. Where root started the recreated repo over (`resume --after-squat`) while the call ran, the claim is gone but **one `transfersBack` op stays spent** in the live session, although nothing was sent. Low: it needs the repo to disappear between two reads of one call, and a further session buys more.
- Low, text: `issue_transfer_back` then ends with "what this call did on GitHub is not recorded in it" instead of "the transfer was not sent", because the error of `releaseClaim` replaces the first one.

## 3. Changed rows

- **24c:** proves its title. The second call moves another issue, waits for the write slot, gets no answer, and the entry has the time of the request.
- **22c:** right. A 500 is not one the agent may waive, and the row still checks "failed with 500".
- **late-walk:** right. The real service always gets the name from its config (`setup.ts`), also after a restart. Setting a private field is a detour; an option of the harness would be cleaner. Not needed now.
- **M3:** proves its title. Only the state after the first read has the record, and the answer names it. It is right that a reserve goes on once the look finds the issue in holding: design row 12 says so, the arrival is saved first, and the counts of both repos are read after it. With the old default the issue was in holding, so the row was wrong, not the code.

## 4. The new row and the mutant

- "the entry of a refused delete" is right: the chain is replaced while the DELETE is out and has the entry, so the old code removes it and the row fails.
- The mutant changes `patchStartedChain` for all callers, but names only "the release of a claim" as the row that must fail. A mutant of the delete's own call would prove the new row by itself. Low.
