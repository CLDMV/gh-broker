# Row 17, second part: the two broker actions of the search

Read first: common.md; publish.md part 1 and part 2 in full (part 3 only for who uses the result later); row17-command-review.md; the command as it is: src/cli/search.ts, src/scrub/git-search.ts and its rows; 387b's `checkCall`; the word list of 536 (`words.ts`, `words-store.ts`, `holdsListed`); `refs.ts` (`readRefs`).

**Goal.** The command `gh-broker search` calls two actions the broker doesn't have yet:
- `search_words {scrubToken, repo}` → `{ list, words, private, wiki }`
- `search_report {scrubToken, repo, report}` → a text the command prints

The result is saved with the chain, so that `publish` (row 29, not here) can ask for it.

**Rules**
1. **Who may ask:** only the chain's own agent with the scrub token, only for the repo the chain is about now (the recreated one if there is one), compared without case, refused before anything else. In which phases: the plan proposes it (publish.md part 3 step 1) with the reason.
2. **The words never leave this one answer.** Not in the journal, the audit row (which says that the list was handed out, to whom, with its id), an error, a refusal, manual.md, session_status. The answer's own logging: prove with a row that nothing on the way writes it, at every log level the broker has. An approved list only; a proposed one is refused.
3. **The report is input from an agent:** every field checked for shape and size by one function; nothing of it is printed raw; unknown fields refused; numbers whole and not negative; commits hex; paths up to 500 characters, cleaned as every foreign text; at most 40 places, `places` at least their number. A refusal names the field, never its value.
4. **Is it about this repo, now?** `list` is the approved list's id; `rules` equals the broker's own digest (`rulesDigest`); `refs` equals the digest over GitHub's own list, read by the broker when the report comes. Unread, cut or slow refs: refused with "couldn't be read", nothing saved. One function forms the digest for both sides.
5. **The wiki:** the broker reads the wiki's refs itself (`info/refs` of the wiki's repo) and compares; `null` is checked the same way. This goes to another host than the API: the plan says how it's asked, with which token, what is never logged, the time limit, and what each answer means. Can't be read: saved as "unread", never as "none".
6. **A second report** for the same refs, wiki and list doesn't replace the first: the one with more places counts, both are remembered as a number. Other refs, wiki or list: the new one replaces the old.
7. **Empty list:** decided: no report. `search_words` answers with an empty list, the command ends with 0 as it does, and the later approval will say that no names were approved.
8. The result dies with the chain's list: cleared where the list is cleared, by the function that does that.
9. Help texts, argument table, docs/scrub.md: both actions, and one line on the command. An agent is told not to call `search_words` itself but to run the command; the call's help says why.

**Rows:** each refusal; the exact text; an end-to-end row with the real command against the real service through a socket, with a small git repo as the clone and the stand-in GitHub for the refs; the journal row; a crash between the check and the save; downgrade and a saved state without the new field. Mutants for each comparison.

Size: 170 source, 230 tests. Plan first, at most 60 lines, with the texts word for word and the saved fields.
