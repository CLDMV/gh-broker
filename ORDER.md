# The build plan after the merge line

**Total: 61 rows, 85 pull requests, about 23,700 source and 27,150 test lines.** Realistic range for the source: 20,500 to 26,500. Added lines, moved ones and comments included; docs and the agent's tool not.

That is 440 source and 750 test lines less than before [smaller.md](smaller.md), which adds up to 840 and 1,000 for the same cuts. Most of the difference are the about 275 moved lines of 7a and 8a, which count as added here. Another 130 lines of today go with 7b.

| State on Dec 27, 2026, 11 PM Pacific | Rows | Pull requests | Source | Tests |
| --- | --- | --- | --- | --- |
| Built, not merged | 7 | 10 | 4,329 | 4,794 |
| In work: 3b, 6a, 9a | 3 | 3 | 1,315 | 1,411 |
| To do | 51 | 72 | 18,040 | 20,930 |

## The first real scrub

Assumed: a public repo of the organization with issues, names to be removed in branches, no published package, not a fork, no transfer. The agent does the work, the owner reads the approvals and gives the codes. **38 rows, 56 pull requests, about 17,200 source and 19,500 test lines; of these 46, 12,900 and 14,700 aren't built yet** (3b, 6a and 9a are in work).

| Rows | Why the first scrub needs them |
| --- | --- |
| 1 | An approval counts only for what it said, and a failed read doesn't end it |
| 2, 3 | A wrong call is refused before it acts, and no refusal repeats a removed name |
| 3a, 3b | A lost agent or key doesn't leave the scrub stuck |
| 3c | The owner's decision: see what is stuck, without the agent |
| 4, 5 | The proof that no package goes with the delete. Built already; 5 isn't called before 11 |
| 6a, 6b | The approval names everything that is lost |
| 7, 9a, 9b | The list of names, and the search for them in issues and their old versions |
| 7a, 7b, 8a | Nothing by themselves. The rows after them are written on top of them |
| 8, 10 | All settings are saved before the delete. Otherwise the owner notes them down |
| 12 | The old repo is private before the first issue moves |
| 14 | No issue with a removed name moves back |
| 16 | Nothing the broker writes holds a removed name |
| 17 | The search of files, history and branch names in a fresh clone, before the repo is public again |
| 18 | Workflows don't start again by themselves, and get no wider rights |
| 19 | The switches GitHub shows nobody are asked once, inside the approval |
| 20 | Rules and branch protection come back. The switch to private removes protection on Free |
| 21, 23 | After a halt the agent goes on under a code, without a root command |
| 22, 24 | Pages, keys, topics and small settings come back without the owner's hand |
| 25 | An issue that holds a name after its move is written again |
| 26 | Links, fields and details of issues are saved before the first move. An old commit "Fixes #5" closes issues again when the code comes back |
| 27 | The approvals are bound to the list of names. 7, 9, 14, 16, 25 and 27 are safe only together |
| 29 | Public again, also after an abort |
| 30 | The base of all copies, with release notes and comments on commits |
| 32, 35 | Advisories and the wiki can be lost by the switch of 12, so 12 isn't used without them |
| 33 | The texts of the pull requests are gone with the delete |
| 37 | The old code. Gone for good after the delete |

**Only if the repo has it:** 34 (release files), 36 (discussions; pictures in texts are only named), 38 (artifacts to keep), 40 (archived, or old discussions), 41 (a token near its end), 45 (the repo was transferred once, or somebody may transfer it), 50 to 55 (a personal account or a second owner). **34 and 36 together: 740 / 890.** Look at the repo before leaving them out.

**Not needed for it:** 11, 13, 15, 31, 39, 42, 43, 44, 46 to 48. After a rare fault the root commands of today do what 42 to 44 would.

**What that changed in the order.** The row numbers are names now, not places: other files refer to them.

1. **11, 13 and 15 stand behind 29,** and behind the copies too: 11 and 15 change the same functions as 30, and 35 waits for 32 in the same lane. The whole release comes before the first scrub, so [390.md](390.md)'s rule that none of its parts is used on a real repo before all are in still holds: this is an order, not a split. 12, 17 and 29 don't use what 11 reads in `reserve`.
2. **31 stands behind 37,** and 39 with it, because it needs 31.
3. **34 and 36 stand near the end,** with 38 and 40, which need them: none of the repos concerned has a release or a discussion. They stay before 50 to 55, because 50 changes every GitHub call.
4. **45 isn't in the list for the first scrub.** Its place in the table stays, because 47 needs it.
5. **`missingRefs` comes with 29.** The names it compares are saved with 8, as [385.md](385.md) says, so `refsOf` comes with the first part of 8. 17, 29, 35 and 37 use it.
6. **21 stands before 17,** which now waits for the first part of 8.
7. **Shared pieces come before the rows that use them** ([smaller.md](smaller.md)): 7a before 8, 7b once 3b and 6a are in, 8a after 6b and before the second part of 8.
8. **28 is part of 26. 49 isn't in this release:** [#387](https://github.com/CLDMV/gh-broker/issues/387) is fixed with row 3, and what 49 would do is only rewriting. It becomes an issue of its own once 387's code is public. Both numbers stay unused.

**Before that:** the rest of try 20 comes before row 30. The checks on Team come first in the test run, before Run A (part 5).

Everything that goes into v0.21.2 after 383b, 385a, 385b, 385c, 517 and 536 pieces 1 and 2. By reading only; line and function names are 385c `48a5ac63`. Sizes come from the designs. **Guesses of this plan:** 1, 21, 23 (how settle 1 splits), 45, 46 and the rest of #399 in 48.

**Already in the line, so without a row:** 385's no. 1 to 3 (385a, b, c), #408 (383b counts the holding repo before a delete) and most of #399. **No code:** [#404](https://github.com/CLDMV/gh-broker/issues/404); its list gets the open tries of part 5.

## 1. The order

Within a lane from top to bottom. Two rows side by side may run at the same time only if "Needs" and part 4 allow it. **387's steps 1, 2 and 4 are early on purpose:** eight later pull requests add arguments, and each would write a check of its own that 387 throws away again. If they stay at the end, nothing else in the order changes.

