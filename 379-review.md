# Review of #379, the way out when an npm ack is too short

Branch `fix/scrub-ack-renewal`, commit `10775dd919b0ddea51e88571e9c26d6ffda47d71`, two commits on `361fd5a`. By reading only; nothing was run.

**Accepted. No must-fix. Nothing gets past owner's rule A or B, so there is no YES item.**

## 1. Complete?

Yes, for all three paths.

| Path | Is the ack still covering? | Is the new list complete? | When the old ack is replaced |
| --- | --- | --- | --- |
| Single | reserve 1470 and 1539, code 6011 and 6052 | reserve, code 6014 | 6074, in the section that uses the code |
| Batch reserve | 1915 | right after it | never here |
| Batch draw | 2750 and 3343 | 2748 before the item is marked, 3330 after | 3356, in the last save |

Only 3356 and 6074 write a new ack, so a refused, cancelled or expired renewal leaves the old one in place.

The cover question has one function, `ackCovers`, and the delete's check (`provenanceRefusal`, 4166) now uses it too. Two `npmAck !== null` remain and neither asks that question: 948 decides whether the registry read for the session length is needed at all, and 3550 is the status output ("recorded").

`remainingReservations` keeps "no read made" (`undefined`: the ack counts as recorded) apart from "read failed" (`null`: counts as not covering). A failed read makes the continuation about 22 minutes longer with the default limits. It could only refuse a continuation if root had set `maxSeconds` so low that a chain without an ack is refused as well.

## 2. The texts

- **Single delete (5792, 5831) and single ack (6014):** right. The chain isn't halted, so no resume is named. `voidAndRefuse` adds " The reservation is voided." after one full stop. No double stop, nothing printed twice.
- **Batch delete draw (2724) and batch ack draw before the mark (2748):** resume is true for both. `bucket4` writes a `batch-refused` halt on the chain for either step, and `resume --after-batch` lifts exactly that kind, whatever the step was.
- **Batch ack draw after the mark (3330):** the item is used up but the chain is not halted, so leaving resume out is right.
- **Session:** a session that ran out needs no continuation for the single way: a pending ack or delete reservation keeps it alive again. A session that was closed does, and the next reserve says so itself ("Open a continuation session first, then reserve again"). A new batch draw does need a live session, and its own refusal says that. Nothing is missing in the new texts.
- **Later refusals on the halted chain** repeat the halt's reason, so they also name the resume.

Small, none blocks the merge:

- **L1, order in the batch text.** It reads "Reserve a new npm_ack … . Root clears that halt first: … . The item is dropped and its chain is halted batch-refused". "That halt" comes before the halt is mentioned, and the reserve before the resume. Every statement is true. "Its chain is halted now, so root first runs …; then reserve …" would read better. The full stop directly after `--after-batch` is also easy to copy along with the command.
- **L2, docs.** "If a `batch_draw` of a delete or an `npm_ack` refused for this, it also halted the chain" isn't true for the refusal after the mark (3330). "If the refusal says the chain is halted" would cover both.
- **L3, no ack at all:** "no recorded npm_ack — ack it before the delete. Reserve a new npm_ack …" says the same thing twice, and "new" is odd where there was none.

## 3. "Batch approval skips packages"

**Not a hole.** The approval indeed doesn't read the registry again, but the draw does.

1. The batch reserve reads the registry and refuses a list that leaves a package out.
2. Before giving the code the user sees, per repo, `— packages: …`: exactly the list that would be recorded.
3. A package is published. The approval doesn't notice, and the code is used.
4. The draw reads the registry before it marks the item (2748). The list is short: the item is dropped, the chain is halted, no ack is written. A package that appears between that read and the next one is caught at 3330.
5. If it appears later still, the recorded ack is short and the delete's own check refuses.

So no package is acknowledged that the user didn't see. The cost is a used code and a resume by root. A read at the approval would only move that refusal earlier; the draw's check would still be needed.

**Related, can be its own issue (not from this change):** a delete reserve, single or batch, reads the provenance but doesn't compare it with the ack. The user sees at most "npm provenance: attested" (batch) or `npmProvenance: true` (single), not that the ack is missing or short. They can give a code for a delete that is certain to be refused, and in a batch that also halts the chain. Comparing at the reserve with the same `provenanceRefusal` would save the code and the resume.

## 4. The delete's approval while an ack is renewed

Still true.

- **Single:** there is one reservation slot, so a delete and an ack can't be pending together. After the renewal the delete is reserved again, and its result is read fresh.
- **Batch:** an approved delete grant can be live while a single `npm_ack` is reserved, because the grant hold only covers the same step. A draw before the new code is accepted sees the old ack and is refused if that is short. A draw after it sees the new ack. The user approved both, the packages through the ack's own code. The draw compares the destruction set again either way.
- The renewal can't make an ack cover less than the registry shows: the new list is checked against a fresh read just before its code is used.

## 5. Rows, mutants, existing lines, docs

**Rows (9), by hand:** all should be green. Imports are complete. The fixtures reach their point: the snapshot has the current format, the session lasts past the two 120 s steps, and the cooldown is over at exactly 120 s (the check is `now < cooldownUntil`). The session length is well above the minimum and below the maximum, so the difference shows.

**Red:** 6 should fail, all as assertions: five `rejects.toThrow` on the old text and one `toBeGreaterThan` on equal lengths. The 3 that pass on the old code are the 3 in `red-pass-ok.txt`.

**Mutants (4):** each old text occurs once and each named row should fail as an assertion. With "any recorded ack allows the delete" the delete succeeds, and `rejects` reports that as an assertion.

**Not covered by a row:** the refusal after the mark (3330) with the new text. Optional; that line itself didn't change.

**Existing lines:** none changed, and none needs to. The rows that match these messages (`scrub-batch` 764 and 1445, `scrub-delete` 677, `scrub-npm-ack-renewal` 74) match a part that is still there, without an end anchor.

**Pod files:** the sums and the patch match the tree. `run-all.sh` names one test file twice, which does no harm.

**Docs:** right apart from L2.

## After L1 to L3: `7a15f91a01eda63b446ee831b50f423159f72747`

**Accepted, no findings.** Only the diff from `10775dd` was read; nothing was run.

- **Texts:** the two halting batch draws say the halt first, then root's resume, then the reservation, and the command is followed by ", then", not a full stop. The single calls and the refusal after the mark name no halt. With no ack the text says once what to do. The docs sentence is true for every refusal.
- **Rows:** 10 now. The new one reaches the refusal after the mark, because the first registry read covers the list and the second does not. By hand 7 fail on the old code as assertions, and the 3 in `red-pass-ok.txt` pass.
- **Existing tests:** no line outside the new file changed, and the messages existing rows match are still there.
- **Pod files:** sum and patch match, each mutant's old text occurs once, and the titles fit.
