# Row 1 (b1), code review: `3014313409836ef5fe16586e053e4632597aa17e`

Three commits on `c4ca4489`, against base-brief.md with C1 and C2. By reading only; nothing was run.

**Not accepted yet: two must-fixes (M1, M2). The build is otherwise sound:** `said` is saved at every reserve, asked last, compared by one function, and carried to the grant items. A further session's open works it out inside the section, before and after the code.

## Must-fix

**M1. Unreadable environments: yes, it's a hole.** `waitsFor` gives `undefined` when the snapshot's environments can't be read. The reserve then saves no `waits`, the text shows nothing (`said?.waits ?? []`), and at the use a missing fact counts as "saved by an older version" and is skipped. So the user approves a delete without being told, nothing checks it, and the original goes while its snapshot can't be restored. The comment "the restore refuses it" is true, but the restore comes after the delete. Before the delete only `holding_labels` asks for a readable snapshot, and a scrub can go on without it or retake the snapshot after it.
- Fix: the delete's reserve, single and batch, refuses when `waitsFor` gives nothing: "the snapshot's environments can't be read. Take settings_snapshot again, then reserve again. Nothing was reserved." (`settings_snapshot` is allowed in `moved-out`.) The two `?? []` / `|| []` at the reserve texts then go.
- A missing fact then really means "older version", as the brief has it.
- Rows: reserve single and batch refused; readable at the reserve and unreadable at the use is `unread`, void (row 11, missing today).
- This changes behaviour: such a reserve goes through today. Tell the owner's side.

**M2. "Not known" counts as "less" for `abort`.** `abortCost` gives `[]` both for a private repo and for an answer without `private` (`repoIdentity` leaves the field out then). Approved as private or as public, and the answer now doesn't say: covered, the code counts. The brief says a fact that can't be worked out now is `unread`, never "less".
- Fix: `abortCost` gives `undefined` for a live repo whose `private` isn't known, `saidOf` leaves `abort` out, `publicNote` stays silent as today. No repo at the name stays `[]`.
- The harness identity has no `private`, so those tests save no `abort` and don't change.
- Rows: known at the reserve and not known at the use, for an open and for a batch open's draw.

## Should-fix

**S1. A further session past the delete is voided for something its approval never said.** `abort` is always saved, but the text prints `s.note` only in `original()`, when issues are in holding or can still be moved out. The user makes the recreated repo public, as the broker itself asks for waiting environments, and the approval is void with "The approval didn't say that the repo is public". Let `furtherSessionText` say whether it printed the note, and save and compare `abort` only then.

**S2. `can` gets a new entry when only the phase moves on.** For a repo without issues whose delete a batch approval covers, `repo_delete` has no words for "later", so it is missing from `can` in `snapshotted` and appears in `moved-out`. The approval is void although it said "can delete … with no further code". "delete the original" already carries that right: leave `repo_delete` out in the loop. Row: that chain, `snapshotted` to `moved-out`, goes through.

**S3. `repo_delete` compares `locks` and `waits` with the chain read at the start.** `lookBeforeDelete` can change that chain, and its result (`looked.chain`) isn't used; the section's `check` doesn't ask again. `openSection` does it right. Ask `unsaid` once more in `check` with `chain2`, and the same in `batch_approve`'s `check` for its delete items. The npm and pull request answers already read are reused, so no request more.

**S4. "Discussions unknown now" is refused as "the destruction set grew".** `hiddenSince` puts it under `unread`, but the callers print that text for anything that isn't `same`, and `unknownDestructionText` doesn't know the field. At a draw it also halts the chain, where today it goes through. Commit (b2) must put this right, so (b1) must not be released without (b2). Put the row into (b2)'s list.

## 1. Size

Most of it is needed. The parser (about 45 lines), the facts of `furtherSessionText` and the wiring of three reserves and four uses were not counted in the 170.

**Can go, about 40 to 60 source lines:**
- `covers`' third parameter and `isDeepStrictEqual`: nothing in `src` passes `"equal"`. `stands.state` is a text, and texts are compared as equal anyway. Its test table goes too.
- `Unsaid` as an object with `saw` and `wayOn`, plus `unsaidRefusal`: one text and one fixed ending are enough, a draw has its own ending.
- The one-or-many wording in `UNSAID`: "pull requests open now: 9, 12" needs no `several`.
- `said.npm` and `said.pulls` repeat `npmProvenance`, `npm` and `pulls`, which the same reservation holds. `approvedOf` and `approvedItem` could work them out from those. Optional; the brief asked for it as built.

