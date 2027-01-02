# Review of the line 487 → 386i on 522 (e43b9b3ceb52f1892251e51e6c19c36bc59a648c)

By reading only: nothing was run, so the failing rows below are traced, not seen failing. Each branch was range-diffed against its accepted version on origin.

| Branch | New head | Accepted |
|---|---|---|
| 487 | 1288cf085783f37a862a32f7fce9723dec6bfbe7 | yes |
| 386d | f595f31183b7dab564785ca34f6477b379445447 | yes |
| 386e | 6d363a1c044f161ef64e94051d80c3c06d0c599a | yes |
| 386f | 4cd6ffb01a495930246ce5c8d567c9fa48791e4e | **no**, T1 |
| 386g | b7642336566b128ef42137a3426e6ac6c38fada2 | own move right; stands on 386f, so it moves again |
| 386h | 261f26e7ecad1a62df9f0db80030e86d0e1618f9 | same |
| 386i | 570f3c6575e5dfed5cf2a5fb14b8f1343c317930 | same |

Nothing gets past rule A or B.

## T1 (blocks 386f): 522's own retire rows don't fit `--strand`

386f refuses a retire without `--strand` when an issue may be in holding or a delete was sent (`src/cli/scrub.ts`, `const strands = count > 0 || chain.delete.attempted !== null`). The `chain()` of `tests/helpers/scrub-restore-harness.mts` has `delete.attempted` set. 522 brought rows that retire that chain without `--strand`. The two test files are the same blobs from 522 to 386i, and `all-merge.md` doesn't list them.

`tests/scrub-texts.test.vitest.mts`, helper `retire` expects exit 0:
- "retire names it": the delete was sent, so exit 1. Fails.
- "retire names none for a chain that is kept, its issues still in holding": one issue in holding, so exit 1. Fails.

`tests/scrub-archive-days.test.vitest.mts`, `root(h, "retire", REPO)`:
- "root's retire, which names the day": refused, nothing on `log`, so the day is missing. Fails.
- "start again from the clock for an end stamped later than it, and the new day is named": the chain was never retired, so `import --clock` moves no end and names no day. Fails.
- "stay as they were for an end the clock has passed": passes, but checks nothing any more: `abortedAt` is null before and after.

The code is right, the rows are out of date. The fix:
- the rows that want a day named retire a chain whose delete was never sent (in archive-days `world({ ...beforeDelete, movedOut: {} })`, three times; in scrub-texts the same fields given to `retire`). `--strand 0` isn't enough: a stranded chain is kept for good, so no day is named;
- "retire names none for a chain that is kept" passes `--strand 1`.

These are changed lines of tests that 522 has, so they need the owner's yes, and 386f's list of changed existing test lines grows by them.

The pod wouldn't have shown it: neither file is in the targeted list of `tmp/pod/run-all.sh` of 386f, 386g, 386h or 386i. Add both to 386f's list at least. CI's full suite would be red.

## T2 (small, docs, with T1): what is kept

`docs/scrub.md`, "The archive is the backstop, for 30 days": "(a retired chain whose issues are still in holding is kept), and `finish`, `abort` and `retire` name the day". After 386f a chain retired after its delete was sent is kept too, with no issue out, and gets no day. Suggested: "(a retired chain that left something behind is kept, and no day is named)". The comment above `keptUntil` in `src/scrub/store.ts` names only the issues as well. Doesn't block by itself.

## 1. Nothing lost

Only one commit per branch differs from the accepted version (three in 487, context only); 386h is identical. Every difference is a resolution:
- 487: the context lines and the import of `endChain`.
- 386d: docs step 7 has both wordings; `asRecord` and `ChainPhase` go, `phaseStep`, `endChain`, `sentence` stay. The commits 386d stood on (494 up to 6fc6fa9) are all in 522.
- 386e: the halt refusal has `sentence(why)` and `resumeCommand(chain, halt.kind)`.
- 386f: `keptUntil` takes in `issuesInHolding` and `strandedChain`; the end comes from `endChain`, `stranded.at` is that same stamp; the archive's day is named only when nothing is stranded.
- 386g: the `show-snapshot` row has both facts; imports.
- 386i: `sentence(errMessage(err))` before the recovery text; imports of both sides.

