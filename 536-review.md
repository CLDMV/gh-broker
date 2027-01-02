# Review of 536.md

By reading only: the design, `origin/next`, worktree `383b` (e5fd0a59), GitHub's docs, the answers in `tries-2`, and four live reads with `content_edit_history`. Line numbers are `src/scrub/service.ts` in `383b` unless said otherwise. "Part N" is the design.

**Verdict: the main mechanism is right (search in `prepare`, right before every request). Not ready to build: 7 must-fixes, one more choice for the user.**

## Must-fix

**M1. A pasted list can spill into the shell (part 1, `set-words`).** Input ends at an empty line. A pasted list with a blank line in it ends there; the rest of the paste goes to the shell, is shown, run as commands and saved in its history. The same happens when a line is refused half-way (too short).
*Fix:* ignore empty lines, end only on Ctrl-D, check the lines after the end, and on every exit (also Ctrl-C) read and drop what is still waiting before the terminal is given back. Row: a paste with a blank line and a too-short word in the middle leaves nothing unread.

**M2. `masked()` breaks answers, and it is a better oracle than the rebuild (part 1, part 6).**
- It replaces a word inside any text. Part 3 allows a word that is part of the repo's name. Then `sudo gh-broker scrub resolve example-org/repo …` becomes `… [listed word]-org/repo`: recovery commands, `manual.md` and the audit row's chain name can't be used. Run over serialized JSON, a word such as `main` or `snapshot` also changes field names and phases.
- It replaces only the matching part. If an answer repeats something the agent sent (a waive reason, an item name), one call tests hundreds of guesses and shows which one hit, with no budget and no refusal row.
- It needs positions in the original text, but `wordsIn` by design returns none, and the forms change the text's length. As written the two parts contradict each other.

*Fix:* no replacement over finished texts. Mask the **values** where they enter a text: names and texts from the snapshot, issue and label names, and GitHub's error text. Use `wordsIn` on the whole value; on a hit the whole value becomes `labels entry 3` or `GitHub's answer holds a listed word and isn't shown`. Repo names, commands, phases and fixed text are never touched. Never echo text the agent sent.

**M3. A hit on a move that is already open leaves only `retire --strand` (part 4, "An issue that was sent and got no answer").** `issue_rebuild` refuses while a move back is open (`lookBeforeCreate`, 9881; text in `moves.ts` 575), so "A rebuild is always allowed" (part 7) is wrong here. After the delete, one such issue ends the whole scrub and strands every issue not yet back. It is reachable: a request without an answer, then root adds a word (allowed at any time), or somebody edits the issue in holding. Choice 2 is no way out for a word in the present text, in an earlier title, or while the strict form is built. #383 forbids the rebuild because a late request could put the original beside its copy.
*Fix:* give root one way per issue, for example `resolve <chain> <n> --rebuild`: allowed only when a look finds the issue still in holding and the last request is older than a fixed time, with the remaining risk written out. It ends the open move and frees the claim. This changes a rule of #383, so the user has to see it. At the least, `set-words` must refuse or warn while a move back is open, and part 7 must say what is true.

**M4. The saved results can't tell "searched in holding" from "searched after the return" (part 4).** `finish` reads returned issues "that have no result under the current list". But each issue already has one from the first search, so nothing is read again, and the second-long gap, a move adopted by the pre-check (10064, a move by hand) and moves settled by `resolve` pass `finish` unread. The next sentence ("every returned issue once") wants the opposite.
*Fix:* a result carries where it was read: `{ kinds, in: "old" | "holding" | "new", node }`. `finish` accepts only `in: "new"` with the landed node id. Every arrival drops the earlier result, in the one function that records arrivals (`applyArrival`), not in each command.

**M5. A saved hit is final, so choice 2 can't work (part 4).** "A saved hit of the current list refuses earlier … without a new read", and `issue_search` goes on where it ended. After a person deletes the bad version, nothing reads the issue again: `issue_transfer_back` refuses for good. The same for a saved `unreadable`.
*Fix:* drop the short cut. The read in `prepare` decides alone; an issue with a saved hit costs one more query, and claim and budget come back anyway. If the short cut stays, `issue_search` needs `issues: [12]` to read chosen ones again.