**Belongs elsewhere:** `ca098b70` closes my small point from (a); fine as its own commit. The hidden forks and discussions are in the brief for (b1); leave them.

## 2. The deviations

- **`covers()` in `compare.ts`: right.** It avoids a circle between `approval.ts` and `reservations.ts`.
- **Texts not built from `said`:** fine for `abort` (`abortCost`), `locks` (`lockedAgain`), `pulls` (`openPulls`), `waits` (the text reads `said`) and the notes (`noteCounts`). `npm`: text and fact come from the same two values; no drift.
- **One place can drift: `furtherSessionText`.** Whether something needs the delete's own code is decided for the text and again for the facts. `past && covered.delete === undefined` stands there three times, `!gone && covered.delete !== undefined && can("repo_delete")` twice, and `freed` and `pastDelete` repeat what the text's branches decide. Give each one name and use it for both. By the owner's rule this belongs in this round.
- **The read counts:** +1 identity for `npm_ack` and +1 npm for a batch delete are what the brief says. The test is still called "makes as many as before": rename it.

## 3. The missing rows

- **Needed:** `open` to `snapshotted` goes through; "later" runs now goes through (S2 shows why); a repo appeared at the name; the second item's pull request opened, and closed, at `batch_approve`; row 11 (M1).
- **Row 5 is weaker than asked.** It has 14 variants picked by hand, only one of them past the delete. Add `created`, `walked`, `restored`, `actions-on`, workflows, `skippable` and an unproven recreate, or use the chains of `scrub-session-text`. `restored` and `actions-on` can differ in text with the same facts ("again"); that gives no new right, so name it as an exception.

## 4. The condition

"Read again and compared; less keeps it; more, new or different voids it" **holds, except for M1 and M2.** S1 and S2 void too much, never too little. S3 is a gap between the read and the code within one call.

Checked and in order: a batch approval that ended keeps the approval, a later end voids it; a landed delete is confirmed before npm is asked; a draw of an open drops the item without a halt; the parser refuses a wrong shape on the reservation, the batch item and the grant item; `grownFields` answers as before.

# Second look: `0504def6a67343104e1a2abe2521aa7e4636bb1b`

Head read from git: one commit on `30143134`, tree clean. By reading only; nothing was run.

**Not accepted yet: three must-fixes, one in the source and two rows that will be red in the pod.** M2, S1, S2, S3 and the single "needs the delete's code" are done as asked.

## Must-fix

**N1. M1 is closed for a list that can't be read, not for one environment that can't.** `protectedEnvironments` leaves out an environment whose `protection_rules` aren't a list, without a word. `requireReadableKinds` calls the same snapshot unreadable. So the delete is still approved without that environment being named, and the restore refuses it after the delete. (I should have named this half in the first look.) It is also one question answered in two places: "can the snapshot's environments be read".
- Fix: take the environments part out of `requireReadableKinds` as one function, and let `waitsFor` ask it before it lists names.
- Rows: `protection_rules: {}` at the reserve, single and batch: refused.
- `snapshotWith` in the new test file has a `required_reviewers` rule without reviewers, which that function calls unreadable. Give it a reviewer or use a `wait_timer`. The delete reserves in `scrub-restore-public` use readable environments and stay as they are.

**N2. The row "goes through when only the snapshot was taken since" will be red.** It keeps the fixture's snapshot in phase `open`. Only an `open` chain **without** a snapshot is treated as `snapshotted`; with one, and no snapshot budget, `issue_transfer_out` isn't in `can`, and appears after the edit. The code is right, the state isn't a real one. Use `{ phase: "open", snapshot: null, movedOut: {} }`, then `{ phase: "snapshotted", snapshot: … }`.

**N3. The row "is void when a repo appeared at the name" will be red, on its words.** With nothing at the name the reserve saves a set of unknowns, so any live repo is refused first with "the destruction set grew since the reserve", and after that with "neither the chain's old id (11) nor its new id". `stands` is never reached. Either expect the first text, or make the row test `stands`: create attempted and not proven, id 77 at the reserve and id 99 at the use.

## Should-fix, in the same round

**N4. Another false void in a later phase, the same kind as S2.** In `created` with budgets for issues and comments, `comment_rebuild` has no words of its own (they are in "rebuild up to N with up to M comments"), so it is missing from `can`. Once the walk ends, `walked` has it as a new entry and the approval is void, though it named the comments. Take the entry from `has` and `can`, not from whether the action has its own words. Row: `created` to `walked` with both budgets goes through.

