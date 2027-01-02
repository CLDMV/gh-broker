# Row 14 (#536, piece 5): the search right before a move back

Read first: common.md; 536.md in full, above all parts 3 and 4 and "Pieces" 5 with its rows; 517.md (the order of a locked issue's move); 536-search-review.md, 536-search-finish-review.md; ORDER.md notes that name 536, 517 or `moveRequest`; the code: `moveRequest` and its `prepare`, `lastLook`, `ensurePrivate`, `src/scrub/search.ts`, `history.ts`, `words-store.ts`, `moves.ts` (`openMoves`, `confirmMove`), `lockDue`/`payLocks`.

**The owner's rule:** an issue, comment or title is never reported as clean while its history still shows an old value. A hit means the issue is written again, not moved.

**This piece**
1. Before every request that moves an issue INTO the recreated repo (first request, repeat, a later call for an open move): the issue is read afresh and searched for the chain's list. Only `clear` lets it move. Moves out and `abort` never search and need no list.
2. The order of part 4, seven steps. It was written before private-first: look at where `ensurePrivate` (before the slots) and the last look (after them) stand now, and put the search where nothing waits after the slots are taken. The plan shows the final order as a table: step, what is read, what is saved, what is given back when it fails there.
3. One function for "does this move go into the recreated repo": used by the search, `whichRepo` and the privacy look's wording. `whichRepo` in private-first.ts is there already: use or extend that one.
4. Not clear: a refusal of our own without a status. Claim, budget, slots back; the open move's earlier time back; #517's debt stays. Texts: for a hit, that the issue is rebuilt (`issue_rebuild`), by number and number of words, never the word; for `unreadable`, what couldn't be read; for "try again", when. An open move with a hit stays open, with the ways out of part 4.
5. One save under the store's lock before the request, with the chain read again: session, halt, still the same list id. Then the entry and the debt.
6. A list that is only proposed or whose file is gone: refuse, with the words `issue_search` uses for it (one function, `savedList`). A chain without any list moves as today until piece 8 (say so in a comment there; ORDER.md row 27 has it).
7. docs/scrub.md gets back the sentence that an issue is read again right before it moves back.

**Never here:** `settle.rebuild` (row 25), the writes' door (16), the approval's binding (27).

**Rules:** one function per question: is this issue clear, which list counts, may it move, where does it go. A search costs no budget. No listed word in a refusal, the audit, the journal, the state. Rate limit: the search before a move stops at the same floor `issue_search` has, and says when to go on; or say in the plan why not.

**Rows:** those of piece 5 in 536.md, each step's failure with everything given back, a locked issue, a locked issue whose lock appears between, two calls at once, a new list during the search, a halt during the search, the repeat of an open move, `abort` with a hit, a chain without a list, crash between the save and the request. Mutants for the order and for each thing given back. Existing lines on origin/next: none changes in the branch; exact lines into scrub-designs/row14-test-lines.md.

Size: 130 source, 280 tests. Plan first, at most 60 lines, texts word for word.
