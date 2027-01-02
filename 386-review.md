# Review of 386.md

**Verdict: NEEDS CHANGES.** The direction is right: one action table, wider phases, a way out per state, and a text built from the table. Three findings must be fixed before building, and about half of the design can be left out.

Checked by reading `origin/next` (c85cc90), the approved design, #393 at d63f038, #389 at 0c4609b, `382.md` and `384.md`. No tests were run and nothing was tried against GitHub. Statements about a new command are about the design's text, since none of it is built.

## High

### H1. The text says no delete happens without another code, and that can be false

The examples say "Deletes: nothing without a separate code. Deleting the repo needs its own." (386.md:316) and "After a separate code deletes the repo" (326, 337). The design's text section never mentions batch approvals.

**Case:** one batch code approves the delete of five repos. The approved design allows this before the repos are ready (§3c), and `reserveBatch` accepts chains in `open`, `snapshotted` and `moved-out`. The first session on `example-org/repo` runs out. The agent reserves a further session on the same connection, and the person reads "Deletes: nothing without a separate code". After they give the code, the issues finish moving out and `batch_draw` deletes the repo with no other code. The draw checks for a live session on the chain, so this further session is exactly what makes the delete possible.

**Fix:** when a live batch approval still lists this repo as `ready` for a delete, say so: "This session can also delete the repo with no further code: a batch approval given earlier covers it until <time>." Only print "needs its own code" when no such approval exists. The same applies to the npm acknowledgement. Add an example and a test.

### H2. A stuck state before the delete has no way out

`abort` always takes the lowest `in-holding` record and transfers that node. Only `pending:` records are settled first (`adoptPendingRecords`).

**Case:** issues 1 to 5 are in holding. `abort` transfers #1 back, GitHub does it, and the answer is lost (a 502 or a timeout). The record still says `in-holding`, and the error is rethrown. Every later `abort` tries #1 again. If GitHub refuses the transfer, issues 2 to 5 can never return through the broker. The same happens when a person moves or deletes one issue in holding by hand.

Nothing in Table 2 covers this. "Gone there → `issue_rebuild`" works only in `created`; `--gone` covers only pending and rebuilt-pending records. Going forward instead would rebuild a copy of an issue that was not lost. What GitHub answers to that second transfer has not been checked; any refusal leads to the same loop.

**Fix:** before the transfer, `abort` reads where the node is. In the old repo: record it `returned` and go on. In holding: transfer. Gone or elsewhere: name root's `resolve … --gone`, which must also accept `in-holding` records. Add "record says in holding, issue is not" to the walk test.

### H3. D6 lets the agent waive settings nobody tried to restore

D6 turns a failed list read into a recorded failure on every item of that kind, with the read's status. `restore_waive` lets the agent waive any recorded 404 or 422 except protected environments. The code says why that limit exists: "a misconfigured PAT must not let the agent waive away access".

**Case:** the webhooks list read answers 404 because the token lacks a permission. All six webhooks are recorded as failed with 404. The agent waives all six and the scrub finishes, though no webhook was ever tried.

**Fix:** mark these failures as read failures (`from: "list-read"`). A rerun clears them; only root can waive them.

## Medium

- **M1. A recreated repo deleted before any issue moved back.** In `created` with nothing landed, every issue is still safe in holding, yet `repo_create` refuses the phase and D4's `--after-squat` accepts only `deleted`. The design says nothing helps in just one state, after issues moved back; this is a second one, and it is fixable. Let D4 accept `created` when nothing has landed.
- **M2. `retire` leaves the next scrub blocked.** `lock-clear` refuses while any chain of the scrub still records `in-holding` issues, retired chains included. After `retire --strand 3`, with the scrub token lost, `lock_release` can't run and `lock-clear` refuses for good; only `reset` is left. A lost token has no row in Table 2 at all. The walk stops at `finished` or `aborted`, so it never sees this. Fix: `lock-clear` accepts retired chains whose stranded count root already confirmed, and the walk ends only when a new scrub can start.
- **M3. `resolve delete` relies partly on a read the approved design rejected.** It needs a 404 from the repo id, and §5 says `GET /repositories/{id}` isn't used because it isn't in GitHub's API description. The complete owner list, which the command also reads, is the approved proof; it needs §5's warning that a repo transferred to another owner looks the same. The command is also allowed in `snapshotted`, where issues not yet moved out went with the repo. It prints only counts, so the person can't tell which issues were lost.
- **M4. `unretire` before the delete can lose settings.** Retiring lifts the write guard. **Case:** retire in `moved-out`, someone adds a webhook, unretire, delete: the old snapshot has no such webhook and it is gone. Leave `unretire` out, or allow it only after a confirmed delete.
- **M5. Waiving `actions:off` on the person's word.** Root's command can read the setting. It should refuse while Actions is on.
- **M6. An unreadable snapshot kind after the delete is still stuck.** 386 has root waive its items by name. In 382, `restoreCompleteOf` throws on that kind and nothing is recorded to waive. 382 says the exit is `retire`. Pick one; I'd take 382's.
- **M7. Two owners for the comment gap.** 382 says "a short archive never exists" and `issueArchive` throws. 386 builds a partial, merged archive. Only one can be true. See Size.

