# Review of row 8 part 2a: settings saved with the snapshot and compared before the delete

Base `500522989123b9f5dc18b577c2660208208996e8`, head `52338fe6161d0d1ba1678ed606e135eb204449e3`. By reading only, no tests run.

**Verdict: not accepted yet.** Four must-fixes in the code, one in the tests. Reserve and batch reserve are tight. The code and the draw have two gaps.

## Must-fix

**M1. A private repo on a paid plan without branch protection can't be deleted** (`src/core/verbs/scrub/settings.ts` 363-387, `protectionOf`). The builder is right. An empty list plus 404 `Branch not protected` ends in `unsure` when the repo is private, `settingsUnread` refuses the reserve, and there is no `unread` argument yet.

Smallest rule, the same for public and private:

| GraphQL list | REST for the default branch | Answer |
| --- | --- | --- |
| has rules | not asked | the rules |
| empty | 404 `Branch not protected` or `Branch not found` | none |
| empty | 403 `Upgrade to GitHub Pro`, private | not available on the plan |
| empty | 200 | unsure |
| empty | anything else | thrown, as today |
| empty, public repo without a default branch | not asked | none, as today |
| empty, private repo without a default branch | not asked | unsure, as today |

Why it holds: a token without the right gets `FORBIDDEN` from GraphQL, so an empty list is an admin's answer. The plan is the only thing that makes the list empty without meaning "none" (seen on Free), and there REST said 403 `Upgrade`, not 404.

What is known and what isn't: the 403 on private Free, the 404 on public and the `FORBIDDEN` were seen in the tries. **The 404 with `totalCount` 0 on a private Team or Pro repo has never been seen; it is my inference.** Two reads settle it, with the scrub token: one private repo on Team without a rule, and one with a rule whose pattern doesn't match the default branch (the list has to show it). The fleet notes say the org is on Team, so this can be tried before the change is accepted. If the second list is empty, the rule is wrong.

This changes 385.md line 723 and two of the four rows in `tests/scrub-settings-rules.test.vitest.mts` 187-190: "says its branch isn't protected" and "an empty private repo" become none.

**M2. An approval saved without settings is used without comparing them** (`service.ts` 3799-3802 and 8019-8023, `approval.ts` 205-213). `stillApproved` walks only the lines the approval has, so a missing `said.settings` is never asked about. The draw then also skips `settings` on purpose.
Case: a delete is reserved or a grant is given, the broker is updated, the agent runs `settings_snapshot` (allowed in moved-out), the code is used. `noSettings` passes because the new snapshot has settings, everything is readable, and the repo is deleted. A deploy key added meanwhile isn't noticed.
Fix: a delete approval without `settings` is refused with "reserve again", at the code and at the draw. Rows: delete `reservation.said.settings`, and the grant item's, as test 15 in `scrub-list` does for `list`; expect no `repoDelete`.

**M3. The order of the OIDC claim keys is thrown away** (`src/scrub/saved-settings.ts` 35, `form` sorts every list at every depth). In all three examples in GitHub's docs the `sub` follows the order of `include_claim_keys`; the docs don't state it as a rule. `["repo","context"]` changed to `["context","repo"]` gives the same line, the delete goes through, and the old order is what was saved. Cloud logins that match on `sub` would then fail.
Fix: keep the order of `include_claim_keys`. The row at `tests/scrub-settings-compare.test.vitest.mts` 147 says the opposite and has to be split.

**M4. "GitHub didn't say" counts as read** (`saved-settings.ts` 62-73 and 101-111). ORDER.md's note for part 2 is binding: `{ value: {} }`, or a value with a field missing, doesn't count as read, decided in one function. Here `{}` gets a line like any value. `ofRepo` (`settings.ts` 275) makes every field optional, so an answer without `topics` gives `{}` in the snapshot and again at the delete: equal, and nobody hears that the topics are unknown.
Fix: `settingsUnread` treats `{ value: {} }` as "GitHub didn't say". For a value with only some fields missing, the entry has to say which fields it needs.
**Look first:** `issueCreationPolicy` is nullable and I found no real answer for it in the tries. If GitHub gives null on ordinary repos, a strict rule for `repo.pulls-policy` blocks every delete, the same trouble as M1. One GraphQL read settles it.
The three rows "tells … apart" (`scrub-settings-compare` 207-215) use `{}` as a readable value and have to change with it.

