# Review: row 8a, what stops a delete or an opening

Read at `be36fb85..683af0a7`: `44f1bb49` (table test), `b300fac7` (move), `683af0a7` (delete stops as a table). By reading only, plus the first base run `base-44f1bb49.log`. Line numbers are those of `service.ts` at `683af0a7`.

**Result:** the two source commits change no behavior that reading can find: no stop is lost, moved later, reordered or reworded. What isn't good enough yet is the protection: a stop that is listed but never asked goes unnoticed, and the test hasn't measured the single delete at all.

## Must-fix

**M1. A place that is listed but never asks stays unnoticed.** `STOPS` says "every place that asks it", but `entries` is read by nothing: `stopOf` uses it only as a type. Take out the line `if (stopOf("extra", "draw")(…))` and everything compiles, with the list still claiming the draw asks. The same happens to a later row that adds a stop with four places and calls it in three. That is the failure this PR is there to prevent. Today all listed pairs have a call (compared one by one), so nothing is wrong yet. Smallest fix: a test that takes every fact and place from `STOPS` and expects `stopOf("<fact>", "<place>")` in the source at least once. S1 is the better fix for the three places where it matters most.

Row: take one listed call out of `sendDelete`'s save; the test names the fact and the place.

**M2. The table test has not measured the single delete.** The columns A, D, L, S and V stop at the row `pulls`: its `prepare` gives the repo one pull request, and the reserve then refuses without `pulls: { saved: 1 }`. The column throws before anything is compared, so not one cell of these five columns is confirmed. They are the batch approve and the whole of `repo_delete`, with the look under the lock and the two before the DELETE. The base run therefore says nothing yet about whether `683af0a7` keeps them. Pass `pulls` in the reserve arguments of that row and run the base again before the source commits are rebased.

**M3. `extra` never gets its own answer in the harness.** The columns R, W, M and Sd answer "the holding repo's name is not resolved — refusing fail closed". The refusal comes from building the text, so the stop is asked, but its text isn't compared. In the order test the unknown answer also ends the peeling: at R, D and W everything after `extra` is unmeasured (R: `unknown`, `immutable`, `held`; W: `npm`, `coverage`, `grew`, `unknown`). Give the harness a holding name.

## Should-fix

**S1. The list doesn't yet do what A1 wanted.** The plan was that a later row adds one entry to the list and no check of its own. Here it adds the entry and also a call, an ending and a text at every place. For the entries that read between their checks that can't be avoided. For the three sections under the store's lock it can: `repo_delete lock`, `draw cas` and `send save` have all facts at hand when they start asking. There one ordered list per place could be asked in one go, `deleteStop("send save", facts)`, returning the first fact that applies, with the place holding a text for each: `Record<FactsOf<"send save">, …>`. A listed stop without a text is then a type error, and a listed stop can't be left out. These are the last looks before a DELETE, so it is worth it there. `putBack` after the session stop stays the save's own ending. If this isn't done, ORDER.md should say that a row adds a call per place.

**S2. `phase` at the reserve asks the delete's phase for an ack too.** `reserveConsuming` serves both kinds, and `phaseStop` is fixed to `repo_delete` (lines 2491 and 2597). Both actions run in `moved-out` only, so the answer is the same today. If a row gives `repo_delete` another phase, the ack's reserve follows in silence. Pass the kind's action.

**S3. The same decision twice inside `stops.ts`.** `createUnprovenWindow` spells out what `createUnproven` answers. It should call it. `createSent` is the first half of the same question.

**S4. The order rows would write down side effects of the test.** Three faults hide others: without a chain nothing about the chain can answer, another id is no longer the protected one, and the phase `deleted` hides more. So the log's `nochain` before `halted` (R) and before `pc` (W), and `otherid` before `protected` (R, BR), say nothing about the code: it asks `protected` first at both. Put `nochain` and `otherid` into `APART` and check them in pairs. Otherwise the corrected table pins an order the code doesn't have.

**S5. The byte-for-byte comparison of the texts works only by hand.** Without `STOPS_TEXTS` the test returns and passes. That is fine as a tool for this PR, but it shouldn't show up as a green test in CI: skip it (`it.skipIf`). It also only compares what the table reaches, so it covers neither `extra` nor the single delete before M2 and M3 are fixed.

**S6. Comments.** The note at `protected` explains the draw and the send. `session_open` doesn't ask either (log: P is `-`), so 3b needs the same sentence. The note "Some questions are also asked inside functions of their own" leaves out two: the halt inside `lookBeforeDelete` (`resolveSentScope`) and the owner of the chain (`requireLiveSession`).

## The questions

**1. Is a stop lost or asked later?** No. Compared line by line at every entry: approval (single and batch), approve of a batch, `repo_delete` before the code and under the lock, draw before and in the compare-and-set, the last looks, and the save that writes `attempted`. Every replaced condition gives the same answer:

- `phase !== "moved-out"` became `phaseRefusal("repo_delete", …)`, whose table has only `moved-out`.
- `if (chain.create.attempted)` became `!== null`. The parser allows only null or a time, so no empty text can differ.
- `hasPcHalt` became `pcHaltOf(…) !== undefined`, its old body.
- `startSessionLive` became `sameSessionLive` with the same clock, `effectiveNow(state)`.
- `asked` in the save lost its empty default. Both branches set it before it is read.

Root's commands ask none of these, before or after, and the diff doesn't touch them.

**2. Order and texts.** Unchanged in both. No text literal was edited, and no condition moved past another.

**3. Endings.** Unchanged. `bucket3`, `bucket4`, `stays`, `refuse`, `refuseHere`, `refuseSave`, `fail` and the bare refusals stand where they stood. `stopOf` returns only the question, so it can't change an ending.