## Low

- A first open whose snapshot can never be read: `abort` refuses in `open`, so only `retire` helps. Add the row.
- The `retire` refusal says the original "is deleted" when the delete may only have been attempted.
- An onboarding workflow missing from the config stops `finish`, and has no row.

## Do the ways out weaken a protection?

| Way out | Answer |
|---|---|
| Root waives any recorded failure | Safe once H3 and M5 are fixed |
| `resolve --adopted` / `--gone` on a person's word | Acceptable for root with a reason, only where GitHub can't answer |
| `resolve delete` | Not as written (M3) |
| `unretire` | Not before the delete (M4) |
| Deleting after a confirmed comment gap | Bound tightly enough, but not needed |
| `holding_delete` in later phases | Safe: archived first, still budgeted, shown in the text |
| A code that allows more than was read | Yes, H1 |

## The approval texts

Nine examples pinned word for word by tests, so fix them before building.

| Phase | Problem | Say instead |
|---|---|---|
| `snapshotted`, `moved-out` | H1 | See H1 |
| `snapshotted` | "Nothing has been moved or deleted" (313, 324) is the wrong example for the commonest further session: the phase stays `snapshotted` until the last issue is out | Add an example: "12 of 40 issues are in the holding repo. Nothing has been deleted." |
| `deleted`, `created` | A settings budget reaches switching Actions on, which starts workflows, but the text doesn't say it | "Later: restore settings and switch Actions on, which can start workflows." |
| `walked` | "Every issue number is back" (379) is false with an accepted shift or an issue written off | "Issues are back (2 written off, numbers shifted by 1)." |
| `restored` | "The settings are restored except Actions" (390) is false with waived items | "Settings are applied or skipped (2 skipped)." |
| `actions-on` | "Everything is restored" (401) is false with waived items, or with Actions waived and left off | "Settings are done (2 skipped, Actions left off)." |

Six lines plus the code line is short enough. Keep it there by listing only deletes, workflow starts, switching Actions on, and what is already lost. The finish steps can be left out of the text.

## The walk test

- Comparing the tables with each other proves only that they agree.
- Test 1, which calls every action in every phase on the real service, does catch a phase check missing from the table. Keep it.
- A check that isn't about phase is not caught: where the issue really is (H2), the token, the lock (M2).
- **Fix:** start from each seeded state, run the named way out through the real service against the fake GitHub, and continue until the chain is finished or aborted, holding is empty or its leftovers are confirmed, and a new scrub can open. Include one lost answer inside each way out, and pairs of halts.

## Size

The design's own steps add up to about 1,570 source lines and 2,540 test lines. The review report (S5) estimated about 100 plus the test. S5 was too low, but this is not the smallest design that closes both issues.

**The version I'd build** (my rough estimate, about 800 source lines):

