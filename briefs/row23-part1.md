# Row 23, first half: the agent settles a halt under the owner's code

Read first: common.md; settle.md (all of it; its last section "Left for row 23 by row 21" is part of this row); ORDER.md row 23; smaller.md A2; stops.md (how a stop is added); by-hand-on-server.md where it names halts.

**Goal.** After a halt the agent goes on under a code: `reserve` takes `settle` for halts, the approval prints what happened and what the settling changes, the code of the opening settles it, `scrub resume` as root stays and uses the very same rules. This half is halts only; waives are the second half.

**Rules**
1. One decision: whether a halt may be settled, by whom, and what is set, is answered in `settle.ts` for both ways. First move what row 21 left (heldRefusal, requireOffOwnerList, the order of waive's checks; `skippable` and `waivableByPerson` as one function with `by`; `byPerson` for the four places), in a commit of its own that changes no behaviour, with a table test that compares old and new form.
2. What the approval printed is what the code settles: worked out again and compared before the code counts. Changed facts end the approval as everywhere else. A failed read keeps it.
3. A halt that only root may settle says so in one sentence and names root's command, quoted as `shellQuote` does.
4. A step under way, or a move or delete without an answer from GitHub, refuses it as every other action.
5. The settling and the use of the code end in the same save.

Size agreed for the plan: about 190 source, 430 test lines, the move included.