**M6. A changed list doesn't reach what was already written (part 2, "from the next move or write on").** Moved issues are searched again; rebuilt issues, rebuilt comments, labels, milestones, environments and the description that went out under the old list are not, and nothing says so. A word remembered late is the case part 2 names.
*Fix:* `issue_search` in `created` and later reads rebuilt issues and placeholders too. Restored settings are compared from the snapshot without a read. Hits go to the same list `finish` prints.

**M7. The search makes the privacy check old (part 4).** `prepare` reads the repo's identity and privacy as "the last look, right before every request" (`moveRequest`, 5043–5067). A search "beside" it can take many pages and up to 10 seconds each. If the search runs last, the move can go into a repo made public meanwhile; if it runs first, the design's "about a second" holds only without more waiting.
*Fix:* fix the order: write slot, search, chain read again, identity and privacy, mark, send. Say that the chain is read again after the search, because a halt or a new list can arrive during it: compare the list id there.

## Should-fix

**S1. Partial copies right after a move look complete.** `tries-2` shows wrong reads for up to 7 seconds after a move (section I). `totalCount` comes from the same half-copied issue, so count and list agree. A small repo can be searched that soon, and so can an issue just back.
*Fix:* keep the counts of the first search (comments, versions, renames). Fewer now = `try again`, then `unreadable`. For returned issues compare with the counts of the search before the move.

**S2. `try again` can last forever (parts 4, 5).** A single issue with many long versions can hit the 10-second or resource limit each time. Halving stops at one issue. Then the delete's reserve and `finish` never pass, and the text says "Call again".
*Fix:* below one issue, shrink the pages (100/50/10 → 25/10/5 → one connection at a time). If the smallest page still fails in two calls, the result is `unreadable`, which has a way out.

**S3. Letters-and-digits form: long numbers hit by chance (part 3).** The limit of 8 keeps out `10.0.0.5` but not `10.20.30.40`, which becomes `10203040` and hits ids, dates, hashes and other addresses.
*Fix:* this form only for words with at least 8 characters **and** at least 4 letters. Row for a long address.

**S4. Addresses inside longer addresses (part 3).** "Inside a longer word counts" makes `10.0.0.5` hit `10.0.0.50` and `110.0.0.5`: needless rebuilds that lose authors and dates.
*Fix:* for a word that starts or ends with a digit, no further digit may stand directly beside it. That is no hole for an address.

**S5. Misses the user wouldn't expect (part 3).** `10-0-0-5` (as in `ip-10-0-0-5`), `10[.]0[.]0[.]5`, other ways to write an IPv6 address, `\u0065` escapes in pasted JSON, `xn--` domains.
*Fix:* cover the first two for addresses (treat `-`, `_`, `[.]` as `.`); name the rest in the docs and in the approval's sentence. Also: a lone `%` makes `decodeURIComponent` throw, so decode piece by piece and never throw with the text in the error.

**S6. The oracle is wider than part 1 says.** `issue_search` has no budget and gives an answer per issue and kind of place: guesses put into the holding repo's issues are tested many at a time. A refused rebuild gives claim and budget back, so it is free, and repeated refusals can be coalesced into one audit row a minute (`router.ts`, `err.coalesced`), so "each one is an audit row" isn't certain.
*Fix:* state it honestly: the list is kept out of answers, it is not secret from an agent that guesses. Don't coalesce these refusals, and show the number of refusals in `show-words` and in what `finish` prints. More machinery isn't worth it.

**S7. The words' file and crashes (part 2).** Not mentioned:
- `JSON.parse` quotes the file in its error; `readScrubFile` avoids that for the state, the new reader must too.
- The unit sets no core limit: add `LimitCORE=0`.
- No error may carry the searched text or GitHub's body as `cause`.
- `dropUnusedWords` at start must take the state's lock, or it deletes a file that `set-words` has written and not yet named.

**S8. `show-words` prints into the scrollback (part 1).** A terminal check doesn't help when the user's terminal is a tmux pane the agent's account can read (`capture-pane`), and scrollback stays.
*Fix:* alternate screen, cleared on a key press, and a line that says not to run it in a tmux session shared with an agent.

**S9. Values stay in the state in other ways (part 2).** The list is deleted, but `restoreFailures`, `waivedItems` and `restoreKinds` keep item names (a label called like the word) for 30 days and in every `.bak`; the archives and the snapshot hold the original texts. Part 2 reads as if nothing were left.
*Fix:* say so in part 2 and the docs. With M2, store failures and waives of hit entries under `entry 3`; the "all settled" count (445) must then map that name.