The error texts the 386 line adds and that go on after an error all use `sentence()` or put the error in brackets.

## 2. One place per decision

- A chain's end: only `endChain` (retire, abort twice, finish). `import --clock` moves times and ends nothing.
- Kept for good, and the day: only `keptUntil`, used by the sweep and by `archiveNotice`.
- In or maybe in holding: `issuesInHolding`. Stranded: `strandedChain`. Which resume flag: `resumeCommand`.

## 3. The two retargeted mutants of 386f

Numbers counted from 0; each `old` text is there exactly once.
- 5, "the stranding isn't recorded": without `stranded`, `toMatchObject` in "records the stranding and lists it in manual.md" fails by assertion.
- 10, "a stranded chain is pruned": without `|| strandedChain(c)`, chain 1 (aborted 31 days ago, no issue out) goes and the row gets `[2]` instead of `[1, 2]`. The other half of the condition has its own mutant (11).

Both still break what their rows check.

## 4. Changed existing test lines

`existing-lines.sh <below> <branch>` gives the same output as for the accepted versions, line numbers included: 386d 25 lines, 386e 41, 386f 11, 386g 24, 386h, 386i and 487 none. 386d's old side is measured from 6fc6fa9. T1 is why 386f's list can't stay as it is.

`head.sum` and `src.patch` match in all the pods that have them.

---

# Second round: the line on 0a168c03ffe4b0afbed62a29e08a8a5cbb37ab9b, with 386j to 386l, and 405, 424, 386n

By reading only, nothing was run. What is said about rows failing or passing is traced.

| Branch | Head | Accepted |
|---|---|---|
| 487 | 1e46147081bdc218dd84c900023737cda4113fb3 | yes |
| 386d | ea8f4cc7b501811fe146ff2b81cc7b8a0c08b7c7 | yes |
| 386e | 61cee977a75f26aa00d0d31c53d230cd62890d18 | yes |
| 386f | 807f37d7ff9d948677146396b492cb9123660f6a | yes |
| 386g | 19a970061a0cf5cca1b75f2dca175774e8f52bcf | yes |
| 386h | 1ebabd715cf854b48cfa9a78d05c70bc6c4b93a7 | yes |
| 386i | a83629c521aba6728064f04a9122006a94c0cbf9 | yes |
| 386j | 80607b514044527f5179bb9d66ffbf2f24c465a1 | yes |
| 386k | 9155b4c1d1f37024cc3bc2f959bf1f416379b10c | yes |
| 386l | fc1b982047b27f2f9fb58e95e5fc4a1949bdf2cf | yes |
| 405 | cf23f0d12f4ae2abd26e11d7a8561a04d2541cd8 | **no**, S1 |
| 424 | 18fbe365c10d5883ac4e020275cc22c1d99a8abc | own commit right; stands on 405, so it moves again |
| 386n | 8fe23d63d4967cd235815fb33e56d4850393600d | same |

Nothing gets past rule A or B. Accepted means the code as read; the pod and CI runs still have to be green.

## 487 to 386i

Every commit is identical in the range-diff (`=`). The only new ones are 386f's 3cb9b992835eb8651852f80866450f0efd0b1fff and 807f37d7ff9d948677146396b492cb9123660f6a.

- T1 is done: the three rows of archive-days and "retire names it" retire a chain whose delete was never sent, so a day is named and "stay as they were" checks something again. "retire names none" passes `--strand 1`. Both files are in 386f's targeted list.
- T2 is done: the docs sentence and the comment above `keptUntil`.
- 386f's list of changed existing test lines grows by exactly these lines. They need the owner's yes if it wasn't given with the two of 522.

## 386j, 386k, 386l