**4. Second copies that are left.** For the delete:

- A move still open: `deleteWaits` directly in `lookBeforeDelete` (6075, 6077) beside `moveOpen`. Same function, but not on the list.
- A DELETE already recorded: `delete.attempted` compared directly at 2325, 2361, 8274 and 8280. They choose the path after a crash and stop nothing, so they may stay.
- Confirming a landed delete: four blocks (2410, 4543, 7774, 8341), which is the `confirmDelete` commit still to come. The one after a sent DELETE also checks the phase and the others don't. That difference has to survive.
- A renamed repo: `renamed` and the name comparison in `stillApproved` (`approval.ts:178`) are the same comparison. One should call the other.
- The PC halt: found with `stopOf("pcHalt", …)`, then asked again with `pcHaltOf` for its label (2786, 3356).
- Which chain is meant: `oldId` or name, written out at every entry. Not a stop, but every stop depends on it.

For the ack: phase, halt and session at 3924, 4637 to 4645 and 8549 to 8553. For the opening (3b): protected (1882), kind of repo (1888, 2014, 2842), halted (1990, 2002, 5166), window (2007, 5207), and the item another grant holds, which is written out three times (2875, 3306, 3845) beside `checkGrantHolds`.

**5. Does `stopOf` make it simpler?** Partly. The list is worth having: for the first time one place shows who asks what, and what a place leaves out can be seen. The calls themselves got longer without saying more, and for `gone`, `noChain`, `issues` and `highest` the function hides a comparison that was easier to read. The type error is real for a place that isn't listed, but it only catches somebody who already uses `stopOf`: a direct `isHalted(chain)` or `stillApproved(…)` compiles anywhere, and the place is a word the caller writes, so a copied line can carry the wrong one. The other direction isn't covered at all (M1).

**Loading.** `STOPS` is filled when the file loads and needs its imports by then. None of them imports `stops.ts` or `service.ts`, directly or through the files read, so there is no cycle. A later import from `moves.ts` or `approval.ts` back into `stops.ts` would stop the broker at the start.

## Findings: what one entry asks and its sister doesn't

All of these are in the old code too. None lets a delete through that another look doesn't stop. Nothing here belongs in this PR.

**F1. `repo_delete` uses up the code for things it could know before.** More issues in holding than recorded, a higher issue number, a new package seen only by the last look, and a record root made are all asked only after the code is spent (table: `/vs`). The draw asks about holding before it marks the item, so there the item stays ready. For the other three the draw's item is used up as well. Nothing is deleted, but the owner's code is lost. The root record needs no request to GitHub, so it could be asked under the lock.

**F2. A single delete's approval isn't tied to the chain.** It holds the repo's id and the scrub's key, not the chain's `nonce`, and `repo_delete` doesn't compare the chain's `oldId` with the live id, which both reserves and the draw do. Root's `retire` ends the chain and leaves a waiting approval as it is. If a batch opening that is already approved then opens the same repo again, and the new chain gets as far as `moved-out` before the approval runs out, the old approval counts for the new chain. Every other check still runs against the new chain, and the repo is the one the owner was shown, so this is a gap in the bookkeeping and not a wrong delete. Either tie the approval to the `nonce` or let `retire` end it, as `hand-over` does.

**F3. Provenance is read before the code and not again.** The last looks read the linked packages once more, but not what npm says. A package that gains provenance between that read and the DELETE goes without an ack. The window is the time the last looks take.

**F4. An old snapshot is refused only at the reserve.** `repo_delete`, the approve and the draw don't ask. It can't be reached: an approval doesn't outlive a restart (the connection is gone, and `setup.ts` ends the grants), and a new version means a restart. Worth a sentence at `oldSnapshot`, like the one at `protected`.

**F5. Issues turned off, or a personal account, is asked only when the opening is reserved.** Neither the approve nor `session_open` nor the draw asks again, so an opening goes through if Issues is turned off in between. No delete follows from it: `allIssues` refuses to believe an empty list while Issues is off (`rest.ts`, `expectNoIssues`). The table has no row for this on the delete side. It should get one, because that stop sits inside a read and is easy to lose: `issuesoff` at R, D, W and S.

**F6. The approve of a batch opening doesn't ask whether the repo already has a chain,** nor about the holding lock, issues in holding or the marker. The draw asks all of them, so the item is dropped later instead of the code being saved.

## For the commits still to come

- 3b: at P the log answers `issues` where the table says `holdingzero`, and at O `onechain` for a halted chain. Both are the test's patterns: the texts are right, an earlier pattern matches first. Correct the patterns, not the cells, or two different stops look the same in the table.
- `gone`, `renamed` and `otherid` at W end the grant **and** halt the chain (`+h`). The log is right and the cell was wrong.
- `confirmDelete`: keep the phase check of the one after a sent DELETE, and `afterConfirm`'s argument per place.

## Second round (370af461, and the merge 50052298): accepted, 2026-12-28
No must-fix, no should-fix. The table test on this source has to be green (it was: "stops base", 35 rows). Left for whoever next touches the lines: `settle.ts:353` compares names itself (`otherName`), `cli/scrub.ts:889` and `service.ts:2188` spell out `awaitsConfirm`. Nothing `stops.ts` loads may import `service.ts`.

**#479, now one line:** `approvedRepo` (service.ts 4317 at 370af461) gets the name too: `repo: { id: a.repoId, name: fullName }`; `stillApproved` compares both, so both last looks refuse a rename or transfer. Its own text ("the repo is now called X, nothing was deleted; reserve again under X"), the comment at 4333 changes, `renamed` at S and Sd in the table turns from `-` to a refusal. What it doesn't close: a rename after the last look. Put the transfer to another owner first.
