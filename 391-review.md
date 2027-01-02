# Review of #391: repos under a personal account or with Issues off

Exact SHA `93daa390de0c478cde0311b6e31e1e5b40942a98` on `dc339cc`, against `397.md` part A. **Accepted. No must-fix.** Done by reading; nothing of the project was run, so the pod run still has to confirm the rows and mutants.

## 1. Ways to the delete

| Way | What stops it |
|---|---|
| First open, single or batch | `refuseRepoKind`, before the destruction read |
| `continuation: true` without a chain | Refused: a continuation needs a chain of its own |
| Delete reserve, `repo_delete`, batch draw, and the last check before the DELETE | Each calls `allIssues`, so an empty list goes through `expectNoIssues`. The retry after a crash uses the same calls |
| A batch of deletes at the reserve | Doesn't count issues, as before. The draw and the last check do |
| Issues turned off after the reserve | The same calls |
| An old chain of a personal repo | A delete reserve is refused because the environment secrets are unknown (#382) |
| Transferred to a person after the reserve | The old name redirects, and `repo_delete` and the draw both compare the full name. The draw halts the chain, as for any rename |

**Left over, not from this PR:** a transfer in the last seconds, after the name check. The last check compares only the id, and the DELETE goes to the current name on purpose. A personal repo could be deleted there if the credential can delete it. The window is a few requests long. Comparing the full name in the last check would close it; own issue.

## 2. "Really empty" in one place

- `allIssues` is the only reader that answers "no issues" for a scrubbed or new repo, and it always goes through `expectNoIssues`. Its callers are the delete checks, `issue_transfer_out` (before and after), `abort`, and both `repo_create` adoption paths.
- **New repo:** not blocked. `repo_create` sends `has_issues: true`, and nothing turns it off before the `features` restore, which comes after these reads. If someone turns it off by hand, `repo_create` refuses without a halt and can be repeated.
- **Holding repo:** not blocked, because it has its own reader, `holdingIssueCount`, with no Issues check. With Issues off there, an empty list still reads as zero at the open, `lock_release`, `lock-clear` and the marker cleanup. The lock could then be freed while old issues sit there unseen. Scrub never deletes the holding repo, so nothing is lost. The design covers only checks before a delete; own issue.
- `maxIssueNumber` reads an empty list as 0. It never decides that a repo is empty. If Issues is off at the open and on again later, the recorded number starts too low, and `issue_transfer_out` raises it with every issue it moves.

## 3. No chain gets stuck

- No refusal for Issues being off records a halt. Turning Issues on and repeating the step is enough. At the last check the code or the batch item is used up, and the text says so.
- `abort` after an attempted delete waits for Issues in the same way.
- The texts are right in every sentence they are put into. The link leads to the page with the Issues switch. "Try again" in the text for a missing answer is an addition to the design and helps.

## 4. Missing or odd values

- `has_issues` absent, `null` or a text: not recorded, the reserve goes on, and the second count decides.
- `hasIssuesEnabled` missing, `null` or a text: refused.
- A GraphQL error beside any data: refused before the flag is looked at.
- A wrong count keeps its own text, because the count is checked first.

## 5. The two existing lines

Both are right and needed. In `scrub-unknown-counts` the row with a count of zero would go red without the flag; in the GitHub fake, every end-to-end delete would.

I went through every answer to `POST /graphql` in `tests/`. Only three places answer the count query: these two and `scrub-unknown-refusals` line 38. That one has no flag but counts 3, so it is refused on the count first and stays green. The issue lists in `scrub-verbs` aren't empty, so the second count isn't asked. The other harnesses replace `allIssues` itself.

The personal-repo row in `scrub-crash` (481) is already skipped. It can't pass until #420, which should take it up.

## 6. Rows, mutants, docs, files

- **Rows:** green by hand. Those for the new behaviour are red on the old source. The rows that say what must still be allowed, such as a further session with Issues off, are green on both, and the mutant `further-session-refused` covers that one.
- **Mutants:** all ten apply, and each has a row that fails.
- **Docs:** as designed, line 3, line 19, the removed sentence and the README included. `repo_create` does use the old full name in the same organization, so the new sentence is true. "An empty issue list counts only while Issues is on" isn't true for the holding repo (see 2); fine as it stands in that paragraph.
- **Pod files:** `head.sum` and `src.patch` match the tree.
- **Commits:** signed, conventional, neutral.
