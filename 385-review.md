# Review of 385.md and 385-test-lines.md

Read: both files, `385-pulls.md`, the related designs where they touch, `docs/scrub.md` and the code at 67180e8 and on `fix/scrub-snapshot-lists`. Compared with GitHub's current OpenAPI file, GraphQL schema, the two token pages (endpoints, permissions) and the docs pages, all fetched on 2026-12-23. Nothing was run and no call was made with a token. Sizes are estimates.

**In short.** The table is good: almost every reason holds, and nearly every REST write it names is open to a fine-grained token with the permission it names. Seven things were missing. The main faults are in the rules around the table: some would block ordinary repos, one would publish a website before anybody looked, and one cuts off the material the pull request design needs.

## High

**H1. Restoring Pages can publish the site before a person has looked.** Step 5, point 2 puts Pages back right after the push. On a paid plan a private repo can have Pages, and [the site is public even then](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site). That breaks row 3: nothing is public until a person has checked the cleaned result. Pages has to wait for the person in every case. A private repo that stays private needs its own go-ahead, since "made public" never comes.

**H2. The digest of the list would block deletes for no reason.** Part 3, "What was shown is what is approved": another digest means no delete. The list contains stars, watchers, workflow runs and alerts. On a public repo these change between the approval and the code, and in a batch over up to 48 hours. #382 says stars and watchers are "never compared" (line 110), and the code calls that a user ruling. The digest must cover the identities that matter, not the printed counts. Stars, watchers, hidden forks, runs, artifacts and alerts are shown but not compared.

**H3. The first open would refuse ordinary repos.** The rule is: a 403 or 404 without a documented meaning refuses. But several settings exist only for one kind of repo:

