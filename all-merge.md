# Trial merge of everything (`local/all`, from 494 7809840)

Worktree `tmp/worktree/all`. Nothing pushed. No test run.

## Conflicts

### 522 (on 487, 397f, disc)
- `src/cli/scrub.ts`, imports: both sides added to the same lines (487 `isDeepStrictEqual`, `phaseStep`; 522 `endChain`). Kept all that is used. Rule: none, text only.

### 386d
- `docs/scrub.md`, step 7: 386d's "applied or waived / ran or were waived by root" wording plus 522's sentence on the archive's end. Rule: who may waive (386d), when the archive goes (522).
- `src/cli/scrub.ts`, imports: 386d dropped `asRecord` and `ChainPhase` there; kept that, with 487's `phaseStep` and 522's `endChain`. Text only.
- `src/scrub/service.ts`, imports: `sentence` and `shellQuote`. Text only.

### 386e
- `src/scrub/service.ts`, the halt refusal: kept next's `sentence(why)` (escaped, ended text) and 386e's `resumeCommand(chain, halt.kind)` (the one place that says which resume flag a halt takes).

### 386f
- `src/scrub/store.ts`, pruning: 522 has one function, `keptUntil`, for the sweep and for the day that is announced; 386f changed the old inline copy. 386f's rule (issues in or maybe in holding, `issuesInHolding`; stranded chains, `strandedChain`) went INTO `keptUntil`, the sweep keeps calling it. So a stranded chain gets no deletion day announced either. Rule: what is kept for good is decided once.
- `src/cli/scrub.ts`, `retire`: 386f's `--strand` check and records, with the end itself made by 522's `endChain` (one place stamps an end and closes sessions); `stranded.at` is that stamp, not a second clock read.
- `src/cli/scrub.ts`, after `retire` saves: 386f's two texts; 522's archive notice printed for a chain that strands nothing. 522's "The holding issues stay" is gone: under 386f such a retire is the stranding one.
- `src/scrub/reservations.ts`, imports of both kept (`endChain`, `issuesInHolding`, `strandedChain`). Text only.

### 386g
- `docs/scrub.md`, root's command table: rows merged cell by cell; only `show-snapshot` was changed by both (next: variable values and webhook URLs are included; 386g: it also prints retired chains that left something). Kept both facts.
- `src/cli/scrub.ts`, imports: added `strandedChain`. Text only.

### 386h
- `docs/scrub.md` (command table) and `src/cli/scrub.ts` imports: the branch side was already contained in ours (after the 386g resolution). Kept ours.

### 386i
- `src/scrub/reservations.ts`, imports of both (`effectiveNow`, `secondOf`). Text only.
- `src/scrub/service.ts`, a transfer record that can't be adopted: 386i's recovery text and audit context, with next's `sentence()` around GitHub's error. Rule: halt texts go through the one escaper.

### 386j
- `src/cli/scrub.ts`, imports of both. Text only.

### 386k
- `src/scrub/service.ts`, `abort`'s record of an issue that is back: 386k moved it into `writeReturned` (also used for one that had already landed), while 522 made every end go through `endChain` and says when the archive is deleted. `writeReturned` now ends the chain with `endChain`, records the archive line (`abortedArchive`) and returns `{ ended, archive }`; both callers take both, and `done()` carries the archive into the answer on either path. Rules: one place ends a chain; one place says the archive's end.
- Imports: `escapeText` and `sentence`.

### 386l
- `src/scrub/service.ts`, `writeReturned` (6 hunks): 386l takes several records and nodes at once (and has `inOldRepo`); the trial's version ends through `endChain` and returns the archive line (see 386k). Took 386l's keys/nodes form and texts, kept the single end (`endChain` + `abortedArchive`, `{ ended, archive }`); 386l's `done(issues)` also carries `kept()`. Rules: one end for a chain; one archive line; several issues can't be matched one by one (386l).

