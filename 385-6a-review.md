# Review: ORDER row 6a (#385 no. 4, first half)

Head `804cafe3f7d23e82bca846ba02d7bcb3f912cbda`, base `3ca4e29b`. By reading; no test was run. One small script listed which map entry takes which route of the installed schema, and one line printed what `JSON.stringify` makes of the test's rule (M1).

**Not accepted: ten must-fixes.** `inv` is `src/scrub/inventory.ts`, `svc` is `src/scrub/service.ts`, `map` is `tests/helpers/inventory-map.mts`, `test` is `tests/scrub-inventory.test.vitest.mts`.

The build itself is sound: one place sorts, a missing reason doesn't compile, all lines are written once, and nothing throws after the code is spent. What is wrong is mostly single texts.

## Must-fix

**M1. Two of the new rows look red at this head.** `test` 307 and 367 expect `prod (a protection rule made_up)`. `otherRules` (`src/scrub/compare.ts` 75) returns the rule as JSON, so `savedNames` (`svc` 529) gives `prod (a protection rule {"type":"made_up"})`. A real App rule would print its whole JSON to the owner.
Fix: in the names use the rule's `type` (or its App's name). Keep the JSON in `notSetBackLines`, because `scrub-restore-compare` 159 asks for it. Run the file and give the counts at the exact SHA.
Row: 7 and 10 as they stand.

**M2. A wiki that is switched off counts as "there is none"** (`inv` 82-86, 204). GitHub's docs on disabling wikis: the content is "hidden, but not erased", and the pages return when it is switched on. The delete destroys them. `private-first.md` 75 also notes that a private repo on Free shows the wiki as off. The brief asked for this, so the brief is wrong here too.
Fix: no `find` for the wiki; reason: "The delete takes it, and this version doesn't copy it. A wiki that is switched off keeps its pages: switch it on to look, and clone it if it has any." `flag` then serves Pages only.
Row 6: wiki off gives "first", not "none". This changes one line of the new test.

**M3. Dependabot alerts and Dependabot security updates** (`inv` 273-274) stand as "not read". In truth `repo_create` switches both off (`svc` 8826, 8828) and nothing switches them on again. The updates are even in the snapshot (`security_and_analysis.dependabot_security_updates`), but GitHub's PATCH has no such field, so the restore can't bring them back that way.
Fix: both `later`, with the sentence of 385.md: "Scrub switches them off for the move, and this version doesn't switch them on again yet." Page `settings/security_analysis`.
Row: both stand in `later`, and manual.md has a line for each.

**M4. Secret scanning and push protection "comes back"** (`inv` 275). It is sent with the merge settings (`svc` 9586-9594) while the new repo is private. 385.md row 85 says GitHub offers it free for public repos only, so it has to wait until the repo is public. Environments have such a wait, this has none. For a public repo without the paid product it ends as a failed item somebody waives.
Fix: `later`: "This version sets it while the new repo is still private, where GitHub offers it only with a paid product. Check it once the repo is public." Page `settings/security_analysis`.
Row: it stands in `later`. How GitHub answers the PATCH was not tried; the text holds either way.

**M5. Pinned issues, and labels and milestone of an issue, "come back"** (`inv` 170, 179). Pins are set only by `relink pin`. Labels and milestone are checked at a move (`marksWhy`), but an issue that is written again gets them only by `relink labels` and `relink milestone`. `finish` (`svc` 10534) asks for none of these. The same holds for closed or open of a rebuilt issue (`relink state`). Locks are right: `finish` pays them.
Fix: pins `hand`: "The agent sets each pin again with a call of its own, and nothing checks that it did. Look afterwards." Limit row 32's label to "Labels and milestone of a moved issue" (`back`), and add one `hand` entry "Labels, milestone and closed state of an issue that is written again" with the same reason.
Row: the section of the three entries.

