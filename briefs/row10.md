# Row 10: the settings that aren't read yet

Read first: common.md; briefs/row8-part2.md; 385.md: the rows 11, 12, 64, 66, 70, 73, 79, 81, 86, 87, 89, 90, 91 and 101, "What GitHub answers", "Unknown is never none"; 385-8-1b and 385-8-2a/2b reviews (what went wrong before); ORDER.md lines 212 and 332.

**Goal.** `inventory.ts` still has entries that `look()` answers with "This version doesn't read these", because no entry of `SETTINGS`/`READ_SETTINGS` has their id: interaction limit, limit on open pull requests, variables for agents, pinned environments, cache limits, own search patterns, code scanning setup, AI scan, code quality setup, Dependabot runner choice, Copilot review settings, and whatever else you find by comparing the two lists. Each gets its read in `settings.ts`: saved with the snapshot, compared before the delete, named in `unread` when it can't be read, shown in the list with its names. When you are done, `look()` has no entry left that isn't read, or the plan says for each one left why GitHub can't be asked, and that one is "by hand" with its link, never silent.

**Not here:** writing anything back (rows 20, 22, 24). An entry that is only read stays "by hand" in the list until then.

**Rules**
- One entry per setting in the table, with the helpers that are there (`one`, `ofRepo`, `ofGraph`, `reads.list`). No second way to read, no code for a single setting outside its entry.
- `null` = there is none, absent = GitHub didn't say, `{}` = somebody it doesn't name. Every field GitHub may leave out is told apart from "none". What answer means "none" comes from 385.md's table; an answer that isn't there is "couldn't be read".
- Exists only for public or private repos, or depends on the plan: as the entries around it do it.
- The permission each one needs, for the refusal's text. If one needs a permission the scrub token's instructions don't name yet, list it in your report; I bring it into the instructions.
- The route's types come from the installed `@octokit/openapi`; a route it doesn't know is a question for the plan. Beware: octokit drops a slash an address ends with.
- A list longer than one page, and a list GitHub cuts.
- Secrets: only names. A value of a variable for agents is saved like the other variables and never printed in a refusal, the journal or an audit row.

**Rows:** for each setting: read, none, no answer, no permission, changed between snapshot and delete; one for the whole: every id of `look()` is in `READ_SETTINGS`. The fixtures' part shows what the stand-in GitHub must answer.

Size 280 source, 340 tests. Plan first, with a table: id, route, what "none" looks like, permission, visibility or plan, source for each (docs link or 385.md line), and what isn't known and has to be looked up on GitHub.
