# Row 12, second part: review of the source at 9c85e537

Verdict: **not accepted yet.** Seven musts, most of them one to five lines. The build is sound: the mark comes from the inventory alone, `settingsStop` is the one place, and an answer that should be asked again is never saved. Read only, nothing was run. Line numbers are those of 9c85e537. The builder's next commit 34c8891a was compared too: none of the musts is fixed there, and M1 reaches further with it.

## Musts

**M1. A setting the snapshot couldn't read and that can be read after the switch stops the delete for good.** `saved-settings.ts` 157 (`changedIds`), 344 (`namedRefusal`), `private-first.ts` 96 (`withKept`).
- Example: the token lacks the right to Pages at the opening, so the snapshot has `pages.site: unread`. The repo becomes private, `has_pages` is false, and the answer is now "none".
- `switchedRows` leaves the row out (rightly). `changedIds` sees "unread" against "none" and refuses: "changed since the snapshot. Run settings_snapshot".
- The retake keeps the saved "unread", because `asked` is set and the reading isn't public. Same refusal again, every time.
- `unread: ["pages.site"]` is refused too: "names a setting that was read; leave it out". A new scrub takes the "unread" over with the rest.
- The broker's own advice leads there: `gapRefusal` says "Grant the scrub PAT … and call again". Once the right is granted, the marked setting is readable and the delete is stuck. The same for a ruleset or branch protection named as unread at the opening.
- The only way out is to make the repo public by hand and retake, which no text says.
- In 34c8891a the chains where nothing was taken over get `asked` as well. There every marked row starts as unread, so a ruleset somebody adds later ends in the same loop.

Fix, two halves:
1. `withKept`: a saved answer with a gap gives way to any new one that holds something, in private too. Only "none" and "not available" don't replace it.
2. `settingsStop`: a marked row the snapshot has no answer of, and that holds nothing now, is no change in any chain that was public, not only where `kept.why` is set. The approval lists it under "Never read, and gone after the delete if there was any". That is `hiddenRows` with the condition "has a gap" for these chains, and the `why` condition goes.

**M2. While the repo is public, the delete waits for a reading that can't be made.** `stops.ts` 137.
- `asked` alone is enough for the refusal, whatever the repo is now. `noteAsked` has dropped `switched` before the request. If GitHub refuses the second switch, or the owner made the repo public after a takeover, the repo is public, and `readSwitched` returns at its look.
- The text says "Run settings_snapshot". That saves a snapshot, makes no reading, and the delete says the same again.
- Fix: ask only whether the repo is private now and was public. For a public repo the plain comparison with the snapshot is right, because everything shows. `isPrivate === undefined` counts as private.
- After a delete was sent, the same refusal names `retire`. A further session's opening makes the reading, so that is the way to name there.