- **386j:** differs in the imports and the `show-snapshot` docs row. Both sides kept.
- **386k:** `writeReturned` is the one place that records an issue as back. It ends the chain through `endChain`, takes the archive line from `abortedArchive`, and returns `{ ended, archive }`. Both callers take both, and `done()` and the answer without a transfer carry `kept()`. `unsavedWords` keeps `sentence()`.
- **386l:** the form with several keys and nodes, on the same single end. `done(issues)` carries `kept()`.
- **Nothing lost, one place per decision.** `service.ts` stamps no end itself; `closeOpenSessions` is used outside `endChain` only by `import --clock`, which ends nothing.
- **Mutants:** every `old` text is there exactly once (9, 11, 13), every title names a row, and each change still breaks what its row checks.
- **Changed existing test lines:** the same as for the accepted versions, line numbers included: 386j 36, 386k and 386l none.

## 405, 424, 386n: is a foreign repo refused on every path?

Yes. `furtherSessionText` has one caller, the further-session `open` in `reserve`. `liveIsChains` runs there before it, in the same locked section, on the same `identity` and the same chain. The repo is read once in a reserve, so no second read can bring another repo into the text. The open itself reads again and has the same check.

`liveIsChains` still lets three things through besides the expected id: nothing at the name, **the old id after the delete**, and any repo while a create isn't proven. So the guards are not all alike:

| Guard | Now |
|---|---|
| session-text, "a different repo … not the original … would be refused" (delete not confirmed) | dead: no new id is recorded before the delete is confirmed, so only the old id gets here. Remove it. |
| session-text, "a repo (id …) is at the name; no recreated repo is recorded" | alive, with the old id |
| session-text, "a different repo … not the recreated one … would be refused" | alive, with the old id, and **its last sentence is wrong** (S1) |
| `publicNote`, `identity.id !== oldId` | dead: the note is printed only in `open`, `snapshotted` and `moved-out`, where another id is refused. The single and the batch open pass the repo's own id. |

### S1 (blocks 405): the text says a code is refused that is taken

When the chain has a recreated repo (id 42) and the read saw the original (id 11), the approval text says "a different repo (id 11) is at the name, not the recreated one (id 42). The code would be refused." The reserve has just let id 11 through, and the open's check is the same `liveIsChains`, so the code is taken. The repo is also not "a different" one, it is the original.

How it is reached:
1. The reserve reads the repo at the name: id 11. This is outside the lock.
2. Another call's delete and recreate are recorded.
3. The reserve's section reads the chain: new id 42. Id 11 passes as the old id, and the text above is printed.

The other way is that the original itself is back at the name, for example restored by GitHub. Whether GitHub restores it with the same id was not checked.

This is an ordinary mistake in a text. The walk's own check of the new id still refuses to work on the original.

The fix:
- say that the original (id 11) was found at the name and not the recreated repo (id 42), without "would be refused";
- say the same for a chain with no recreated repo recorded;
- remove the dead branch.

### The four rows and two mutants

- "says another repo at the name would be refused": back, with `live: 11` on a recreated chain and the new text.
- "says no recreated repo is recorded": back, with `live: 11`.
- "doesn't call another repo at the name the original": rightly dropped, and its mutant too, with the dead branch.
- "says nothing about another repo at the name" (424): rightly dropped, and its mutant too. The second argument of `publicNote` and its comment should go with it. This can be done in the same move; it doesn't block 424 by itself.
- One new mutant for the row that comes back: print the old sentence again.

The rest of the three test commits only seeds `grants: []` (a stored file without the field is read as an empty list), a whole `orgSecretAccess`, and the wording `resolve --gone` has now. No expected value is weakened.

## Carry this to the move of 424 onto the line

405, 424 and 386n still stand on the old 386l, c7eaa4c34c86ea780f678a9538052209b665c2ca, without 522. In 424, `abort` refuses when GitHub's answer doesn't say that the original is private. Two rows of 522's `tests/scrub-archive-days.test.vitest.mts` answer `{ id: 11, fullName: REPO }` without `private`: "abort that brings the last issue back" and "when it brings the last issue back". They will fail then and need `private: true`, as 424 did for the older mocks. No conflict marker shows it, and none of the three pod lists has that file: add it, with `scrub-texts`. These are changed lines of existing tests, so they need the owner's yes.

