# Row 8 part 2b: review of 43e5d20d..d115b5d459f73e942c425ac4e3f6635d44d4c09c

By reading only, nothing run. 43e5d20d's touches on 2a are fine.

**Not yet: four things to fix (M1 to M4).** All are small and local, and none needs a new design. With them in I need no second round.

## Must fix

**M1. finish says "all equal" over settings nobody compared.** `service.ts` 801-809 (`finishedLine`), 10353.
Case: a snapshot from an older version has no `settings`. settings_diff answers "Not compared: …" but saves `settingsDiff` without `unread`. finish then says and writes to manual.md "Settings compared at …: all equal." A `settingsDiff` saved before the update does the same.
Fix: without `unread`, say "no difference found in what the restore sets; the other saved settings were not compared." and add that sentence to the "differ" text too. Row: old snapshot, settings_diff, finish.

**M2. compareSettings: what is missing in the snapshot is dropped, and what the new repo can't have is called different.** `saved-settings.ts` 118-133.
- It walks `saved` only. Case: the broker is updated after the delete and reads one setting more. That one is in `now`, not in `saved`: it appears nowhere, and finish can say all equal. Fix: walk the ids of both sides; missing on either side is `unread`.
- `unavailable` is compared as a value. Case: every public repo. The new one is still private, so "Approval for forks" and "Private vulnerability reports" answer `unavailable: visibility`, and "Access from other repos" and "Workflows from forks" now have a value. All four are `differs`, on every run. Rulesets and branch protection do the same on a plan that has none in private repos. Fix: `unavailable` on exactly one side is `unread` (couldn't be compared); on both sides with the same reason it stays `match`. Rows: public to private, both directions.

**M3. An App's rule can be saved and still be listed as none.** `inventory.ts` 308, `settings.ts` 545, `service.ts` 523 and 574.
The entry takes its names from the `environments` kind (`environments.apps`), while the rule itself is read and saved as `rules.environment-apps`, which has no `items`. If the environment's own answer leaves the App's rule out, the approval puts it under CHECKED, AND THERE IS NONE although the snapshot holds it. I have not checked whether GitHub ever leaves it out; the two sources can disagree and only one is asked.
Fix: give `rules.environment-apps` `items` (`<environment> (<slug>)`), let the entry use `saved("rules.environment-apps")`, and drop `environments.apps` from the keys at 574. Row: saved apps with a kind that shows none.

**M4. An invitation to an e-mail address gets two fates.** `settings.ts` 441, `inventory.ts` 281-283.
It stands as "Open invitation (…, an e-mail address)" under "they can be set again afterwards", and again under "Invitation sent to an e-mail address", which says GitHub's call can't. The second is always listed, also when there is none.
Fix: `people.invitations` names only the ones with a login. `savedNames` gives the e-mail ones a key of their own, as it does for `webhooks.unaddressed`; the e-mail entry takes its number from there. The new row that expects "carol, an e-mail address" changes.

## The questions

**1. In the approval.** Every id of `READ_SETTINGS` and `code.refs` has an entry, and nothing of them stands under COMES BACK. Wrong are M3 and M4, and S1 (batch).

**2. settings_diff and finish.** M1 and M2. Otherwise right: an unread value on either side is never a match, and no old state is kept from finishing: finish asks for neither settings nor a settings_diff, and a failed read is said.

**3. The full read in finish: take the one read out.** It is slow, and it is also less reliable: `readSettings` throws when any one setting meets a server error or a limit, and finish then says the branches couldn't be read although they could. `savedSettings` already reads them as one separate call (`settings.ts` 679-682). Export that call, give `ScrubGithub` a `readRefs(fullName)`, use it at `service.ts` 10432. About 8 lines. The row that counts `readSettings` once changes. settings_diff keeps the full read, as it needs all of it.

**4. Names in the grew check.** No, it can't go off by itself. Both sides come from the saved snapshot, not from GitHub, and a new snapshot ends the approval anyway. What can stop a delete again and again is the comparison of 2a (`settingsChanged`), and there only branches: a Dependabot or Renovate that keeps opening and removing its own. The refusal names "Branches, tags and commits". Order doesn't count, and an expired invitation doesn't either.

**5. Help** (`actions.ts` 365 and 534):

settings_diff:
> Compare the live settings with the snapshot, never showing a value. `diff`: match or mismatch per kind the restore sets. `settings`: match, differs or unread for each other saved setting; unread means it couldn't be compared, not that it is equal. `hand`: the names of those that differ or are unread, to be checked and set by hand. `refs`: the old repo's branches and tags that the new one lacks, by name only; the commits aren't compared. Changes nothing on GitHub.

finish, the old text and then:
> The answer starts with `refs` when branches or tags of the old repo are missing in the new one, or couldn't be compared: push those that weren't left out on purpose. It doesn't stop the finish. `settings` says what the last settings_diff found, or that none ran since the last restore.

**6. One function, and cuts**
- `savedSettingNames` 83: the clause for an empty list is only there for the fixture `NO_SETTINGS`, which gives topics `[]` where GitHub gives `{ topics: [] }`. The entries' own `items` answer `[]` for an empty list. Leave `answer.value === null`, correct the fixture. 1 line, and the fixture gets a real shape.
- `savedSettingNames` runs twice for every list (`savedNames` 566 and `unnamed` 600). Let one function give `{ saved, unsaid, refs }` for `listSources` and `tableLines`. About 8 lines less.
- `REQUIRED` and `ENTRIES` (48 and 60) are two maps over the same table. `ENTRIES` alone does. 1 line.
- `environments.apps`, see M3: 1 key less.
- settings_diff asks for rulesets and branch protection by calls of their own (10329-10332) and then reads both again in `readSettings`. Not now: those two answer for old snapshots as well. Part 3 can do it.

## Small things, no second round

- **S1.** A batch approval doesn't give the number of branches and tags: `batchList` 579 lets only names and `unsaid` through. You decided on a number. Let `code.refs` through there; one row.
- **S2.** `sudo gh-broker scrub show-snapshot` (`cli/scrub.ts` 1094-1101) doesn't print `settings`. The retire steps say it lists the settings, and it is the only place where the owner could look up a value after the delete. Add `settings`. It is root only and unaudited, like the rest it prints.
- **S3.** `rowNames` throws on an empty name. A deploy key whose title is empty would make the whole snapshot unreadable, and a retake wouldn't help, so the delete could never be reserved. I don't know whether GitHub allows one. Name it "without a title" to be safe.
- **S4.** `people.deploy-keys` has no `kind`, so a refusal over a grown name says "people.deploy-keys ci" instead of "Deploy key ci". Add `kind: "people.deploy-keys"`.
- **S5.** `look()` in `inventory.ts` 88 decides by whether the id is in `READ_SETTINGS`. When part 3 moves an entry to `SETTINGS`, the approval would silently say "This version doesn't read these". Part 3 has to change each to `back`; a row that no id of `SETTINGS` stands under `look` would catch it.
- **S6.** The pattern of a branch protection rule can be a plain branch name, and it goes to manual.md and the approval. You decided that manual.md gets no branch names. If that covers this too, give the number there.
- **S7.** A custom social preview picture has a new address after every upload, so settings_diff would call it different even after the owner has put it back. For settings_diff, compare only whether there is one.