**M6. What a rebuilt issue loses isn't in the table.** "Issues: comes back" and "Reactions on moved issues" say nothing about one that is written again, which is exactly the issue that held the removed thing. 385.md row 40 and its item for row 29 say it.
Fix: `lost`, row 40, "Author, dates, reactions, edit history and timeline of an issue that is written again": "The new issue is in your name and dated today. The old author and date stand there only as text, if they were written into it." The broker adds only its hidden marker (`svc` 10797).
Row: the entry exists and is in "lost".

**M7. Workflows from forks in private repos are missing by name.** The route `/actions/permissions/fork-pr-workflows-private-repos` is put under "Access from other repos" (`map`, `actions.access`). It is a different setting: whether pull requests from forks run workflows, and get write tokens and secrets. The owner reads only the labels of what isn't read, so nobody would look.
Fix: own entry `look("actions.fork-workflows", 76, "Workflows from forks in a private repo", { repo: "private" })`, and move the route there.
Row 1 with the moved route; one line that the label is in the shared sentence for a private repo.

**M8. One environment setting stands in the list twice, and once for repos without any environment.** "Administrators may bypass" off is `rules.admin-bypass` (always printed) and also a part in `rules.environment-unset`. An App's rule is likewise "not read" (`rules.environment-apps`), although the snapshot reads it and `environments.unset` names it.
Fix: `savedNames` gives three keys: `environments.bypass` (environment names), `environments.apps` (environment and rule type), and `environments.unset` (only reviewers without an id). `rules.admin-bypass` and `rules.environment-apps` get `find: saved(...)`; the second becomes `later`: "This version reads the rule but doesn't add it yet." `rules.environment-pins` and "Secret of an environment" are none when `saved.environments` is `[]`. `notSetBack` stays the one source of all three.
Row 7: exactly one line for `prod`'s bypass; a repo with `environments: []` has no line about environments.

**M9. "No advisories" can mean "not allowed to see them"** (`inv` 92). 385.md, "What GitHub answers": in a public repo the list answers 200 without the right, and drafts may be missing. An empty list would stand under "CHECKED, AND THERE IS NONE" in 6b.
Fix: an empty list gives `undefined`. Private repos are sorted out before by `repo: "public"`.
Row 6: `securityAdvisories: []` with `private: false` gives "first".

**M10. A new setting inside a known group passes as "comes back".** Fields and keys: the test does fail for a new one. Routes: only for a new group. `/actions/permissions/made-up` would be taken by "Actions on or off, and allowed actions: comes back". M7 shows that this isn't theory.
Fix: in `covers`, a token covers a longer route only when the next part is a `{parameter}`, for these groups of settings: `/actions/permissions`, `/actions/cache`, `/code-scanning`, `/secret-scanning`, `/environments/{environment_name}`, `/issues/{issue_number}`, `/interaction-limits`. List the routes there today, such as `/actions/permissions/selected-actions`. About 6 lines of code and some map entries.
The nested keys of `security_and_analysis` aren't looked at either (nine in PATCH, ten in GET; the difference is M3). Add them to `patch` and `keys` as `security_and_analysis.<key>`.
Row 2: `/actions/permissions/made-up` and `security_and_analysis.made_up` are named.

## Should-fix