---

# Third round: 486, 483, 481, 482 on 386l fc1b982047b27f2f9fb58e95e5fc4a1949bdf2cf

By reading only, nothing was run. Accepted means the code as read; the pod and CI runs still have to be green.

| Branch | Head | Accepted |
|---|---|---|
| 486 | 708b2c1f829acf2b63e694ca3f6e685522962e5f | yes |
| 483 | ed549039db957b88f56b252e61dd85b26d9c3aad | yes |
| 481 | dd672985c4bb9b32c138f9019f764e497889cb40 | yes |
| 482 | b5aa32b8d47de113699092793b2e8ed336ef3912 | yes, with a comment to correct (U1) |

Nothing gets past rule A or B. No finding blocks.

## What the move changed

- **486:** a docs context line only. Its check before a start over (`heldRefusal`) uses `sourcePlace` and `issuesInHolding`, which 386k and 386l left as they were, and none of the functions whose arguments 386l changed.
- **483:** the `waive` docs row has both sides; `scrubWords` stands beside `sentence`; imports of both.
- **481:** docs step 6 and context only.
- **482:** docs step 6 has 481's and 482's sentences; imports of both; `retire` names the switch through `leftBehind`.
- **Changed existing test lines:** the same as for the accepted versions: 486 12, the others none.
- **Pods:** `head.sum` and `src.patch` fit in all four. 486's three mutants match once each. The changed patterns of 483, 481 and 482 were looked up in the source and are there. 522's two test files with retire rows are in all four lists.

## New in 482

- **`restartedRecreate` clears `switching`:** right. The note is about the repo that is gone. A settling or a restore still running then writes nothing, because the recorded new id no longer fits. The row fails on the old source, and the mutant `note-survives-restart` takes out exactly that line.
- **`--strand 0` in the retire row:** right. The delete was sent and no issue is out.
- **`retire-silent` in `leftBehind`:** still meaningful. That line is the only source of "switch it off by hand at …" in root's output and in `manual.md`, and the row checks both. A refused retire now names the switch too, which is better than before. A note always comes after a sent delete, so such a retire always goes through that list.

**Is the retire row 482's own or from next?** 482's own. `tests/scrub-actions-restart.test.vitest.mts` first appears in 482's own first commit and is not on origin/next (f75f612b32f53ba01379d26ad61585787caf50d4 locally, not fetched). It needs no yes from the owner and no line in `existing-lines.txt`.

## Small, none blocks

- **U1, a comment the move made wrong.** The comment above `dropActionsApplied` in `src/scrub/service.ts` says "The one way a phase goes back". 386e had corrected that sentence, because `restartedRecreate` moves a phase back too; 482's resolution brought it back. The comment above `advance` names `dropActionsWaiver`, but `settleSwitch` calls `dropActionsApplied` directly. Say "An earlier applied `actions` no longer holds, so a chain at `actions-on` is `restored` again", and name `dropActionsApplied` and `restartedRecreate` above `advance`.
- **U2, one rule written twice.** `unsettled` in 482 compares the phase with `finished` and `aborted` itself; `chainOver` answers that and is already imported there. This was in the accepted version too. It fits in the same commit as U1.

## Fourth round: 405, 424, 386m, 386n after S1, and 482 (by reading only)

Accepted: 405 f16811970028b70cf2f420d390dd6c040583461b, 424 8b03a54662801e440e773070ba570c8333aaf5e0, 386m ad748242c3876259bec4e91c72d964d5520d7381, 386n b5578086f5055a6d3c0f112f08be69bd6167cc83, 482 f4fa80479a2f0e6ff98312274d0e3483e6426187. Nothing gets past rule A or B. The recorded `head.sum` of the four matches each worktree's files.