**M5. `NO_SETTINGS = {}` isn't the approved helper** (`tests/helpers/scrub-saved-settings.mts`). The owner approved `tests/helpers/scrub-settings.mts` with "every row was read, and the repo has none of it". `{}` says that no row was read, and condition 3 forbids an empty object.
Fix: in the approved file, every id of `READ_SETTINGS` and `code.refs` with `{ value: [] }`. The added lines keep their text except the import path.

## Should-fix

**S1. Compare with the snapshot at the code and the draw too, both ways.** This is my answer to question 3. "Less keeps the approval" is right for every kind: the owner approved losing more than is lost now. But the delete shouldn't go on with a saved copy that has more than the repo:
- a protection rule that comes back is only stricter;
- a deploy key, an invitation or an App that the owner has just removed would get access again once rows 18 to 24 write back.

There is also a rarer loss: reserve with X, X goes, a retake saves without X, X comes back, the code passes, and X isn't saved.
Fix: ask `settingsChanged` at `repo_delete` and `draw` as well. Something gone refuses, keeps the approval, and asks for `settings_snapshot` and the same call again. The rows "keeps the approval when something is gone" and "deletes when something is gone" then expect a refusal first and the delete after the retake.

**S2. Say the label, not the id.** Refusals say `people.deploy-keys`; the inventory has "Deploy key".

**S3. The text of `settingsUnread` has no way on.** For a missing permission: grant it to the scrub token, then call again. For `unsure`, `needs` still says Administration in the record although no permission helps; the note wants it optional.

**S4. An exception whose actor is `{}`** counts as known, against the note from 1b. Two different unnamed actors give the same line. Refusing now could block such a repo for good, so I would leave it to part 3 with `unread`, and write that down.

## The questions

1. **Can a delete slip through?** At reserve and batch reserve: no, all four stops are asked before anything is reserved. At the code and the draw: M2, M3, M4, and something gone (S1). `batch_approve` doesn't read settings; that is fine, the draw does. The reads are complete before the code or the item is used. After them come the wait for the write slot and the last reads of `sendDelete`, so a change in those seconds isn't seen. I would accept that: reading some twenty answers again only moves the gap.
2. **Setting and count are enough in a refusal,** because brief rule 5 forbids names there. The names belong in the approval's text, and **this part doesn't show them yet**. It mustn't be released before that is built.
   - Different states, same lines: the claim order (M3), `{}` (M4, S4). An empty list and an unread answer both give no line, but unread is asked separately.
   - Same state, different lines: an optional field that GitHub sends only sometimes (`enabled` of a deploy key, `use_immutable_subject`). That refuses, which is safe. `expired` is handled. Whether `openGraphImageUrl` is stable for an unchanged picture I don't know.
3. See S1.
4. See M1.
5. **Added lines against the eight conditions:**
   - `tests/scrub-approval-said.test.vitest.mts` 116 and 124 change expected values: conditions 1 and 4 fail. The change is right, but it has to be asked. That the file isn't on `next` doesn't exempt it; the rule says "an existing test file".
   - Every `settings: NO_SETTINGS` and `readSettings: vi.fn(async () => NO_SETTINGS)`: condition 3 fails until M5.
   - The imports are fine once they name the approved file.
   - Condition 5: the list doesn't say that each failure was seen. The builder has to add that.
   - Condition 6: I checked `scrub-snapshot-service` 128-183, where the old-format refusal still comes first. I did not check every refusal in the other files.
   - Condition 7: wrong repo, ignored answer and not asked are covered for the single reserve, the code and the draw. For the batch reserve no row checks which repo is read.