| # | Pull request | Old estimate | **Size now** | Was missing | State | Pull requests | Needs | Files; functions in `service.ts` | Lane |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | **Before all** | | | | | | | | |
| 1 | Shared functions, in three commits ([base-brief.md](base-brief.md)): (a) no change of behavior, (b1) everything an approval says is compared, (b2) what can't be read ends no approval | 530 / 640 | 1,451 / 1,580 | measured | built | 3 | 536 pieces 1 and 2 | `approval.ts`, `reads.ts`, `compare.ts` (new), `rest.ts`; the wrappers `readForOpen`, `lastRead`, `readOrRefuse`; `useApproval`, `openConsume`, `reserveResult` | A |
| 2 | [387](387.md) step 1: the argument list with its builders | 440 / 150 | 474 / 179 | measured | built | 1 | – | `core/verbs/scrub/actions.ts` only | B |
| 3 | 387 steps 2 and 4: `checkCall`, schema. A refusal never repeats a value | 290 / 510 | 647 / 484 | measured | built | 1 | 2 | `handle`, `dispatch`, `sessionClose`, `dispatchAction` | B |
| | **What the first scrub needs** | | | | | | | | |
| 3a | [By hand on the server](by-hand-on-server.md) ([#555](https://github.com/CLDMV/gh-broker/issues/555)): the marks of running calls, a pull request of their own. **Accepted** | 60 / 100 | 155 / 332 | measured | built | 1 | 3; before 4, 12, 27, 30, 40 and 47, which build on its order in `batchDraw` and `openSection` | `lock.ts`, `store.ts`; `enterInFlight`, `batchDraw`, `openSection`, `lockRelease` | B |
| 3b | The same design: `hand-over`. **Accepted** | 130 / 195 | 398 / 644 | measured | in work | 1 | 3a; before 50 to 55, which change `marker.ts` and `store.ts` again | `cli/scrub.ts`, `store.ts`, `marker.ts` (the old key's hash), `handOver` (new); the builder of `session_status` | B |
| 4 | [390](390.md) PR 1: the packages reader | 310 / 495 | 898 / 1,346 | measured | built | 2 | 1, in part (below) | `packages.ts` (new), `destructionGrown`; `reserve`, `reserveBatch`, `batchDraw`, `sendDelete` | A |
| 5 | 390 PR 2a: names from a text | 280 / 380 | 469 / 388 | measured | built | 1 | – | `package-names.ts` (new), nothing calls it | B |
| 6a | [385](385.md) no. 4, [brief](385-no4-brief.md): the table of everything a repo has, its completeness test, `manual.md` from it | 630 / 600 | 500 / 400 | planned anew | in work | 1 | 4 | `inventory.ts` (new); `manualItemsLines`, `recordSnapshot` | A |
| 7a | The settings' table ([smaller.md](smaller.md), A3): one entry per setting with reading, names, comparison and writing, and the one loop that writes. Collaborators and teams move into it, so that the loop has callers. As built, an entry writes through named client methods (items are names, `same` takes the whole kind, a write can be refused with a reason, no `when` until a row uses it; table in `src/core`, loop in the service), so for row 50 each client method checks its owner, not the table. | – | 130 / 100 | 45 of 130 moved | to do | 1 | 6a | `settings.ts` (new); `restoreKind`, `restoreItemsOf`, `projectKind` | A |
| 6b | The same brief: the list in the approval, and an approval ends when the saved settings' names grew. No digest, no `unread`, no section "not done by this version yet": those entries stand under "by hand" | in 6a | 280 / 360 | planned anew | to do | 1 | 1, 6a | `reserveResult`, `saidOf`; `reserve`, `reserveConsuming`, `reserveBatch`, `deleteSaid`, `batchDraw` | A |
| 7b | The state's fields as a table ([smaller.md](smaller.md), A4). Removes about 130 lines of today | – | 110 / 90 | new | to do | 1 | 3b, 6a | `types.ts`: `parseChain`, `parseReservation`, `parseBatchItemPayload`, `parseBatchItem` | B |
| 7 | [536](536.md) piece 3: the words' file | 160 / 230 | 235 / 485 | measured | built | 1 | – | `words-store.ts` (new), `store.ts`, `deploy/` | B |
| 9a | 536 piece 4: `issue_search`, its first half | 240 / 320 | 400 / 460 | 362 / 422 so far | in work | 1 | 7 | `history.ts`, `moves.ts`, `phases.ts`; new action, `finishAction` | B |
| 9b | 536 piece 4, second half | in 9a | 120 / 140 | planned anew | to do | 1 | 9a | `history.ts`, `moves.ts`, `phases.ts`; new action, `finishAction` | B |
| 3c | `status`, for all agents. **Accepted** | 50 / 70 | 311 / 316 | measured, about 150 moved | built | 1 | 3b | `cli/scrub.ts`, `store.ts`, `marker.ts` (the old key's hash), `handOver` (new); the builder of `session_status` | B |
| 3d | [#558](https://github.com/CLDMV/gh-broker/issues/558): root's commands refuse while a call runs. 555-status-review.md has the table | 25 / 60 | 25 / 60 | estimate | in work | 1 | 3a, 3c | `cli/scrub.ts` (`saveChain`, `saveRootRecord`, `swapState`) | B |
| 3e | [#559](https://github.com/CLDMV/gh-broker/issues/559): `reset` and `import` make the missing state folder, owned by the service user, before the lock | 8 / 30 | 8 / 30 | estimate | not started | 1 | 3d | `cli/scrub.ts` | B |
| 8a | What stops a delete, what stops an opening ([smaller.md](smaller.md), A1). **First commit: the test that lists what each entry asks** (part 2). Brings `confirmDelete` | – | 420 / 300 | about 230 moved | **accepted**, runs going | 1 | 4, 6b. Beside it nothing that changes these functions; the first part of 8 may run | `stops.ts` (new); `reserveConsuming`, `repoDelete`, `batchDraw`, `sendDelete`, `openSection`, both reserves | B |
| 8 | 385 no. 5: settings read, saved, compared, branch protection too. Saves the names of branches and tags too. Brings the argument `unread`. **Brief:** a kind that is read but can't be written yet doesn't count as "to be restored", or no scrub finishes before rows 18 to 24. Fixes #557 too: one function for a row's role. `snapshot.settings` needs its own check in `isChainSnapshot`, it isn't in 7b's tables. | 555 / 665 | 1,100 / 1,260 | state, 2 entries, argument, approval, GitHub calls | in work | **4:** 1a reader and simple entries (220/280) / 1b `refsOf`, rulesets, branch protection, #557 (150/220) / saved and compared / `unread` | 6b, 7a; **its second part 8a** | `settings.ts`, `refs.ts` (new), `snapshot.ts`; `settingsSnapshot`, `settingsDiff`, `reserveConsuming` | A |
| 10 | BY-HAND piece 1: all settings, not the short list | 180 / 215 | 280 / 340 | GitHub calls | to do | 1 | 8 | rows in `settings.ts` | A |
| 12 | [private-first](private-first.md), with no. 5's part. It doesn't switch while branch protection is unread. Every public fork is refused, asked again at the opening | 290 / 405 | 690 / 810 | state, 3 entries, approval, GitHub calls | to do | **2:** the switch / what is carried over, status | 6b, 8, 8a | `ensurePrivate`; `openSection`, `drawOpenStep`, `moveRequest`, `requireReturnable` | A |
| 14 | 536 piece 5: the search before a move back | 90 / 200 | 220 / 260 | state, 1 entry | to do | 1 | 9, 12 | `moveRequest` | A |
| 16 | 536 piece 6: one door for all writes | 190 / 270 | 420 / 510 | state, 2 entries | to do | **2:** the door and its first calls / the other calls | 7, 9 | `writer.ts` (new), `router.ts`; every write call, so nothing else that writes runs beside it | A |
| 21 | [settle](settle.md) 1a: rules move out of root's commands | 30 / 120 | 300 / 170 | about 220 moved | to do | 1 | 1 | `settle.ts` (new), `cli/scrub.ts` `resume`, `waive`; `waiveRefusal` to `staysUndone` | B |
| 17 | The search command of [publish](publish.md) | 170 / 220 | 420 / 500 | state, argument, CLI | to do | **2:** the command / the two actions | 3, 7, the first part of 8 | `cli/search.ts` (new), `refs.ts`; two new actions | B |
| 18 | 385 no. 6 (C): safe Actions. **Brief:** names the workflows from forks in private repos too (385.md row 76). | 90 / 125 | 190 / 240 | 1 entry, GitHub calls | to do | 1 | 8, 16 | `restoreKind`, `restoreActions` | A |
| 19 | [Asked once](asked-once.md): the switches GitHub shows nobody, answered inside the opening's approval. **Accepted** | 275 / 345 | 660 / 790 | state, 3 entries, argument | to do | **2:** the question in the approvals / `finish`, status, `switch-done` | 6b, 8a | `switches.ts` (new), `types.ts`, `store.ts`, `cli/scrub.ts` `switch-done`; `reserve`, `reserveBatch`, `reserveConsuming`, `openConsume`, `finishAction` | B |
| 20 | 385 E: rulesets, branch protection written back. **Brief:** GitHub's reason for a refusal needs a field in the state. It has to be added to the restore failure's own parser, or it is dropped silently. | 140 / 190 | 260 / 330 | 1 entry, GitHub calls | to do | 1 | 10, 16 | `settings.ts`, `restoreKind` | A |
| 22 | 385 F, G: Pages, keys, invitations. A taken Pages address is tried once, then recorded | 115 / 170 | 170 / 210 | GitHub calls | to do | 1 | 10, 16 | `settings.ts`, `restoreKind` | A |
| 23 | settle 1b: `settle` for halts and waives. With what row 21 left ([settle.md](settle.md), last section), about 60 / 60 | 320 / 380 | 730 / 860 | state, 3 entries, approval | to do | **2:** halts / waives | 3, 21 | `reserve`, `sessionOpen`, `openConsume` | B |
| 24 | 385 H, I: small and rare settings | 140 / 150 | 210 / 270 | GitHub calls | to do | 1 | 10, 16 | `settings.ts`, `restoreKind` | A |
| 25 | 536 piece 7: `settle.rebuild`, late originals; by hand `resolve --rebuild` (in review). **Adds to row 14's refusal for an open move with a listed word in a title how it is written again; until then such a chain waits. No release goes out between 14 and 25**. It covers a claim without an entry too: after a crash during the search the stale claim makes the move count as open though nothing was sent, so its hour can't count from a request there | 95 / 145 | 270 / 330 | state, 1 entry, CLI | to do | 1 | 14, 23 | `settle.ts`, `moves.ts`; `openConsume`, `finishAction` | B |
| 26 | 385 D: details of issues. Links, fields, and what a move drops or wasn't tried are saved and compared for every issue, the rest read in holding when one is written again. **Takes in 28:** `relink` also compares open or closed and why, and looks once more after the code is pushed, because an old commit "Fixes #5" closes issues Takes the pins of issues (385.md row 38). `snapshot.issues` needs its own check in `isChainSnapshot`. | 275 / 390 | 680 / 820 | state, 1 entry, GitHub calls | to do | **2:** saved and compared / written again | 8, 16 | `snapshot.issues`; `relink`, `issueRebuild`, `finishAction` | A |
| 27 | 536 piece 8: binding, texts, old chains; by hand `words` (in review) The approval of a proposal must not carry the saved search report (`words.report`) over to the new list. | 185 / 260 | 450 / 540 | 3 entries, approval, CLI | to do | **2:** binding and draw / texts, old chains, `words` | 8a, 14, 16, 25 | `approval.ts` facts, `session-text.ts`; `batchDraw` | B |
| 29 | publish, `site`, public after an abort. Branch protection is compared and set again after the switch. Brings `missingRefs`, and in its first part the one path for approvals without batch or budgets Takes the entries that wait for "public" (385.md row 85). `publish` must refuse while a proposal waits, and check that the search report's file is there and belongs to the state. | 410 / 570 | 1,000 / 1,200 | state, 2 entries, argument, approval, GitHub calls | to do | **3:** publish / after an abort and protection / `site` | 12, 17, 20, 22, 26, 27 | `publish.ts` (new), `history.ts`; `reserve`, `finishAction` (after 26), `settleSwitches` | B |
| | **Copies** | | | | | | | | |
| 30 | 385 no. 7 (K1a, K2): the base of all copies. They are compared again while the approval waits. By hand `accept` (in review) | 625 / 860 | 1,230 / 1,410 | state, 4 entries, approval, CLI | to do | **4:** folder and job / first kinds / compared at delete and draw / `accept` | 6b, 8, 8a | `copies/{job,folder,compare}.ts` (new); `repoDelete`, `sendDelete`, `reserveConsuming`, `batchDraw` | A |
| 32 | 385 no. 9: advisories, also before the switch | 65 / 100 | 170 / 210 | 1 entry, GitHub calls | to do | 1 | 12, 30 | `copies/advisories.ts`; `ensurePrivate` | B |
| 33 | 385 no. 10: pull requests, stored as `history.ts` reads them | 160 / 220 | 260 / 310 | GitHub calls | to do | 1 | 29, 30 | `copies/pulls.ts`, reads through `history.ts` | A |
| 35 | 385 no. 13: git and the wiki, also before the switch | 210 / 325 | 450 / 540 | 2 entries, CLI | to do | **2:** the git runner / wiki, and before the switch | 17, 30, 32; the rest of try 20 | `copies/{git,wiki}.ts`; `ensurePrivate` | A |
| 37 | 385 no. 14: old code, LFS | 110 / 170 | 260 / 310 | 1 entry, argument | to do | 1 | 35; the rest of try 20 | `copies/code.ts` | A |
| 31 | 385 no. 8: `scrub copies` | 70 / 100 | 150 / 180 | CLI | to do | 1 | 30 | `cli/scrub.ts`, `copies/folder.ts` | B |
| 39 | Delete copies as a call | 50 / 80 | 110 / 140 (80 to 150) | state, argument, approval | to do | 1 | 3, 29, 31 | `reserve` (new kind), `copies/folder.ts` | B |
| | **Names of packages** | | | | | | | | |
| 11 | 390 PR 2b: names from the repo's files. First S5 and S6 of [390-pr1-review.md](390-pr1-review.md) (a file that stalls the broker, an image missed in silence) | 220 / 325 | 490 / 580 | state, 2 entries, approval, GitHub calls | to do | **2:** reading the files / names in the approval | 4, 5, 8a; after 30, which changes `reserveConsuming` too | `github.ts`; the reads of `reserve` and `reserveConsuming` | B |
| 13 | 390 PR 3: names from runs | 220 / 320 | 410 / 500 | state, 1 entry, GitHub calls | to do | **2:** reading the runs / the comparison at the draw | 11 | `package-names.ts`, `github.ts`; `drawOpenStep`: after 12 | B |
| 15 | 390 PR 4: packages in `manual.md` | 110 / 180 | 220 / 280 | state, 1 entry | to do | 1 | 6b, 13, 30 | `confirmDelete` (there since 8a) | B |
| | **Rare faults and upkeep** | | | | | | | | |
| 41 | The tokens' end date, one command to renew | 90 / 140 | 180 / 210 (150 to 250) | CLI | **accepted**, last touches | 1 | – | `cli/`, `setup.ts`, `github.ts` | B |
| 42 | settle 2: records and the late delete | 130 / 230 | 320 / 390 | state, 1 entry, CLI | to do | 1 | 23 | `settle.ts`, `cli/scrub.ts` `resolve`, `unanswered.ts` | A |
| 43 | `retire` as a call | 80 / 130 | 150 / 190 (110 to 210) | state, argument, approval | to do | 1 | 23, 29 | `settle.ts`, `cli/scrub.ts` `retire`; `reserve` (new kind) | B |
| 44 | settle 3: the rare rest; by hand `resolve delete --elsewhere` and `--moved` (in review) | 330 / 555 | 660 / 790 | state, 2 entries, CLI | to do | **2:** the delete elsewhere, moved by hand / comments and placeholders | 42 | `settle.ts`, `moves.ts`; `placeholderDelete`, `commentRebuild` | A |
| 45 | K: #479 (since 8a one line, see the end of [8a-review.md](8a-review.md); goes with #562 to #564), #485. [#518](https://github.com/CLDMV/gh-broker/issues/518) is in the line already | 50 / 110 | 110 / 140 (80 to 160) | 1 entry | to do | 1 | 30 | `sendDelete`, `reserveConsuming`, `reserveBatch` | B |
| 46 | #394: the session by its token | 35 / 90 | 100 / 120 (70 to 140) | 1 entry | to do | 1 | 3 | `resolveActionScope` | B |
| 47 | #398: status and log | 65 / 220 | 200 / 240 | 2 entries | to do | 1 | 3, 45 | `handle`, `cancel`, `pending`, `batchDraw`, `batchCancel` | A |
| 48 | [#414](414.md) and the rest of #399 | 240 / 470 | 490 / 590 | 2 entries, CLI | to do | **2:** id and commands / `manual.md` and the terminal, as designed | 3, 43, 44 | both reserves; `cli/scrub.ts`, every printed root command | B |
| | **For repos with releases, discussions or an archive** | | | | | | | | |
| 34 | 385 no. 11: release files | 240 / 330 | 370 / 450 | GitHub calls | to do | 1 | 30 | `copies/files.ts`, `job.ts` | B |
| 38 | Artifacts as a copy | 60 / 90 | 110 / 140 (100 to 200) | GitHub calls | to do | 1 | 34 | `copies/files.ts`; allows the second host, `*.blob.core.windows.net` | B |
| 36 | 385 no. 12: discussions, files in texts | 200 / 270 | 370 / 440 | 1 entry, GitHub calls | to do | 1 | 33 | `copies/{discussions,attachments}.ts` | B |
| 40 | Unarchive, discussions on and off | 60 / 100 | 210 / 250 (160 to 270) | 1 entry, argument, approval | to do | 1 | 6b, 36 | `refuseRepoKind`, `openSection`, `finishAction` | A |
| | **Last, alone or in this order** | | | | | | | | |
| 50 | [420](420.md) PR 1: `owners.ts`, one owner. **Alone** | 300 / 200 | 450 / 270 | more calls than when it was counted | to do | **2:** `owners.ts` and the table / the calls | all above | every use of `this.gh`; `resolveActionScope` | A |
| 51 | 420 PR 2: several owners. **Alone** | 375 / 500 | 740 / 890 | state, 1 entry, CLI | to do | **2:** state and root / guard and config. The design says one piece, so the first part must not switch owners on | 50 | `setup.ts`, `store.ts`, `marker.ts`, `guardWrite`, `cli/scrub.ts` | A |
| 52 | 420 PR 3: the refusal before the DELETE | 80 / 200 | 190 / 230 | 1 entry, approval | to do | 1 | 51 | `sendDelete`, `inventory.ts` | A |
| 53 | 420 PR 4: restore, texts | 90 / 220 | 220 / 260 | 1 entry, approval | to do | 1 | 52 | `restoreKind`, `onboardingOk` | A |
| 54 | 420 PR 5: account check, create | 70 / 170 | 150 / 180 | 1 entry | to do | 1 | 52 | `repoCreate` | B |
| 55 | 420 PR 6: both refusals go, docs. Its test fails while an entry of `inventory.ts` still says `later` or `look` | 45 / 190 | 60 / 190 | comments, review | to do | 1 | 53, 54 | `refuseRepoKind`, `sendDelete`, `docs/scrub.md` | A |

### Row 8, notes for part 2 (from [the review of 1a](385-8-1a-review.md))

- Every entry needs its items' names and a `same`. Lists come in GitHub's order, so they are compared without it.
- An invitation's `expired` turns true by itself and doesn't count as a change.
- The row that writes invitations and deploy keys back keeps the "never widen" intersection on a retake (part 2 replaces `snapshot.settings` as a whole).
- `covers` takes null for "unread". No Pages site and no preview picture are `{ value: null }`, so an answer can't be handed to it as it is.
- `{ value: {} }`, or a value with a field missing, means GitHub didn't say. It is printed that way and doesn't count as read, decided in one function.
- See in a try: a 404 with `totalCount` 0 on a private repo of a Team organization (the reader takes it for "no branch protection").
- For 2b: the diff over `READ_SETTINGS` (`settings_diff`, `finish`) uses `settingsChanged`, not `sameKind` of `compare.ts`, or there are two answers to "still the same setting".
- After 2a: `said.list` and `said.waits` are only comparisons of the same snapshot, a small PR of its own takes them out.
- For part 3, with `unread`: an exception whose actor is `{}` counts as known, and two unnamed actors give the same line.
- Also open: the repo's answer of `readSnapshot` is used again, the 15 requests count in a batch's reserve and draw, and the Pages line in docs/scrub.md is true only once unread settings are named.

From [the review of 1b](385-8-1b-review.md):

- An exception whose actor GitHub doesn't give is saved as `{}` and counts as a value. Part 2 and row 20 treat it as not known, or the reader makes it "unsure".
- "Unsure" about branch protection names Administration, though no permission helps. `needs` becomes optional, and the text says to look at the repo's settings and name the entry as `unread`.
- `readRefs` is no entry: part 2 turns its 403 into "unread, needs Contents" (`Permission` has no "Contents" yet). It could take a higher `pages`.
- A `settingReads` reads the repo once. The second look right before the switch (row 12) makes a new one.
- `settingsSnapshot` still ranks roles by its own table `rank`: it ignores case, doesn't know `triage_plus` and reads only a team's `permission`. An issue of its own, or part 2 with it. The comment above `customRolesLine` still says "teams' `permission`".
- Row 20: a check with `app: null` is written as `appId: "any"`.
- The comparison doesn't treat `null` and a left-out field as equal. `{}` in a list of exceptions means "somebody GitHub doesn't name", and a restore doesn't drop it silently.
- Never seen in a real answer, for the list of tries: a rule's switches and nullable fields; `node(id)` with the four lists and each kind of actor; a team without Members: read and a deleted actor; a required check with and without an App; an environment's App rules; a ruleset without the write right; an empty list on Team; `Branch not found` for an empty repo; switched-off rulesets without the right. Row 41: the header `github-authentication-token-expiration` and its format (UTC and offset forms are read).

**By group** (source / test): before all 2,572 / 2,243; what the first scrub needs 12,282 / 14,462; copies 2,630 / 3,100; names of packages 1,120 / 1,360; rare faults and upkeep 2,210 / 2,670; for repos with releases, discussions or an archive 1,060 / 1,280; last, alone or in this order 1,810 / 2,020. **No release before row 55:** 12 needs 20, 29, 32 and 35, and 7, 9, 14, 16, 25 and 27 are safe only together.

**Row 4 may start before row 1.** Its steps are those of `390-brief.md`, "Build":

- **Can be finished before row 1:** 1 to 6, 8, 10, 12, and the texts of 13 that belong to them. They live in `packages.ts`, `github.ts`, `config.ts`, `destruction.ts`, `types.ts` and `reservations.ts`. In 6 that includes the reads of the reserves.
- **Half of each before, the call after:** 7: `linkedNow` before, its call in `sendDelete` after, because row 1 replaces `lastRead`. 9: `newPackages`, `withoutPackages` (built instead of `otherGrown`) and the names in the refusals' text before; the refusals themselves and the order at a draw after (rows 48 and 49 of its tests). 11: the option of `unknownDestructionText` and its use at a reserve before; at `session_open` and at a draw after.
- **Nothing in row 4 waits for the owner's yes to 3.1 and 3.2:** 390 has its own rule for unknown packages at a draw, and row 1's commits (a) and (b1) are enough.
- Until then row 4 changes nothing in `session_open`, `repo_delete`, `npm_ack`, `batch_approve`, `batchDraw` or `sendDelete`. It rebases onto row 1's commit (b1) and then does the second halves, about 60 source and 120 test lines. (A guess.)

### Where the new sizes come from

**Measured,** each branch against the one below it, `src` and `tests`, added lines:

| Built | Estimate | Real | What the estimate left out |
| --- | --- | --- | --- |
| 385a | 120 / 160 | 216 / 359 | The approval's text; a failed read kept apart from growth |
| 385b | 100 / 195 | 426 / 567 | The check in both directions and at every way to move, 266 lines in `service.ts` |
| 385c | 240 / 500 | 474 / 561 | State and its parser, 163 |
| 517 | 250 / 350 | 479 / 603 | State and its parser, 165; root's commands, 42 |
| 536 pieces 1 and 2 | 380 / 570 | 605 / 542 | Limits, and spellings found in review |
| 7 | 160 / 230 | 235 / 485 | Comments, parser |
| 1 (a) | 300 / 240 | 725 / 402 | About 155 moved lines; calls at every old place |
| 1 (b1) | 170 / 270 | 522 / 711 | The approval's facts in the state, 133; all entries, 208 |
| 1 (b2) | 60 / 130 | 204 / 467 | Each entry, 143 |
| 2 | 440 / 150 | 474 / 179 | Nothing: only rewriting |
| 3 | 290 / 510 | 647 / 484 | Wording that tests pin, the place inside a batch item, handler refusals |
| 3a | 60 / 100 | 155 / 332 | Marks at each entry, dead marks |
| 4 | 310 / 495 | 898 / 1,346 | State 179, every use of an approval, text |
| 5 | 280 / 380 | 469 / 388 | Limits against slow files, from review |
| **Together** | **3,160 / 4,280** | **6,529 / 7,426** | |

385a to 536 are below row 1 and not in the total. A fifth of all added source is comments and blank lines.

**The rule for rows without a brief of their own:** the design's figure plus a quarter for comments; then 100 for records of its own in the state (40 for a field or two), 45 for each entry that has to refuse (reserve, opening, delete, draw, move), 40 for a new argument or kind, 30 for the approval's text, 40 for a root command, 25 for each group of GitHub calls; then 15 percent for what reviews add. Tests: 1.2 times the source, never less than the design says. On the fourteen built pieces the rule gives the right sum, but single ones are up to a third too low. 3b, 3c, 6a, 6b and 9b are planned anew and stand as planned; 9a is at 362 / 422 already. 21 and 50 are mostly moved or rewritten lines. The rows that use 7a, 7b, 8a or the path in 29 are reduced by what [smaller.md](smaller.md) saves there: about 15 lines for each entry that no longer writes a stop itself, 10 for each row with state, 20 to 50 for each row with settings, 80 for each approval of its own. A range stands where there is no design in detail. **"Pull requests" above 1 is a proposed split,** for every row over about 400 source lines; 6a stays whole, because most of it is one table.

## 2. One function per question

| Question | Function, file | Comes with | Used by |
| --- | --- | --- | --- |
| **Is this approval still valid?** | `useApproval` stays the one place for used, expired, connection, session, token. What the approval is about: **`stillApproved(approved, now)`** in `approval.ts`. The facts: the repo by id and name, the set, the packages, and from (b1) `said`, the facts behind the sentences, saved with the approval and worked out again. `covers` decides for the set and for `said`: new, more or different voids, less keeps. The answer is `same`, `changed` with which fields, or `unread` with the reason; **a change that was seen always wins.** No digest: 6b adds one fact to `said`, `list`, the names in the saved settings, and 8 their values. Asked before the code, after it, and in the save that acts | 1 | 4, 6, 12, 19, 23, 25, 27, 29, 30, 39, 42 to 44, both deletes, every draw |
| What are the facts of a kind? | One entry per kind in `approval.ts`: each fact is `equal` or `atMost`. `grownFields` (what `destructionGrown` compares today) and `newPackages` are `atMost` facts | 1 | each new kind adds its entry, no check of its own |
| Is branch protection read, not available or unread? | `protectionOf` in `settings.ts` | 8 | 12 (right before the switch), 20, 29 |
| **May this delete, or this opening, go on?** | `deleteStop(entry, facts)`, `openStop(entry, facts)` in `stops.ts`; what ends how is up to the entry | 8a | `reserveConsuming`, `repoDelete`, `batchDraw`, `sendDelete`; the openings; 8, 11, 12, 13, 19, 27, 30, 40, 45, 52 add a stop, no check of their own |
| When is a delete confirmed? | `confirmDelete` | 8a | `reserveConsuming`, `repoDelete`, `sendDelete`, the draw; 15 |
| How is a setting read, named, compared and written? | its entry in `settings.ts`; one loop writes | 7a | 8, 10, 18, 20, 22, 24 |
| Is this saved field in order? | its line in `CHAIN_FIELDS` or `approvalPayload` | 7b | every row with state |
| How does an approval run that has no batch and no budgets? | `SIMPLE`, one entry per kind: `publish`, `site`, `copies_delete`, `retire` | 29 | 29, 39, 43 |
| Which branches and tags are missing from the new repo? | `missingRefs`; the names are saved with the delete's reserve in 8 | 29 | 29, 37 |
| What does the code save? | `approvedChange(reservation, chain)` in `approval.ts`, run in `openConsume`'s one save: settled chain, `private.approved`, word list | 1 | 12, 23, 25, 27 |
| **What does GitHub say now?** | **`readNow(read, limit)`** in `reads.ts`; the read gets an abort signal. `read` with the value, or `unread` with the reason and when to try again. It never throws and never says "none" for a failure | 1 | every read before an approval, a delete, a switch or a draw |
| What does a failed read mean? | `whenUnread(stage)` in `reads.ts`. Before the code: nothing spent, the approval stands. At a draw: the item stays ready, no halt. After the code: nothing sent, the code was used | 1 | the same |
| Why did it fail? | `whyUnread(err)` in `rest.ts`: limit, token, forbidden, missing, no answer. Takes in `isRateLimit`, `isForbidden` and 390's `rateLimited` | 1 | 4, 8, 12, 29, 30 |
| **Is the repo there, moved or gone, by id?** | `whereIs` in `reads.ts`: here, renamed, gone (404 and absent from two full lists), unread. Takes in `ownerListHas` and root's `requireOffOwnerList` | 1 | 23, 30, 42 to 45, 54 |
| Is it the recreated repo? Is it private? | `isRecreated` (#498) and `repoPrivacy`; `ensurePrivate` is the only one that makes it private | there; 12 | 12, 23, 29, 32, 35 |
| **What differs between before and after?** | `differences(before, now, rows)` in `compare.ts`: changed and unread, by row. Each row has one `same` | 1 | 6, 8 (`settings_diff` too), 12, 29 (`firstDifference`), 30 |
| What is there to lose, and what does each switch do to it? | the rows of `inventory.ts`: comes back, by hand, lost, **needs public**. `LOST_WHEN_PRIVATE` is a filter over them, no list of its own. In which section an entry stands says `sorted`, nobody else | 6a | 8, 10, 12, 18 to 24, 29, 52 |
| **What goes into an approval's text?** | `reserveResult`, with blocks in a fixed order: first lines, what is settled, words, do first, lost, by hand, not done yet, not known, comes back, there is none, recorded by root, end. It escapes, masks, counts, and has one limit | 1; the list with 6b | every kind  **Whoever adds the first block** counts it together with the packages texts, which `refuseTooLong` measures before the reserve today: one count, one limit. In a batch the part said once for all repos isn't counted, see the brief of 6. |
| A digest | `digestOf(value)` in `approval.ts`, keys sorted. Not built yet: what an approval says is compared as facts (`said`), so 6, 8 and 19 need none | 17, its first caller | 17, 30 |
| Which refs count? | `refsOf(list)` in `refs.ts`: without `HEAD`, `refs/pull/N/merge` and `^{}` lines, sorted | 8 | 17, 29, 35, 37 |
| Which text holds a word, and how is it masked? | `wordsIn`, `shown` in `words.ts`, the only `shown` there is; for writes `writer.ts` | there; 16 | 9, 14, 17, 18 to 29, 42 to 44 |
| What does an issue or pull request say, old versions included? | `history.ts`; 29 adds pull requests, 33 only stores what it returns | there | 9, 14, 29, 33 |
| Who may give what up? | `liftHalts`, `giveUp`, `byPerson` in `settle.ts`, for root's command and the call | 21, 23 | 25, 42 to 44 |
| What may a call contain? | `checkCall`. Its refusal names the argument and the allowed form, never the value | 3 | every new argument and kind |

**New files get their reads as an argument, never `this.gh`.** Otherwise each adds to the places 50 has to change.

### What the shared pieces must keep

**8a, stops.** The entries ask different things today, and none may lose one or gain one in silence. Read in the code of 385c:

| Stop | Reserve | `repo_delete` | Draw | Right before the DELETE |
| --- | --- | --- | --- | --- |
| Repo gone, renamed, another id | yes | yes | yes, ends the whole approval | yes |
| Phase, chain gone or replaced | yes | yes | yes | yes |
| Halted | yes | yes, only under the lock | yes | yes |
| A DELETE sent before without an answer | goes on once it is settled | goes on, may confirm | never again | only if it changed since |
| Issues still in the repo | yes | yes | yes | yes |
| More in holding than recorded | yes | **no** | yes, item stays ready | yes |
| Set has grown | shows it | yes | yes | new packages only |
| npm not acknowledged | **shows it only** | yes, asked last | yes | – |
| Kind of repo, old snapshot | yes | **no** | **no** | – |
| Owner's list covers the names | – | – | yes | – |

- **First commit: a test with this table, entry by stop, against the code as it is.** It also holds the order in which they are asked and the ending. The second commit moves, and the test stays as it is. A dash that turns out wrong is corrected there, not in the code.
- **`stops.ts` therefore names, for each stop, the entries that ask it.** One list that every entry asks in full, as in [smaller.md](smaller.md), would refuse a reserve without the npm acknowledgement, which has to come after it.
- **Three endings aren't enough.** A draw has five: approval over, item dropped and chain halted, dropped without a halt, item stays ready, whole draw refused. The entry chooses, the stop only says which one it is.
- **A fact that wasn't read is an error, never "no stop".** Not every entry has read everything when it asks.
- **What was unread keeps the approval, what was seen ends it,** and what was seen wins, as in `stillApproved`.
- Confirming a delete whose answer never came stays with the entries, in front of the stops. Only the saving is `confirmDelete`.

**7a, settings.** A rate limit ends the loop and every other failure is recorded with its item. `items` throws on what it can't read. A webhook's item is its id and host, never the address. Actions, environments and webhooks keep code of their own, and `settings_diff` stays the one that reads back.

**7b, state.** `approvalPayload` holds what the three parsers share, and each keeps what it demands: `issueCount` and `npmProvenance` may be missing in a batch item, never in a delete's own reservation. Promoting a second halt, and defaults for old files, stay code. A field that can't be read still rejects the file.

**29, approvals without batch or budgets.** They share the path, not the code: `publish`, `site`, `copies_delete` and `retire` are four kinds, each with a reservation, a text and a code of its own, none of them in a batch, and every other action refuses their reservation. `facts` returns `unread` too, not only a value or a stop. 39's scrub may be over: its brief has to say what stands in for the scrub token.

## 3. Where designs differ, and what counts

| | One says | The other says | **Counts** |
| --- | --- | --- | --- |
| 1 | settle, publish, 385 part 5: a read that fails before the code leaves the approval standing | The code voids it (`readForOpen`), and settle wants the change only for calls with `settle` | It stands, for every kind, as `repo_delete` does it already. Existing test lines that pin the void need sign-off: [base-test-lines.md](base-test-lines.md) |
| 2 | 385 part 5 and 390, for packages: what can't be read at a draw leaves the item ready, as reads that throw do today | 390, for every other unknown field of the destruction set: `bucket4`, which halts the chain | Ready, no halt, for all. A real difference: as today |
| 3 | settle: `stillApproved`; publish: `publishRefusal` with `firstDifference`; 385: a digest; 536: a check of the list's id | | One `stillApproved`; the others become its facts. `publishRefusal` keeps only what isn't about the approval |
| 4 | settle's new functions `lookAt` and `settled` | `moves.ts` exports `lookAt` and a type `Settled` already, for open moves | settle's are called `factsFor` and `settleAll` |
| 5 | private-first: `LOST_WHEN_PRIVATE`, a list of its own | 385: `applies` in each row | The rows |
| 6 | private-first: its own pull request right after 385c and 517, with an empty place for no. 5 | No. 5 brings the comparison it has to change | After 4 and 5 of 385. Then only the copies' place stays empty |
| 7 | 385: a person makes the repo public; the website of a private repo is never switched on | publish: a call under an approval, `site` for the website | publish. 385's row 3, step 8 and the paragraph on Pages change with 29 |
| 8 | 385: copies stay "until root deletes them" | BY-HAND 24: a call may | Both, one function in `folder.ts`. The sentence changes with 39 |
| 9 | 385: pull requests read by `copies/pulls.ts` | publish: by 536's reader | 536's reader, once |
| 10 | 390: `rateLimited(err)` in `rest.ts` | private-first: `isForbidden` in `service.ts` | `whyUnread` |
| 11 | 385 try 14: a fifteenth pull request "if" old commits close issues | TRY-RESULTS: no answer, so scrub compares and puts it back anyway | Built, in row 26 |
| 12 | 420: "no action gets a new argument", 125 places | These plans add arguments, kinds and about 20 GitHub calls | 420 is counted again before 50 starts |
| 13 | 390: the calls needed are added up before the first one ("no advance" over the hourly limit), and the packages have a limit of 40,000 characters of their own ([390.md](390.md), `390-brief.md` rows 43, 45 and 46) | `whenUnread` keeps the approval when a limit is hit; `reserveResult` has one limit for the whole text | No adding up in advance, and the one limit of `reserveResult`. Lost: the warning comes after some reads, not before. |
| 14 | 385: `show-saved --find` searches the saved texts | 536's search does it, by call | 536. `--find` isn't built |
| 15 | 385: details only for issues that are written again, or for all | [TRY-RESULTS.md](TRY-RESULTS.md) | The table at 385's part D |

**Not in any design:** `session_open` gets four new things to do before its save (settle, private, words, unarchive). Their order: read, code, one save, then the snapshot, then the copies, then the switch.

## 4. Where the lanes meet

| Function | Rows, never two at once |
| --- | --- |
| `reserve`, `reserveBatch` | 1, 4, 6b, 8a, 11, 19, 23, 29, 39, 43, 45, 48 (19 without a kind of its own) |
| `reserveConsuming`, `repoDelete`, `sendDelete` | 1, 4, 6b, 8a, 8 (second part), 11, 19, 30, 45, 52, 55 |
| `sessionOpen`, `openSection`, `openConsume`, `drawOpenStep` | 1, 3a, 8a, 12, 13, 19, 23, 25, 40 |
| `batchDraw` | 1, 3a, 4, 6b, 8a, 27, 30, 47 |
| `moveRequest` | 12, 14; its helper `movedOutWhenEmpty`: 45 |
| `restoreKind` | 7a, 16, 18, 20, 22, 24, 53 (one lane) |
| The parsers in `types.ts` | 7b alone; a row that adds a field waits for it or adds it the old way |
| `finishAction` | 9, 19, 25, 26, 29, 40 |

**So these wait although nothing they need is missing:** the part of 4 in `batchDraw` until 3a is in, 11 and 15 until 30 is in, 17 until the first part of 8 is in, 27 until 14 and 16 are in, 32 and 35 for each other. `types.ts`, `store.ts` and `docs/scrub.md` are touched by nearly all: whoever is second rebases and runs the first one's test files again.

**Is row 1 worth it? Yes.** It moves today's three read wrappers and the texts' frame, compares everything an approval says (b1), and lets an approval outlive a failed read (3.1, 3.2 in b2). Without it 4, 8, 12, 23, 29 and 30 would each bring a comparison and a reading rule. If 3.1's test lines aren't signed off, it goes in without (b2), and only new kinds keep the approval.

### The next steps for two builders

Base: one line with 3b, 6a, 9a and 390's branch merged. Steps side by side may run at the same time.

| Step | Lane A | Lane B | Watch |
| --- | --- | --- | --- |
| 1 | **7a** settings' table, 130 / 100 | **7b** state's fields, 110 / 90 | Nothing shared |
| 2 | **6b** the list in the approval, 280 / 360 | **9b**, 120 / 140, then **3c**, 160 / 130 | 6b starts on 7b, because both change `types.ts` |
| 3 | **8, first part:** reader, answers, `refsOf` | **8a** stops, 420 / 300 | 8a starts on 6b. The first part of 8 stays out of `reserveConsuming` |
| 4 | **8, second part:** saved and compared | **21** settle's rules, 300 / 170 | 8 starts on 8a. Both touch `cli/scrub.ts` |
| 5 | **8, third part:** `unread`, then **10**, 280 / 340 | **17** the search command, two parts, 420 / 500 | `actions.ts`: `unread` first |

Then 12 in A, with 19 in B.

### Looked at and not taken

- **B1,** refuse instead of switching to private a second time: the owner said private, period.
- **B4,** a second search report replaces the first: it could hide places the first one found.
- **C1,** no repeated comparison of the copies: decided, they are compared again while the approval waits.
- **C2,** 42, 43 and 44 only as root commands: the owner wants no scrub step that needs a person at the server.
- **C3,** 34, 36 and 38 left out: the owner chose to copy these too, in full.
- **C4,** 13 left out: names of packages are read in full, runs included.
- **C5,** 40 left out: decided in [BY-HAND.md](BY-HAND.md), the agent does it under a code.
- **C6,** 39 left out: decided there too, as a call with a code.

## 5. What may go wrong

| Row | Rests on | If it turns out otherwise |
| --- | --- | --- |
| 8, 10 | What GitHub answers on Team for a setting that isn't there. Answered for Free ([385.md](385.md), "What GitHub answers") | An answer not in the data is "could not be read" and has to be accepted by name. At most about 30 / 40 more |
| 35 | Whether the token can read a private wiki on Team, and what a wiki that was never written answers there. Answered for Free | The wiki is left out by name. At most about 40 / 60 more |
| 35, 37 | The rest of try 20: git under systemd itself with all the service's limits, and with a token. In a pod with the same filter for system calls it ran | A second service has to run git. Not counted; **try it before 30** |
| 26 | Linked issues on Team, and a link with an issue in a third repo. **Open, for Run A in [SETUP.md](../scrub-setup/SETUP.md).** On Free every link tried between two moving issues stayed. Also not tried: the order of sub-issues, "relates to", other kinds of fields, artifacts | All links and fields are saved for every issue and compared after the way back, so a loss is seen |
| 12 | Whether the token can read the user's role; what happens to runs in progress and advisories; whether branch protection goes on Team too | The texts say "couldn't be read". Protection is read and saved on every plan, so no more code |
| 29 | Whether branch protection comes back by itself later than 75 seconds after the switch | It is compared first, so nothing is written twice |
| 20 | An installed App in a ruleset's exceptions | It falls back to "by hand" |
| 22 | Try 6: whether a deploy key is free after the delete. Unanswered, a new organization has them switched off | It falls back to "by hand" |
| 9, 14 | How often GitHub can't say whether an issue was edited | More issues are written again; no more code |
| 17, 29 | A complete list of refs in a private repo with thousands of refs. Still open: GitHub refused the push of 3,000 tags | publish refuses for such a repo |
| 50 to 55 | 420's list A, not tried; counted on an older code base | 50 grows with every GitHub call added above |

**Still to try:** the rest of 20 before row 30; Team (settings, wiki, linked issues) in the test run, before the first real scrub; 420's list A before 52. Try 5, pictures after a delete, changes only a text.

## Added 2026-12-28 from the 8a review (all in the old code too, not for 8a)

- [#562](https://github.com/CLDMV/gh-broker/issues/562) `repo_delete` asks holding, the highest number, a new package and a root record only after the code. Goes with "a failed read before the code leaves the approval standing" and #485.
- [#563](https://github.com/CLDMV/gh-broker/issues/563) `batch_approve` of an opening doesn't ask chain, lock, holding issues, marker. After 8a's opening table; before or with row 19, which touches the same entries.
- [#564](https://github.com/CLDMV/gh-broker/issues/564) npm provenance isn't read again in the last look. One read in `lookBeforeDelete`.

- 2026-12-28, from 23b's review: the restore's own failure line in manual.md (service ~9478) prints a listed name. manual.md is root's and goes with the scrub; decide with the last piece of #536 whether it is masked.
- 2026-12-28, row 12: **no release goes out before `copiesBeforePrivate` (private-first.ts) is filled by 385's 9 and 13, nor before 385's 5 and row 12's part 2** (the switch makes a later delete or retake differ from the snapshot). Existing test line: [row12-test-lines.md](row12-test-lines.md). To try: [TRY-private-first.md](TRY-private-first.md).
- 2026-12-28, from row 17 part 2's plan: nothing sets `words.approved` yet; row 27 (the approval prints the list) does. Until then `search_words` refuses every real call, so 27 has to be in before publish (29) and before the search can be used.
- 2026-12-28, row 12 part 2, from part 1's review: (a) the repo switched by hand between the snapshot and `settings_snapshot` still loses the saved branch protection: `asked` is empty then, so the private repo's empty list replaces the rules. It needs `wasPublic`. (b) A recreated repo made private again (before a move back) loses its branch protection, so those rows must come out of "restored".
- 2026-12-28, row 12 part 2: item (b) above belongs to row 20. This version never writes branch protection, so there is nothing to take out of "restored" yet. Once row 20 writes it back, a recreated repo made private again (before a move back) loses it, and those rows must leave "restored". To try: [TRY-private-kept.md](TRY-private-kept.md).
