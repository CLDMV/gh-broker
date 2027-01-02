# Row 19, second half: review of 9f2a5107 (from 42297bac)

By reading only, nothing was run. Head checked at the end: 9f2a51070f213910451404d96e79d1672fb0e24d, clean, four signed commits.

**Verdict: not yet. Three things first (M1 to M3); the rest is a list that needs no second round.** No value leaks outside an approval that I could find, and no tick lands on a wrong repo. Nothing here concerns released code.

## Must fix

### M1. Delete answers are lost after the code, and nobody is told

`src/scrub/service.ts` 4492 and 4502 (saved in `sendDelete`), 3460 (batch: only the owner's part at the approve), 8398 and 4673 (handed on).

The design says it the other way (asked-once.md, section 5): "What was passed with a delete is saved with the delete's code, for the owner as well as the repo."

- **Single.** The chain has `lfs` in use. The owner says "no repo uses it" and gives a value for `wiki`; the approval prints both, the code is accepted. Then a last read fails or a package appears, `voidAndRefuse` clears the reservation, and both answers are gone. The refusal, the docs' "saved when the delete is sent" and the help don't say "pass them again". The next approval prints the old `lfs` value as if the owner still said so, and `wiki` as "You weren't asked about these". The second is noticed. The first is not: it prints no `changed from`, because nothing changes.
- **Batch, worse.** `batch_approve` saves the owner's "unused" and the draw saves the chain's part. If the item is dropped, the owner's memory says no repo uses `lfs` and the chain says this one does. The next delete takes the chain's `used`, and `keptOwners` then removes the owner's newer answer. An answer that was approved with a code is undone without a word.

**Fix:** save where the code is used, as the opening does.
- Single: in the section after `useApproval` returns, one write with `keptOwners` and `keptChain` on the chain.
- Batch: in the write of `batch_approve`, on each item's chain. For a delete the chains exist already.
- Then `sendDelete` needs no `switches`: its parameter, 4492, 4502 and both hand-overs (4673, 8398) go.
- A refused send then leaves the new answers, and the next approval prints them.
- docs/scrub.md 231: "saved with the code".

### M2. `finish` doesn't name the open ones first

`src/scrub/service.ts` 10677-10690. The brief decided it: "`finish` names open ones first in its answer". `putBack` stands after `finished`, `phase` and `settings`, so the agent reads "finished" and may stop there.

**Fix:** put `putBack` at the top of the result. With row 8 2b there are then two hand-work lists in one answer. They answer different questions (what the broker compared; what only the owner knows), so two keys are right, but they should stand together: `putBack`, then `settings`, then `finished`. Whichever of the two branches lands second does this.

### M3. The rows don't prove questions 1 and 3

`tests/scrub-switches-done.test.vitest.mts`. Missing, each a short row:

1. Delete with new answers, code accepted, last read refuses: the chain and the owner hold the new answers, and the next reserve prints them. Red today. The same for a batch item that is dropped at its draw.
2. A chain with a word list that hits a value, `finish`, then `session_status`: the list's file is gone, the line still says "holds a listed name", and the value that isn't listed is still shown. Today no row reaches `listed` at all: take 10696 out and the whole file stays green.
3. The same chain with the list's file removed before `finish`: every value hidden, `finish` goes through.
4. `repo_create` with a listed value: `manual.md` has the line without it.
5. `manual.md` can't be written: the journal has "(value not logged)" and not the value (row 7 of the design).
6. Root's `switch-done` while a call is marked as running: refused, nothing saved.
7. The delete's approval with two scrubs of one repo under two keys: the agent's tick goes to its own chain, root's to the newest.

## The six questions

1. **Lost or changed answers:** M1. Otherwise only S1 and S2.
2. **The tick:** right.
   - The chain is the newest that has a new repo, by its first session. A chain in progress whose create isn't confirmed is passed over, and the finished one beside it gets the tick; the approval's old value isn't touched.
   - An agent needs both its key and to be the chain's agent.
   - Root's command goes through `saveWithLine`, which refuses while a call runs, under the lock.
   - Retired chains count, against the design's "newest that isn't aborted". I would keep the code: `session_status` lists a retired chain whose new repo exists, and what is listed must be tickable. Correct the design's sentence.
3. **Listed values:** none found outside approvals.
   - `finish` notes the names in the same write that ends the chain, and the list's file is removed only after that write. A crash before it leaves chain and file, a crash after it leaves the note.
   - If the file is lost or damaged, or root retired the chain, every value is hidden. A `reset` drops the chain with its values.
   - The one place that can't follow: `manual.md` is written at the create. A word approved after that isn't taken out of it. The file is root's and the broker's only, so a sentence in the docs is enough.
4. **One function per question:** yes for `putBack`, `tickSwitch` and `listedNames`. One small copy, see the cuts. For the two lists in `finish` see M2.
5. **Old states:** fine. A chain without the field parses, shows "You weren't asked", and can finish.
6. **The rows:** M3.

## Small things (no second round)

- **S1. The list goes into manual.md again at each retry.** service.ts 8885: `provenCreate` runs again for a repo already proven (`adoptOrCreate`, the recovery after a failed quieting or description), and queues the whole list each time. Queue it only when `scope2.chain.create.confirmed === null`.
- **S2. An old chain answer beats a newer one of the owner.** switches.ts `resolveSwitches`/`keptOwners`. Repo A was opened with `lfs` "not sure". Later, at repo B, the owner says no repo uses it. A's delete with no new answers prints "Not sure" for A and its save removes the owner's newer "unused". It only leads to one more question, so it is small. Fix: let only what was given in this reserve end the owner's memory, not what came from the chain.
- **S3. A sentence that can be untrue.** `unused` kept on the chain is printed as "in every repo of X, as you said on ..." also after the owner said that another repo uses it. Where the owner's memory no longer has the name, print it under "As in a new repo, here".
- **S4. A batch refusal about something nobody passed.** `switchClash` says `"switches" says lfs is not sure in A` when that came from A's chain. Say "is saved as" there, and that an answer for A settles it.
- **S5. "It stands in the approval of the opening"** (`LISTED`, `UNREAD`, docs 233) is untrue for a value given with the delete. "It stands in the approval it was given in".
- **S6. A retired chain loses all its values from the list,** not only the listed ones, because only `finish` notes the names. Safe, but the reason shown ("can't be read") is odd. Noting them in root's retire too would do.
- **S7. Only a replaced `used` is printed as changed.** "Not sure" to "not here" shows only the new state. Fine, but docs 231 could say so; it already names `used`.
- **S8. The tick's answer** doesn't say which scrub. With two scrubs of one repo add the scrub id.
- **S9. Two things called `putBack` in service.ts:** the import and the private method that puts a grant's item back (4479, 4707). Rename the import, e.g. `putBackList`.

## Cuts

| Place | What | Lines |
| --- | --- | --- |
| service.ts 4348, 4492, 4502, 4673, 8398 | the `switches` way through `sendDelete`, gone with M1 (the two saves cost about as much) | about -6, +8 |
| switches.ts `switchLines` and `putBack` | the "You weren't asked" line with its links is built twice; one `unaskedLine(repo, open)` | about -4 |

The count is reasonable for what it does; I see no larger cut.