6. **The fake's lines.** None of them falls under the rule; all have to be asked.
   - **731 and 963 can't stay.** 731 answers `Not Found`, which is also what a missing right looks like, so the code needs the text. GraphQL has `hasVulnerabilityAlertsEnabled`, but nobody has tried what it says to a weak token. 963 answers `Must have admin rights`, which rightly means unread. In both only the text changes and the status stays.
   - 731: GitHub's text ends with a full stop, `Vulnerability alerts are disabled.`
   - 963 is real for a private repo on Free. **`rulesets` must then be 403 with the same `Upgrade` text, not `[]`:** the tries saw both together. As proposed, the fake is on two plans at once. The line also has to depend on the repo being private; a public one answers 404 `Branch not protected`.
   - `matching-refs`: `[]` isn't real for a repo with a default branch. At least `refs/heads/<default_branch>`.
   - `issueCreationPolicy: null`: not documented as "none" and not seen. `ALL`, or what the try shows.
   - Artifact retention: the real answer also has `maximum_allowed_days`.
   - `autolinks`, `invitations`, `immutable-releases`, workflow permissions, access, fork workflows, `policies`, `oidc` and `workflows` match the tries for "none". Real OIDC answers also carry `use_immutable_subject` and a prefix.
   - Conditions: `matching-refs`, `autolinks`, `invitations`, `rulesets` and `immutable-releases` match only the beginning of a path, and two of them no method. Method and whole path, please.
   - Missing: `private-vulnerability-reporting` and `fork-pr-contributor-approval` for a public repo; `deployment_protection_rules` if a test's repo has an environment; and, after M4, `topics`, `allow_forking` and `has_pull_requests` in the repo's own answer. The fake's deploy keys (829) have no `key` and no `read_only`, so a test repo with one makes the read throw.

## Cuts

- **C1, the big one, a choice for you.** The approval keeps only `takenAt` of the snapshot it was made with, and a retake ends the approval. The code and the draw compare the live settings with the snapshot through `settingsChanged`, the same function as the reserve. Gone: the lines in `said`, their text in `UNSAID`, the pass-through in `batch_approve`, `tooManySettings` with its limit, and the digests in the state. M2 and S1 are then covered by one question. Price: if something goes in the minutes between, the owner needs a new code, so "less keeps it" no longer holds for settings.
- **C2.** Without C1, `SETTING_LINES_MAX` still protects little: the snapshot in the same state file holds all the values without a limit. And it is a wall: a repo with more than 10,000 branches and tags can never be deleted.
- **C3.** `settingsForReserve` takes four `stopOf`s in an object that is built twice. Pass the entry's name.
- **C4.** `readSettings: (fullName) => readSettingsOf(fullName)` can be `readSettings: readSettingsOf`.
- **C5.** `compare.ts` has `sameKind` for `settings_diff`. When 2b builds the diff over `READ_SETTINGS`, it has to use `settingsChanged`, or there are two answers to "still the same setting".

## Still open from the brief, for the next part

The names in the approval; `settings_diff` and `finish` against the saved settings; `settingsSnapshot` through `READ_SETTINGS` and its own `rank` table; the request count of a batch; the Pages line in docs/scrub.md.

# Second look, head `cd29d4dbdcec4668a8d6cff7878e66d9b14dc86c`

By reading only, no tests run.

**Verdict: not accepted yet, over one point (N1), and it needs an answer from the owner.** Everything from the first round is built. No delete slips through at any of the four places.

## N1, must-fix: a batch delete approved early costs the owner a code for nothing