### 483
- `docs/scrub.md`, command table: ours (386 chain's rows) plus 483's two sentences on `--` in the `waive` row.
- `src/escape-text.ts`: next's `sentence()` and 483's `scrubWords()`, both kept. Imports in `service.ts` likewise.

### 481
- `src/scrub/service.ts`: next's `isForbidden` and 481's renamed comment on the restore read sit at the same place; kept both.
- `docs/scrub.md`, step 6: 481's sentence on a list or default branch that can't be read, beside 522's archive sentence.

### 482
- `docs/scrub.md`, step 6: 482's sentences on the saved note added beside 522's and 481's.
- `src/cli/scrub.ts`, imports of both.
- `src/cli/scrub.ts`, `retire`: 482 named a switch on inline; the trial's retire is 386f's. The line is now one more line of `leftBehind` (the one list of what a retire leaves undone). Rules: one list; root's retire names a switch on (482).
- `src/scrub/service.ts`: 482 split `dropActionsWaiver` into `dropActionsApplied` and a wrapper; took that form (same behaviour as the trial's one function). `walkTwice`/`restartRefusal`/`restartedRecreate` and 482's `actionsSwitch`/`switchLeft` are both added.
- SEMANTIC (no conflict marker): `restartedRecreate` (386e) starts over after the recreated repo is gone; 482's `switching` note is about that repo, so it is now cleared there too. Needs a row when both are in.
- SEMANTIC: 482's row "is named by root's retire as something to switch off by hand" runs `retire` without `--strand`; with 386f a retire after the delete needs it. Changed in the trial to `--strand 0`. Whichever lands second carries that change.

### 497
- `src/cli/scrub.ts` and `docs/scrub.md`: 497 carries cherry-picks of 487, which is already in, so the same text met itself. Took ours for the imports, 497's version for the report (`sameChain`, `reportLostNotes`), and added its docs sentence.

### 397c
- `docs/scrub.md`, step 6: 397c's sentences on items that can differ added.
- `src/scrub/service.ts`, root's waive command: 483 builds it with the `--` rule, 397c moved it into `waiveWords` (used also by the unmapped-reviewer line). Now `waiveWords` holds 483's rule and takes the reason's flag, so both places print a command that works for a dash name. Rules: one place writes root's waive command (397c); `--` before dash names (483).

### 397c2
- `docs/scrub.md`: 397c2's paragraph on a repo that stays private (step 6) and its addition to the `waive` row.
- `src/cli/scrub.ts`, the command's dependencies: union (`identity` also answers `private`; next's reads for `resolve`).
- `src/scrub/service.ts`, the refusal of `actions` over protected environments: 397c2 moved it into `environmentsRefusal`; the two copies of the old text (one with 483's dash sentence) are gone, and the dash sentence is added to `environmentsRefusal`'s message. Rule: one place says why `actions` stays off.
- SEMANTIC: 397c2's `privateWay` prints root's waive commands with `waiveWords`; through the merged `waiveWords` they now also follow 483's `--` rule.

### 397c2
- `docs/scrub.md`: 397c2's sentences on a repo that stays private added to step 6 (beside 522's, 481's, 482's and 397c's), and its addition to the `waive` row.
- `src/cli/scrub.ts`, the command's dependencies: union (`identity` also answers `private`; next's reads for `resolve`).
- `src/scrub/service.ts`, the refusal of `actions` over protected environments: 397c2 moved it into `environmentsRefusal`; the two copies of the old text are gone, and 483's dash sentence is added to `environmentsRefusal`'s message. Rule: one place says why `actions` stays off.
- SEMANTIC: 397c2's `privateWay` prints root's waive commands with `waiveWords`; through the merged `waiveWords` they now also follow 483's `--` rule.

### 397c3
- `docs/scrub.md`, step 6: 397c3's two additions (reads before writes; the comparison's mention).
- `src/scrub/service.ts`, `finish` (3 hunks): 522 ends the chain with `endChain` and says the archive's end; 397c3 says what was compared (`finishedLine`). Kept `endChain`; the manual line is `finishedLine` plus the archive sentence; the result has both `settings` and `archive`. Rules: one end; `finish` says what is true.
- SEMANTIC: `restartedRecreate` (386e) also clears 397c3's `settingsDiff`, as it already cleared `settingsDiffAt`: it compared the repo that is gone. Needs a row.

### 397e
- `src/scrub/service.ts`, `preCheckNumber` (4 hunks): next returns the found issue (`false | { nodeId }`), 397e returns the node id and takes up one that came back under a new id (`cameBackAs`). Kept next's return (the issue at the number carries the id it has now, which is what 397e records) with 397e's `cameBackAs` condition; 397e's caller passes `there.nodeId` to `landedAs`.
- Imports: `theTransferred`.

### 385a
- `src/core/verbs/scrub/destruction.ts`: next's wider `hidden` plus 385a's `stops` and `gap`.
- `src/scrub/narrow.ts`: `secondOf` stays, `errMessage` goes (385a passes it on from core).
- `src/scrub/reservations.ts`, the approval's second line: 385a's "couldn't be read now" and next's waiting sentence, both.
- `src/scrub/types.ts`: parsed destruction set carries `stops` beside `hidden`.

### 385b
- `src/scrub/service.ts`: the returned-issues result has both 385b's `skipped` and next's `kept()`; `restoreMilestones` keeps next's `reads` and takes 385b's comment.
- SEMANTIC: 397c's docs say a milestone counts as restored by title alone; 385b compares title and due day. Sentence corrected in the trial. Whichever lands second carries it.

## Result
local/all = 0139f92 (worktree tmp/worktree/all, never pushed). Based on 494, not on the current origin/next (f75f612); 386d–386l and 486 are at the heads in tmp/agents/build-a/e/pins.
types, casts, eslint, prettier: exit 0. No test was run.
`existing-lines.sh origin/next HEAD`: 221 lines in tmp/agents/build-a/all-existing.txt; the trial itself changed no line that origin/next has (every hunk comes from a branch).
Checked for semantic collisions: ends are stamped only by `endChain` (import --clock moves times, it ends nothing); printed root commands with a name that can start with a dash are the waive ones, all through `waiveWords` or the sentence in `environmentsRefusal`.
To carry to the real merges (no conflict marker shows them): `restartedRecreate` clears `switching` and `settingsDiff` (rows needed); 482's retire row needs `--strand 0`; the milestone sentence in docs/scrub.md (397c against 385b); 397c2's `privateWay` gets 483's `--` rule through `waiveWords`.