- Old id after the delete: both sentences now say the original (id 11) was found, and no longer that the code is refused. True for the reserve and for the open.
- Dead code: only the branch for another repo before the delete is gone. `liveIsChains` still refuses such a repo first, and the branch for an unproven recreate is still there.
- "names what only a walked chain runs": without `reach.add("walked")` a created chain with only `edits` can't reach `walked`, so "edit up to 9 issues" is missing. The row needs the line.
- `publicNote(identity)` for both batch steps is right. The note is printed only for step `open`; delete and npm_ack never read `notes`. The id check compared the id with itself there, so nothing changes. A further session prints the note only before the delete, where only the original passes.

### Clashes at the end of the line

Tried against the trial `local/all` 0139f922 with base c7eaa4c3. Conflicts in `service.ts`, `reservations.ts`, `cli/scrub.ts`, `repo-id.ts` and `docs/scrub.md`. What needs care:

1. **`repoPrivacy` and `RepoPrivacy` exist twice** (397c2 and 424), and git reports no conflict on 397c2's copy. Keep one: 424's, with `which`, using 397c2's `isRecreated`/`notRecreated` for the recreated repo.
2. **`reserveResult`** (405, 386m): the trial adds root's and the discussions lines (`deletion`) for a delete, 405 the `further` summary, 386m "Recorded by root". Keep all three. 386m's row reads `summary.slice(-2)`, so "Recorded by root" goes last. In the batch line keep both the waiting environments and `recorded`.
3. **`issue_transfer_back`** (397e, 424): keep `landedNode` and `way`. `requireNewIdentity` returns the identity, `cameBackAs` stays.
4. **`retire`** (386n): keep `endChain`, otherwise 522's days are lost. Don't take the hand-written end.
5. **`resume --after-squat`** (486, 386n): `requireOffOwnerList` replaces the list read only; `why = await heldRefusal(d, chain)` stays.
6. **`finish`** (397c3, 522, 386m): `settings`, `archive` and `rootShown(chain)` all stay.
7. **`dropActionsWaiver`** (482, 424): keep 482's `dropActionsApplied` with it; 424 only touches the lines above.
8. **Mocks without `private`**, since 424 refuses when GitHub doesn't say: the two abort rows in 522's `scrub-archive-days` (lines 136, 162); 397e's `scrub-landed-back` rows that really transfer, through the default in `tests/helpers/scrub-restore-harness.mts` line 169; 505's `scrub-labels-kept` rows that move back or abort, if 505 is below. Changed lines the branch below has need the owner's yes.
9. The pod lists need `scrub-archive-days`, `scrub-texts`, `scrub-landed-back`, `scrub-restart-holding` and `scrub-restore-public`.

## Fifth round: the last stretch, 495 to 397e, on 482 f4fa8047 (by reading only)

All accepted, no must-fix. Nothing gets past rule A or B.

- 495 d079686d03bdff002a01cac9d52fbb79bc41cf9e
- 496 074454797f99ec0e7d113c7ba8d82373f0b72ae1
- 497 068dc46277ed1405a1e50211292f26c0a1c78477
- 397c 82da1340b4716bc8db5900b7ea38a9e2cbb5a472
- 397c2 8b21f05feb4422a6c67bc23fd24f70f802ea4972
- 397c3 9824d4d041a9dca2c6752d02d2d083dc86d39a34
- 397e 1c7c906b30e10d2ae3c771a48774662adf152c8f

**Lost in the move:** nothing. Range-diff against the accepted versions shows only changed context and the changes named in the task. `docs/scrub.md` compared sentence by sentence: each branch adds and removes the same sentences as before.

**One function per decision:** yes.
- `waiveWords` builds every waive command with real names: the refusals, the unmapped reviewer's line and `privateWay`. The only other text is the pattern with `<chain>` and `<name>` in `environmentsRefusal`, which has the dash sentence.
- `endChain` is the only stamp of an end. `finish` writes `finishedLine` plus the archive sentence, and answers with both `settings` and `archive`.
- `sameChain` serves both of import's reports.
- `preCheckNumber` returns the issue at the number, so `landedAs(there.nodeId)` records the id it has now. That is right for the old id and for one that came back under a new id. Rebuild and placeholder are unchanged.

