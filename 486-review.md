# #486 review

Reviewed: cce6cb295a3bbb0f510f4a6a8205f535c45aaae4 (rows ce96b20, stubs fb5d087) on 8C f559f880bbb5fa80a5a021466ff73d7e5f730a86. By reading only, nothing was run.

**Verdict: not accepted yet, one must-fix (M1, a new row that expects the wrong thing).** The source is right. Nothing gets past owner rule A or B.

## Must-fix

**M1. The row "clears a squatter halt and still doesn't start over" fails on this commit.** It expects `resume` to be refused with the "#8 … not shown to be there" text. With a squatter halt on the chain, `resume` has something to lift (`mine.length` is 1), so it doesn't take the refusal at `scrub.ts:230`. It clears the halt, saves, prints `The recreated repo is gone and is not started over: …` and answers 0. That is the intended behaviour, and `scrub-resume-kinds` has the same case for an issue moved back (359–367), expecting 0.

The row should expect 0, no halt left, `newId` still 42, and the text in what was printed. Its `log` stub throws the output away today, so it has to keep it. The row also never checks that the halt is cleared, although its title says so. Mutant 2 ("a start over ignores the answer") names this row: once corrected, the `newId` check fails under the mutant, as it should.

## Small, none blocks

- **S1. The holding repo's id is read again for every issue.** `heldRefusal` passes a function that `sourcePlace` calls each time, so N issues cost 2N requests, one after another. Reading it once makes that N + 1. This also shortens the time in which a broker write makes the save refuse.
- **S2. Other ways on are not named.** One missing issue among many leaves only `retire`, so all the others are moved by hand. If the issue turns up in another repo, moving it into holding on GitHub and running `resume` again also works while its node id stays the same. Step 9's `--gone` should cover the deleted one, and this text should name it then.
- **S3. After `retire`, the missing issue is listed as "In the holding repo, and nothing will move them back"** and is among the numbers to move. The record says so, but it was just shown not to be there.

## The questions

1. **What is read.** Every record in holding is read by node id. Moved elsewhere, deleted or hidden: not shown to be there, so the start over stops and the numbers are named. A failed read stops the whole command, and nothing is saved, the halt included. None counts as "there" unless GitHub says it is in the configured holding repo. A chain with no such records reads nothing and starts over, which is right. `pending:` records are skipped: the delete refuses while one exists, so a chain with a recreated repo has none. Requests: see S1. Each has the 10-second limit, and there is no limit for all together. A rate limit or time limit ends in "could not read node … — nothing was changed".
2. **The squatter halt cleared, the start over stopped.** The chain is then unhalted, with the id of the repo that is gone. Root can run `resume` again, which refuses with the full reason, or `retire`. An agent can't start a new repo from there, and a move back compares the repo's id with the recorded one, so it can't land in another repo. This state existed before for an issue moved back. The output says that the repo is gone and isn't started over, and why. `docs/scrub.md` doesn't say that the halt is cleared.
3. **Other ways.** `--after-squat` is the only way to start over (`restartedRecreate` has one caller). `issue_transfer_back` already checks for itself that the issue is in holding. `sourcePlace` is used, not copied.
4. **`retire` works from that state.** The delete was sent, so it lists what stays behind and prints the `--strand` number first. The name is quoted by `retireWay`.
5. **Rows and files.** The other rows fit the code to the last line, and all should fail on the old code by assertion, so the empty `red-pass-ok.txt` is right. The 3 mutants' old texts each occur once. `src.patch` equals the diff and `head.sum` matches; make it again after M1. `casts.mjs` is not in `tmp/pod`, and the source diff has no cast or non-null assertion. In `scrub-resume-kinds` only stubs were added, no expectation changed. The commits are signed and neutral.

**`Resolves #486` holds:** the issue asks for exactly this check before starting over.

# Second round

Reviewed: c7aae59f30e2f2b0a91db2491beaf637be8b623c, the changes since cce6cb295a3bbb0f510f4a6a8205f535c45aaae4. By reading only, nothing was run.

**Verdict: accepted, no must-fix.**

- **M1 is fixed.** The row expects 0, no halt, `newId` 42 and the printed text with the `retire` command, which is what `resume` does.
- **S1 is fixed.** The holding repo's id is read once and kept for all issues; a failed read still refuses. The new row checks two issues and one read.
- **S2 needs no issue.** Note it for step 9: this refusal should then name `resolve … --gone`.
- **S3 needs a small issue of its own:** "After `resume --after-squat` finds that an issue isn't in the holding repo, `scrub retire` still lists it as being there and among the ones to move by hand." It is only a wrong line of text: the refusal before it names the issue.

**Pod files.** The 3 mutants' old texts each occur once and their rows fail under them. No row passes on the old code, so the empty `red-pass-ok.txt` is right. `src.patch` equals the diff and `head.sum` matches. `casts.mjs` is not in `tmp/pod`; the source diff has no cast or non-null assertion. The commits are signed and neutral.
