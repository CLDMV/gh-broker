# Second review of the #382 design

Verdict: **NEEDS CHANGES.** Most of the first review is fixed properly and the snapshot check is sound. The new archive way out can finish with comments missing, and one existing test that will break isn't listed.

By reading only, against `origin/next` at c85cc90 and [#390](https://github.com/CLDMV/gh-broker/pull/390) at 126d0c7. No tests were run and no live GitHub check was made. Line numbers are `origin/next`.

**New broken cases in the same mechanism: yes, three.** N1 and N2 are in the archive way out, N3 is in the reader's second read.

## High

### N1. Recovery accepts a short archive as proof

`holding_delete` marks an issue rebuilt when the original is gone and any archive entry exists (service.ts:8569-8581). An entry with `counted: 3` and two comments passes the same way as a full one. The original can be gone because the person saved the third comment, or because someone cleared the holding repo. The broker can't tell, returns `recovered: true`, and `finish` completes. Nothing at that point mentions the missing comment.

Fix: when the entry has `counted`, recovery refuses until root confirms that the rest was saved. `sudo gh-broker scrub waive` is the existing root-only pattern. The recovery result, `session_status` and `finish` then name the issue and both numbers.

## Medium

### N2. A later, shorter read overwrites a fuller archive

`appendArchive` replaces the whole entry for an issue (store.ts:303). Sequence: 3 of 3 comments are archived, the delete fails and is refunded, and the next call gets 2 listed against a count of 3. The stable-difference path writes the 2-comment entry over the full one. The person is then told to save "what the archive lacks", after the broker has dropped a comment it had. The same happens when 2 of 3 is followed by 1 of 3.

Fix: merge by comment id. A comment already archived for that node is never removed.

### N3. The second read can decide on its own

"The second read decides" after an inconsistent first read. For a list of several pages without a total, that leaves one clean read with nothing to compare it to. A repeated id in the first read (a row added) followed by a skipped row in the second (a row deleted) gives "known" with a row missing. This is the case the two-read rule was added for.

Fix: without a total, both reads must always give the same set of ids, whatever triggered the second. Test 5's "clean on the second read: known" must use a list with a total, or equal sets.

### N4. The person isn't told exactly what to do

- "Issue #7's original" is the old number. The issue on holding has another one (`nodeRead.number`). Give its full URL.
- It doesn't say how to see what was archived: `sudo gh-broker scrub show-archive <chain>`.
- It doesn't say where the saved comments go. They belong on the rebuilt issue, so name it. The archive file is removed 30 days after the chain finishes.
- It doesn't say what to do when the page shows nothing more than the archive has. That is the likely case when only the counter is wrong.
- "If a later holding_delete says the same" gives no wait. Say, for example, "try again after a few minutes".
- The text of the `manual.md` line isn't given. `manualLine` only logs a failed write (service.ts:3878-3884), so "the first time only" can mean never. Write it again if it isn't there.

### N5. An existing test breaks and isn't listed

`scrub-crash.test.vitest.mts:482-527` opens a scrub on a `User`-owned repo and reserves its delete, expecting both to succeed. With `secrets.environment` unknown for that owner, the open reserve refuses at line 498. My first review missed it too. #391 breaks the same test.

It is the end-to-end proof that a delete's coverage check uses `GET /user/repos`. Change it to expect the refusal, and check that the unit tests still cover the user route, which `abort` and crash recovery can still reach for an old chain. The design should name which of #382 and #391 changes it.

### M5, partly fixed. Rules inside an environment are still unchecked

`protection_rules` must now be a list of objects, but the rules' own fields aren't checked. A `required_reviewers` rule without a `reviewers` list restores with no reviewers and counts as applied (service.ts:6475-6525). A `deployment_branch_policy` of `{}` restores with no branch limit.

Fix: `required_reviewers` needs a `reviewers` array, `wait_timer` needs a number, and a policy object needs both of its true/false fields. The existing snapshot fixtures already have that shape.

## Low

- **Old snapshot after the delete.** Nothing can retake it, but the restore still reports complete. `session_status` and `finish` should say that the snapshot is from an older version and may be short.
- **Old snapshot before the delete.** The refusal comes only at the delete reserve, so `issue_transfer_out` keeps moving issues that `abort` must bring back under new numbers. Refuse there too, and say in the message that the numbers change.
- **More comments listed than counted.** The same path refuses, though nothing is known to be missing. The message should fit that case.
- **Webhook without a URL.** It is skipped without a word (service.ts:6580). Add a `manual.md` line.
- **scrub-rest-bridge:86.** With 87-104 gone, its `},` becomes the last entry and the formatter wants `}`. That is a 16th changed line.
- **Test fakes without headers.** The `octokit` helper in scrub-verbs answers with `data` only, so the reader must accept an answer with no `headers`.

## 1. The first review's findings

| Finding | Result |
| --- | --- |
| H1 old snapshots | Fixed |
| H2 archive count | A way out exists, but see N1, N2 and N4 |
| M1 variables cap | Fixed: 34 pages cover 1,000 |
| M2 packages | Fixed: the cause is named, and the live check needs a count above zero |
| M3 skipped rows | Fixed, apart from N3 |
| M4 owner type and flags | Fixed without touching the sparse fixtures |
| M5 environment details | Partly |
| M6 variable value | Fixed |
| M7 test lines | Fixed for #390's file; see N5 |
| L1 marker, L2 adoption, L4 status, L6 row ids | Fixed |

The author's reasons for what wasn't followed:

- **L3, webhook without a URL:** accepted. Blocking the repo over it would be worse. It should be reported, though.
- **L5, following Link URLs:** accepted. A refused page is an error, and an ignored `page` gives repeated ids, which is unknown.
- **M5 name check:** accepted. The request already names the environment.
- **Hidden forks:** accepted. It is display only and matches the ruling.

## 2. H2's way out

- **Can it lose a comment silently?** Yes: N2 in the archive, and N1 at recovery.
- **Can recovery finish while comments are missing?** Yes: N1.
- **Is the person told exactly what to do?** No: N4.
- **What holds:** the broker never deletes an original it couldn't read in full, the op is refunded, and two reads that differ are thrown.

## 3. The snapshot format check

It covers every path to a repo delete. There are two calls to GitHub's delete, `repo_delete` (5175) and the batch draw (2702), and both need a reservation or grant made by a delete reserve.

- **Grant approved before an upgrade:** revoked at startup (setup.ts:176-190), or scrub stays unavailable if that write fails. If the state file couldn't be read at startup, `import` revokes the grants and `reset` drops them. A draw also needs the approving connection's id, which is 16 random bytes per connection, so an old grant can't match.
- **Reservation made before an upgrade:** the same connection check refuses it (4949).
- **Batch delete reserved before the chain has a snapshot:** the later open runs in the same version and stamps the number.
- **Chain part-way through moving issues out:** refused at the delete reserve.
- **Delete attempted, repo still there:** refused at the reserve; `abort` still works. If the repo is gone, crash recovery isn't blocked.
- **Chain already past the delete:** nothing to protect, but see the first Low.

## 4. "Step 2 waits for the packages check"

The check is item 1 of "Settle live": with the real scrub credential, the #390 query is accepted **and** a repo with a linked package gives a count above zero. [#404](https://github.com/CLDMV/gh-broker/issues/404)'s first box covers this loosely. It should state the non-zero count, and #404 has no box yet for the comment-count check.

Step 2 can be built, tested on fakes and merged now. An error refuses every reserve, and a silent zero is no worse than today. Only real use has to wait. The design says "held until settled" in the build steps and "before step 2 ships and before scrub is used" later. As all six steps go in one release, the first wording holds all of them. Change both to "before scrub is used on a real repo".

## 5. Existing test lines

I compared every listed line with `origin/next`. The old text is right, and so are the line numbers except one: the page count is at scrub-snapshot:**224**, not 244.

- **15 changed or added:** all necessary. The four secrets fixtures (scrub-verbs:78, 79, 80, 92), the user-owner lines (108, 124, 125), `comments: 101` (448), the capped count (scrub-secret-identities:136), 104 pages (scrub-snapshot:224) and the four `format: 1` lines. The other snapshot fixtures never reach a delete reserve.
- **18 removed (scrub-rest-bridge:87-104):** no coverage is lost. They are exceptions for three casts that go away, and the gate still fails on any unlisted cast.
- **2 in the fake helper:** both necessary. The fake already sends `has_pages`, through its schema defaults.
- **Missing:** scrub-crash:482-527 (N5) and the comma at scrub-rest-bridge:86.

# Third check

**SOUND**, on one condition: the two rulings are written into the text before step 4 goes to a builder. Steps 1 to 3 are ready now. By reading only, against `origin/next` c85cc90; nothing was run.

## The findings

| Finding | State |
|---|---|
| N1, recovery takes a short archive as proof | Closed. A mismatch writes no entry, so recovery can't find a short one from this version. |
| N2, a shorter read replaces a fuller entry | Closed for reads that don't add up: they write nothing. |
| N3, the second read decides alone | Closed. After a mismatch only a fresh equal pair counts. |
| N5, scrub-crash not listed | Closed. The lines and the replacement text match `origin/next`. |
| M5, rule contents unchecked | Closed for the three documented rule types and the policy. |

**No path archives or deletes with a mismatch.** `holding_delete` has one archive write (service.ts:8607) and one delete (8624), both after the read that now throws. The only other `deleteIssue` call (8505) removes a placeholder, not an original.

One narrow case stays until #386: a full entry exists from a failed delete, a later attempt is refused for a mismatch, and someone then deletes the original by hand. Recovery finishes on the older entry without mentioning the mismatch. The broker deleted nothing, and #386's recorded gap closes it. The two ship together, so that is enough.

**`collectList` as a single pass is safe.** After the move `ownerRepoList` is its only caller, and `ownerListHas` (3592-3593) is the only caller of that. It always reads twice and compares ids, and any throw reads as "not complete".

**Two equal policy booleans: right to accept.** The restore sends them as they are, a refused create is recorded as a failure, and the environment doesn't count as applied. With protection rules, Actions stays off until root waives it; without rules, the agent can waive a 422.

## Test lines

The totals are right: 21 changed or added, 50 removed (18 in scrub-rest-bridge, 31 at scrub-crash:499-529, and one comment line).

What the 31 lines proved, and where it is now:

- `affiliation=owner` is sent: new test 18.
- The user route is picked for a user owner: scrub-delete:399 and 415, scrub-actions:979.
- An open and a delete reserve on a user-owned repo succeed: gone on purpose, because both are refused now.

No coverage of behavior that remains is lost.

## Before step 4 is built

1. **`can_admins_bypass: false` must not refuse.** Change the table row (line 161), the sentence under it (163) and test 19 (312), which expects a throw. Add a test that such an environment is kept.
2. **An unknown rule type must not refuse either.** Lines 155, 312 and 382 still say it does. If GitHub lists a custom rule in `protection_rules` (item 7 of "Settle live" hasn't answered that), such a repo could never be opened. That is the same permanent block the first ruling avoids. Keep the rule in the snapshot and leave naming it to #385. A rule without a string `type` is still unreadable and refuses.
3. **Name #385 in the "one release" line** next to #386. Without it, both cases come back weaker and nobody is told, because the restore ignores them and counts the environment as applied.

## Fix while building

- "An archive written earlier is never replaced by a shorter one" is too strong. If a comment is really deleted on holding between two attempts, the counts agree and the shorter entry replaces the longer one (store.ts:289). #386's merge by comment id covers it. Say "never replaced by a read that doesn't add up".
- The npm table has a blank line after the registry 404 row, which splits it in two.
- scrub-rest-bridge: step 1 removes the `res.data` entry, step 2 the destruction entry and step 4 the snapshot entry. The comma at line 86 goes with whichever is last, not in step 1.
- Say in the test table which step changes each line: scrub-verbs:78-125, scrub-secret-identities and scrub-crash in step 2, `totalCount` in step 3, scrub-snapshot:224 and `format: 1` in step 4, scrub-verbs:448 and `comments` in step 5.
- 386.md (line 219) says it replaces a section "A comment count that never matches", which 382.md no longer has. #386 will also change part of new test 20, since it does write a merged entry on a mismatch.

# Check of "What stops being checked" (382-test-lines.md)

Read against the tests at `origin/next` c85cc90, not against the table. Nothing was run. Two rows are wrong or incomplete and some lines have no row. The other rows are right, and no changed expectation is weaker.

## Rows to correct

1. **scrub-rest-bridge:99-104 (destruction.ts) is incomplete, and "nothing needed" isn't true.** The pinned text contains `...params`, and every caller puts the abort signal into those params (destruction.ts:137, 169, 182 and on). So this entry fixes the signal just as the snapshot entry does. No other test covers it: every `readDestructionSet` call in the tests passes `{}` or no signal at all, and scrub-verbs:249 checks only the holding count and that no signal is sent without a timeout. After the change a builder could drop the signal and nothing would fail. Add to new test 26, or as its twin in **step 2**: `readDestructionSet` called with `{ signal }` sends it as `request.signal` on every list request, page 2 included.
2. **scrub-crash:529 describes the wrong source of the owner type.** The request comes from the check before a delete (service.ts:995), which uses the type from the **live repo read**, not one recorded on the chain. The login comparison never runs in this test, so that isn't something it guards today. The three named tests are real and do fail if the recorded type is ignored, but they cover the reads after an attempted delete. What is lost besides the request is the user route chosen from the live type at 995. Nothing is needed for that: such a repo is refused at the reserve now. New test 25 does cover the request, and its login half is extra coverage, not a replacement.

## Lines without a row

All of these get stricter, but the table should say so:

| Lines | What they let pass today | After |
|---|---|---|
| scrub-verbs:78, 79, 80, 92 | "maps the repo GET's fields…" (129) accepts a secrets answer without its list as "no secrets" | Reversed on purpose: new test 11 |
| scrub-verbs:448 | "issueArchive walks every comment page…" accepts an issue without a comment count | Reversed on purpose. New test 20 has no case for a missing `comments`; add one |
| the four `format: 1` lines | A delete reserve accepts a snapshot without a format number | Reversed on purpose: new test 24 |
| the two lines in fake-github | Nothing; they only add fields | Nothing needed |

## What holds

- **The named tests exist and guard what the table says:** scrub-owner-list (non-array body), scrub-snapshot:160 (its last part reads a user-owned repo), scrub-actions:589 and 964, scrub-delete:381 and 404, scrub-reservations:1265.
- **New tests 25 and 26 would fail if their guard broke.** 25 checks the route and `affiliation`, and 26 checks each page's request.
- **Changed expectations:** 104 pages is as exact as 52. `null` for a user-owned repo could also come from a failed read, but line 126 still asserts that the environments are never requested. `null` past the cap now makes the reserve refuse. The crash test's new pattern names the field.