**Start over:** `restartedRecreate` drops `settingsDiff` with `settingsDiffAt`. The row fails without the line, and the mutant `comparison-survives-restart` removes just that line.

**Mutants:** 102 in the seven scripts. Each expression changes its source, one place each, except `notes-unsaid` in 497 (the calls in reset and import, meant so) and `no-scrub-id` in 397c3 (two manual lines). `head.sum` and `src.patch` match all seven branches. No pod result was looked at.

**Existing test lines:** 397c (`scrub-restore`, `scrub-walk`) and 397c3 (one line in `scrub-escape-text`) change lines that were there before. They need the owner's yes if it isn't given yet. The others change none.

**Pod lists, before the run, none blocks:**
- 397c: add `scrub-restore`, whose rows it changes, and `scrub-dash-names`, since it moves the `--` rule into `waiveWords`.
- 397c2: add `scrub-dash-names`, as it uses `waiveWords` for environments.
- 397c3: add `scrub-resume-kinds` and `scrub-restart-holding`, since it changes `restartedRecreate`.

**Small, can wait:** no row prints the reviewer's line or `privateWay` for a name that starts with a dash. The rule itself has rows through `waiveRefusal`.

## Sixth round: 405 to 383b on the line (by reading only)

Accepted:
- 405 b6b8cbb65d73d82ad7ca4547f3198670fac1d537
- 424 5ad9829e25819c605d3de31463fec94d39c1a1db
- 386m 18c7489f4582fa49f6398f0eb217463adc8b619e
- 386n b9b869baa810105117321e44965c9cc565a50f3d

Not accepted yet: 383b 05f864e33bb7d16d9c4a7e256560d61caf5181f4, one must-fix (V1). No way past rule A or B found in any of the five.

### V1, blocks 383b: an issue that is home under a new id is no longer taken up after the delete

`cameBackAs` (397e) and `lookListed` (383b), for a move into the new repo, make the same decision: is the issue there the one we sent, under a new id. They answer it differently.

1. The old repo is deleted and the new one created. `issue_transfer_back` sends #4 and gets no answer. The entry in `transfers` and the claim stay.
2. The issue lands as #4 under a new id, and the old id finds nothing. Its history reads `[null, holding]`, because the first transfer came from the deleted repo.
3. The next call sees an open move, so it runs `lookAt`, `lookById` (lost), `lookListed`. That one refuses any `null` in the history (`src/scrub/moves.ts`, "whose source GitHub hides"). `preCheckNumber`, and with it `cameBackAs`, runs only without an open move, or when the look still finds the issue in holding.
4. Every later call says the same and names `retire --strand`. On 386n the same case is adopted once the claim is ten minutes old.

Nothing is lost or sent twice, but 397e's fix no longer reaches the case it was made for. That GitHub hides a deleted repo as a source is assumed, not proven (it is on the list of #404). 397e's own rows are built on it.

No row shows this. 397e's row has `[null, HOLDING_ID]` but no `transfers` entry. 383b's row "a move back that arrives under a new id is found by the next call" has the entry, but `from: [HOLDING_ID]`.

**Fix:** one function for the new repo, with `cameBackAs`'s rules: exactly one fits, it came from holding, a hidden source is allowed, no third repo, and the checks through `pendingAt` and `heldAt`. Both callers use it. Just dropping the `null` check isn't enough: `lookListed` doesn't ask about other records there, and `null` may also hide another chain's deleted repo. The old-repo half of `lookListed` counts groups before the delete; that is another decision and stays.

**397e's rows:** none has to change if the function answers "ours", "not ours", "unclear, why" or "read failed", and `preCheckNumber` turns those into today's adoption, halt and refusals. The read of the old id stays with the callers, so the read counts (1 and 11) hold. Its 18 mutants need their place updated if the code moves to `moves.ts`. New rows: an entry plus `[null, HOLDING_ID]` is adopted; the same with a rival record refuses and names the way out.

