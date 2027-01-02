# #397 part D, first two points: review

`fix/scrub-right-repo` at `f00569131232bd3f3092c62b2a4dbc2e2d31d2e6` on dc339cc. By reading only, no tests run.

**Accepted. No must-fix.** Two small text points at the end.

## 1. `liveIsChains`

- **Same rule at the open.** The new function gives the old condition's answer in every case, a chain without a new id included. The reserve now asks the same question, so it refuses only what the open would have refused, unless the chain or the repo changes in between.
- **The other id checks stay.**
  - Old id only: the reserves for delete and npm ack, the batch delete reserve, the draw, the lowest-issue check, the delete's follow-up reads and the transfer back.
  - New id only: the settings restore and the later steps that write to the new repo. The adoption in `repo_create` checks both ids, with a different answer for each.
  - The router's hold also matches the name, and root's status picks one id by phase. Both are different questions, so there is no second copy of this rule.
- **Legal further sessions still open:** before the delete, after it with nothing at the name, with the new repo recorded (also while its create isn't confirmed), while the create is unproven, and on a batch's chain. A chain resumed after a squatter halt has a free name, or its own new repo, and `create.attempted` stays set, so it opens too.
- **Renamed or transferred repo:** already refused earlier, by the full name. If another repo has since taken the old name, the id check refuses it.
- **Before the refusal** there are only reads (identity, npm, the destruction set). No code is asked for, no reservation is saved and no entry is taken. An unknown count in the destruction set of the wrong repo is reported first; that is only a different text.
- **Nobody gets stuck by this.** A halted chain is refused before the new check, with the halt's own reason. A deleted chain with no create attempt and a foreign repo at the name is now refused at the reserve; the open refused it before. The way on is to remove that repo.

## 2. `skipped`

- **The access kept is the same, branch by branch.** Every `return` in the three filters gives what it gave before, and the secret and variable intersections are untouched. The new code only takes notes.

| In the new read | Kept | Named |
|---|---|---|
| not in the earlier snapshot | nothing | new |
| permission higher | the earlier record | raised |
| permission equal or lower | the new record | no |
| custom role, same as before | the earlier record | no |
| custom role or unreadable value, different | the earlier record | changed |
| webhook with other settings | the earlier record | changed |
| org secret or variable not there before | nothing | new |

- **None named falsely.** Logins and slugs compare without case. An org secret removed since isn't named. Webhooks are matched by their API address, which holds the hook's id, so two hooks with the same target, or one without a target, are told apart.
- **`variables`** holds org variables only. The repo's own variables aren't filtered and aren't named.
- **No URL** in the result or the line: webhooks appear by id only. The reader refuses a row without a login, slug or id, so no name is empty. `skipped` and its lists are absent when there is nothing to say.
- **Escaping:** `manual.md` goes through `manualEntry`, so a line stays one line. The result carries the raw name as JSON. The line is dropped with the change when the save fails.
- **A second retake** is compared with the snapshot the first one saved, which is already narrowed. Access can still only shrink, and whatever was left out before is named again if it is still there.
- A chain opened without a snapshot has nothing to compare with, so nothing is named, as designed.

## 3. Lengths

Neither the line nor the result is cut. The names are short, and even a few hundred give one line of some kilobytes. The append writes the whole text and reads it back. The line sits in the state file only until it is appended. Cutting it would hide names, so this is right.

## 4. Rows, mutants, docs, files

- **Rows:** traced through the state parser, the reserve, the open and the retake; all green by hand. The two refusals at the reserve and the row with `skipped` are red on the old source. The others say what must stay allowed and are green on both.
- **Existing tests:** `scrub-actions` 1421 changes the repo only after the reserve, so it still reaches the open's text. No existing further session reserves with a foreign repo at the name.
- **Mutants:** all twelve apply, and each has a row that fails.
- **Docs:** both sentences are true.
- **Pod files:** `head.sum` and `src.patch` match the tree.
- **Commits:** signed, conventional, neutral, `Refs #397` only.

## Small, not required

- "what the approval at the open didn't show" isn't exact after a second retake: someone who was there at the open, missing at the first retake and back at the second is named as new. "what the earlier snapshot didn't show" would always be true.
- "Add them by hand" doesn't fit `raised` and `changed`: the restore brings those back in their earlier form. "Add or correct them by hand" would fit all three. The design has the present wording, so change both together.

# Second look: `d8b9f3ce4a7b44ec887f6ef98da3e50465fa1334`

**Accepted.** Only the words of the line changed, and its row with them. "access that the snapshot before it didn't have" is true after a second retake too, and "Set it by hand" fits new, raised and changed. `head.sum` matches.