- **S1. Visibility** (`inv` 115) is printed for a repo that was private too, and reads like an invitation to publish it. Text: "The new repo is private. If the old one was public or internal, change it after looking at the result."
- **S2. Commit ids and signatures.** "Branches, tags and commits: comes back" leaves out that the ids are new and signatures of rewritten commits are gone. One `lost` entry, row 22: "The cleaned commits are new ones, and an old signature doesn't fit them."
- **S3. Secret of a webhook** (`inv` 224): add "The webhook stays switched off until it is entered and you switch it on." True per `svc` 9808-9821, and 6b's approval has no other line saying it.
- **S4. Wrong places in the map.** `mergeQueue` is under merge settings ("comes back"), but a queue comes from a ruleset or branch protection, which aren't read. `pinnedIssueFields` is under "Pinned issues", but it is the owner's issue fields shown on issues. `planningStatuses` is under boards, but it belongs to "Status of an issue".
- **S5. Wrong reason in `NOT_HELD`.** "A state only GitHub sets, under which no scrub runs" isn't true for `isInOrganization` and `isUserConfigurationRepository`, and nothing refuses `isMirror`. Say "says what kind of repo it is, nothing to bring back". The reason "about whoever asks" stands twice; join them. I found nothing else there that belongs into the table.
- **S6. Has a webhook an address?** Two functions answer this: `unaddressedHooks` asks for an empty text, the restore and `restoreItemsOf` for a host. A hook with an address that can't be parsed is skipped by the restore and named by neither. Let `unaddressedHooks` ask for the host.
- **S7.** `recordSnapshot` builds the table's lines twice (`svc` 6567 and 6577). Harmless.

## The builder's three doubts
Dependabot updates: M3. Pinned issues: M5. "Administrators may bypass" twice: M8.

## Known zero in manual.md
**Possible, but in 6b.** The chain passed to `recordSnapshot` carries the approved `destructionSet`. It takes about 4 lines: `tableLines(snapshot, set)` with `...(set ? { set } : {})`, and `chain?.destructionSet` at both calls (one existing test calls without a chain). `find` already keeps null, hidden and gaps apart from 0, so "not looked" stays a line. Secrets then also get their names.

Why not here:
- Two existing lines would go red, because their sets have 0 deploy keys: `scrub-advance-open` 64 and `scrub-advance-batch-open` 43, both `toContain("deploy keys are not restored")`. They need the owner's yes, and 6b asks for three anyway. Setting `deployKeys: 1` in both fixtures keeps their point.
- The set is the one from the open. A deploy key added before the delete would have no line. 6b reads the set anew for the delete and can queue the entries that were none at the open and aren't any more, about 5 lines more.

M2 and M9 have to be in first, or this would hide a wiki and drafts.

## Test lines that prove the same twice
About 20 of the 609:
- `test` row 3, second part: the deploy key's sentence, again in row 5 (211). Keep one.
- `INVENTORY.length > 102` in row 5 and `table.length > 102` in row 4: row 3 proves every row has an entry, and row 4 compares the whole table.
- Row 6: the two `pages.domain` lines and the wiki lines go through the same `flag`. After M2 only Pages is left.
- Rows 8 and 9: the "Social preview picture" lines; the `toEqual` below each covers them, with row 7.
- Rows 7 and 10 both check the two names of `environments.unset`. Row 10 is enough for the names, row 7 for one line.
- `expect(typeof savedNames).toBe("function")` in row 10: the next line calls it.

The map (237 lines) has no dead route: each one takes at least one route of the installed schema.

## 385a, 385b, 385c
- 385a `3c675128279341c367da0afdd5081015e742fcaa`: **accepted.** `escapeText` and its pattern are unchanged, `src/escape-text.ts` passes them on. Nothing in `src/core/verbs/scrub` imports from outside core any more. `src/core/router-core.ts` still imports 16 files from `src/verbs`; that is older and not part of this.
- 385b `e7fefc18bb54fce2f7398e04a0178c3cf2e55246`: **accepted.** Its change is line for line that of 385a.
- 385c `bc356829c76884da3b7e6f4000dfb92431be6111`: **accepted.** The same, plus the two test changes named in `385-rest-review.md`.

---

# Second look: `f546aced` (rows) and `312304fb` (fix)

Head `312304fb1c7738882acd625f5c9abfdf59edf523`, both commits signed, tree clean. I read the whole diff against `804cafe3`. The test file was not run. I ran the map's own functions on the installed schema with a small script: 274 routes, 18 organization routes, 149 and 84 fields, 36 arguments and 73 keys are all placed, and a made-up route below `/actions/permissions`, `/interaction-limits`, `/issues/{issue_number}`, `/code-scanning` and `/environments/{environment_name}` is reported.