- `docs/scrub.md` 239 describes the normal run: "approve the lists at the start, then draw one repository's `open` …" and "A `delete` list can be approved before any chain has started". So yes, a normal batch run does approve deletes before the snapshots exist.
- At this head such an approval has no `takenAt`, and the draw drops every item.
- Part 6b already broke it in this chain of branches, for a repo with any saved name: the early reserve saves `list: []`, the draw finds the labels and drops the item. On `origin/next` (no `listNow`) it still works. This part completes the break; it didn't start it.
- My C1 in the first round missed this.

**For the owner:** repos are worked through one after another, so the snapshot of the second repo doesn't exist while the first is being worked on. "The owner approves what was shown" therefore means about one delete code per repo, and a batch delete mostly covers one repo. The alternative is to let an early approval cover a snapshot nobody has seen. That contradicts 385.md 276 ("This is the approval that counts"), while 385.md 1127 still assumes early approval. I recommend the code per repo.

**To build if the owner agrees:** the reserve refuses a delete without a snapshot, single and batch, before a code is asked for: "there is no snapshot yet; open it first". In a batch this goes after the check of the owner's list, or `scrub-batch` 1138 gets another refusal. `scrub-batch` 1491 reserves a batch delete without a chain and would need the owner's yes. docs/scrub.md 239 and 385.md 1127 change. Row: reserve a batch delete with `chains: []`, expect the refusal and no reservation.

## Question 1: is it one comparison?

For the settings, yes: all four places ask `settingsStop`. It asks `settingsChanged` and then `settingsUnread`, and both use `notRead`.

For "is this the copy that was shown", no. `otherSnapshot` answers it, and so do `said.list` and `said.waits`, which are worked out from the same snapshot. With the same `takenAt` they can't differ. `list` also still says "fewer is fine", which a retake no longer allows. See cut 2.

## Question 3: a form without `takenAt`

**Let the retake end the approval.** In the save of `settings_snapshot` (`service.ts` 7038-7050), the same write removes a pending delete reservation that covers this chain's repo, and marks ready items for it in delete grants as dropped, with the reason.

Why it is as safe:
- With N1, no delete approval exists before the first snapshot. After that only this one place replaces a snapshot.
- An approval from an older version has a snapshot without settings. `settingsStop` refuses it, and the retake it asks for ends it.
- It closes a small gap: at the draw, `otherSnapshot` is asked before the wait for the write slot and not again in the section that marks the item. With this form the item is no longer ready there.

No old test data changes, and `takenAt` in reservation and item, `otherSnapshot` and its three calls go. Rows: a retake ends the single approval; it drops the item; it leaves another repo's approval alone. If the owner chooses early approval in N1, this form doesn't fit as it is.

## Question 4: what else can go (sizes are guesses)

1. **`takenAt`,** as above: about 30 lines less, and the 25 test lines.
2. **`said.list` and `said.waits` as comparisons,** once a retake ends the approval: `listNow`, two texts in `UNSAID`, two in `UNREAD`, four lines in the draw. The check at the reserve that they can be read stays. This changes rows in `scrub-list` and `scrub-approval-said`, so make it its own small PR.
3. **The count of items in a refusal:** `Line`, `linesOf`, `membersOf`, `named` and the came/gone logic, about 45 lines. `settingsChanged` only has to compare `form` of both answers per id and name the labels. The new approval shows the names (2b); the refusal needn't count them.
4. **`settingsWay` and `retakeWay`** are nearly the same sentence twice: one function.

## Small things, no third round

- `repo.pulls-policy`: a missing `pull_request_creation_policy` passes as read, though your decision says a missing field isn't. Give the entry `required: ["pulls"]` and put the old `read` back; the special case for `{ issues }` goes. The rows with `{ issues: null }` get `pulls`, and the fake's repo gets `pull_request_creation_policy: "all"`.
- `test-lines.md` leaves out three files with changed lines: `scrub-settings-read` 230, `scrub-settings-rules` 180-194 and `scrub-state-fields` 282. The first two change expected values, so the owner has to be asked.
- `test-lines.md` says itself that none of the added lines has been seen to fail. Condition 5 is open until the fixtures run.
- The two reads on a private Team repo for M1 are still open. They have to be done before a private repo is really deleted.
- The fake lines match the tries now. 731, 829 and 963 change existing lines and need the owner's yes, like the rest.