- the action table, the phase check and the approval text;
- the snapshot retake, wider phases (D1 to D3) and recorded read failures (with H3);
- renewing the npm acknowledgement (#379);
- root's waive, including org secrets;
- `resume` per halt, with D4 (plus M1) and D5;
- `retire` with the count;
- one command, `resolve <chain> <node> --gone --reason`, for pending, in-holding and rebuilt-pending records, plus `--adopted <node> --reason` only where #393 can't prove the match;
- H2's check in `abort`, and M2's change to `lock-clear`;
- the walk on the real service.

**Leave out, and file as issues:**

- `unretire`;
- `--others`;
- `resolve delete`. Until it exists, `retire --strand` is the way out for a repo deleted by hand, and the message must say so. The cost: issues already in holding stay there and are moved by hand;
- the comment-gap counting, listing, digest, merge and `show-archive --issue`. `holding_delete` refuses, the person compares and copies what is missing, deletes that original in the holding repo by hand, and root runs `resolve … --gone --reason`. This also settles M7, and 382's rule stays true.

This leaves no stuck state that I found and no false text.

## The eight questions

| # | Subject | Needs the user? |
|---|---|---|
| 1 | Root waives any recorded failure | No. #386 asks for it |
| 2 | The new text | No. #405 asks for it |
| 3 | Actions allowed in later phases | No separate question. It fixes the stuck states; update §3b, §4c and §8 of the approved design with it |
| 4 | Comments that never add up | Yes, simplified: by hand or by the broker |
| 5, 6 | New commands, and root's word | Yes, as one question |
| 7 | Keeping retired scrubs past 30 days | No. The record is the only copy of what was lost, so keep it |
| 8 | Existing test lines | Yes, always |

**What to ask:**

1. May root record, with a reason, that an issue is lost or which issue it is, when GitHub can't confirm it? Recommend yes.
2. When GitHub's comment count never matches what can be read, should you delete that original by hand instead of the broker doing it? Recommend by hand.
3. Do you approve the 19 existing test lines, plus the one on #389? Recommend yes, once the #389 line is quoted again and against the smaller version's list.

## Existing test lines

The count is right: `scrub-cli` 327 and 354 to 370, and `scrub-restore` 1738. All are needed for the behaviour described, and I found none missing by reading. That is not proof; nothing was run. The line quoted from #389 is out of date: 0c4609b already expects "has to be retired". Re-quote it.

## Build steps and the other designs

- Step 1 changes no behaviour and is safe alone. Step 2 before step 9 is right.
- Step 4 must include H3, or it opens the hole on its own.
- Step 6 must include M2, or `--strand` leaves the lock stuck.
- Until step 10, refusals may name only commands that exist in that step.
- Steps 7 and 8 wait for #393, #389 and 382.
- **382:** conflicts M6 and M7. Settle both before either is built.
- **384:** it removes the marker code that `waive` and `unretire` touch here, and adds a queue for `manual.md` lines. Build 384 first and use its queue. Until then an unretired chain would still show as aborted in the marker, one more reason to leave `unretire` out.

---

# Second review: the rewritten design

**Verdict: NEEDS CHANGES.** The shape is right and the size is right. One approval text is false, and three points need a line in the design before building. The rest can be fixed while building. Read only: nothing was run, nothing was tried on GitHub. How scrub reads packages is left out, as asked.

## High

### R1. "Actions left off" is false: that session can switch Actions on

The `actions-on` example says "Settings are done (2 skipped, Actions left off) … Now: restore settings again (up to 1 call)." The source table names switching on only when `actions` is "neither applied nor waived".

The service doesn't look at the waiver. `settings_restore` with `actions` is allowed in `restored` and `actions-on`, checks only protected environments, and calls `restoreActions`, which sends the snapshot's setting. Table 1 keeps both phases.

**Case:** root waives `actions`, the chain moves to `actions-on`, and the person approves a session with one settings call. That call turns Actions on, and workflows can start. The text said Actions stays off.

**Fix:** name it whenever the budget allows a settings call and the snapshot had Actions on, waived or not: "Now: restore settings again (up to 1 call), which can switch Actions on." The other way is to make the service refuse a waived `actions`, but then a waiver can't be taken back. Tests 27 and 30 contradict each other here: 30 is driven by the service and would fail on the example that 27 pins.

## Medium

### R2. What root wrote isn't shown before the delete code

A loss or a confirmed match shows in `session_status`, in `finish` and in the next *further session* text. The delete reserve has its own result, and the design doesn't change it. The text table also counts `lost` but not `confirmed`, and shows no reason.

**Case:** root records #4 as lost and #7 as "adopted, picked from two candidates". The agent reserves the delete in the same session. The person sees neither. With a live batch approval, `batch_draw` deletes with no further look at all.

**Fix:** the delete reserve lists each one with number and reason ("#4 written off as lost: …", "#7 matched by hand: …"). Recording either one drops the repo's `ready` delete item from every batch approval, so its delete needs its own code. The further-session text counts `confirmed` too.

### R3. `abort`'s search in the old repo can take the wrong issue

It matches on creation time and "came from holding". It doesn't leave out issues it returned earlier.

**Case:** #1 and #2 were created in the same second, as imports and bots do. #2 was returned. Someone then deletes #1 in holding. If GitHub gives a new node id on a transfer (open on #404), the search finds only #2, records #1 as `returned`, and the chain ends `aborted` with #1 lost and never named. When both landed, both match and neither is ever settled.

It also reads oldest first with a 2,000-issue cap, so an old repo that still has more issues than that can always fail.

**Fix:** use step 8's listing with the repo as an argument. Store the landed node id on each `returned` record and leave those out. If another record of the chain has the same second and no landed id, treat it as a tie.

The agent's own adoption in `adoptPendingRecords` has the same gap today: `findTransferredIssue` doesn't leave out recorded nodes, so a single match may be a sibling that is already recorded, and its record is overwritten. That is existing behaviour. File it, or let it use the same listing, which is smaller than keeping two searches.

### R4. `--gone` doesn't say how it knows the issue isn't in holding

"Refuses while the issue is in holding or the old repo" works by node id only if the id survives a transfer. If it doesn't, an unsettled record's node resolves to nothing while the issue sits in holding. `--gone` would then write off an issue that is there. Nothing is deleted by it, and `lock_release` would refuse later, but the number gets a placeholder.

**Fix:** for unsettled records also run the listing in holding and in the old repo, and refuse while any unrecorded issue of that second fits, or its source is hidden, naming the candidates. Without a creation time, say that GitHub can't be asked and list holding's unrecorded issues from that repo.

### R5. "12 of 40 issues" needs a number the broker doesn't have

The chain stores what moved out, not how many issues there were. `maxNumber` counts PRs and discussions too, and the destruction set has no issue count. The design says nothing else is fetched. The same goes for "up to 28 more".

**Fix:** "12 issues are in the holding repo, and more may still be in the original." and "move up to 40 more issues out" (the budget). Or read the count at reserve and say so in the design.

### R6. `abort` when GitHub keeps refusing an issue that is in holding

The table says "in holding: transferred again". It is then never "skipped", so the refusal that prints the way out is never reached, and table 2 has no row for it. `--gone` refuses, because the issue is there. Test 18 expects a command that the design doesn't give.

**Fix:** a row and a message: "transfer it back on GitHub by hand, then `abort` again", which then finds it in the old repo.

## Fix while building

- `--after-squat` back to `deleted` must clear the number claim too, and its list should say so.
- The hand steps for comments: before step 9, line 4 is `retire --strand`. `holding_delete` already runs in `created`, so the text must say "when everything else is done", or it ends a scrub in the middle.
- A `null` node in the listing must throw, like the other cases.
- A failure that gets a real 404 after a failed read with 404: `recordRestoreResult` skips a failure with the same item and status today, so the `"read"` mark would stay. Test 9 should use the same status for both.
- `walked` for a repo that never had issues: "There were no issues to move back", not "Issues are back".
- `moved-out` with a loss: "All 40 issues" needs the same bracket as the others.
- `actions-on` with Actions off lists a workflow run in the repo. Say "needs Actions on".
- A batch approval counts as covering only on the connection and session name that can draw it. Naming it anyway errs on the safe side; keep it.
- The build table: steps 4, 6, 7 and 9 write to #384's queue, which is its step 3. Only step 6 lists #384, and only its step 1. #384 says #386 comes after its step 2 and the queue.

## Answers

**1. Earlier findings.** H1, H3, M1, M2, M5, M6 and M7 are fixed. H2 is fixed for the usual case; R3 and R6 are what is left. The texts are fixed except R1 and R5.

**2. Step 8.** Sound. I found no way for it to take the wrong issue:

| Risk | What happens |
|---|---|
| Same second | another unrecorded fit, or another unsettled record from that repo, refuses |
| Hidden source | refuses, for the named issue and for a rival |
| Page cap | throws |
| Issue created while it reads | newer than the second, so it doesn't matter |
| Issue moved in by the broker while it reads | its record is written first: either it is already in the state that was read, or the save fails because the file changed |
| Issue moved out | the named one is then missing or refused; a rival that left is no rival |
| New node id on transfer | the source no longer resolves, and the named issue is proved by its own history |
| Creation time not kept, or a different order | the named issue is missing: refuses |

`abort`'s search doesn't have these protections (R3).

**3. Step 9.** It can't lead to deleting a repo that still holds an issue: the delete reads the live issue count itself, at reserve and again just before. It can't delete an unsaved original: `--gone` deletes nothing and needs the issue to be gone. What the person wrote isn't shown before the delete code (R2).

**4. Texts.** R1, R5 and the small ones above. Length is fine.

**5. Left out.** None of the six keeps a stuck state or makes a text false. For a repo deleted outside the broker the scrub ends in `retire` with work by hand, and the steps say so. `comment_rebuild`, `relink` and `issue_edit` after `walked` block nothing.

**6. Steps, sizes, lines.** Each step is safe alone once the #384 dependency is written down. Sizes are plausible; step 11 with 340 test lines for the walk looks low. The test lines add up: 18 + 2 + 4 + 1 = 25 changed, 12 added. All are needed. I went through the other `retire`, `lock-clear`, `resolve` and `abort` tests by reading and found none missing. Consistent with 382 (nothing written on a mismatch, `retire` for an unreadable kind) and with 384 apart from the order.

---

# Closing check: the third version

**Verdict: two small points still open (C1, C2), one sentence each in the design. The rest is SOUND.** Read only, nothing was run.

## Still open

### C1. A batch delete that has just been drawn isn't stopped (R2)

Recording drops `ready` items and refuses "while a delete is in flight". Today's in-flight check, `refuseDeleteInFlight`, looks only at a spent single reservation. A batch draw first marks the item `drawn`, then writes `attempted` in a second save.

**Case:** root's command saves between those two. The item is no longer `ready`, so nothing is dropped. `drawDeleteStep` checks the grant, the phase, the halt and the attempt again, but not the new record. The repo is deleted without a fresh look.

**Fix:** the save that writes `attempted`, for a single delete and for a draw, refuses when the chain has a `lost` or `confirmed` record newer than the reservation or grant. That covers every order, and a draw that crashed doesn't block root's command for good. Extend test 27.

The other codes are covered: a waiting reservation is voided, a spent one makes the command refuse, a retry needs a new reserve, and a further session doesn't delete by itself.

### C2. `--gone` counts records of ended scrubs (R4)

It refuses "while there are at least as many candidates as records of that second whose place isn't known". Which chains' records count isn't said.

**Case:** an earlier scrub of the repo was retired with #4 unsettled, and `retire --strand` keeps that record. The holding repo was emptied by hand and a new scrub started. Moving #4 out loses its answer again, and the node id changed. There is one candidate in holding, #4 itself, and two records, both for #4. One is fewer than two, so `--gone` accepts and writes off an issue that is in holding.

**Fix:** only this chain's records count, for `--gone` and for `abort`. Nodes recorded by any chain are still left out as candidates.

## Closed

- **R1.** True in every outcome. When the read fails or says on, the waive is refused, so the text still says the session can switch Actions on. After a waive the service refuses, so "left off" holds for the broker. One word while building: a person may switch Actions on by hand, as the refusal suggests, so write "Actions left off by the broker".
- **R3.** Closed, with C2's rule about whose records count.
- **#410.** Adoption can refuse for good but isn't a dead end. One chain has at most one unsettled record, because each transfer settles the last one first, so the second one comes from an ended scrub. The way out is `resolve --adopted … --reason`, or `retire --strand` before step 9. Both are in table 2.
- **R5, R6.** Closed.
- **Build order.** Right: 8 before 7, and 4, 6, 7 and 9 after step 3 of 384.
- **Stub lines.** 1 + 12 = 13, all needed. The `actionsEnabled` line serves the one existing test that waives `actions` (scrub-restore 1272). The adoption tests in scrub-verbs use one creation time throughout, so the exact listing should pass them unchanged.

# Fourth check: step 9 decided, step 12 new (#424)

By reading only: `386.md`, 383, 384, 397 and 400, `origin/next` at ed8e304, and GitHub's docs. Nothing was run or tried on GitHub.

**Ready to build**, with the corrections below, which are already in `386.md`.

## Step 9

- **Place.** Right. It needs the listing (8) and `landedNode` (7), and has to come before the approval text (10) and the walk test (11).
- **383.** Fits: the 10 minutes for `transfers`, the check in `sendDelete`'s one save, `deleteSent` for "in flight", and the fixed words `delete` and `claim`.
- **384.** Fits: `saveWithLine` in the same save, and a line can appear twice only after a failed append.
- **397, part C.** No overlap. It adds waiting restore failures, step 9 changes issue records.
- **400.** Fits, but `400.md` names neither the new fields nor the two `at` times. Corrected: whichever is built second adds them.
- **C1 and C2** from the last check are in.

## Step 12

- **Docs.** The transfer rule, the costs and the rule for forks are as GitHub states them. Added: an organization can allow only its owners to change visibility.
- **Public fork.** Nobody is stuck. The scrub can go on, because the recreated repo is private and not a fork, or root ends it with `retire --strand`. A warning in the approval is enough; refusing would block a scrub that works.
- **Found and corrected: #383's count.** Its message for an extra issue in holding says to move it back by hand. GitHub refuses that for a public repo, and a public fork would have had no way to its delete. The message now names the way out, with a row in table 2 and test 41.
- **`issue_transfer_back`.** Leave it out of step 12 and file it. It takes a person who makes the new repo public before the walk is done, against #397's instructions. Nothing is lost and making it private again helps. Without the check it can cost one operation and a 10-minute wait.
- **Existing test lines.** Step 12 changes none, as far as reading shows. The `identity` stubs carry no `private`, the reader's own test has a response without it, and the fake GitHub's repos are private. Step 9 needs the one line already listed; the sentence that said "none" is corrected.
