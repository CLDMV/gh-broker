# Review: #536 piece 4a, `issue_search`

Worktree `536s`, head `a42cef2513401886a5b4bd43678e817733e02cf8` on base `3ca4e29b` (checked in git, tree clean). By reading only; nothing was run.

**Not accepted yet: four must-fixes, M1 to M4.** M1 and M2 are ways an issue counts as clean without having been read whole. M3 is the stop at a tenth of the points. M4 is a missing test for the real listing. No word reaches the log, the journal, an error or the state, and no save can be half of one.

## Must-fix

**M1. A comment written by `comment_rebuild` doesn't make the issue unsearched.** A rebuilt issue counts as `in: "new"` with its new node as soon as it is made (`rebuilt-pending`). `comment_rebuild` runs in the same phases, `created` and `walked`, adds comments to that node and saves nothing about it. So: rebuild #12, `issue_search` (clean), rebuild its five comments. #12 stays "searched, clean", and since only hits and unreadable ones are read again, nothing ever reads the comments. Piece 6 will refuse a listed word in them, but 4b's `finish` would still rest on a read from before.

- *Fix:* `comment_rebuild` drops the issue's `search` entry in the save that spends the budget, so before the request (an unanswered one may land). A rebuilt issue's earlier counts aren't needed, because its comments only grow.
- *Row:* "a comment rebuilt after the search makes the issue unsearched": #1 rebuilt and searched clean, `comment_rebuild` for it, then `issue_search` reads its node again, and a word in the new comment is a hit. The same with a post that gets no answer.

**M2. The first read of an issue that has just moved is believed at once.** `entryAfter` holds back lower counts only where an earlier result exists. Nothing makes the agent search before moving out. If the list first comes after `issue_transfer_out`, the last issue is read within seconds, when GitHub showed half-copied issues for up to 7 seconds with a `totalCount` to match (536-review S1). It is saved as clean and not read again in holding. The approval then shows too few hits. Piece 5 reads again before the move back, so the issue itself doesn't slip through, but the owner approves by these numbers.

- *Fix:* for a target in holding with no earlier counts, treat the read as `lower`: believed when the same counts come again a minute later. The code for it is there; only the condition grows. It costs a second read only in a scrub that didn't search before the move. The broker keeps no arrival time (`transfers` is cleared on arrival), so there is nothing to compare with instead.
- *Row:* "an issue first read in holding counts only when the same counts come a minute later": the first read shows 0 comments: not searched. The second, a minute later, shows 2 comments, one with a word: still not searched. The third, a minute on with the same counts: a hit. Beside it: an issue with a result from the old repo needs one read.
- Rows of this file whose first read is in holding need the extra call. No row on `next` is touched.

**M3. Below a tenth of the points the answer still says "Call it again."** `searchReport` puts that sentence after `paused`: `GitHub's query points are nearly used up; they are back at 10:30. Call it again.` An agent that obeys calls at once, and each such call reads a batch before it sees the rate, plus two listings. So the last tenth, which is kept for the moves, is used up after all.

- *Fix:* with a pause for points the text ends `Call it again after that.`, and nothing else asks for a call. The pause for "GitHub stopped answering" may keep today's sentence.
- *Row:* in "stops when the points are nearly used up", expect the whole text, and that it doesn't end with "Call it again."

**M4. The real `issueNodes` has no test.** Every row uses a stand-in. It decides which issues exist: a wrong filter or a short list gives "searched all" for issues nobody read. The code reads right.

- *Row,* against `scrubGithub` with a stand-in client, as `scrub-issue-history` does it: two pages are all returned; a pull request is left out; a row without a node id throws; an empty list while GitHub's second count says 3 throws.

## Should fix

