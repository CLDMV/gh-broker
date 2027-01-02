# Review: ORDER row 6b, the list in the approval

Read: `af99784a..8b96d8a8` (worktree `approval-list`, clean), the brief's part 6b, `385-6b-test-lines.md` and the four example approvals. By reading only, no test was run. **M** = must fix, **S** = should, **N** = note.

**The rule holds: I found no way to approve one list and have another one apply.** Four must-fixes, all in the text or its length. Not accepted yet.

## Must fix

**M1. "CHECKED, AND THERE IS NONE" is wrong in two ways.**

- **It denies something that was found.** In a private repo line 2 says "1 security advisories", and the list says there is none (examples 1 to 4). `sorted` puts a public-only entry under "none" before it asks `find`. So the line "The delete takes its text … Copy it" is missing just when there is one.
- **It says "checked" of things nobody reads:** Interaction limit, Limit on open pull requests, Approval for forks, Private vulnerability reports.
- **Fix, first part:** the three advisory entries lose `repo: "public"`, and `advisories` answers 0 for a private repo whose list was read and is empty. Don't let `find` win over `repo` for all entries: both fork entries count the same forks, and a private repo would then have "Public forks".
- **Fix, second part:** what is left out because of public or private gets its own line, "ONLY IN PUBLIC REPOS, so not here: …" (and the same for private). "CHECKED" keeps only what `find` answered with none.
- **Rows:**
  1. Private repo, one advisory: its three lines stand under DO FIRST, and "Security advisory" isn't under CHECKED.
  2. Private repo, advisories read and empty: under CHECKED. Not read: listed under DO FIRST.
  3. Private repo: "Interaction limit" stands under "ONLY IN PUBLIC REPOS", not under CHECKED.

**M2. "Packages: What the delete does to each is in the approval of the delete" stands in the delete's own approval.** It also sends the owner of an open to a later text, though line 2 there already names each package and what becomes of it.

- **Fix:** a reason that is true in both approvals and in `manual.md`: "GitHub may delete them with the repo or leave them without a link to it. The approval names each one after 'Packages found'."
- **Row:** in the delete's approval no line points to "the approval of the delete".

**M3. What has to be done before the code stands under BY HAND, the part for afterwards.** Whoever does DO FIRST and gives the code misses it.

- "Look before you give the code, and note down what is there": about 25 settings, rulesets and branch protection among them. After the delete nobody can look them up. `smaller.md` A8 put them under "by hand"; I would change that.
- "Note them down before the delete": type and parent of an issue.
- "A move may drop or change these, and this version doesn't save them yet": order of sub-issues, "Relates to", status. The line doesn't say to note them down, and the move comes before the delete.
- "Deploy key (1) … Add them again by hand": only the number is saved, so afterwards nobody knows which.
- **Fix:** these four stand under DO FIRST, the look line last. The third adds "Note them down before the issues are moved", the fourth "Note down title, key and whether it may write". `manual.md` keeps its lines. Which entries this holds for is marked in the table, not decided in the renderer.
- **Rows:**
  1. Single open and single delete: all four stand between "DO FIRST" and "LOST", none under BY HAND.
  2. The same in a batch, once for all repos.
  3. No line under BY HAND contains "before you give the code" or "before the delete".

**M4. A text that is too long stops a scrub halfway.** The first open has no saved names yet, so it passes. The delete's approval has them all. 1,000 labels of 50 characters are over the 40,000, so the delete is refused after the issues were moved out. The refusal names no way on, and a new snapshot gives the same text. 300 secrets or labels fit.

- **Fix:** if the text is too long, the names under COMES BACK become numbers ("Label: 1000, by name in the detail"). Nothing is lost there. Names under DO FIRST, LOST and BY HAND are never replaced. If it is still too long, it is refused, and a single one's refusal names the way: `abort`, or fewer entries and `settings_snapshot` again.
- **Rows:**
  1. A delete with 1,000 long label names is reserved, says "Label: 1000", and the names are in the detail. The approval still ends when a label is added.
  2. 1,000 long secret names: refused, nothing reserved, and the refusal names a way on.

## 1. The rule

- Decided once: `unsaid`, `stillApproved` and `covers`, the shared comparison. New name: void. Fewer: stays. Can't be read: nothing is used up.
- Text and saved names come from the same chain in the same section, right before the write.
- **Single delete:** compared before the code and again in the section. **Batch approval:** in the loop and again in the section. **Draw:** compared before, and the section refuses if the chain changed at all. A `settings_snapshot` in between can't slip through.
- A grown list at the draw drops the item and halts no chain. Right, nothing was sent.
- **N.** Only names count, as planned. A changed value (a webhook's events, a team's right) doesn't end an approval until row 8.
- **N.** An approval saved without names is used as before (row 15 of the tests). Fine for one that is pending during the update.

## 2. Everything in it, and nothing unchecked

- Every entry of the table is in a single approval, and test 2 holds that. In a batch each entry stands once, in the first section any repo gives it.
- The merged reasons are true for each item under them, except Packages (M2).
- **S1.** A batch says "For every repo above:" over things only some of them have. Say "For the repos above, each as far as it has them:", and add the sentence of the single approval, "What couldn't be looked at is listed too, whether the repo has it or not."

## 3. Read as the owner

