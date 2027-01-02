# Review of C3 of #397: `d4b401a8d7d963be5231ba1487cdd80e9b185e3e`

By reading only, nothing run; `casts.mjs` finds nothing. Read: `8f9da2e..d4b401a`, against `397.md` part C and the PR notes.

**Not ready: five must-fixes.**

## Must-fix

1. **Two existing test lines fail.** Both follow from the design, but they need the owner's yes, and neither the notes nor `run.sh` (`PENDING=""`) names them. Both files are in `RELATED`, so that stage will be red.
   - `tests/scrub-escape-text.test.vitest.mts` 117 expects the line of a failed switch on without a scrub id: `` `-  ${REPO}: the snapshot's selected actions … `` becomes `` `- scrub-1 ${REPO}: … ``.
   - `tests/scrub-one-action.test.vitest.mts` 861: `settings_restore: { from: "labels#1" }` becomes `{ from: "createLabel#1" }`. The labels are now read before the spend, so a session closed during that read ends the call with nothing done.
2. **"all equal" is said about environments that differ.** `projectKind` compares only the wait timer, the reviewers, self review, the branch policies, the variables and the number of secrets. Not compared, although the snapshot has them and the restore doesn't bring them back:
   - `can_admins_bypass`: `false` before, probably `true` in the new environment, so less protection;
   - protection rules of any other type;
   - in an older snapshot, a reviewer without an id. He is left out on the snapshot's side, so the environment without him is equal.

   Docs line 36 says these belong in the manual checks, but nothing names them. Compare them, with one row each.
3. **An old "all equal" can survive a write.** `settingsDiff` is removed only where the result is saved. If the broker stops between a write and that save, it stays. Example: at `actions-on` and compared equal, `actions` is restored again, the broker stops, Actions is switched off at the next start, and root waives `actions`. `finish` then says "all equal", with Actions off. Remove it in the save that spends the operation, before the first write, instead of in `recordRestoreResult`. That is also the simpler rule. The switch back off (`settleSwitch`) is covered by it, because a switch on always spends first.
4. **An empty homepage or description probably counts as different.** C1 sends `null` as `""`. As far as I know GitHub then answers `""` for the homepage, while the snapshot has `null`. Then `meta` differs in nearly every repo without a homepage, and nobody reads the line any more: what the design wanted to avoid with the default labels. Treat `null` and `""` as equal there, as labels already do. One row.
5. **Equality is decided twice.** For labels in `restoreLabels` and in `projectKind`, for webhooks in the restore's `same` and in `projectKind`. They already disagree:
   - a label whose colour one side doesn't give is restored for one and different for the other;
   - a webhook's `insecure_ssl` of `0` and `"0"` is the same for one and different for the other.

   One function each for a label and for a webhook's settings, used by both. `active` stays an addition of the comparison, and a milestone's fields too: there the restore looks at the title only, on purpose.

Also the mutant `no-scrub-id`: it changes six lines, not one. In four of them (1509, 1519, 2437, 2443) `scrubId,` is a property of an object, and `"",` there doesn't parse. So it is "killed" because the file doesn't load, which proves nothing. Limit it to the line after `this.manualLine(`.

## 1. Is a failed or missing read ever called equal?

- **Failed:** no. The live read throws on any failure, the comparison is refused and nothing is stored. An earlier result then stays, with its own time.
- **Missing on the live side:** different.
- **Missing in the snapshot:** not compared and not named. Snapshots of the present format have every kind.
- **Found and named:** webhook events, every allowed-actions field, SHA pinning, labels, variables, collaborators, teams, merge settings.
- **Labels GitHub added:** only those marked `default` that the snapshot doesn't have, in any case of letters. One that is there with another case still counts as different.
- **Small:** a webhook switched on by hand without its secret counts as equal. Whether there is a secret is visible in both reads, so it could be compared.

## 2. The builder's three points

- **Rate limit while reading first:** the same net effect as before, not better as the design wanted. The operation is spent and given back.
  - Following the design to the letter would break an existing row (`scrub-manual-queue`, 22): labels that fail with 422 are recorded before a 429 on the branch ends the call. So the deviation is right; the design's sentence should be changed.
  - **Stop between spending and refunding:** the operation is lost, as before.
  - **Halted meanwhile:** the refund itself works. If something had been applied, the save refuses first and the refund is left out, as before.
  - **Budget at zero:** refused for the budget before the limit is mentioned, as before.
  - No row checks the budget after a rate limit (optional).