**S10. A hit isn't GitHub's 422 (part 6).** Texts would say GitHub refused (`last failure: 422`). And "the agent may waive" isn't true for all: a protected environment needs root (519). A 422 without a kind is also exactly what makes it waivable by the agent.
*Fix:* a failure kind of its own, `listed`, with its rule in `waiveRefusal` and its own text.

**S11. Errors of the search inside `prepare`.** A 404, 403 or rate limit thrown there is read as GitHub's refusal of the move (`heldUnsent`, 5635, `isRefundable`), so the text would say the transfer failed at GitHub.
*Fix:* `prepare` throws one own refusal for hit, unreadable and try again, without `status`.

**S12. `abort` shares `prepare` (part 8).** The design doesn't say how the search is skipped. If by action name, a second rule appears beside `chain.delete.confirmed === null`, which `moveRequest` already uses.
*Fix:* one function, "does this move go into the recreated repo", for both.

## Low

- **L1.** Choice 1, row "Words in the agent's transcript: No" is untrue when the agent prepared the `--file`, which the recommendation offers.
- **L2.** "Only two functions ever hold the words" leaves out `set-words`, the store and `masked()`.
- **L3.** Not searched and not named: project board fields, issue type of a moved issue, titles of linked issues. Add to the approval's sentence.
- **L4.** `finish` deletes the list while `manual.md` still says "Look at it". Tell the user to run `show-words` before `finish`.
- **L5.** `totalCount` of `timelineItems` with `itemTypes`: the schema also has `filteredCount`. Try which one counts only renames, or every issue with other events reads as incomplete.
- **L6.** Names a user reads: `set-words`, `show-words` and `issue_search` are fine; no camelCase beyond the existing `scrubToken`.

## Settled now, take out of "Not verified"

- **`diff` holds the whole text of a version.** Live reads of PRs #171, #173 and #127: every version has the full body with its full length, also where little changed. Keep one row for it.
- **A move keeps old versions**, of the text and of an edited comment, after one and two moves (`tries-2`, H). The premise of #536 is proven. Earlier titles: still open.

## Checked and right