- **S2. Line 3 asks for the code before the list.** A single approval's line 3 doesn't mention the list below. Add "and only after reading the list below", as the batch and a further session do.
- **S3. The heading is wrong for an open.** "Before you give the code. Afterwards it is too late": the open deletes nothing, and the delete asks for its own code. For an open: "DO FIRST, before the issues are moved and the repo is deleted".
- **S4. The numbers in the first line** ("LOST: 34. BY HAND: 77.") count names, but the reader sees 11 and 24 lines. They can go, nothing is lost with them.
- **S5. Names are joined by a comma,** and a label may contain one. Use "; " under COMES BACK, below a batch's repos and in the look line. In the look line "Description, homepage"-like labels have the same problem.
- **S6. Two colons in one line:** "This version saves only how many there are: deploy keys are not restored yet. …: Deploy key (1)". Reason: "This version saves only how many there are and doesn't restore them." Two tests on origin/next look for the old words, see 6.
- **N.** The example shows a webhook as `hooks.example.com`. The real text is `1@example.com`, id and host. Example data only.
- **N.** Settings, secrets and rules could each become one line, but no item or reason may go for it. I wouldn't shorten further: about 12,000 characters, 70 lines.

## 4. Refusal and manual.md

- **Refusing the delete is right.** Without the names the approval can't say what comes back, and a later comparison has nothing to compare with.
- **The way out is right:** `settings_snapshot` is allowed in moved-out and needs no code while its budget lasts. Once a delete was sent it is refused, and there the text names `retire`.
- **N.** The refusal ends its reason with "nothing is counted as restored", which belongs to the restore.
- **Adding lines at the delete's reserve is right.** A deploy key added since the open would have no line otherwise. The lines are queued after the length check, in the section that saves the reservation, and the same line isn't added twice.
- **N.** If a number changed since, `manual.md` has both lines ("Deploy key: 1", "Deploy key: 2"). Harmless.

## 5. Text from GitHub

- Every line of the list is escaped, the part for all repos of a batch too. A line break in a name can't make a new line (test 7).
- Length: one limit, counted with the packages texts, before anything is saved. What happens above it: M4. A batch says "Split the batch."
- **S7. The refusal isn't covered.** "The approval didn't say these saved settings: labels:…" puts the names in raw, and all of them. Escape them, name at most ten and then "and N more", in `unsaid`, for all its kinds. It also shows internal keys (`labels:bug`, `environments.unset:prod`); the table has the word for each. Row: 500 new labels, one with a line break: one line, ten names, "and 490 more".

## 6. The three lines on origin/next

All three "before" lines stand there exactly like that. The other changed test files aren't on origin/next, so no yes is needed for them.

- **Line 3** (`scrub-e2e` 195) is needed and right.
- **Lines 1 and 2** are needed because `manual.md` now leaves out what there is none of. The review of 6a asked for that, and their fixtures have 0 deploy keys. The new text is always in the table's part, so it is exact.
- **N.** The lines then no longer show that a deploy key gets its line at the open. Test 17 shows it at the delete's reserve only. One more assertion there, a snapshot with one key, closes that.

**What can go:** about 30 of the 344 and 40 of the 478.

- `lineText`, `item` and `named` print the same entry three ways. One function with the separator as argument is enough.
- The count in the first line, with S4.
- Test 13 says "more artifacts" but has 6 before and after. Make it 7, or take the word out.
- Test 2 repeats for one repo what test 1 compares word for word. Keep its first loop, "no entry is missing".

---

# Second look: `39605d4c` against `8b96d8a8`

By reading only. **M1 to M4 and S1 to S7 are all in, each with its row.** What an approval says and compares is right. Two small things are left, and both take code away.

## Left

**L1. "Too long, so count the names" is decided twice, and so is the way on.**

- `fitList` does it for a single approval, and `reserveBatch` has the same steps written out again (`fits`, build with `counted`, `comesBack`). One function that takes the building of the list, used by the open, the delete and the batch.
- "Was a delete sent? Then retire, else `settings_snapshot`" stands in `refuseTooLong` and in `reserveDeleteSaid`. One function, with the words before `settings_snapshot` as its argument.
- Row: none new. The three M4 tests cover single, batch and refusal. One more case is missing there: with a delete already sent, the refusal for a too long text names `retire` and not `settings_snapshot`.

**L2. Lines in manual.md a second time.** See question 3.

- Row: a repo with a protected environment, a webhook with a secret, a webhook without an address, a custom role and npm provenance. `settings_snapshot` twice, then the delete reserved twice: each line is in `manual.md` once. A second webhook with a secret added before the second snapshot: the new count is added as its own line.

## The three questions

**1. What of the 254 lines is a second way?** L1, about 25 lines. The two records with every section set to `[]` (`sorted`, `batchList`) are the same list twice, about 8 more. Of the 254, 5 come from the merged 6a fix. The rest is new behaviour the review asked for: the numbers instead of names, the refusal's way on, the table's words in the refusal, and the public-only and private-only lines. `namedUpTo` replaced copies instead of adding one.

**2. Is it still compared by name?** Yes. The approval saves the names from `listNow(chain)`, not from the text, so what the text shows has no influence. The first M4 test shows it for a single delete: 1,000 labels counted, one added, the approval ends and the refusal names it. The batch uses the same function.

**3. Twice on origin/next?** Yes, and more than the builder says: there **every** line of the snapshot's checklist is queued again by a second snapshot, with the webhook count, npm, webhooks without an address and custom roles. The npm line comes again with each delete's reserve too. The waiting-environments line isn't on origin/next yet, it is new on this branch and has the same fault.

6b has the place already: `manualLine(…, once)`, which asks `queueOnce`. `recordSnapshot` uses it for the table's lines only (`table.includes(line)`). Pass `true` for all its lines, the custom roles and the npm line at the reserve. Then `table` and its argument in `manualItemsLines` go. It belongs into 6b, since 6b changes these lines anyway.

## Examples

Read as the owner: the order is right now, and nothing contradicts line 2 any more.

- **N.** In a delete's approval, "Note them down before the issues are moved" comes too late, the issues are moved by then. The open's approval has said it in time. It can stay.
- **N.** A batch of one repo that is too long still says "Split the batch."