**M3. A reading saved later doesn't end an approval given before it.** `service.ts` 5084 (`readSwitched`).
- `noteAsked` and the retake end the delete's approval, `readSwitched` doesn't. A delete can be approved while the repo is still public (a repo without issues, whose switch wasn't made). Somebody then makes it private by hand, and the next move or further session saves the reading. The use compares against it and passes. The approval never printed what was lost.
- Narrow, but M2's fix widens it. Fix: `withoutDeleteApprovals` in the same save when the reading holds at least one row.

**M4. "Changed when the repo became private" isn't true for every reading.** `private-first.ts` 164.
- A person's change passes as the switch's in four ways: a retake after the change (the delete's own refusal asks for that retake), a takeover (everything since the earlier scrub, maybe weeks), a switch by hand with the reading at the next call, and a reading that failed and was made later.
- The design allows a new reading, and the approval prints the rows, so no change is lost silently. The sentence still tells the owner the broker did it.
- Fix, text only: `Different since the repo became private (read <time>): …. A change somebody made in between is in this list too.` The comment above `readSwitched` ("Only right after a switch, an opening or a retake") isn't true either: any move makes a missing reading.

**M5. Environments and merge settings somebody changes after the switch are lost without a word.** `private-first.ts` 96, last lines.
- The retake puts the old `environments` and `merge` back as a whole. No delete check compares kinds, only settings. An environment or an environment variable added after the switch isn't in the new snapshot, isn't restored, and nobody is told. Until now a retake picked it up.
- The comment "A change GitHub does show is what `switchedList` prints" is wrong for kinds.
- Fix: keep the rule, and name the difference. `settings_snapshot` already has `skip(…)` with its result field and the line for manual.md. A marked kind that differs from the reading goes through it: what the private repo shows and the kept copy lacks.

**M6. Two rows that depend on environments have no mark.** `inventory.ts` 311 (`rules.environment-apps`) and 315 (`rules.environment-pins`).
- `rules.environments` is marked `plan`. The read of the Apps' rules first lists the environments, so it changes whenever they do. Without the mark the delete refuses it as somebody's change, the retake overwrites the saved rules with the private reading, and the next approval no longer names them. Neither is written back, so the approval is the only place the owner sees them.
- Fix: `repo: "plan"` on both. Whether GitHub hides pins as well isn't documented as far as I know. The mark does no harm if it doesn't.

**M7. After a takeover the approval says there are no advisories.** `private-first.ts` 131 and 164, `inventory.ts` `advisories`.
- `lostToSwitch` takes the numbers from the chain's own `destructionSet`. For a takeover the repo was private when that was read, so forks and advisories are 0 and no line appears. The table goes further: for a private repo an empty list counts as "there is none".
- Fix: `kept` carries the two numbers of the earlier chain (its own, or those it took over). Where nothing was taken over, "Security advisories" joins the "Never read" line.

## Shoulds

- **S1. Who is meant is lost without being named.** `stops.ts` 143. A gap equal to the switch's reading is left out. That is right for "can't be read" when the snapshot has the value. It is wrong for a rule that names somebody GitHub doesn't name, if the snapshot didn't have the name either: the approval prints only a number. Leave a gap out only where the snapshot's answer has none (`gapOf`). `switchedRows` asks `notRead`, which doesn't see this kind.
- **S2.** `sameReading` (138) compares only `why`. "Nothing listed" and "there is one, and it can't be read" (`found`) are both `unsure`, so protection added after the switch passes. Compare `found` as well.
- **S3. A failed save at an opening throws after the code.** `service.ts` 5191: without `approved`, `readSwitched` runs outside the `try`. The session is open and the caller gets an error. Cut 1 removes this branch.
- **S4. An opening while the repo is public leaves older notes standing.** Both callers use `takeOver` only for a private repo. If the owner made the repo public again, the old note is kept forever, and a later opening in private can take its outdated settings. Mark all notes of that repo as passed at every opening, take from them only when it is private.
- **S5. A repo switched by hand isn't taken over.** `takeOver` asks for `asked`. An aborted chain whose snapshot was read in public, and which somebody made private by hand, is skipped, and the new scrub names nothing as unread. Filter with `wasPublic(chain)`. Leave `keptUntil` on `asked`, or every aborted scrub of a public repo is kept forever.
- **S6.** `unshown` turns only empty and null into unread. `code-scanning` and `code-quality` answer `{state: "not-configured"}`, which stays "read", so the approval doesn't list them. Treat that state as nothing, in `holdsNothing`.
- **S7. `retire` contradicts itself.** `cli/scrub.ts` 1402: "It reads as public now. Make it public again at …". Print the link only when it doesn't read as public. With `at` set it doesn't look at all, though the owner may have made the repo public since. Always look.
- **S8.** "1 public forks", "1 security advisories". For a note that was taken over, "The scrub made this repo private" should be "An earlier scrub".
- **S9.** Item 8 of the brief (branch protection out of "restored") isn't in the diff. This version never writes branch protection, so there is nothing to take out. Say so in the commit or the plan, so that it isn't looked for later.

## The questions

1. **A person's change:** only in the four ways of M4, always printed, except M5 (not printed) and S2.
2. **Lost and not named:** M3, M5, M6, M7, S1, S6. A row unread both before and after has to be named, which is right.
3. **Stuck:** M1 and M2. The other refusals lead on.
4. **"Ask again" saved as an answer:** no. `readSettings` throws at a limit, a 401, a 408, a 5xx and no answer, and `readSwitched` then saves nothing.
5. **Takeover:** by id, only from chains that are over, and in the one save that creates the chain, single and batch. A repo that was public in between: S4. A state without the fields loads. An older broker keeps `switched` and drops `kept` and `passed`. No release has written `private` yet, so that only concerns test installs.
6. **`wasPublic`** is right in all its uses. `keptUntil` never drops the only copy of a switch the broker made. Too long: S4.
7. **Cost:** none once the reading is there. While it is missing, each move reads all settings again, and a failed read doesn't block the move. A halted chain or a failed save does, which is right before a move. Nothing new stands between the write slot and the PATCH apart from the changed save in `noteAsked`.
8. **Texts:** M2, M4, S7, S8. The website's address is the only name printed, and it is marked.

## Cuts

1. **The second reading after a retake or an opening of a private repo** (about 10 lines, and S3 with it). `recordSnapshot` holds both sides already: the kept answers and the reading just made. Where `read.kinds.meta.private === true` and the chain was public, it can set `switched: { at: takenAt, settings: switchedRows(settings, read.settings) }` itself. That saves reading all settings a second time, closes the gap between the two readings, and a retake can't end without one. `readSwitched` then stays only in `ensurePrivate`. The branch without `approved` in `switchAtOpen` goes: after a switch by hand, the retake that the refusal names does it.
2. **`takeOver` twice in the single open** (5478 and `mark`, about 6 lines): two calls with the same condition written twice. Call it once, keep its `scrubs`, and build `record` from them.
3. **`shownPrivate` in `status.ts`** (4 lines): `session_close` does the same around `unmovedNote`. Spread one of them in both places.
4. **`withKept`** has five conditions in a row. With M1 it becomes one rule per row: which of two answers counts, given `readPublic`. As one small function it also covers what `keptProtection` does before its rule by pattern.
5. `hiddenRows` gives id and label, and each caller uses one of them. Return ids and use `labelOf`, which 34c8891a exports.

`textOf`, `gapOf`, `repoPrivacy` and `withSnapshot` are used, not copied. `switchedRows` beside `compareSettings` is justified: the latter leaves out what can't be read, and that has to be saved here.

## What the tests must prove

- **M1:** snapshot unread, then "none" after the switch: reserve and use go on, and the approval lists the row. The same with a value after the switch: one retake, then it goes on. The present row covers only "still unread".
- **M2:** `asked` set, repo public, no reading: the delete compares as usual. Second switch refused by GitHub with an issue in holding: the text names a way that works, and the test takes that way to the end.
- **M3:** batch and single: approved in public, private by hand, a move saves the reading, the use refuses.
- **M4:** change after the switch, refusal, retake, reserve: the row is in the approval, under the new sentence.
- **M5:** an environment added after the switch is named by the retake, and the saved ones stay.
- **M6:** an App's rule saved in public is still in the approval after switch and retake.
- **M7:** second scrub of a repo that had advisories: the number is in the approval.
- **Order:** retake then switch, switch then retake, switch, retake, second switch: the first public answers survive in all three.
- **A crash** between the PATCH and the save of the reading, and between the reading and its save: the next call reads, and the delete refuses until then.
- **The mark:** a test over the whole inventory that every row whose read lists environments has the mark `rules.environments` has. Otherwise the next such row repeats M6.

## To be confirmed on GitHub

What a private repo of the owner's plan answers for environments, their Apps' rules and pins (M6), and whether `code-quality` and `code-scanning` say "not-configured" there or refuse (S6). The code should hold either way.