**All ten must-fixes and the seven should-fixes are in and right. Two small things are missing before it can be accepted.**

## Missing

**N1. A webhook with an address that can't be parsed gets an untrue sentence** (`svc` 6644). My S6 brought it into `unaddressedHooks`, and the old sentence says "have no URL in the snapshot".
Fix: keep the old sentence for hooks whose `config.url` is empty or missing, because `scrub-snapshot-service` 56 asks for it word for word. Add a second one for the others: `webhook(s) 15 have an address in the snapshot that can't be read, and are not recreated — check them by hand`. Split the result of `unaddressedHooks`; don't ask a second time what an address is. About 5 lines, no existing test line changes.
The entry's reason, "GitHub makes no webhook without one", needs the same care: label "Webhook without a usable address", reason "This version can't create it again."
Row 7: hooks 13 (`url: ""`) and 15 (`"not an address"`): each is named once, 15 not under "have no URL".

**N2. Name `advanced_security` and `code_security`.** The other seven keys are parts of secret scanning (its push protection, AI detection, patterns, dismissals and bypass) and stand rightly under that label. These two are the paid products themselves, and someone who pays for them wouldn't look for them there.
Fix: change the label to "Secret scanning, push protection, Advanced Security and Code Security". No entry of its own is needed: all of it is one object sent in one call, and the reason is the same and true for all. The docs table follows, and `test` row 7's label.
Row 3: the label names both.

## What was done beyond the review
- **"Branches, tags and commits" is `hand`: right.** The broker never pushes and never compares the refs; it needs only the default branch. The rule is now the same everywhere: "comes back" only where the broker does it or `finish` insists on it. The default branch, the settings, the issues, their numbers and the locks meet that.
- **Own sentence for labels, milestone and closed state of a rewritten issue: right.** `relink` has all three, and `finish` asks for none.
- **Fourth argument of `manualItemsLines`: fine.** It saves the second build of the lines, and the default keeps the two existing tests that call it with two and three arguments. Leave it.
- `notSetBack` turns each rule into JSON and back to get its App's name. Clumsy, but correct, and `otherRules` stays the one place that says which rules those are.

## 385.md, part 1, for whoever builds on it
Part 3 has the new sentences. Part 1 still says otherwise in four of the five rows:

| Row | Says | Should say in "Does scrub do it today?" |
| --- | --- | --- |
| 32 | "Not safely" | **Contradicts.** For a moved issue yes: it isn't moved while the other side lacks a label or milestone. For a rewritten one only when the agent calls `relink`, and nothing checks it. Part 3, line 579 still has the old sentence "this version doesn't check that yet": take it out |
| 38 | "Locks and pins yes" | **Contradicts.** Locks yes, `finish` insists on them. Pins only through `relink pin`, and nothing checks it. The pinned comment no |
| 76 | Four settings, "five calls" | **Incomplete.** The fifth is "workflows from forks in a private repo". Name it, or no. 6 (part C) leaves it out |
| 84 | Off, and never on again | Right |
| 85 | "Yes, with the merge settings", "so there they wait until the repo is public" | **Contradicts.** Sent while the repo is private; nothing waits. That is still to be built |

Two consequences matter more than the rows:
- **Row 85 and the pins are assigned to no part of the build.** The table "which part brings which row" (385.md 791-) has neither. Secret scanning appears only in the order of the steps (line 844), and ORDER.md doesn't name it at all. Give 85 to the row that sets what waits for "public", and "pins, checked by `finish`" to D (ORDER.md row 26). ORDER.md's last row fails while an entry is `later`, so 85 would block the release there with nobody assigned. Pins are `hand` and would stay so silently.
- Row 68 says "dropped without a word"; the rule is named today.

These are lines in a design file and don't hold up the pull request.
