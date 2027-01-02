# Review: #536 piece 3, the words' file

Commit `60bbb8e7cc3c419287d6970775e991dbe30e5b0b` on `eddacd3a818e8dec6afd24ddfa69a56c9989c031`, both commits signed. By reading only, nothing run. **M** = must fix, **S** = should, **N** = note. I wrote the design, not the code.

While I read, the branch moved to `ac6e32c5fb56f58a34af7addbc353e9be8a2cfc2`, a merge of the base line. It changes none of the lines this review is about; the merge itself wasn't reviewed.

**Result: not ready. Two must-fixes, both in `takeWords`; the file, its modes and the clean-up are sound.**

## Must fix

**M1. "A delete was sent" is asked with the wrong function.** `takeWords` uses `deleteWentUnanswered(chain)`, which is true for any entry in `deleteSent`. A new chain takes such entries over from ended chains of the same repo (`takenOverDeletes`, `service.ts` 6289), before it has sent a delete itself. On such a chain:

- Another list replaces an unapproved one, but `withoutDeleteApprovals` is skipped. A waiting delete reservation, whose approval printed the old list, stands.
- An approved list of a batch can't be replaced before the draw: it is refused, or becomes a proposal.

The first also happens without taken-over entries: own delete unanswered, no approved list, a further try reserved, then another list. A code that is being used doesn't refuse the change there either. Piece 8's comparison of ids would catch it later, but the design wants both, and this piece says it does.

Fix: one function for "this chain's own delete was sent" (`delete.attempted !== null` with an unanswered entry, or confirmed). And call `withoutDeleteApprovals` whenever the chain's own list is replaced and the delete isn't confirmed, not only before one was sent.
Rows: `deleteSent` taken over, `attempted: null`, reservation waiting, other list: void. The same with `spentAt`: refused. An own unanswered delete without an approved list, reservation for a further try: void.

**M2. Nothing says which list is in force.** After an own delete `words` can now hold a list nobody approved (the open point). Every later piece would have to remember to look at `approved`. Add `wordsInForce(chain)` here, with a row for each state: none sent, sent before the delete, approved, approved with a proposal, sent after the delete without approval (gives none).

## The open point: decided

**The builder's form stays.** A list sent after the delete, on a chain without an approved one, is the chain's own list with `approved: null`, not `proposed`. It isn't in force until a code approves it. Reason: a proposal protects an approved list from getting shorter, and here there is none; the approval prints the list in full. A proposal alone would be a second form for the same thing. The parser should then refuse `proposed` beside `approved: null`, which can't come about. Written into [536.md](536.md), part 1.

## Should fix

- **S1. A proposal can't be taken back.** Sending the approved list again returns early (`same(current)`) and leaves `proposed`. The next continuation would approve it, and a waiting proposal stops `publish`. Drop it in that case. My design didn't say so; it does now.
- **S2. The reason of an empty list isn't compared.** `listPrint` covers only the words, so `words: []` with another reason returns the old one, and after a lost file any reason is taken back as the approved one. The approval prints the reason, so put it into the fingerprint. Also new in the design.
- **S3. An approved file is lost while a proposal's file is there.** Sending the proposal's list returns as if all were well, though the approved list is still missing. Refuse with the text for a lost list.
- **S4. One file that can't be removed stops the clean-up of all others,** because the `try` is around the loop. Put it around each file. It also removes whatever lies in `words/`; with a custom `otp.statePath` that folder may be somebody else's. Take only names of the store's own form, its `.tmp` files included. The test's file `not-yet-named` then needs such a name.

## Checked and right

- **No word leaks.** None in the state, `.bak`, error texts or log lines; `JSON.parse`'s text is dropped; file names hold only a hash and ids. The refusals name no word and no position. `LimitCORE=0` is set.
- **Modes and owner.** Folder 0700, file 0600, written by the broker's account; root only removes. A folder that already exists isn't corrected; the archive's is (`ensureStoreDirs`). N, since the state folder is 0700.
- **Every ending.** `finish` and `abort` through `writeState`; `retire`, `reset` and `import` through `writeScrubFile`, which is root's only writer; at start through `setup.ts`. All under the state's lock and only after the save landed. An unreadable state removes nothing. A `.bak` brought back later finds its list gone and asks for it again, as designed.
- **Crash between the two writes:** the new file is named by nothing and goes at the next save or start; the old list stands.
- **An approved list is fixed:** a lost or changed file is taken back only word for word, under the same id. Order doesn't matter.
- **One function per question:** `scrubKey` is shared with the archive, `withoutDeleteApprovals` got a reason instead of a copy.

## Notes

- **N1.** Rows the design names and the tests don't have: the clean-up at the daemon's start through `setup.ts`, and `import` with the file gone through root's command. `LimitCORE=0` has no row.
- **N2.** If the chain isn't in the state any more, `takeWords` saves nothing on it but returns the new list. It should refuse; `sameChain` finds it.
- **N3.** The comment above `withoutDeleteApprovals` has a line far over the others' width.

## Second look

Head `789692d35094dc9dec70f62ae36b2e3f5b8d1b17`, two signed commits on `ac6e32c5`. By reading only; nothing was run.

**Result: the code is accepted at that SHA, no must-fix in it. One test row is still needed before the piece is ready (below).** M1, M2, S1–S4, N2 and N3 are done as asked.

### What was checked in particular

- **A waiting delete approval can't survive a changed list.** The list in force stays the same in three cases: the same list again, a proposal taken back, a lost file restored word for word. An approved list after the chain's own delete also stays in force; the new one is only a proposal. Every other list goes through `withoutDeleteApprovals` as long as the delete isn't confirmed, also beside a delete taken over from an ended chain and after an own delete without an approved list. A code already in use refuses the list. After the confirmation no delete can wait.
- **Nothing else decides which list is in force.** `chain.words` is read only by the parser and in `words-store.ts`. `wordsInForce` has no caller in `src` yet; the pieces that search, print and publish have to use it.
- **Older saved states can't meet the new refusal.** `words` exists only on this branch, in no tag and no remote branch, and the earlier commit wrote `proposed` only beside an approved list. A state without `words` reads as before. The changed fingerprint affects nobody for the same reason. The piece that approves a proposal must drop `proposed` in the same save.
- **No name gets out.** The refusals are fixed texts, the clean-up logs only an errno code, and the text of a JSON error is dropped. File-system errors carry a path of hash and ids.

### Needed before it is ready (test only)

- **The clean-up at the daemon's start.** `store.dropUnusedWords()` in `setup.ts` is one line that no row in the words tests covers: they call the store's method directly. It is what removes a list a crash left behind when no save follows. The row: an unnamed file of the store's own form in `words/`, start through `setup.ts`, the file is gone and the named one stays. It must be red with that line taken out.

The row for `import` through root's command with the file gone can wait for the piece with the daemon rows: `writeScrubFile`'s clean-up and the lost list each have rows here.

### Notes, nothing to do now

- `takeWords` also accepts a chain that is finished or aborted; the save's own clean-up then removes the file at once while the state names it. The caller needs an unfinished chain, so check that where the call is added.
- An own refused delete beside one taken over counts as sent. That is the strict side.

### What the pods still have to prove

1. `tests/scrub-words-store.test.vitest.mts` green at the head, its new rows red at `93492980`.
2. The start row green, and red without the line in `setup.ts`.
3. The neighbours green: state parser, state lock, saving again, archive names, `restore`, `reset`, `import`, `retire`, and the `scrub-start-*` files.
4. `build:ci` (lint, format, types). Then the full suite in CI.