**When:** before v0.21.2, in 383b, since 383b is what takes the fix away.

### Everything else

- **Lost or doubled in the move:** apart from V1, nothing. `docs/scrub.md` compared sentence by sentence is the same in all five. `src.patch` and `head.sum` match all five.
- **My nine points:** solved. `repoPrivacy` is there once; "Recorded by root" comes last, and the batch line has both the waiting environments and the records; `finish` has `settings`, `archive` and `rootShown`; `retire` ends through `endChain`; `heldRefusal` stays in `--after-squat`; the mocks say `private: true`.
- **383b's clash points:** solved except `cameBackAs`/`lookListed`. 397e's send block is gone, so one request per `confirmMove` step. `landedNode` is saved on the record and on both shift halts. `writeArrival` removes the entry. The privacy look sits in `prepare`, right before each request. `--after-squat` keeps `heldRefusal` and the look at open moves.
- **New in 383b:** `keptUntil` serves both the prune and the notice, so the named day is the real one (90 or 30). `endChainAt` is the one stamp. `resolve delete` saves through `saveChain`. One `sameChain`.
- **Mutants:** in 405 to 386n and 383b each `old` text occurs exactly once in its file. No pod result was looked at.
- **Pod list, not blocking:** 386n runs `scrub-session-text`, 383b's list doesn't. Add it.

### Existing test lines

`383b/tmp/pod/existing-lines.txt` is complete: byte for byte what `existing-lines.sh b9b869ba 05f864e3` prints, 50 hunks in 11 files.

31 hunks are in the 7 files that exist on the local `origin/next` (not fetched): `merge-recovery` 4, `scrub-actions` 4, `scrub-manual-queue` 3, `scrub-marker` 3, `scrub-one-action` 4, `scrub-restore` 9, `scrub-walk` 4. Of these, 19 change or remove lines that are on next: `merge-recovery` 126, 138; `scrub-actions` 665, 674, 3058; `scrub-manual-queue` 602; `scrub-marker` 520; `scrub-restore` all 9; `scrub-walk` 1517, 1522, 1525. The other 12 only add lines.

19 hunks are in the 4 files only the line has: `scrub-abort-lookup` 8, `scrub-adoption-rival` 1, `scrub-gone-issue` 7, `scrub-resume-kinds` 3.

424 changes existing lines too, mostly `private: true` in mocks, but also two expected texts in `scrub-hand-steps` and one row in `scrub-one-action` (`identity#1` to `identity#2`). They need the owner's yes if it isn't given yet.

## Seventh round: V1 in 383b (by reading only)

Accepted: 383b 6bf71e08902b7170874c1ce19d20c1bfc1edc92a (rows 94c5a80bbb673a96370e68b97a8073a3a5809aba). V1 is solved. No way past rule A or B found.

- **Same rules for both:** `sentBack` has `cameBackAs`'s rules unchanged, plus `outsideLanded`. `cameBackAs` keeps the read of the old id and ties the answer to the issue at the number. `lookListed` gets there only after a read by id found nothing, and only with one record of that second. An issue on another number still halts as a shift.
- **No new foreign adoption:** a hidden source counts only when holding is in the history too, no third repo is, exactly one issue fits, and no other record of that second is unsettled or missing from holding. `outsideLanded` can turn two candidates into one, but it only drops numbers our own recorded issues landed on. Those can't be left over from a gone repo: `restartRefusal` refuses a restart once an issue has landed.
- **The old-repo half is another question:** before the delete it asks whether as many issues are back as are missing, for a whole group, without saying which is which. A hidden source still refuses there.
- **A and B:** `cameBackAs` looks with the chain the call started on, as before. `sentBack` saves nothing; the saves and their checks are unchanged.
- **Rows:** on the old code the first fails because the call is refused over the hidden source, which is V1. The second also stops at that refusal, so it fails on the text: the old code didn't adopt there either. What it guards is shown by the mutant "a pending rival is ignored".
- **Files:** `head.sum`, `src.patch` and `existing-lines.txt` match; no existing line changed. All 121 mutants' `old` texts occur once.

