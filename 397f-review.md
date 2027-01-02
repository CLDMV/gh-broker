# #397 part F (texts, #399 and #378): review

`fix/scrub-texts` at `2a7578480c6ef92f72a6f31b38dbd5e28c9b0d26`, on 419f0e0. By reading only, no tests run.

**Not accepted yet. Two small must-fixes.**

## Must-fix

1. **The archive's day (`archiveNotice`, `store.ts`).** The day is the UTC one, and the line doesn't say so. West of UTC the archive can go on the local evening before the day named: 22 January UTC starts at 16:00 on the 21st in Pacific time. The docs say "(UTC)"; the line, the only warning before the copy is gone, doesn't. An archive also exists only when `holding_delete` wrote one, that is for rebuilt issues. After a chain that only transferred issues back, the line announces an archive that isn't there, and the command it names fails. One change covers both: `The archive, if there is one, is deleted on 2027-01-22 (UTC). Copy it first if you need it: …`.
2. **An empty node id can still be recorded, in `issue_rebuild` (8853).** It has the same second read the placeholder had: when that read finds nothing, `""` goes into `rebuilt`, and `comment_rebuild` then refuses with "is not one this chain rebuilt". `preCheckNumber` now returns the issue, so the rebuild can take its id the same way. Add a row like the placeholder's.

## 1. Write guard

- It refuses exactly what it refused before. Only the text after the reason changed, and one reason lost its repo.
- No refusal lists other chains. Two still name a repo the caller gave only by id: the child of a sub-issue and the node of a comment or thread. That is the repo of the caller's own target, and the reason would make no sense without it.

## 2. The highest number

- **Callers:** the single open, the batch open's draw, and the last check before a delete. All take the higher number. The walk's end, the placeholder bound and `resume` use the saved number, so they follow.
- **Errors:** a failed request, a GraphQL error, no repository, no list and a row without a number are all errors. Only an empty list is none.
- **Newest discussion deleted or transferred:** its number isn't seen, as with a deleted newest issue. A new issue can then take it. Same limit as before.
- **Too few placeholders in the budget:** the action refuses at zero and a further session buys more. The docs now say so.
- **Discussions turned off:** no text or comment claims what GitHub answers. An empty list counts as none, an error stops the open with its reason.
- **Chains opened before this change** have the lower number saved, and the delete's last check would refuse them each time. They also have a snapshot in the older format, so the delete reserve turns them away before a code is asked for, provided both changes ship together.
- **Own issue, not this branch:** a pull request, and now also a discussion, opened between the open and the delete reserve passes the reserve and is refused only at the last check, after the code. Every new reserve ends the same way, until `abort`. The text says "since the reserve", but the number is from the open. The reserve should compare it before asking for a code.

## 3. `keptUntil`

- The sweep keeps and deletes the same chains at the same moment: `now <= at + 30 days` is the old condition turned round. A missing or unreadable stamp and an aborted chain with issues in holding are kept, as before.
- The sweep runs with a scrub call, so the archive can stay longer than the day named, never shorter.
- The line in `manual.md`, the answer of `finish` and that of `retire` use the same function. A chain that is kept gets no date.

## 4. `preCheckNumber`

It returns `false` or an object, so the three truthiness checks work as before. For the empty id see must-fix 2.

## 5. `sentence()`

- Used at all six places where a fixed sentence follows a reason. A failed void in `voidAndRefuse` adds nothing after the message, so it needs no stop there.
- A text cut with "…" at its end gets "….", a quoted command gets its full stop after the quote. Both read fine. No reason ends in a colon.
- A text ending in `."` would get a second stop. None does today.

## 6. npm provenance

- True with and without a root `package.json`: without one it says none, and the rule about the other packages still holds. Single and batch use one function, and the rule stands once, before the end of the list.
- #378 asks for the summary and the docs. Both are done, so `Resolves #378` is right. #399 has more points, so `Refs` is right.

## 7. Lines, rows, mutants, docs, files

- **Existing lines:** the two changed and the three added are exactly those in `397-test-lines.md`. Texts that other tests look for (`npm provenance: none [`, the end marker, three lines for an open and an ack) still match.
- **Rows:** green by hand; those for new behaviour are red on the old source.
- **Mutants:** all fourteen apply, and each has a row that fails.
- **Docs:** right, the moment of the lock and of its release included.
- **Pod files:** `head.sum` and `src.patch` match.
- **Commits:** signed, conventional, neutral.

## Small, not required

- In `reservations.ts` the comment for `batchResultLines` now stands above `rootProvenance`. Move the two new constants above it.

---

# Second look: `65a6cdf2dd5c963ffbe765f7ee1ed8fb46edc8c5`

By reading only, nothing was run. Read: `2a75784..65a6cdf`.

**Accepted.**

- **Must-fix 1:** done. The line says "if there is one" and "(UTC)".
- **Must-fix 2:** done. `issue_rebuild` takes the node id from the pre-check's own answer, as `placeholder_create` does. An adopted issue always has its id.
- **The new row:** traced through every check before the pre-check, the marker, the time and the author. Green on the new source, red with the id left out.
- **`sentence()`:** a text cut with "…" gets no second stop, with a row and a mutant.
- **The comment** for `batchResultLines` is back in its place.
- **Mutants:** the two for the ids each change only their own place. The third applies too.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral.
