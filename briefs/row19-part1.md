# Row 19, first half: the switches GitHub shows nobody are asked once, inside the approval

Read first: common.md; asked-once.md (all of it, accepted); ORDER.md row 19 and the table rows of "one function per question" that name 19; order-review.md C2 (the owner answers the switches by name); by-hand-on-server.md where it names `switch-done`.

**Goal of this half: the question.** The agent asks the owner about these switches in the chat before it asks for the opening, with the direct link of that repo's own page for each. What the owner finds in use is recorded per repo with its value, printed back by name in the opening's approval, and the code of the opening is the answer. The second half (`finish`, status, `switch-done` on the server, manual.md's "put back" list) comes after your review.

**Rules**
1. One table of switches in `switches.ts`: name, page, for which kind of repo or owner it is asked. Text, argument, approval and later the put-back list all come from it. Look first whether `inventory.ts` already holds the entry; then the table points at it instead of repeating the label.
2. The instructions for every agent stand in the call's own help, so that no agent needs to know a document.
3. An opening without an answer for every switch that applies is refused before a code is asked for; the refusal carries the full question with the links, ready to be passed on.
4. "Not in use" needs no repeat for the next repo of the same owner where asked-once.md says so, but is printed with its date.
5. A value the owner types is shown in the approval escaped, never in a refusal, a log, the journal or an error. Section 7 of asked-once.md.
6. New fields of the state have their line in the field tables; an old state loads; an old approval without answers is refused with "reserve again".
7. Batch opening: each repo has its own answers in the same reserve.

Size agreed for the plan: about 190 source, 400 test lines (half of the row).
