# Review of `385-pulls.md`

Read: the design, `385.md`, the base design, the scrub code at 67180e8, GitHub's docs, its published API description and its GraphQL schema on 2026-12-23. Nothing was run and nothing was tried on GitHub. Corrections are in the files.

**Result: ready for the owner's decision.** The idea holds. Step A had gaps that could have lost numbers, and it was sized too small. It is split into numbers and texts now.

## Are the claims about GitHub backed?

| Claim | Result |
| --- | --- |
| An issue can be converted to a PR | Quoted word for word in the API description. That the number stays is rightly **[try]** |
| "Closed" and "open" PRs were called "documented" | Too strong. They hang on the same number too. Corrected |
| One row of numbers for issues and PRs, given out in order | Not stated in the pages read. Scrub relies on it today. Now under "Not verified" |
| Marked as merged by itself | Quoted correctly: "can be marked". For a base that isn't the default branch rightly **[try]** |
| A PR can't be deleted | True: the schema has no such mutation. The link led to a page that is only an index now. Replaced, also for `startRepositoryMigration` |
| GitHub Support as a way out | Only for sensitive data whose risk can't be ended by changing a key. Added |
| Mentions | The page says more than was quoted: only people who can read the repo, and in organizations only members. Corrected |
| References to other repos | **Missing.** They write a backlink into other people's issues. Added, with GitHub's own way round it |
| Closing words | Correct for PRs. Issues and commit messages were missing. Added |
| Rate limits | Correct. "In general" and "some endpoints have lower limits" added, and one second between writes |

## Findings

**High, corrected**

1. **A crash could lose a number.** The text issue was to carry the marker "as for a rebuilt issue", without a kind of its own. A retry as a plain placeholder would have taken it over and deleted it later. It has its own kind now, and a plain placeholder on a PR's number is refused. Root's `resume --accept-shift` has to follow the same rule.
2. **The broker doesn't know which numbers were PRs.** The design relied on the snapshot for that, but the snapshot holds only a count. The list is part of step A now.
3. **Texts would have gone back unseen.** The owner's rule is that nothing that may hold the removed thing does. The owner now sees the cleaned texts in a folder before the delete, and the approval binds one digest per number.
4. **Old text could write into other repos** and imitate the design's own lines. References are defused, and old text is quoted line by line.

**Medium, corrected**

5. The code that adds comments accepts only rebuilt issues, so long texts had no way to continue.
6. Closing is a second write. Its state after a crash wasn't recorded.
7. Step B needs data that the broker forgets after 30 days. The tool saves it now.
8. "They can be deleted" was offered as the remedy for a bad text. Deleting loses the number. Editing and then removing the old version by hand is the way.
9. What cleaning can't reach wasn't said for texts. It is now: pictures, attachments, other wording.
10. PRs that are still open weren't mentioned before the delete.

## The three checks

- **Outside authors:** named in the text only. No commit, comment or review is made in their name. In step B the commits keep their real authors, as the code does.
- **Public before the approval:** no. The repo is private until a person changes it. Members who may read all private repos see it earlier.
- **Does step A keep step B possible?** Yes, with the saved data. For a finished repo it also needs try 3, or the issue is reopened first.

## Sizes

380 / 700 here and 390 / 715 in `385.md` meant the same thing, and both were too small. New estimates, not measured:

| Part | Source / tests | Of that in the tool |
| --- | --- | --- |
| Numbers | 260 / 500 | 60 / 80 |
| Texts | 390 / 690 | 250 / 380 |
| Step A together | 650 / 1,190 | 310 / 460 |
| Step B | 910 / 1,770 | 380 / 650 |

The numbers are the smallest step that loses nothing for good: a closed issue with a fixed notice. The texts fit into it later.

## Open

1. **For every scrub, not only here:** the first push brings all old commit messages. A `Fixes #5` among them may close open issue 5. Not tried. It is try 14 in `385.md`, before v0.21.2.
2. The existing test lines that step A changes aren't listed yet.
3. Whether a reference in code marks leaves no trace, and whether an `@` in code marks stays silent (tries 12 and 17). Needed for the texts, not for the numbers.
4. Texts put in after `finish` are ordinary edits. No digest check protects them.
5. A list of forbidden words in the broker would be the only real second check. Wanted before step B on a public repo.

## Questions for the owner

1. Numbers only in v0.21.2, or texts too? **Advice:** numbers only, texts next.
2. All comments in one text, or each on its own? **Advice:** one text.
3. Open PRs from forks: recreate them, or leave an issue? **Advice:** leave the issue, and merge or close open PRs before the scrub.