# Last look: f7051380cb0afbb1602f4f14ac61a6403cc95a35

**Accepted** at that SHA, by reading. Two text fixes should go in (1 and 2), and old row 5 is wrong as written (5). None needs another round.

## Question 1: the refusal without a snapshot

Yes, it comes before any reservation, so before any code, single and batch. A single reserve only reaches it in moved-out, where a snapshot normally exists, so there it is a guard.

A snapshot from an older version: without a current format number, `oldSnapshot` refuses first (`service.ts` 2322 and 2734) and names abort and a new open. With the number but without `settings`, `settingsStop` refuses and names the retake. Neither reaches a code.

1. **The refusal can be hidden by a wrong one.** `service.ts` 2811: `pullsForReserve` runs before `settingsForReserve`. Case: batch delete reserve for a never opened repo with one pull request. The agent reads "the snapshot has no list of the pull requests — take settings_snapshot again", but there is no chain to take it for. Fix: ask for the snapshot before `pullsForReserve`, best before the item's reads; one row with a pull request.
2. **"Open it and take settings_snapshot" asks for a step too many.** The open takes the snapshot itself (batch draw 4078, `session_open` through `approvedChange`). An agent that follows the text spends a `snapshot` op, or has none. `settings_snapshot` is only needed when the open's read failed. Fix, `service.ts` 6452: "Open it first: the open reads it. If that read failed, take settings_snapshot. Then reserve its delete." The same in `docs/scrub.md` 237 ("once it has been opened and `settings_snapshot` has read it").

## Question 2: the save ends the approvals

Only `settings_snapshot` calls it, and that is enough. The other two writers (the open's draw, `session_open`) save a first snapshot, and no delete can be reserved before that. `sendDelete` changes only `pulls`, at the delete itself.

The waiting draw is refused: after the wait, `sameGround` finds the item no longer ready. The row for it really runs a retake inside the wait.

The throw is right. While a delete runs, the retake is normally refused earlier (one action per repo). What is left is a used code whose call died, or a `batch_approve` checking its code. The text gives a way on: nothing was changed, run it again after the reservation's expiry, and the op is refunded. No row covers this throw at a retake; one would be good.

3. The help for `settings_snapshot` (`actions.ts`, "Retake the snapshot, …") doesn't say that a retake ends the repo's delete approval. One sentence there and in docs 277. The agent otherwise learns it only from the result.

## Question 3: a batch run

Approve the opens, draw one, move the issues out, reserve and approve its delete, delete, finish, draw the next: the texts lead through that, apart from 1 and 2. I found no text left that tells the agent to approve deletes early. "A batch approval given earlier covers it" in `session-text.ts` 317 is still true: a delete can be approved any time after the open.

## Question 4: the five old rows

- `scrub-batch-approve-audit`, the rendered result, and the 25 items: each still tests what it is about.
- SF6 as an open: yes. The token check in `batch_approve` is the same code for every step, and the reserve stays clean because `scrub-x` is written after it.
4. SF6's comment "The reserve was clean (no chain at the item)" stays true. Nothing to do.
5. **`scrub-reservations`, coverage proof: fails as written.** The new snapshot has no `format`, so `oldSnapshot` refuses it at 2322, before the owner type assertion is of use. Use `{ takenAt: iso(T0), format: 1, kinds: {}, issueState: {}, settings: NO_SETTINGS }`, and `readSettings: vi.fn(async () => NO_SETTINGS)`, with the import. `{}` on both sides would pass the comparison without a single setting read, which isn't what a real answer looks like. With that the row still tests the org route and the recorded type.

The old rows need the owner's yes, row 5 in its corrected form. None of this was run.