Small, none blocks:
- An unclear answer names `retire` twice in `issue_transfer_back`: `stuck` ends with `retireWay`, and `moveText` adds `retireIfItStays`.
- With one lost record `lookListed` reads the same listing twice, once itself and once in `sentBack`.
- `scrub-move-retry` isn't in the red stage of `run-all.sh`, so the script doesn't show the two rows red. That needs its own run on 94c5a80b.
- `scrub-session-text` is still missing from the pod list.

## Eighth round: two commits on 6bf71e08 (by reading only)

Accepted: 383b 2d69aa899929dbc70b1c8d74014b2efeae731e3b.

- **src:** `haltedWords` and `transferredBack` replace two copies each; the halt's reason is escaped and masked, not shortened. What is saved doesn't change.
- **`scrub-restart-holding`:** right. `resolve claim` now keeps the move open, so `resume --after-squat` still refuses, saves nothing, and says more exactly which move is lost. `retire` is still named.
- **`sessions: []`:** the second chain would otherwise copy the first one's session. **`waivedItems: {}`:** the parser and every new chain always set it. **`movedOut: {}`** in the archive-day row: a chain with an issue in holding is kept for good and has no day.
- **`response: { status }`, `private: true`:** what GitHub's client gives.
- **`scrub-retire-strand`, small:** the deps have no `issuesAt`, so a listing there throws and counts as "can't be reached". The asserted lines are the same either way. `issuesAt: async () => []` would be the honest stand-in.
- **Existing lines:** the list now has 59 hunks and matches the script. The nine new ones need the owner's yes.

## Ninth round: one commit on 04125449 (by reading only)

Accepted: 383b da6a95db51104c2b0ec1c1ecb479d6ea046c2af3.

- **Can a landed move back be refused as "in another repo"? No.** `lookById` compares the issue's repo id with `chain.newId`. A read by id after the landing shows the recreated repo (taken up), nothing (then `sentBack`), or as an old read the holding repo (then the next number is read). Only an issue really in a third repo gets that text. The old row had node-1 in repo 2, with holding 22 and the recreated repo 42, which GitHub can't answer. The builder is right.
- **Holding repo unreadable:** as before. The read's failure is kept and thrown only where the id is needed, inside the look's own `try`, so the look can't tell and nothing is recorded.
- **Error text:** the new message isn't printed today. `lookMoves` drops the result of `settleMoves`, and `resume` prints `lostMoveWays`. If it ever is, `escapedOutput` escapes all root output and thrown messages. So the commit's title promises more than root sees; harmless.
- **`requestOf`:** complete (type, call, the one sender).
- **`scrub-escape-text`:** `response: { status }`, what GitHub's client gives.
- **Files:** `head.sum` and `existing-lines.txt` match. `scrub-escape-text` (on `origin/next`) and `scrub-session-text` (line only) are new in the list and need the owner's yes.

Small, own issue: in `resume --after-squat` a look that fails is reported as "not found in the holding repo", with `--gone` as a way on. It refuses and saves nothing, but should say the read failed.

## Tenth round: two commits on da6a95db (by reading only)

Accepted: 383b c6223a3c2f78fb2c6cbd17a142f58205d584e05e.

- **Text:** the same in every case. One number gives `#9`, several give `#9, #10`, and a move to holding keeps its own sentence. An arrival of a sent move always has a number.
- **Shift row (39d7727e):** right reason. With the number read first, #4 holds another issue, ours is on #5, so the walk halts as foreign ("is not ours") and `/landed on #5/` fails. As written the look finds #5 and halts as a shift, with one request sent.
- **`issue_transfer_out` row:** its state can occur. `abort` before the delete sends #4 back, gets no answer and leaves the entry in `transfers`; the chain stays in its phase, and the next `issue_transfer_out` settles that move first. The row passes on the code before c6223a3c too, since the text didn't change: it covers the place, it doesn't show a fault.