**N5. The row for the later phases doesn't test Actions or workflows.** Its budgets say `settingsRestores`; the real name is `settings`. There is no `dispatches` budget either, so the workflow variant is the same as the base. `as never` hides both. `skippable` is missing too.

**N6. Three texts.**
- "Take settings_snapshot again" is untrue once a delete was sent: a retake is refused then. For that case name the way `requireReadableSnapshot` names, `scrub retire`.
- `What the approval said about "abort" can't be read now`: for a private repo it said nothing about it, and `abort` is an inner name. Better: "GitHub doesn't say now whether the repo is public, so the approval can't be compared." The same for `waits`: "the snapshot's environments can't be read".
- "Let the running session stop first" is untrue when no session runs, for example when another repo is at the name. Say "If a session is running, let it stop first."

## The builder's report, checked

| Point | Result |
| --- | --- |
| M1 | Single and batch refuse, nothing saved. Open: N1 |
| M1 changes no existing test line | **Confirmed** with `existing-lines.sh c4ca4489 HEAD`. Only `scrub-approval-reads` shows up, a file from (a) that isn't on `origin/next`: two expectations (the +1 reads of the brief) and two titles. No existing test reserves a delete on environments that can't be read |
| M2 | Done. A repo with unknown visibility **at the reserve** still saves no `abort`, says nothing and is never compared. All right to leave: GitHub always answers it, and refusing would change existing fixtures |
| S1 | Done; the text and `silent` ask one function, `abortMatters` |
| S2 | Done; "delete the original" is the only entry |
| S3 | Done for `repo_delete` and `batch_approve`, before and after the code, without a new request |
| Cuts | Done. `said.npm` and `said.pulls` stay, as the brief says |
| S4 | Still open for (b2). (b1) must not be released without it |

Nothing else found that keeps an approval although something is new. A draw whose `abort` can't be read drops the item; (b2) is to keep it ready.

## Size

| | Source | Tests | Docs |
| --- | --- | --- | --- |
| All of (b1), on `c4ca4489` | +496 / −121 | +643 / −4 | +2 |
| This commit | +112 / −76 | +181 / −21 | +1 / −1 |

## What the pods still have to prove

- `build:ci` (types, lint, format, build): nothing has run yet.
- `scrub-approval-said` and `scrub-approval-reads`, after N1 to N5. N2 and N3 are red if they run as they are.
- Existing files closest to the change, unchanged and green: `scrub-approval-facts`, `scrub-compare`, `scrub-reads`, `scrub-reservations`, `scrub-session-text`, `scrub-approval-text`, `scrub-approval`, `scrub-open`, `scrub-advance-open`, `scrub-identity`, `scrub-delete`, `scrub-batch`, `scrub-draw-session`, `scrub-abort-public`, `scrub-restore-public`, `scrub-snapshot-service`, `scrub-store`, `scrub-one-action`.
- Red before the fix, shown once on `30143134`: the rows for M1, M2, S1, S2 and S3.

# Third look: `8afa8de8d2722ff3a3ce5a173ab2b57fda0b1b2b`

Read: `d65cf595` (the fixes) and the merge with `d551596b`. By reading only; nothing was run.

**Accepted at `8afa8de8d2722ff3a3ce5a173ab2b57fda0b1b2b`, provided the pod run is green. Not to be released without (b2).**

| Point | Result |
| --- | --- |
| N1 | Closed. `unreadableEnvironment` is the one judge; `requireReadableKinds`, `waitsFor` and the delete's reserve all ask it. A snapshot without environments, or an environment without `detail`, still passes. It also refuses for a repo that was private, which is right: the restore would refuse that snapshot after the delete. Rows for the list and for one environment, single and batch |
| N2 | Closed: `open` with `snapshot: null`, then `snapshotted` with one |
| N3 | Closed: an unproven recreate, id 77 then 99. The id isn't compared for a further session, so the scrub's own text is what refuses |
| N4 | Closed. An entry now comes from "runs here or can run later". `comment_rebuild` is the only action that gains an entry without words of its own, and the text names it with `issue_rebuild`, so nothing is allowed that wasn't said |
| N5 | Closed: right budget names, `skippable` added. The named exception ("failed" / "fails") is fair: same action, same limit |
| N6 | Closed, all three texts, and the doc |
| Merge | No conflict was resolved by hand. `src/escape-text.ts` passes on `src/core/escape-text.ts`, so all imports still work. #536's lines about tags come after the scrub's own text and take nothing away |

Nothing new was opened.
