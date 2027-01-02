# Row 12, second part: what the switch to private changes, and what is carried over

Read first: common.md; private-first.md in full (its last paragraph wins: every public fork is refused); row12-part1-review.md (both looks); briefs/row12-part1.md; ORDER.md, the lines that name row 12 (also the last ones of the file); 385-8-2a-review.md and 385-8-2b-review.md; the code of the first part: src/scrub/private-first.ts and `ensurePrivate` with its callers.

**Why it's needed.** The first part makes the original private. GitHub then takes settings away or hides them (website, branch protection, rulesets, security switches). The delete compares every setting with the snapshot and stops at each difference, so today no scrub of a public repo gets past its delete. This part makes the broker tell its own change from somebody else's.

**This part**
1. **"Changed by the switch".** Once, right after a proven switch (reads as private, note there): read the rows `inventory.ts` marks as needing a public repo, compare them with `compareSettings`, save each that differs on the chain with the new answer, "couldn't be read" included. Rows without the mark never get in. A crash before the save: the next call reads and saves. An unread that would be better asked again (rate limit, 5xx, no answer) isn't saved: read again next time, and until then the delete says so and refuses before a code.
2. **The delete.** For such a row, the snapshot's value OR the saved reading counts as unchanged; anything else is somebody's change and stops it. That is one place: `settingsStop`. The approval prints them on their own line: `Changed when the repo became private: website (was docs.example.com, now none), rulesets (2 saved, can't be read now).` `unread` needn't name them. Batch and single delete, reserve and use, the same function. An approval saved before the reading was taken anew ends.
3. **A retake (`settings_snapshot`) after the switch** keeps the first snapshot's answers for all rows that need a public repo, everything else is new. The first part does this for branch protection only (`keptProtection`); it becomes one rule for all of them, and `keptProtection`'s rule by pattern stays inside it. Also when the repo was switched by hand between snapshot and retake (`asked` empty): that needs `wasPublic`.
4. **`wasPublic(chain)`:** one function for "was the original public when the scrub began": the snapshot, or the note taken over. service.ts asks it in two places by itself today (`grep -n "private === false"`); all of them use it.
5. **Forks and advisories that fell to zero** through the switch: the delete's list prints the opening's numbers (text in part 4 of the design, "Delete, has it grown?").
6. **A new scrub of a repo still private from an earlier one** (same id): takes over the note and the saved settings that need a public repo; what a private repo doesn't show stands as "could not be read". From which chain: the newest of that repo id with a note; more than one, or a damaged one: say so, take none.
7. **Kept:** `keptUntil` in store.ts keeps an aborted chain with a note and `wasPublic` until a new scrub has taken the note over. (`publish` ends it too, later.)
8. **Recreated repo made private again** before a move back: its rows of branch protection come out of "restored", so they are set again.
9. **Texts:** session_status, session_close, finish, `retire` (part 4 of the design, "A session that ends with nothing moved"), with and without `at`.

**Never here:** `publish`, the copies (wiki, advisories: `copiesBeforePrivate` stays empty), writing a setting back.

**Rules**
- One function per question; name in your plan which existing one answers each: which rows need a public repo, does this setting equal the saved one, was it public, is it private now, which snapshot answer counts.
- "GitHub doesn't show it" after the switch is never "there is none".
- Names from settings are printed as elsewhere: a listed name is hidden except in the approval ("holds a listed name").
- A state without the new fields loads; an older broker that reads a state with them: say in the plan what happens.
- Nothing is read between the write slot and the PATCH that isn't there now.
- Existing tests as in part 1: no line on origin/next changes in the branch; exact lines into scrub-designs/row12-2-test-lines.md.

**Rows:** design part 7, no. 10 (without the copies), 11 without publish, and the second scrub; each crash; a person's change after the switch (stops); a person's change that equals the snapshot; the retake; two switches; batch and single. Mutants: the mark, the "or", the retake's rule, the note's taking over, "again later" taken as an answer.

Size: 260 source, 340 tests. Plan first, at most 60 lines, with the saved fields, the texts word for word and what is read when.
