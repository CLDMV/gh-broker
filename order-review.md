# ORDER.md: what could go or shrink

By reading only. **Every number is my estimate, source / test,** except the first line (ORDER's own) and the sizes in the third group (from the plan). Nothing is cut here.

**Together 1,275 / 1,825:** same result 1,050 / 1,375, beyond the decision 225 / 450. Of that, 200 / 180 is only counted twice, so 1,075 / 1,645 is work saved. The plan would be about 9,755 / 13,170.

The plan counts added lines only. 387, 420 and settle also remove or move well over 1,000, so the code grows by less than the total says.

| Row | What could go or shrink | Why the result stays the same, or what is lost | Saved |
| --- | --- | --- | --- |
| | **Same result, smaller** | | |
| 1 | Not a cut: the part of row 1 that rows 4, 8, 12, 23, 29 and 30 still count as their own | Same code, counted twice. ORDER says so under its total | 200 / 180 |
| 26 | Only rebuilt issues: save and write back their details. Nothing for moved issues | Try 3: a move keeps nearly everything. The one loss seen, a linked branch, is a docs line. ORDER part 5 already asks for a new size | 200 / 265 |
| 30 | One full comparison at the reserve and one look at `pushed_at` in `repo_delete` and `sendDelete`. No job that compares again every 3 minutes while the reservation waits, no rule on how old its last result may be. The rest through `readNow`, `differences`, `stillApproved`, `digestOf` | **Not quite the same.** A comment or issue edit between the reserve and the delete isn't noticed and is missing from the copy. A push still is. The repo is private by then, so only people with access can write. One sentence in the approval has to say it. If that isn't acceptable, keep it: then about 40 / 50 is left here | 120 / 170 |
| 3 | A refusal names the argument and the allowed form, and never repeats the value. The rules for when a value may be shown (length, digits, masks, second forms of a sentence) go. Tests walk the list instead of one row per action | Same calls refused, and no secret can slip into a text by an exception. Lost: the caller doesn't see the wrong value, which it sent itself | 100 / 200 |
| 29 | `publishRefusal` with `firstDifference`, its digest and its reading rules become facts of `stillApproved` and calls of `readNow` and `refsOf`. This is beyond the overlap in the first line | Same facts compared at the same moments | 80 / 100 |
| 33 | Only store what `history.ts` returns. Reading, paging and comparing are in 9, 29 and 30 | Row 29 teaches `history.ts` pull requests; 240 / 320 is from before that | 80 / 100 |
| 35, 37 | One git runner (limits, folder, clean-up, errors) and `refsOf` for branches, wiki and old code. The bundle check is written once | Same commands. Depends on try 20 | 70 / 80 |
| 42, 43, 44 | Each case is an entry: facts, condition, what it sets. Root's command and the call use the same one. One table test compares both ways, not a set per case | Same cases and conditions; 23 already brings the frame | 60 / 90 |
| 23 | As above for halts and waives. About 220 of the 355 lines in the design are moved, not new | Same rules | 40 / 40 |
| 12 | What the switch changed is read from the rows and `differences`, without a list and comparison of its own | ORDER part 3, no. 5 has decided this | 40 / 60 |
| 4, 13 | No sum of the hourly limit in advance and no second text limit of its own | `whenUnread` leaves the approval standing when the limit is hit; `reserveResult` has the one text limit. Lost: the warning comes after some reads, not before | 30 / 40 |
| 31, 39 | List and delete copies: one function in `folder.ts`, two thin ways in | Same rules for both | 30 / 50 |
| | **Sum** | | **1,050 / 1,375** |
| | **Beyond the decision** | | |
| 48 | `--hash` in `waive` and `lock-clear`, with its lookup, its question and its refusals. **Stays:** the fixed form of new ids, `rootCommand` with quoting, escaped `manual.md` and terminal lines | New ids can't hold odd characters, and `settle` (23) waives an item by call, whatever its name. Lost: root can't type a waive for an oddly named item, or clear a lock whose old id is odd. Before building, check that no such old id exists | 100 / 150 |
| 47 | #398: status texts and log lines | No scrub gets less safe. Lost: some log lines lack the scrub id, one wrong "halted" text. The issue is labelled `release: blocker`, so moving it is the owner's call | 65 / 220 |
| 19 | The answer without an approval kind of its own and without a version per name: it is given in the open's approval, and a changed table asks again for all names. **The question itself stays,** it is one of the 13 pieces | Same line in later approvals. Lost: answering outside an open; one more question after a changed sentence | 60 / 80 |
| | **Sum** | | **225 / 450** |
| | **Looks big but is needed** (size in the plan) | | |
| 2, 49 | 440 / 150 and 110 / 10 | The list replaces checks in every handler. 49 removes about 320 lines; the plan counts only what is added | 0 |
| 4, 5, 11, 13, 15 | 1,190 / 1,760 | Packages in full. The API's image list left one out in all three runs, so names are needed | 0 |
| 6 | 630 / 600 | The one list the owner approves. The test against GitHub's whole route list is what keeps it complete | 0 |
| 8, 10, 18, 20, 22, 24 | 1,165 / 1,395 | Decided: read all settings, write all back. Shrinks by itself where a try says GitHub refuses | 0 |
| 7, 9, 14, 16, 25, 27 | 890 / 1,320 | Without them the removed words come back with an old version of an issue or with a write | 0 |
| 17 | 165 / 205 | Nothing goes public unsearched | 0 |
| 29, the looks around the switch | in 485 / 635 | Second look after 10 seconds and the list of forced pushes: the only notice of something that became public unsearched | 0 |
| 30, the base | in 650 / 870 | Job, folder, manifest, reading back: a delete can't be undone | 0 |
| 32, 34, 36, 38 | 565 / 790 | Every kind of copy. Release files up to 2 GiB have to be streamed, and the token must not reach the second host | 0 |
| 28, 40, 41 | 210 / 330 | 28: try 14 stayed open, so compare and put back. 40 and 41 are among the pieces | 0 |
| 45, 46 | 75 / 180 | Not decided as pieces, but safety: a transferred repo can be deleted (#479), a record can fail after GitHub changed (#394). #485 only saves a code | 0 |
| 50 to 55 | 960 / 1,480 | Decided. 225 lines are the client's name at each call and the owner table: they turn a wrong token into a refusal. About 355 old lines go | 0 |

## Inside a decision: only with the owner's word, not in the sum

- **5, names from Gradle, NuGet and RubyGems files, about 110 / 150.** In the try-outs those lists were complete; only the image list wasn't. That was one run with one private package each. Lost: a package the list leaves out is gone without a word. "Full handling" covers it, so it stays unless the owner says otherwise.
- **51, 53, 60 lines.** 420 itself says its last two items could wait: losses of a personal repo named before the delete, and a text for each mistake. Lost: losses nobody was told about. I would keep the first.

## Found on the way

- **Two functions called `shown`:** one in 387 and 414 (may this value be repeated), one in `words.ts` (how a found word is masked). Different questions, so two names. With the smaller row 3 the first one is gone.
- **`show-saved --find`:** 385 plans it, BY-HAND row 21 says it isn't needed. Leave it out of 8; whether its lines are in 540 / 620 isn't clear, so not counted.
- **420 says 960 / 1,480 for rows 50 to 55,** and it was counted on older code. The plan's own note 12 expects more.

## Not checked

The example text and some detail tables of 385.md were read only in part. No size was measured against code.