- **S1. `patchStartedChain`'s answer is ignored.** If the chain has ended or been started over, the call goes on reading for up to a minute and saves nothing. Stop at `false`; the refusal at the end is already right. No row covers what the comment there promises, that a session ending meanwhile loses neither results nor answer. One row with both cases.
- **S2. `lower` isn't bound to a place.** Lower counts seen in holding, then the same ones seconds after the move back, are believed at once if ten minutes lie between. Piece 5's full read clears `lower`, so this matters only without it. Compare the node too: one condition.
- **S3. `failed` isn't bound either.** One failure before a move and one after it make an issue unreadable, and unreadable means rebuilt, so its history is lost. Bind it the same way.
- **S4. Hits beyond a minute's worth are never read again.** The repeat always starts at the lowest number. That errs to the safe side, but a version somebody deleted on #1300 isn't noticed. Sort by the time of the last read.
- **S5. `docs/scrub.md`:** "one opened since the last call … shows up again" holds only before the delete, since the recreated repo isn't listed. And it must say what a result doesn't tell: `An issue edited or commented on after it was searched isn't read again here; it is read again right before it moves back.`
- **S6. One function per question.** `placeOf` and the service's `landedFor` both say which node a landed issue has, and they differ: without `landedNode`, `landedFor` gives the old node, which GitHub no longer finds. Fold them in 4b, which works on that case. `issueNodesOf` is also a second copy of `allIssuesOf`'s filter and empty-list check.

## Checked, no finding

- **Clean but not whole:** missing entries, failed pages, a changing total or a hidden version end as `try again` or `unreadable`. A result counts only for the present list, place and node, so a move or another list voids it. A read in the wrong repo is `unreadable`. A read with lower counts never clears a hit.
- **Edited since:** a result doesn't age, as designed; see S5. Piece 5 and `repo_search` read afresh.
- **Fewer entries:** the code waits **ten minutes** for comments and versions and one minute only for renames alone. That is the design. The message that asked for this review says "at least a minute" for versions; I took the design as right. If one minute was decided for versions too, code and docs are wrong.
- **Clock:** the store's floor never goes back, so a clock put back can't shorten a wait.
- **Words:** faults name positions; the check of the arguments repeats no value; GitHub's error texts are dropped for a kind; `why` is always the broker's own text; the router logs neither arguments nor a good answer. `reason` is only in the words' file.
- **A second call meanwhile** is refused by the chain's entry. **A restart** loses at most the batch being read. **A halt** in between: results are still saved, which harms nothing, and the next call is refused.
- **Half a save:** each batch is one atomic save with result and mark together; the words' file is written before the state names it.
- **Same functions used:** `wordsInForce`, `savedList` (now shared with `takeWords`), `wordsIn`, `wordFaults`, `issueHistories`. `approval.ts` answers another question and isn't needed.

## How long the chain is held

- **Longer than a minute.** The minute starts after the first listing and is only looked at between batches. Over 100 issues the listing is walked twice, and it runs at the start and at the end: for 1,400 issues about 60 REST requests a call, 300 of the hour's 5,000 for five calls. My estimate is one and a half to two minutes; one issue with thousands of comments can take longer. Start the clock before the first listing.
- **Blocked meanwhile:** every other action on this repo, a delete's reserve included, and once #555 is in, the root commands that refuse while a call's mark is there, `hand-over` among them. **Not blocked:** `session_status`, `session_close`, `cancel`, other repos, the marker's timer.
- **The matching runs under the store's lock** (`entryAfter` inside `patchStartedChain`) and blocks the whole daemon while it computes. That is nothing for normal issues. For one with a hundred long versions and a hundred words it could be seconds; not measured. Computing the hits before the section would free the lock, not the process.
- **GraphQL points** are as in the design, about 5 for ten issues. Within one batch nothing stops at the tenth.

## What could go, about 20 to 25 of the 362 lines

| What | Lines |
| --- | --- |
| `issueNodesOf` and `allIssuesOf` share filter and empty-list check (S6) | 8 |
| `sentWords` checks types again that the argument check has already refused, and would drop a wrong entry silently | 3 |
| `toRead` and `found`: one type guard for "has a node" instead of rebuilding the target twice | 4 |
| `wordList` and `losses`: one option of `listOf` for "may be empty" | 3 to 4 |
| The second listing at the end. A new issue then shows at the next call; the reserve in piece 8 has to list for itself anyway. It halves the REST cost | 2, and one test |
| The comment and case for a time "below zero": the floor rules it out | 1 |

`resetAt` (about 10 lines) has to stay for M3. The parsers in `types.ts` and the kinds of refusal are needed.

## Tests that prove the same twice