- access from other repos: [private only](https://docs.github.com/en/rest/actions/permissions#get-the-level-of-access-for-workflows-outside-of-the-repository);
- fork workflows in private repos: 403 and 404 are documented, without a reason;
- code scanning setup: 403 when the feature isn't enabled for the repo;
- interaction limit, pull request limit, private vulnerability reports: public repos only;
- rulesets and protection of a private repo on the free plan.

Each row needs "applies to" (public, private, plan) and its list of answers that mean "doesn't apply". Try 4 covers only three rows. It has to cover all of them, once with a public and once with a private repo.

**H4. LFS goes back without the owner's choice.** Row 23 is "Back" with `fetch --all` and `push --all`. Cleaning a history rewrites the small pointer files, not the large files behind them. A video, an installer or a database in LFS can hold the removed thing, just like a file attached to a release. `push --all` from the untouched mirror would also send files that the cleaning took out. LFS belongs under "Your choice", pushed only from the cleaned copy, and only for pointers that are still there.

**H5. "`prs.json` isn't needed any more" breaks step A of `385-pulls.md`.** There the outside tool builds the cleaned text of every pull request "from the archive". Here the saved copy can be read only by the broker and root, and `archive_save` answers with counts. So the tool would have nothing to clean. Either `prs.json` stays and grows to the fields listed here, or root hands the copy over. The example text also says pull requests are lost, which isn't so once step A is in.

## Medium

**M1. Deploy keys and people with write access can push the old history back.** An old clone on a build server is enough. A key that may write should come back last, and the approval should mark it "may write". The list should say: everybody has to delete old clones before pushing. Today's restore of people has the same risk.

**M2. Two restores would give more access than there was.** An invitation has `expired`: an expired one must not be sent again. A deploy key has `enabled`: a switched-off key would come back switched on. Neither is mentioned.

**M3. The token needs more to read than the design said.** Reading names for rows 66, 81, 90 and 93 needs permissions that weren't listed. Added to the table. As soon as step 2 ships, an installed token without them makes every open refuse. The release notes have to say so, or a missing permission has to count as "not read" and be shown.

**M4. `unread` comes too late.** Step 2 refuses, but the way past it (`unread`) comes in step 7. In between, one unreadable setting blocks a repo for good. It has to be in step 2.

**M5. Step 5 can't be released before step 7.** It would write settings back that no approval ever showed, while the approval still says Pages and keys are lost.

**M6. Most old releases need Workflows: write.** GitHub documents it: a release on a commit whose workflow files differ from the default branch answers 404 without that permission. For old tags that is the usual case. It isn't a "perhaps". Corrected.

**M7. Comments on commits are treated differently from the rest.** Row 25 is "lost" because they belong to others and to old commits. Discussions, reviews and pull requests belong to others too and are "Your choice". There is a call (`POST /commits/{sha}/comments`), and the list from old to new commits exists. By the owner's rule: "Your choice", saved.

**M8. Private forks are other people's work.** [Deleting a private repo deletes its forks](https://docs.github.com/en/repositories/creating-and-managing-repositories/deleting-a-repository). The example text covers only public forks. For a private repo it must say: `2 private forks are deleted with it, with everything their owners haven't pushed elsewhere.`

**M9. "Complete by construction" has holes.** Test 1 looks at groups under `/repos/{owner}/{repo}`. It would have missed the Dependabot list (under `/orgs`) and artifacts of issues (inside the group "issues"). It should go by single route, include every `/orgs/…` route that names repos, the fields of the issue type, and what the create and update calls accept. The packages used in the tests are also behind GitHub: the installed one lacks issue artifacts and planning statuses. So the test shows only what an update of the package brings.

**M10. Immutable releases have to be switched on after the releases are back.** If the setting (row 88) is on first, a release that was put back becomes immutable at once, and its tag is used up if the content was wrong. Step 5 gives no place for it.

**M11. The edit history of an issue may hold the removed text.** If a move keeps it, a cleaned issue that is moved, not rebuilt, still shows it. Added to try 3. If it is kept, such issues must be rebuilt.

## Low

- **The social preview picture:** only its address is saved. That may be dead after the delete, so save the picture. It can show the removed thing.
- **Boards (row 39):** adding an issue to a board doesn't restore its column or other values there. `updateProjectV2ItemFieldValue` does. Save them too.
- **"Blocked by" (row 36):** issues of other repos can point here. The other direction must be read and set as well.
- **Forks and generated repos (row 16):** "can't be added later" is true. The honest addition is that GitHub could create the new repo as a fork or from the template, but it would start with that repo's content.
- **Attestations (row 28):** a call to add one exists (`POST /attestations`). The reason still holds: there is no list to save, and they name old commits.
- **Rulesets:** GitHub leaves `bypass_actors` out of an answer when the token may not write. A missing key must be "not read", never "nobody".
- **Step 5 says "right after the repo is created".** The holding phase follows, so this must not start before the quieting has worked.
- **The preview at the first open:** #386 keeps the first open's text as it is. The two agree only if the preview stands below the three lines and #386's tests don't count lines.

## 1. The table

**Added by me** (numbers 96 to 102, at the end of their sections, so no old number moved):

| # | What | Result |
| --- | --- | --- |
| 96 | Archived mark | Back |
| 97 | Object format SHA-256. The create doesn't name it, so the push would fail after the delete | Back |
| 98 | Close reason, "duplicate of", issue status, hidden comments | Back |
| 99 | Artifacts attached to issues | To be tried |
| 100 | Branches and pull requests linked to an issue by hand | By hand |
| 101 | The organization's list of repos Dependabot may read | Back, needs a stronger token |
| 102 | People's Codespaces with unpushed work | Lost |

Row 14 lacked five more website-only switches: who may approve, reported content, Archive Program, own Dependabot rules, automatic dependency submission.

**Reasons:**

- "Lost": true for all but row 25 (M7).
- "By hand": true, with two notes. Security advisories (94) could be made again by a program; the text said only rows 3 and 93 could. For Apps (60) a call to add the repo exists, but scrub can't know which App. Both corrected.
- "Back": every REST write is on GitHub's list for fine-grained tokens with the named permission. The one exception is uploading release files, which goes to another host and isn't on the list (try 8 covers it). For the GraphQL writes GitHub publishes no such list: `updateRepository`, `pinEnvironment`, `reorderEnvironment`, protection patterns, `linkProjectV2ToRepository`, `minimizeComment`. Add one try for each.
- What the code does today is described rightly wherever I looked (create, quieting, meta, features, merge, collaborators, teams, labels, manual lines).

**Can it be read without background?** Mostly. Hard words: OIDC, "agents", "autolinks", "phase `moved-out`", "digest", "quieting". The table needs a line saying what "agents" secrets are.

**Also corrected:** interaction limits wait for "public"; the name format for sign-in tokens had no place in the order; the 90-day restore doesn't work while forks exist; the holding repo keeps the labels and milestones.

## 3. LFS and immutable releases

| | How bad | Least for this release |
| --- | --- | --- |
| **LFS** | The files are gone with the repo. The new repo has pointers that lead nowhere, and every checkout fails. The only way back is somebody's full copy, or restoring the deleted repo within 90 days. The outside tool's brief already refuses when a file isn't in its backup, but the broker doesn't know that | The broker reads `.gitattributes` on the default branch. The delete call must also say `lfs: none` or `lfs: copied (n files)`. No answer, or "none" although the file names LFS: refused. The approval prints the answer as the agent's word. About 30 source, 40 test lines |
| **Immutable releases** | Those version tags can never be used again under this repo name. The code survives, but `v1.0.0` can't be pushed, so everybody who installs by tag is broken for good. Found only after the delete | The release list is read already and each entry has `immutable`. Refuse, or go on with `accept`. About 15 source, 25 test lines |

Both are small, need no new permission and don't depend on the rest. They could go out ahead of #385. The same holds for SHA-256 and archived repos: refuse with the reason, about 10 lines each.

## 4. The base in parts

The parts add up to the author's 1,760 and 2,050. Splitting steps 5 and 7 is my estimate. "How usual" is judgement, not measured. The broker's report tools could count it for the owner's repos before the decision.

| Part | What | Source | Tests | How usual | If it comes later |
| --- | --- | --- | --- | --- | --- |
| **A** | The list: table, reading all settings, text, `unread`, `accept`, compare, docs (steps 1, 2, 8, most of 7) | 960 | 950 | Every repo | Then nothing is honest |
| **B** | Labels and milestones survive a move (step 4) | 70 | 150 | Nearly every repo with issues | Lost without a word, as today |
| **C** | Safety: workflow token rights, approval for forks, switched-off workflows, Dependabot on again | 80 | 110 | Every repo with Actions | The new repo is less safe than the old one |
| **D** | Issue details: assignees of rebuilt issues, type, parent, order, links, boards (steps 3, 6) | 290 | 410 | Parent and type often, boards sometimes, the rest rarely | Honest only with a count (+40, +50). Try 3 may show that a move keeps most of it, and then D shrinks |
| **E** | Rulesets and branch protection | 110 | 140 | Usual. Where an onboarding workflow sets them, already covered | Honest: the saved rules can be shown |
| **F** | Pages | 45 | 60 | Often in public libraries, rarely in private apps | Honest: three values to enter |
| **G** | Deploy keys, invitations | 45 | 60 | Some | Honest: the public key is printed |
| **H** | Topics, who may open what, automatic links, private reports, immutable releases | 50 | 50 | Topics and private reports usual in public libraries | Honest: a few clicks |
| **I** | Interaction and pull request limits, cache and log limits, Actions policies, sign-in names, own search patterns, scan setup, runner choice, Copilot review, pinned environments, App rules, agent variables | 70 | 70 | Rare each | Honest. Sign-in names are an exception: without them a cloud login can fail |
| **J** | `skip`, and `show-saved` with search for settings | 40 | 50 | Every scrub, as a check | Without it a setting that holds the removed thing can't be left out |

**Smallest base that names every loss with its reason: A + B + C, 1,110 source and 1,210 test lines.** With the four refusals of section 3 about 1,175 and 1,300. If D waits, add its count.

- **A can't get much smaller.** To name a setting, scrub has to read it. Writing it back is the cheaper half: E to I together are 320 lines.
- An entry that waits needs true words: `GitHub allows it, this version doesn't do it yet. Saved: sudo gh-broker scrub show-saved …`. By the owner's words "not built" is no reason, so **this is the owner's decision**. A missing entry can be added by hand from the saved copy, so nothing is lost for good.
- The entries I added are not in the author's numbers: about 60 source and 80 test lines for all seven.

## 5. The one list

- **Complete:** nearly, see M9. Printing unknown fields of GitHub's answer is a good second net. It should leave out the many `…_url` fields.
- **Unknown stays unknown:** yes, by rule. Missing: the case "doesn't apply" (H3).
- **Short enough:** about 45 lines for one repo. "Lost" and "By hand" come first, which is right. In a batch of 25 nobody reads 20,000 characters. A better limit is the number of entries under "Lost" and "By hand", or a suggestion to split after about 10 repos.
- **Domain warning:** item 10 under "By hand" must be done before the code. It belongs at the top, not in tenth place.
- **Line 2** says "LOST: 9 things", which counts headings, not things. "9 kinds of things" is right.

## 6. The questions

| # | The owner's? | Clear? | Recommendation |
| --- | --- | --- | --- |
| 1. Stronger token | Yes | Yes, five rows now | Right |
| 2. First release | Yes | No: it offers the base only as a whole | Put the parts above in it |
| 3. Immutable releases | Yes | Yes. Say what it means: people who install `v1.0.0` can't any more | Right |
| 4. How long the copy stays | Yes | Yes. Add the 90 days after a delete without an answer | Right |

**Missing questions:** may Pages of a repo that stays private go online again, and when (H1)? May old comments on commits be posted again (M7)? May the first release have entries that say "not yet done by this version"?

## 7. Fit and steps

- **#382:** its rule on stars and watchers is broken by H2. The format number is handled.
- **#386:** fits. `archive_save` and the new refusals need their rows in its two tables.
- **#397:** the waiting of environments fits. Pages, the interaction limit and private reports have to join the same "waits for public" list.
- **#384, #390, #400, #414:** fit.
- **#420:** its sentence "Rules that don't come back by themselves" may go only when part E is in. If E waits, it stays.
- **385-pulls.md:** H5.

| Step | Safe to release alone? |
| --- | --- |
| 1 | Yes |
| 2 | **No**, needs `unread` and the "doesn't apply" list (H3, M3, M4) |
| 3 | As step 2 |
| 4 | Yes, and worth it alone |
| 5 | **No**, only with or after step 7 (M5) |
| 6 | Yes, after 3 |
| 7 | Yes, after 2 |
| 8 | Yes |

**Test lines:** the counts are right (15 changed, 56 added), and every place I checked is the line it says at 67180e8. The answers for the fake GitHub aren't complete, as the file says. I added the new reads to that note.

## What the author must change

1. Pages waits for a person (H1).
2. The digest leaves out what changes by itself (H2).
3. "Applies to" for each row, and `unread` in step 2 (H3, M4).
4. LFS under "Your choice", only from the cleaned copy (H4), and the check from section 3.
5. Settle with `385-pulls.md` who has the pull request texts (H5).
6. Write keys last, no expired invitations, no switched-off keys (M1, M2).
7. Row 25 (M7), private forks in the text (M8), wider test 1 (M9), place of the immutable setting (M10).
8. Question 2 with the parts, and the three missing questions.
9. Sizes, steps and tests for rows 96 to 102.

## Not verified

- Anything in "To be tried", and all sizes.
- That a SHA-256 code push into a SHA-1 repo fails is how Git works, not a quote from GitHub.
- How often the owner's repos use each setting.
- What GitHub answers for settings that don't apply to a repo: only the documented codes were read.

---

# Second look, after the author's rework

Read: the reworked `385.md` and `385-test-lines.md`, against the findings above, `385-pulls.md` and the code at 67180e8. Nothing was run.

**Ready for the user's decision: yes, with the corrections below, which are in the file.** The sizes stay estimates.

## Are the findings in?

- **High:** all five.
- **Medium:** M1 to M10 yes. M11 (edit history) was only a try that nobody had to make before the release. It is now among the tries before v0.21.2 and in the approval text.
- **Counts:** 102 entries (52 back, 5 with a stronger token, 7 your choice, 16 by hand, 18 lost, 4 to be tried). The 37 open ones each belong to one part or to the stronger token. Test lines: 15 changed, 64 added, and the new places are right.

## Corrected in the decision table

| Part | It said | True |
| --- | --- | --- |
| All | "Can be released alone", "nothing is lost without a word, whichever parts are chosen" | C to K need A, L needs K, M to P need L. Naming needs A |
| B | "Lost without a word" | Only when the agent skips a step or a date differs |
| C | "By hand, before Actions come on" | Nobody is asked. The defaults apply, and stopped workflows run at once |
| D | "Counts them", loss "not known" | A count can't be written down, so the issues are named. For rebuilt issues the loss is certain |
| H | "A few clicks" | A SHA-256 repo can't be scrubbed at all without it |
| I | Safety "No" | Without App rules on environments and Actions policies there are fewer checks |
| O | Safety "No", "build them again" | The files are gone unless downloaded. K doesn't save them |
| M, P | "The copy stays" | Only with K |
| Pull request texts | 380 / 700 | 200 / 300 of it is in the agent's tool, not in the release |

## New findings

**N1 (high, corrected). Pull requests could be lost without the approval saying so.** Without K only the agent's tool has them. The text promised "their cleaned texts come back", but the broker had no way to know whether anything was saved. The delete now needs `pulls: { saved: n }`, equal to GitHub's count, and prints it as the agent's word.

**N2 (medium, corrected). Part B could block an issue for good.** The holding repo keeps milestones from earlier scrubs. One with the same name and another date can't be added a second time, as far as known, so the move would always be refused. `holding_labels` now changes the date when nothing uses that milestone. About 15 source and 20 test lines.

**N3 (medium, corrected). Issue details stood under "not done yet",** which reads as "do it afterwards". Afterwards they may be gone. They are under "do first" now.

**N4 (low, corrected). LFS:** the broker sees only the top `.gitattributes`. The text now says so.

**N5 (open, for the author).** The growth of `prs.json` in the agent's tool has no size. The test lines for the pull request texts aren't listed.

## Can A shrink?

Yes, by about 175 source and 200 test lines, if 17 rare entries aren't read at first. The comparison is in part 4. It also saves 12 of the 14 new token permissions. The price: scrub can't say whether a repo has one of them, and a value nobody notes down is gone. The approval says that each time. Below that it isn't worth it: leaving out rules, Pages and keys too saves about 250 more, but the owner would copy every rule by hand before each scrub.

| Set | Source / tests |
| --- | --- |
| 0 + A in full + B + C + pull request texts | 1,765 / 2,335 |
| Same with the short A | about 1,590 / 2,135 |
| 0 + short A + B + C | about 1,200 / 1,420 |

The last is the smallest honest set. With it the numbers of all pull requests stay empty for good, and the approval has to say so.

## Does "next" or "later" lose data unnamed?

Not any more. Four things are gone for good if nobody acts before the code: discussions with comments on commits and release notes (K), release files (O), the wiki (N), issue details (D). All are under "do first".

## Each part alone

| Part | Safe alone? |
| --- | --- |
| 0, B | Yes |
| A1, then A2 | Yes. A1 alone says what it doesn't look at |
| C to J | Yes, after A |
| Pull request texts | Yes, once the tool writes the bigger `prs.json` |
| K, then L, then M, N, O, P in any order | Yes |

---

# Correction after the review of `385-pulls.md`

The figure for the pull request texts used above (390 / 715) was too small and is split now: numbers 260 / 500, texts 390 / 690. The sets, as they stand in part 4:

| Set | Source / tests |
| --- | --- |
| 0 + A in full + B + C + numbers | 1,635 / 2,120 |
| Same with the short A | about 1,460 / 1,920 |
| With the texts as well | 2,025 / 2,810, short A about 1,850 / 2,610 |
| 0 + short A + B + C, numbers lost for good | about 1,200 / 1,420 |

New try 14: closing words in old commit messages could close open issues at the first push. It concerns every scrub, today's too.

---

# Third look: part 5, the saved copies

Read: part 5 and the changed parts of `385.md`, `385-pulls.md`, `385-test-lines.md`, the scrub code at 67180e8, the unit file, GitHub's docs, its API description and GraphQL schema on 2026-12-23. Nothing was run or tried. **Nothing was changed in the design files this time;** the points below are for the author.

**Result: the plan is right, but it doesn't yet keep the owner's rule everywhere.** H1 to H6 have to be solved in the design before anybody builds K1.

## High

**H1. The copies can be deleted before anything can put them back.** v0.21.2 only saves. Putting back comes with L to P, which have no date. The copies go 30 days after the scrub has ended. Whatever isn't put back by hand by then is gone for good, which is what the decision wanted to prevent. Proposal: v0.21.2 never deletes copies of a finished scrub by itself. Root deletes them with a command, and `manual.md` and `session_status` remind. The price is that the removed thing stays on that machine longer.

**H2. The old code is the largest copy, and nobody checks it.** The rule is that a copy that is missing or incomplete stops the scrub. For the code the design takes the agent's word and only says so. A push after the mirror was made, or a mirror without `refs/pull/*`, isn't noticed. Two ways:

| | Source / tests, estimated | What it gives |
| --- | --- | --- |
| The broker makes the mirror itself, with the code of K5 and another address | about 60 / 90 more | The whole old history and all pull request commits, checked. LFS pointers can be searched in every commit and tag, so the agent's word on LFS isn't needed either |
| The agent sends its list of refs and commits, the broker compares it with GitHub's | about 30 / 40 more | Notices a stale mirror, not a broken or missing one |

Advice: the first. It also replaces "LFS on every branch" (25 / 30).

**H3. Where the comparison stands before the delete is wrong for the existing code.** "Right before the delete" is the place of today's last look, after `delete-attempted` (`service.ts` 5373 to 5410). By then the code is used, `attempted` is written, and the broker's single write slot is taken. A full comparison there takes minutes in a large repo, holds up every other scrub write, and a refusal leaves a delete that looks tried and uses up its one retry. The full comparison belongs before the code is used. In the last look only something short: `pushed_at` and `updated_at` of the repo, `ls-remote`, the counts.

**H4. A delete without an answer could no longer be confirmed.** The confirmation runs through a new reserve ([#383](https://github.com/CLDMV/gh-broker/issues/383)). The repo is gone then, so every comparison answers 404, and "refuses when anything changed" would block it for good. The copy checks must be skipped once the repo is proven gone.

**H5. Two scrubs of one repo share a folder.** The folder is named after repo and id. After `abort` the repo keeps its id, and a new scrub writes into the same folder. When the first chain is cleaned up, the second one's copies go with it. The folder needs the scrub's id in its name.

**H6. "Deleted 30 days after the scrub has ended" isn't true for some.** The clean-up keeps an aborted chain with issues in holding without limit (`store.ts`, `prune`), and [#386](https://github.com/CLDMV/gh-broker/issues/386) keeps retired chains with stranded issues or a tried delete. Their copies would stay forever. After `scrub reset` nobody knows the folder any more, and a folder that couldn't be deleted is never tried again, because its record is gone. The approval must not print a promise that doesn't hold. A start-up look for folders without a chain is needed. It should name them, not delete them.

## Medium

**M1. Advisories are saved only in part, and nobody would notice.** GitHub: "Accessing internal comments requires write access to the advisory"; a caller who may only read gets "an empty list". The scrub token has read only. So the comments of a draft are missing without an error. A draft can also have a [temporary private fork](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/collaborating-in-a-temporary-private-fork-to-resolve-a-repository-security-vulnerability) with the unfinished fix. Neither the comments nor the fork stand anywhere in the design. Both belong under "do first".

**M2. Equal counts don't prove completeness.** List and `totalCount` come from the same token, so both leave out what it may not see. That is right for lists that shift while being read. For drafts of releases, which only users with push access get, the token's permission has to be checked, not the count. Also to refuse: empty entries (`null`) in a GraphQL list, and an answer with `errors` beside its data. An author who no longer exists is `null` and valid.

**M3. Edited comments of pull requests.** The comparison uses "ids, `updatedAt` and counts" and doesn't say of what. GitHub doesn't document that editing a review comment changes the pull request's `updatedAt`. It has to be the `updatedAt` of every comment and review, as for discussions.

**M4. Readable, not saved and not named to the person:**

| What | Where it belongs |
| --- | --- |
| Edit history, reactions and timeline of pull requests, discussions and comments on commits. Row 40 speaks of issues only | "Lost" |
| Comments and private forks of advisories (M1) | "Do first" |
| Artifacts of workflow runs. Part 5 says to download those that matter; the approval has them under "lost" without that advice | "Do first" |
| Attestations. The approval says they can't be saved. Part 5 says that with K4 they could be | Another reason: "this version doesn't save them" |

**M5. The session isn't made longer by a download.** `sessionLengthSeconds` (`reservations.ts` 145) counts writes only. A repo with few issues gets 15 to 60 minutes, whatever the release files weigh; the limit is 6 hours. The bytes have to count too, or each break needs another code. In a batch the approval holds for 24 hours, 48 at most, and all downloads have to fit into it. If one file fails there, it can't be left out afterwards: that repo needs a new approval. The text of the batch should say so.

**M6. Large JSON files.** A file is opened again and parsed as a whole. Node can't hold a text of more than about 512 MB, and after a crash "finished items stay" would mean writing the whole file again for every item. One line per item (`.jsonl`) solves both.

**M7. `writeFileAtomic` from [#400](https://github.com/CLDMV/gh-broker/issues/400) takes a finished text.** Files of 2 GiB need a streaming version with the same steps. That isn't in K4's text or size.

**M8. "Issues 4 and 11 have pictures"** needs a search through all texts. No part has it, in size or test: about 20 / 30.

**M9. Titles of drafts.** The title of a draft advisory must not get into the approval, the agent's answer, the log or `manual.md`, only its id. No rule or test says so. The same goes for the names of release files in refusals: they reach the agent and can hold the removed thing. The approval should at least say it.

## Low

- **"37 of the 57 don't come back yet"** is true for today, not for v0.21.2. B brings row 32, C brings 76, 80 and 84. It is 33.
- `"hides, but doesn't erase"` stands in quotation marks but isn't GitHub's wording: "the content is hidden, but not erased".
- **"A gap of seconds"** is the time from the first comparison to the delete, so minutes in a large repo.
- A download must ask for no compression and follow exactly one redirect. The host check must be for `.githubusercontent.com` with the dot.
- After a crash an unfinished mirror stays in the folder. It has to be cleared away at the next start.
- Part 0 is PR 1 and uses `accept`, which only comes with A1 (PR 3). `accept` belongs into part 0.

## The wiki over git

**Sound as designed.** With `--mirror` nothing is written out, so no filter, submodule or LFS step runs. Hooks and config don't come with a clone. `GIT_CONFIG_COUNT` exists since git 2.31, and a value given that way isn't written into the new repo's config, unlike `git clone -c`. The token isn't in the arguments, the address, the bundle or the log. Its environment is readable by its own account and root only.

To add: git by its full path; an environment built from nothing instead of a cleaned one; `credential.helper` empty; `GIT_TERMINAL_PROMPT=0`; `transfer.fsckObjects`; `HEAD` left out when refs are compared. The daemon starts no other program today, so git inside the unit's limits has to be tried once on a real installation. The unit file itself shows nothing that forbids it.

## Disk and time

GitHub's limits are right: under 2 GiB a file, 1,000 files a release, no total. The reserve protects the state from scrub's own copies, not from other programs on that disk. Every write of the state is whole or not at all already, so a full disk doesn't damage it. The check younger than an hour and the 15 minutes of a reservation fit together.

## What the owner was told

| Told | Holds? |
| --- | --- |
| Seven are your choice at each scrub | Not in v0.21.2, as part 5 says. It should be told again |
| Pull request texts are saved | Yes, with K6 |
| LFS stops the scrub | Tips of branches: yes. Tags and old commits: only by the agent's word, until H2 is solved |
| Everything that would be gone for good is saved | Not pictures in texts, artifacts, and what M4 lists. And only for 30 days (H1) |

## Sizes

**The sums are right:** 1,550 / 1,980 plus 970 / 1,270 is 2,520 / 3,250, plus 315 / 400 is 2,835 / 3,650. **The estimates are too low in my judgement:**

| Part | Design | Mine |
| --- | --- | --- |
| K1, with H3 to H6, session length, `.jsonl` | 340 / 430 | 440 / 580 |
| K2 and K3 | 260 / 340 | 260 / 340 |
| K4, with a streaming write | 190 / 260 | 220 / 300 |
| K5 | 180 / 240 | 200 / 270 |
| K6, six lists inside each other, each with pages | 160 / 200 | 220 / 280 |
| K7 | 130 / 170 | 150 / 200 |
| Pictures found and named | none | 20 / 30 |
| The old code instead of LFS on every branch | 25 / 30 | 60 / 90 |
| **All copies** | **1,285 / 1,670** | **about 1,570 / 2,090** |
| **v0.21.2** | **2,835 / 3,650** | **about 3,120 / 4,070** |

With the five kinds only: about 2,670 / 3,470 instead of 2,520 / 3,250.

## Order

The twelve PRs work, with `accept` moved into the first. K5 should come before K4, because it carries the old code. K6 can come right after the pull request numbers, since both read the same list. No clash with [#384](https://github.com/CLDMV/gh-broker/issues/384), if the job doesn't hold the store's lock while it loads. [#390](https://github.com/CLDMV/gh-broker/issues/390) doesn't stop for a linked package: it names it and lets the code confirm the loss. Part 5 says a package that goes with the repo "has to be a stop there". One of the two must change; `390.md` is the later and more exact one. For [#420](https://github.com/CLDMV/gh-broker/issues/420) git needs the token of the repo's own owner.

## What is really needed

| Addition | Needed for the decision? | If left out |
| --- | --- | --- |
| Pull requests (K6) | **Yes.** They are the most used of all, and the agent's file isn't checked | Not advised |
| The old code (H2) | **Yes** | The approval says that nobody checked it |
| Issue details (in K7, 100 / 130) | Useful, not needed. The issues themselves move | "Do first" names the issues that have any, as before |
| Advisories (in K7, 30 / 40) | Cheap, but only in part (M1) | "Do first": 1 draft advisory, copy it by hand |
| LFS on every branch | Not with H2 | – |

Without K7: about 2,970 / 3,870 by my estimate, and one PR less.

## The author's questions

| # | View |
| --- | --- |
| 2, 3, 4, 5 | As the author advises |
| 6 | **No.** Not 30 days while nothing can put the copies back. Kept until root deletes them (H1) |
| 7 | Yes, one by one, named first in the approval. The owner has to say it, because the decision was "stop". `copy.files` for all files at once only with their number and size in that line |
| 8 | Pull requests yes, the old code in place of LFS on all branches, advisories with the added line. Issue details can wait |
| 9 | Stop |
| 10 | Yes, 15 first. Also 5, because it shows whether pictures survive at all |

---

# Fourth look: after the changes to part 5

Read: the changed `385.md`, `385-pulls.md`, `385-test-lines.md`, the code of [#383](https://github.com/CLDMV/gh-broker/issues/383) at ae267b5, git's and GitHub's docs. Nothing was run. Nothing was changed in the design files.

**Result: ready for the owner's decisions. Not ready to build K1 and K8** until R1 to R5 are in the text. None of them changes a question or a size much.

## The earlier points

| Points | State |
| --- | --- |
| H1, H2, H4, H5, H6 | Solved. H1 and H2 wait for the owner |
| H3 | Solved in its order, with the gaps R1 to R4 |
| M1 to M9 | Solved |
| The low ones, wiki, #390, #420, `accept` in PR 1 | Solved |

The line numbers named in part 5 are right at ae267b5 too. The commit named there, 81048e9, isn't in that branch any more.

## Still to change

**R1. When `pushed_at` is read decides whether it helps.** The design doesn't say it. Read after the refs, it hides a push that came in between. It has to be read **before** `git ls-remote`, at the copy and again at every comparison, and the newest value is the one kept. Otherwise a push that leaves the refs as they were, such as one that is taken back, makes every later delete refuse, each time for a code. `repo_delete` should compare it once before the code as well: it is one read.

**R2. A large repo could never be deleted.** Step 3 refuses until the first comparison made during the reservation has ended. A reservation lasts 15 minutes. If a comparison takes longer, no delete ever goes through. The comparison made for the reserve has to count as the first one. If even that is too old, the refusal must say that this repo is too large, and what to do.

**R3. In a batch, "the item stays ready" needs a path of its own.** The usual refusal there, `bucket4` (2394), halts the chain and drops the item in every grant. "Not compared yet" and "changed" must throw without it, as the check under the lock does.

**R4. The comparison has to be looked at once more under the lock.** Between the check and the use of the code lies the wait for the write slot. A difference the job finds in that time is lost. `useApproval` has a place for it, `check`. Its `refuse` voids the reservation, so this one must throw plainly.

**R5. A fsck finding: the rule is right, the way there and the way out are missing.** See below.

**R6. Small ones.**

- `session_abort` (twice in part 5) doesn't exist. The action is `abort`.
- "Left out" still has "a scheduled deletion of the saved copy earlier than the chain's". Copies have no date now.
- A full comparison every minute can use up GitHub's 5,000 requests an hour in a repo with many pull requests, and then the delete refuses. Starting the next one 3 minutes after the last ended is enough for the 5-minute rule in small repos.

## Disagreement 1: only `pushed_at` in the last reads

**The author is right.** The refs are compared before the code, and a refusal afterwards costs the code. My `ls-remote` and counts aren't needed there.

**What it covers:** GitHub says only "when the repository was last pushed to". That should hold for branches. For tags, for a push to a pull request from a fork, and for the wiki it isn't documented. It belongs into try 17. It never covers comments, reviews, release notes and files, discussions or advisories. A new issue or pull request is caught by the two reads that are there already, the issue count and the highest number.

**How long the gap is:**

| Change | Gap |
| --- | --- |
| Push that `pushed_at` shows | From the last identity read (2859) to the DELETE: one save, so well under a second. Only if the value is taken from that second read, not from the first (2847) |
| New issue or pull request | A few seconds |
| Everything else, comparison takes up to 4 minutes | The comparison, plus 5 minutes, plus the reads and the write slot: **up to about 10 minutes** |
| Everything else, comparison takes longer | Twice its time plus one minute, plus the same reads. With 8 minutes: about 18 |

So "in a normal repo a few minutes" is the usual case, not the limit. The approval says "except in the last minutes". It should give the number: `A comment written in the last 10 minutes before the delete can be missed.` With that the limit is honest and acceptable.

## Disagreement 2: `transfer.fsckObjects` off

**Right too.** That setting would refuse harmless old faults. But `git fsck --full` doesn't separate the two either: some faults of form count as errors for it, as damage does. The code would have to read git's messages line by line.

**And it checks the wrong thing.** It runs on the mirror, which is then deleted. What stays is the bundle. `git bundle verify` checks its format and that no commits are missing before it, not its content.

**Better, for the wiki and the code:**

1. Make the bundle, delete the mirror.
2. `git clone --mirror` from the bundle into an empty folder. Git computes the name of every object again, so a damaged one fails here.
3. `git fsck --connectivity-only` on it. By git's docs it finds missing objects and damaged commits and trees, and does no check of form. Damaged file contents it doesn't see; step 2 does.
4. Compare the refs, look for LFS here, delete the folder.

Any failure stops. Old faults of form are copied as they are and need no line. The disk still holds at most two copies at a time. About 15 / 25 more. That a damaged object fails in step 2 belongs into test 80, which has the case.

**What the person can do** isn't in "After a stop". Missing are: a row for a damaged wiki or old code, and the name `copy.code` for `accept`, which stands nowhere. Proposal for the row: `Three tries by itself. If it still fails, the fault is in GitHub's own repo: ask GitHub Support, or keep the agent's mirror and pass accept: ["copy.code"].` The approval then says: `Old code — no complete copy: GitHub's repo has a damaged or missing object.`

## Is 80 / 120 for the old code believable?

**Yes, because the wiki pays for git.** What comes on top is the list of refs, the search for LFS, the texts and the way out. With R5 about 100 / 150. It holds only if the wiki is built. Without K5 the old code costs about 300 / 420.

- **Disk:** twice the packed size is right. The reserve and the look once a second cover it.
- **Time:** for most repos minutes. "As long again" for checking is too low for a large one: at 10 GB git has to unpack and hash everything, which can take well over an hour. The session's six hours should do. The table should say "not known for large repos".
- **Memory** isn't named. Bundling a large repo can take gigabytes on the machine the daemon runs on. `pack.windowMemory`, `pack.threads` and a size from which the open warns belong into K8.
- **After a push** everything is loaded again. Acceptable.

## Sizes

All sums are right: (a) 1,780 + 1,360 + 30 = 3,170 and 2,280 + 1,850 + 40 = 4,170; (b) 3,460 / 4,560; (c) 3,540 / 4,680. They are believable now. R1 to R6 add about 40 / 60 to each, which is within the error. The 14 PRs are in a workable order.

## A smaller cut

"Loses nothing without saying so" doesn't need every copy. It needs a **stop** for every kind that has no copy: if the repo has any, the delete refuses until the person has saved it and says so with `accept`.

| Cut | Source / tests | PRs | What it means |
| --- | --- | --- | --- |
| (c) as designed | 3,540 / 4,680 | 14 | |
| (c), but discussions and advisories stop instead of being copied | about 3,350 / 4,420 | 12 | Few repos have either. Saves little |
| **Two releases:** first everything without copies, with a stop for each of the kinds; then the copies | first about 1,850 / 2,380, then the rest | 6, then 8 | The first is safe and half the size. A repo with none of the kinds can be scrubbed at once. With release files or a wiki the person saves them by hand until the second is out |

**Advice: (c), in two releases.** The owner's decision stays whole, only its second half comes later. In the first one nobody but the person checks what was saved, and the approval has to say that. It is the owner's choice, because they decided on copies in v0.21.2.

## The questions for the owner

They are the right ones, and the advice on each holds. Two things to add: the two releases above, and under question 1 that a comment from the last 10 minutes or so can be missed.

---

# Fifth look: the tries and the final plan

Read: `TRIES.md`, the final `385.md` and `385-test-lines.md`, #383's code at ae267b5, GitHub's docs, API description and GraphQL schema. None of the 61 steps was run. The commands were only checked for syntax (`bash -n`).

**Result: `TRIES.md` can be given to a person after the corrections below. `385.md` can go to builders. Two points for the owner: how later test lines are asked for (F4), and whether they pay for the private wiki or use the free trial (T1).**

## Corrected in TRIES.md

| Step | Was | Now |
| --- | --- | --- |
| 49, 50 | The workflow was added while Actions were on, so GitHub knew it already. After a scrub it arrives while they are off. The try would have answered another question | Actions off first, then the file |
| 44 | Made `try-changes` public before try 16, which needs it private | After 16, 19 and 21 |
| 31, 33 | A second milestone "both" was made in the holding repo before the move, which could have spoiled the result | Made after the look |
| 34 | The repos were empty, so branch protection would only say "Branch not found" | Both get a file first |
| 34, table | 403 or 404 meant "not available" | Or simply not set |
| 51 | Switched discussions over REST. GitHub's description of that call has no such field | On the website |
| 7 | "By hand under github.com/new" can make the repo in the personal account | The organization's own page, check the owner |
| 5 | An editor's terminal can set `GIT_ASKPASS` and sign git in with the person's real account, also in the run "without a token" | Switched off |
| 16 | What the packages token can read stood only at the top | Also where it is made |
| 40 | A review without a text can't be edited in 42 | "with a text" |
| Start | "Each try on its own" | 16, 19 and 21 need 17 |
| What stays | | Added: public activity and the e-mail address in commits made on the website, payment and receipt, folders in `/tmp` |

## TRIES.md: findings

**Tokens: fine.** They are read without being shown, go to curl over its input and to git in the environment. They are never in an argument, a file, the history or the output. The addresses of files, which are signed for a short time, are cut to the host.

**Outside the organization: fine.** Every command that sends checks the name, the main token is limited to the organization by GitHub, and nothing deletes. What is deleted, a person deletes on the website after reading the name. Repeating a step makes a second issue or an error, nothing worse.

**T1. A free way for the private wiki.** GitHub's [trial of Enterprise Cloud](https://docs.github.com/en/enterprise-cloud@latest/admin/overview/setting-up-a-trial-of-github-enterprise-cloud) runs 30 days without a payment method, and an existing organization can be moved in. That plan should have private wikis, as Team does. The price is more left behind: an enterprise account, which GitHub deletes 90 days after the trial ends, and organizations made inside the trial can't be taken out again. The second runs of try 4 would then show the Enterprise plan, not Team. **Advice: pay for one month of one seat.** It is less work and closer to what is in use.

**T2. The packages token.** GitHub's package lists take only classic tokens, and those can't be limited to one organization. So the reach is needed. The part with the personal account isn't: it is for [#420](https://github.com/CLDMV/gh-broker/issues/420), and "organizations don't wait for it". It can go.

**T3. What can be dropped:**

| Try | Why |
| --- | --- |
| 18 | By its own words it changes nothing that is built now |
| 17, steps 43 and 44 | Whatever `pushedAt` does, the comparison of refs sees the push. Without 44 nothing at all is written outside the organization |
| 7 | GitHub documents the result. It gives only the exact words |

Keep 5: whether a removed picture stays reachable is something the owner has to know.

**T4. Try 4 asks only over REST.** Protection patterns and issue details are read over GraphQL. What a missing right looks like there isn't tried. One query for each of the two would do.

**T5. The order.** Pull request 4 waits for 3, 5 and T1 to T4, and 5 to 14 all wait for 4. But try 5 stands last and needs a second look a day later. Do 15, 14, 3, 5 and T1 to T4 first. Or let 4 go in without 5, which only changes a few words.

No private names or real addresses are in it.

## 385.md: findings

**The decisions are in it rightly:** one release, all copies, no timer, `accept` by name. No question is left open. R1 to R6 are solved. The list adds up to 3,600 / 4,770. Try 14 may bring a fifteenth pull request; the text says so.

**F1. "Side by side" leaves out what else has to be in.** Round 2 says only #386. By the table, 4 also needs #384, #383's first pull request, #390 steps 3 and 4, and #400's first. 7 needs #383's second as well. Whoever plans from the second table starts too early.

**F2. 3 and 4 at the same time** both change the approval text, the digest and `reservations.ts`. Better 3 first, or 4 first with a line for the numbers. The other rounds work.

**F3. Try 20 waits for code that waits for try 20.** Git inside the service's limits can be tried without that code: `systemd-run` with the limits from the unit file, by a person, on the real machine. Better before 13 is built, because a "no" changes its design.

**The clean-up leaves the copies alone.** `prune` deletes the chain's record and its one archive file, after 30 or 90 days. Copies are in a folder of their own, and nothing in the code or in `383.md` touches it. Nothing in the installer deletes the state folder either. Test 50 pins it. One thing to write down: when the record is gone, `copies delete` learns only from the manifest which scrub a folder belongs to. So "refused while the scrub is running" has to look up the manifest's scrub in the state, and treat an unreadable state as "running".

## 385-test-lines.md

**Exact.** All 67 old places, not only ten, were compared with ae267b5 by script: every line and number fits.

**Written so that one can say yes:** mostly. Old, new and reason are there. Two things are missing: `NO_SETTINGS`, `NO_COPIES`, `copiesAt` and `recompared` are only described, and their content decides whether the tests still prove anything. They should stand there in full. And a first line that says which of the 20 changed lines change what a test **expects** (pull request 4) and which only feed the stand-ins (all others).

**F4. So that the owner isn't asked bit by bit.** Lines that depend on unwritten code can't be named today, and a yes to unknown lines isn't one. Proposal:

1. **Now:** the 20 and 88 lines.
2. **One rule to approve, in the owner's own words,** for added lines only: a stand-in or the fake GitHub may get an answer to a **new** request, and that answer means "there is none"; and a test that deletes may call `archive_save` first. No existing line is changed or removed. Each such line is listed in the pull request.
3. **Everything else is asked,** above all each changed expectation. Not one by one: the builder makes one full run first and brings all lines of that pull request at once. That is likely once for 3 and once for 7, and seldom after that.

Without the rule in 2 the same works with one list for each pull request.

---

# Sixth look: TRIES.md with the paid repo, and TEST-LINES-3.md

By reading, plus a script that compared every old text with 8b0b401 and ae267b5: all 100 places are exact. Corrections are in the two files.

**One thing is still open, in `390.md`.** Three of the twelve tests removed in group 1 have no successor there. The yes to group 1 depends on them:

- **16:** a failure on the second page makes the count unknown too.
- **10:** an npm and a container package with the same name and different ids count as two.
- **9:** a row without a name is unknown.