- **Every request passes `prepare`:** first, repeat (#383), later calls, `settle`. `resolve --adopted` sends nothing. An adopted landed move isn't searched before, so it depends on M4.
- **`abort` without a search is right.** It goes only into the original repo, which must be private at that time (`requireReturnable`) and had this history before. If the user makes it public again later, nothing is new.
- **Old scrubs, batch, restart:** right as designed.
- **GitHub's limits:** 5,000 points an hour, 500,000 nodes, 1–100 per page, 2,000 points a minute, 60 s of GraphQL time a minute, 10 s per request and partial results all match the docs. 530 / 100 = 5 points holds; 140 × 5 is 700, not 750. The seconds are guesses, as the design says.
- **100 versions:** the original and the latest 99, as the docs say.
- **Places written:** compared with every `this.gh.…` call that writes; only the marker file in the private holding repo (`writeHoldingMarker`) isn't named, and it needs no search. The merge settings, features and permissions hold no free text.

## The choices

1. **Real choice; A is right.** It departs from "the approval shows the list", so the user must say yes to exactly that. Fix L1.
2. **Real choice; same recommendation:** counts as gone, after the try. The docs support it (authors and write access can delete a version; editor and time stay). It needs M5 to be of any use. The try must also cover the original version and a comment's version, and look again after the move.
3. **Decided silently: settings only administrators or collaborators see.** Webhook addresses and variables are refused like public text. These are where a host name belongs, so a scrub that removes host names from code would drop working settings. It follows the user's words ("every text scrub writes back"), but the user probably thought of public text. Ask: refuse (as designed), or write them and name them in the approval. **Recommended: write webhook addresses and variables, list them; refuse everything that is visible with the repo.**
4. **Also silent, smaller:** a hit found after the return doesn't block `finish`. Right, since only a person can act, but it is an exception to "a hit = rebuilt" and belongs in the user's list.

## What could be left out

- `masked()` as a net over everything (M2): masking values is smaller.
- The early refusal from a saved hit (M5).
- Hits per word in `show-words`: it needs a second result per word and issue, which `searched` doesn't hold and which would tie words to issues on disk. Count while searching and keep only totals in the words' file, or leave it out.
- Asking again when a word is in the repo's name: the first search shows the number.

---

# Second round

By reading: 536.md (243 lines), 517.md, TRY-RESULTS.md, worktrees `383b` and `517` (both e5fd0a59; 517 has no code yet), `397e` and `all`. "R" is new in this round.

**Choice 1 is decided: B.** The agent passes the list, the approval prints it in full. 536.md is still written for A. What B needs is in the last part, B1–B7.

**Verdict: not ready as a whole; pieces 1 and 2 can start now.** The mechanism holds. Before the rest is built, R1–R4 must be corrected and parts 1, 2, 8 and 9 rewritten for B with B1–B4.

## The first round

| Point | State |
| --- | --- |
| M1 paste, S8 `show-words` | Fall away with B |
| M2 masking | Solved |
| M3 open move with a hit | Solved by `--rebuild`, but `finish` can then get stuck: R2 |
| M4 place of a result | Right idea, but the record in the new repo has no new node id: R1 |
| M5 saved hit | Solved |
| M6 changed list | Solved; the settings part sits in the wrong piece: R4 |
| M7 order | Solved; the lock slots don't fit: R3 |
| S1, S2 | Solved in the rule. What is saved can't hold it: R5 |
| S3–S5, S7, S9–S12 | Solved. One new miss from the digit rule: R8 |
| S6 | Reason accepted, see below |

## Must-fix

**R1. A returned issue has no usable node in the record, so `finish` can't pass (part 4).** `recordArrival` (`moves.ts` 612 ff.) keeps the **old** node id as the key of a `transferred-back` record and drops the new one. `issueTransferBack` even passes the old id as the new (`nodes: [{ nodeId: sourceNodeId, … }]`, twice). GitHub answers the old id with NOT_FOUND. `resultFor` "for the node the record has now" would compare with, or read, an id that no longer exists. `397e` adds `landedNode` for the answered move and the adopted one, but it isn't in `383b`; `--accept-shift` and states of an older version have none either.
*Fix:* say that piece 4 needs #397e's `landedNode` carried over into `recordArrival`. Where it is missing (accept-shift, older state, a rebuilt issue stored with `""`), read by `landedNumber`, check it, and save the node found. Row: an accepted shift and an old state without `landedNode` reach `finish`.

**R2. After `--rebuild`, a late original can leave `finish` without a way out (part 4).** `finish` wants the original "seen in the holding repo and deleted by `holding_delete`". If it did arrive late, it is no longer in holding: `holding_delete` refuses ("gone from holding and not archived"), and that stays so after a person has deleted the arrived original. Also, `issuesAt` returns **every** issue of that second, so a sibling created in the same second and properly returned would stop `finish` for good.
*Fix:* `finish` is content when the original is in neither place: not in holding, and not in the new repo's listing. The listing leaves out every number the chain has recorded (`landedNumber`, rebuilt ones). The refusal names the way: a person deletes issue #n in the new repo, root runs `resolve <chain> <node> --gone --reason …`, then `finish` again; check that `--gone` settles such a record.
The listing itself is needed: `holding_delete` counts "gone and archived" as deleted, which is also what a late arrival after a failed delete looks like.

**R3. "For a locked issue both slots" at step 1: at that point nobody knows that it is locked.** The lock is read with the search, step 2.
*Fix:* take it from the node read the move makes before (`issueNodeById`; #517 already adds the lock there), and take one or two slots by that. If the search then shows a lock nobody expected, stop as `try again`; the next call takes two. The holding repo is private, so this is rare. Write the same sentence into 517.md, because it is being built now.

**R4. Piece order.**
- Piece 5 needs piece 4: the counts of the last search are compared in `prepare`, and piece 4 saves them.
- "Compares the settings already written" (piece 4) needs the writer's table (piece 6), which knows what is text and what a hit does. Move that part to piece 6, or it is a second copy of the rule.
- With B the words must be there before the reserve, because the reserve wants finished results. So taking the list belongs to pieces 3 and 4, not 8. Piece 8 keeps the approval's text, old chains and the docs.

Order: 1, 2, 3, 4, 6, 5, 7, 8.

## Should-fix

**R5. The saved shape can't hold two of the rules.** "Fails in two calls" and "the same lower counts 10 minutes later" need something saved that isn't a result: `{ failed: n }` and `{ lower: counts, at }`, beside the last good result, which must not be overwritten.

**R6. If renames don't survive a move, every renamed issue costs 10 minutes.** That is still unverified. In that case the count is lower for good: each one stops the walk, which goes in number order, for 10 minutes, and again before `finish`. "Some issues are rebuilt without need" is no longer the effect.
*Fix:* judge renames apart: fewer renames, with comments and versions complete, is no reason to wait once the issue has been in its place for a minute. Or advise a second `issue_search` in `moved-out`, which starts all the clocks at once.

**R7. The hour must count from a request that was really sent.** The entry is saved in step 3; if step 4 or 5 fails nothing goes out. For a first request the "not sent" path takes the entry back. For an open move it doesn't: `confirmMove` ends as `waiting`, the entry keeps the new time, and the hour starts again with every such call.
*Fix:* put the earlier time back when nothing was sent, also for an open move.

## Low

- **R8.** The digit rule must look at the original neighbours. In the letters-and-digits form `server-ab10 2026` becomes `serverab102026`, so a word ending in `10` is missed there. The plain form usually still finds it.
- **R9.** Choice 3's reason isn't complete: Actions prints variables unmasked in its logs, and in a public repo everybody can read those. One sentence in the approval is enough.
- **R10.** `retire`'s steps by hand must not list an issue marked `--rebuild` among those to move.
- **R11.** Placeholders have a fixed title and must be deleted before `finish`; no need to search them.

## The three not taken over

- **Results stay at an arrival: right.** An id never comes back: three moves of one issue, back and forth between the same two repos, gave a new id each time, and repeating a finished move did nothing. So an old result can't become valid again. Adopted and repeated moves: the same, once R1 holds, because `in` differs as well. `abort`: the issue is in the old repo with a new id, and gets a new number too, so a later move out needs a new result; the delete's reserve asks for one.
- **Lower counts believed after 10 minutes: right.** The slowest wrong read lasted 7 seconds, and a comment deleted by a person must not block for ever. A deleted *version* stays in the list, so it doesn't lower the count. With R5 and R6.
- **No counter of refusals: accepted.** Each refusal is an audit row, and the text now says plainly that the list isn't secret from an agent that guesses.

## The order in `prepare`, with #517

Slot(s), search, one save with the chain read again, unlock, privacy, send: **right, and it agrees with 517.md** (debt and entry in one save before the unlock, privacy last). Apart from R3 and R7, two things to write down:
- Taking the entry back must leave the lock's debt alone, or an unlocked issue is forgotten.
- Moves out and `abort` skip only the search. They read the lock from the node read.

## One hour for `--rebuild`

**Sensible.** GitHub ends a request after 10 seconds, and reads were right after 7 at most. The broker treats an unanswered delete as possibly running for 10 minutes and releases it after a day, but a late delete loses a repo; a late move only brings an issue into a private repo, where the walk or `finish` stops. An hour is well above the first and needs no day. That a request can't arrive later isn't proven (`tries-2`, "Late requests"), and the design's text says so. The real protection is deleting the original soon, as the text asks.

## What B needs

**B1 (must). Which call: `issue_search`, no action of its own.** `issue_search({ scrubToken, words: [...] })` saves the list and starts; further calls leave `words` out. "Nothing to search for" is `words: []` with a `reason`; without it an empty list is an error. The rules of part 3 (length, number) are checked here, all at once, and refused by position in the list, never by repeating the word. The same words in another order are the same list.

**B2 (must). How the approval binds to exactly that list.**
- Each list is saved once, under a random id, and never changed. The reserve of the delete puts the id on the reservation, and per repo on each batch item.
- `useApproval`'s `check` (5908 ff.), which runs before the code is looked at and again after it, compares the id with the chain's. Another one: void, no code spent. The draw of a batch item compares too.
- With the code, the chain gets `words.approved = id`. After the delete only that list is used.
- **The state also needs a fingerprint of the list,** keyed with the chain's secret nonce. A random id proves nothing once the file is gone: after an `import` or a damaged file the agent has to send the list again, and could send a shorter one. Only the same list is then taken without a new approval. The fingerprint stays in the root-only state and is never shown.
- The approval prints from the saved file, not from the call.

**B3 (must). A changed list.**

| When | What happens |
| --- | --- |
| Before the delete is approved | New id. Void: all search results, a waiting delete reservation, this repo's ready batch item (`withoutDeleteApprovals`; its reason text says "changed by root" and must change). The session, the snapshot and the npm approval stay |
| While a delete's code is in use | Refused, as `withoutDeleteApprovals` does today |
| After the delete | The approved list stays in force. The new one is only a proposal until a code approves it. No new kind of approval: it goes with the next `session_open` (a continuation), whose approval prints the whole new list and what was added |
| After the delete, a word is missing from the new list | Refused. The agent can't shorten it. A word that hits too much is seen before the delete, in the numbers |

After an approved change, everything is searched again, also what is already back (M6). Root's "allowed at any time" (part 2) goes away.

**B4 (must). The approval must be readable, because it is now the only check on the agent.**
- One word per line, quoted, with the number of issues it hits. This number is worth having now: it shows a word that hits everything and one that hits nothing (perhaps misspelled). It needs results per word in the root-only state.
- Everything through `escapeText`: a word with a line break, an invisible character or a direction mark must show it, or a word could fake a line of the approval.
- The number of words and issues belongs in the first lines, which survive a collapsed answer (`docs/scrub.md` 255). 200 words of 200 characters are 40,000 characters nobody reads: at most about 100 words of 100.
- In a batch: a list shared by several repos is printed once, with the repos it is for.
- One fixed sentence: `The broker searches only for these words. If something you wanted removed isn't here, it isn't searched for.`

**B5. Findings that fall away.** The oracle (first round M2, second bullet, and S6): the agent knows the list, so guessing tells it nothing. With it go the "not coalesced" rule and the paragraph "What can't be prevented". Also M1, S8, L1, L4, the terminal rules, `set-words`, `show-words`, `set-words --none`, and the sentence of `set-words` about an open move (now in the answer of `issue_search`).
**These stay:** masking whole values, never repeating what the agent sent, no `cause`, `LimitCORE=0`, the JSON error. The reason is now the journal, not the agent.

**B6 (must). Where the names could reach the journal.** A successful answer isn't logged: `callScrub` writes only the action's name and the chain. So the approval's text and `issue_search`'s answer may hold the words. The rest:

| Place | How | Fix |
| --- | --- | --- |
| **Every refusal** | `router.ts` writes `detail: err.message` into the audit row. What the agent reads in an error is in the journal, word for word | No error ever holds a word, a name with a hit, or text the agent sent. `shown` stays |
| **GitHub's errors** | Quoted in many refusals through `errMessage` | Through `shown` |
| **`manual.md` lines** | If the file or state can't be written, `store.ts` (`logLines`) prints the **whole line** to the journal. Lines hold label names, waive reasons and "no words" reasons | Mask before the line is queued |
| **Free text of the agent** | Session name (in the audit row's `scrub.session`), scrub id, waive reason, reason for no words | Run `wordsIn` over each where a list exists; a hit is refused without repeating it. The session name and scrub id come before the list: check them when it arrives |
| **Root's `waive`** | `cli/scrub.ts` writes the entry's name and the reason into the audit row | Entry number instead of the name; the reason checked too |
| **`pending`, `session_status`, `otp_status`** | Two of them need no token | Number of words only |
| **State, `.bak`, reservation, batch item** | Copied as a whole by `reset` | Id and fingerprint only, never words |
| **Marker in the holding repo** | Holds repo names and phases | Nothing about the list |

A row should run a whole scrub with a word that is also a label, a waive reason and part of a GitHub error, and look for it in everything written to stdout, stderr, the state, its `.bak` and `manual.md`.

**B7. What the owner should know about B.** The list is as complete as the agent makes it. The broker holds the agent to the list it showed; it can't tell that a name is missing.

## Could the broker notice that the cleaning replaced something that isn't on the list?

**No, not for the code.** The agent rewrites it on its own machine and pushes the result. The broker sees neither the old code nor the tool's list of replacements, and after the delete there is nothing on GitHub to compare with. Doing it would need a copy of the old code and a comparison: a new mechanism.

**A weak sign exists for issues, from what the design already has.** An issue whose search was clear but which the agent rebuilds all the same was changed for a reason that isn't on the list. One line in `finish` and `manual.md` is enough: `3 issues were rebuilt although no listed word was found in them: #4, #9, #12. If a name was removed there, it is missing from the list.` It proves nothing (an attached picture is a good reason too), comes after the delete, and says nothing about the code. Comparing old and new text of a rebuilt issue would be possible, since the broker has both, but that is new work and can't tell a removed name from a better sentence.