- **"UTC":** right. The time is stored by `toISOString`, and the line cuts it from there.
- **No request to make the repo public:** right in every case I could build.
  - Only a part given up, or one of two environments: the rest can be restored only while the repo is public, so it already is.
  - Waived for another reason, such as a reviewer added by hand: the request stays.
  - Given up, then made public: nothing is asked and nothing is needed. What to set up by hand is in the lines of the waivers.

## 3. The stored fields

- **`settingsDiff`:** parser and writer in one commit. An old file without it loads. A wrong shape makes the file unreadable, with a row. The place in the file isn't named; no field has that on this branch, it comes with #400.
- **Size:** at most the snapshot's kinds. `extra.labels` isn't stored, and only GitHub's own default labels carry that mark.
- **Secrets:** none. Names of kinds and labels, a time and a link. No variable value and no webhook address, in the answer, the state file or `manual.md`.

## 4. The rest

- **Reading first:** nothing is spent when every kind fails or there is no default branch, and no failed read goes unhandled. Each list is read once.
- **Texts:** `manual.md` is escaped where it is written. The new texts contain no commands.
- **Docs:** steps 6 and 7 match the code, apart from must-fix 2 at line 36.
- **Rows:** the new ones reach the code and are green by hand, `finish` included, with secrets and onboarding in place.
- **Mutants:** 15 of 16 change one line and have a row that fails; the 16th is above.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed in the commits. To change: exactly the two in must-fix 1.
- **Commits:** two, signed, conventional, neutral.


# Second look: `0ec49a33f41a0e13148d72e8c3c487db6fbbf31d` (since `d4b401a`)

By reading, nothing run except `casts.mjs` (exit 0). **Accepted.** The five must-fixes and the mutant are done. One existing test line needs the owner's yes before the merge. The small points below don't block.

## 1. Spend, read, write, give back

- **Order:** the operation is spent, then the lists are read, then the first write. `scrub-one-action` 861 is green again as it stands: a session closed during `labels#1` comes after the spend, so the call goes on.
- **Given back:** when every kind's read failed (after the failures are saved), when there is no default branch yet, and on a rate limit as before.
- **Stop between spending and giving back:** one operation is lost, nothing else. The old comparison is gone too, which is the safe side.
- **Chain halted meanwhile:** with no default branch the operation still comes back. When every read failed, the save refuses first and the operation is lost, as in the other paths.
- **Chain retired meanwhile:** the refusal about the closed chain replaces the first reason. It is true.
- **Budget 0:** refused before any list is read.
- **Two calls:** the guard per chain stops the second. Giving back adds one to the session it was taken from, so it can't overwrite another count.

## 2. "all equal"

- Now compared: whether admins can bypass, rules of other kinds, reviewers without an id. Each has a row, and `manual.md` names what to set by hand.
- An empty and a missing description or homepage are equal, with a row.
- Not compared, on purpose or named: the milestone, colour and webhook cases of step 6, whether the repo is private, labels GitHub added. A webhook's missing secret is still not seen (small, from the first look).
- **Errs towards "different":** reviewers in another order, and a rule of another kind with ids deeper inside. Harmless, but it can name a difference that is none (small).

## 3. The old result

Dropped in the save that spends, so before any read or write. The row reads the stored state in the middle of a write. It is also dropped when the operation is given back and nothing was written. `finish` then says "not compared … since the last restore", which is true. Docs step 7 still says "since the last restore that wrote something", and the PR notes "since the last write": both should say "since the last restore began" (small).

## 4. One function each

`labelForm` and `hookForm` are used by the restore and the comparison. No second copy is left. A colour given by one side only and `active` are deliberate differences, one in the restore, one in the comparison.

## 5. "Restored", but different in the comparison

Still possible, and all in step 6: a milestone with the same title, a label's colour given by one side only, a webhook switched on or off differently, an environment with protection GitHub can't recreate. I found no other case.

## 6. `scrub-escape-text` 117

Unavoidable as long as the line is to carry the scrub's id: the test compares the whole text, with the id empty. It is the only existing line I found that this commit range turns red. `` `-  ${REPO}: the snapshot's … `` becomes `` `- scrub-1 ${REPO}: the snapshot's … ``. `PENDING` and the PR notes name it.

## 7. The rest

- **Rows:** the new ones reach the code and are green by hand.
- **Mutants:** 21, all apply and parse. 20 change one line, `no-scrub-id` the two it is meant for. Giving back when there is no default branch has a row but no mutant (optional).
- **Test file's header** still says the lists are read "before anything is spent" (small).
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed.
- **Commits:** two, signed, conventional, neutral.