- "versions, after ten minutes" beside "comments, after ten minutes". The short row for versions has to stay, as it proves ten minutes rather than one.
- "renames, with the clock put back": with the floor it is the same as "renames only, short of a minute".
- "that is gone is" beside "an unreadable read takes neither the hit nor the counts away", which uses the same `missing`.

About 25 lines. The changed lines in the four existing files only add the new action, as 536-test-lines.md says; three of those files need the owner's yes.

## For the pieces after this one

- **Piece 5** must save its counts as the result. Otherwise the check after the return compares with an older read.
- **Piece 8** makes the refusal's advice true ("a continuation … approves the list"). Until then nothing approves one, so 4a can't be released alone.

# Second look: `7fbfc8cf2de68d10313b087864182768a0c102ab`

Checked in git: head right, tree clean. The three first commits are the same as before, three new ones follow, and the commit with the existing lines is last and unchanged (`git range-diff`). By reading only; nothing was run.

**Accepted at `7fbfc8cf2de68d10313b087864182768a0c102ab`, provided the pod run is green. No must-fix.**

| Point | Result |
| --- | --- |
| M1 | Closed. The entry goes in the save that spends the budget, before the request, and also when a retry finds the comment already posted |
| M2 | Closed. A first read in holding waits a minute for the same counts; one with a result from the old repo needs one read |
| M3 | Closed. "Call it again after that." is the only request after a pause for points |
| M4 | Closed. The real listing is run: pages, pull requests, a row without an id, an empty list that GitHub counts otherwise |
| S1 to S5 | In, each with a row except the docs |
| S6 | One filter and one empty-list check for both readers. Two readers are right: one walk is enough for a count compared with zero, not for a list. `landedFor` stays for 4b |
| Second listing only before "all searched" | Right: with something left to read, the next call lists anyway |
| The minute still starts after the first listing | Fine; it is only a matter of how long a call takes |

## M1 against every write call

The builder is right: only `comment_rebuild` and `issue_edit` write a text that the search reads into an issue that may already have a result. The search reads title, body, comments, their versions and earlier titles.

| Write | Why it needs nothing, or what it has |
| --- | --- |
| `addComment` (`comment_rebuild`), `setIssueBody`, `setCommentBody` (`issue_edit`) | Drop the entry. These are the only calls of the three |
| `createIssue` in `issue_rebuild` | Title and body go into a new node, so no result is valid for it. The same for one it adopts |
| `createIssue` in `placeholder_create` | A placeholder's or notice's number has no moved-out record, so it is never a target. Fixed text |
| `transferIssueToHolding`, `transferNode` | New place, so the old result stops counting |
| `setLabels`, `setIssueType`, `setMilestone`, `addSubIssue`, `setIssueState`, `pinIssue` (`relink`), `lockIssue`, `unlockIssue` | No text of the issue. Label, milestone and type names aren't among the texts the search reads |
| `createLabel`, `updateLabel`, `createMilestone`, the holding labels and milestones, all settings | Not in an issue. A listed word in such a name is piece 6's |
| A title | No call changes the title of an issue that exists |

## Should fix, not needed for the acceptance

- **The answer doesn't say that a wait is on.** Since M2 it is normal that an issue was read and has to be read again a minute later (ten minutes for fewer comments). The text says only `searched 0 of 1 … Call it again.`, so an agent calls in a loop, and each call reads the same issues for points. One sentence is enough: `3 were read and have to be read again after 10:31.` It can come with 4b.
- **`docs/scrub.md` says "which a later piece does".** Public docs shouldn't name our pieces. Piece 5 has to turn it into `it is read again right before it moves back`; put that into its brief.

## Real cuts, about 9 lines

- **`toRead`, 4 lines:** `readAt` asks `resultFor` a second time. The issues sorted there all have a hit or an `unreadable`, and `found` has already returned both: `(issue.unreadable ?? issue.hit)?.at ?? ""`.
- **`Paused`, about 5 lines:** the union and the nested choice in `searchReport` only make two sentences. `paused?: { why: string; later?: true }`, with the sentence made where the reason is known, needs one line for the reason and one for the call.

I see no other cut worth making. The growth is the parsers and conditions for M1, M2, S2 and S3.
