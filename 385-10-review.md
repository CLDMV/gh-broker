# Row 10: review of the settings that weren't read yet

`git diff e85fabd3 f67ec6cd`, by reading only; no tests run. Head when I finished: f67ec6cd. Types looked up in the installed `@octokit/openapi-types` and `@octokit/graphql-schema`.

**Verdict: not yet. Five musts, all small.** The variables for agents and the MCP configuration stay where they may be. Nothing here concerns released code.

`settings.ts` is `src/core/verbs/scrub/settings.ts`, `saved-settings.ts` is `src/scrub/saved-settings.ts`.

## Must fix

### M1. Answers GitHub's own schema allows stop the scrub for good

A field of the wrong type throws, and that fails the whole read: no open, no delete, and `unread` can't name it. "The call can be repeated" doesn't help, since the answer stays the same. Two cases are in the schema:

- **Own search patterns** (`security.patterns`): `must_match` and `must_not_match` are `string[] | null`. The entry reads them as `"texts"`, and `null` isn't that. One pattern with `must_match: null` is enough.
- **Pinned environments** (`rules.environment-pins`): `pinnedEnvironments` may be null. `gqlEntries` then throws "the GraphQL read's list is missing or mistyped". If GitHub answers null in a private repo without environments, no such repo can be scrubbed.

**Fix:** a kind for "texts or null" in `pick`. For the pins, null becomes `Told(unsure("GitHub gave no list of pinned environments"))`: not none, but it can be named. A row for each.

**To decide:** the same dead end waits in the four routes nobody has tried. `runner_labels: null` for the standard runner, say, would stop every scrub of every repo. An entry whose answer has another form could be `unsure`, so the delete can name it. That changes 385.md, "Unknown is never none", first point ("malformed: refused, call again"), and an existing row (`scrub-settings-read` 252). I'd do it, at least for the routes in TRY-settings-rest.md.

### M2. A cache limit can be lost as "not available"

`actions.cache-limits` asks for the days, then the size. A 402 on **either** makes the whole entry "not available". If the days answer 3 and only the size gives 402, the 3 are dropped, and the delete goes on without `unread`. 385.md saw 402 for both, on Free only; one alone hasn't been seen.

**Fix:** only a 402 on the first request is the plan. After the days have answered, a 402 on the size is `unsure`. The new row `it.each([days, size])` expects the wrong thing for `size`.

### M3. An interaction limit that runs out voids the approval

`repo.interactions` saves `expires_at`. When the time comes, GitHub answers `{}`, the comparison says "these settings changed since the snapshot: Interaction limit", and at the delete the approval is void. Nobody changed anything. The shortest limit is a day, so it can fall between snapshot and code.

**Fix:** in `textOf` (`saved-settings.ts`), where an invitation's `expired` is left out already: a limit whose `expires_at` has passed counts as `null`. A limit lifted early is still a change. A row for both.

### M4. The coding agent's addresses are shown everywhere

`agentLines` gives every entry of `custom_allowlist` as a name. GitHub's schema says "hosts or URLs", so one can be an internal host, or a URL with a key in it. It then stands in the approval, in the approval's saved `list`, in `manual.md`, and in the refusal that names what is new. `webhookHost` keeps full URLs in for the same reason. docs/scrub.md says that approval and `manual.md` name the settings "never its value"; the on/off lines break that too.

The function also never gives an empty list. A repo that never used the agent gets six lines of GitHub's defaults in `manual.md`.

**Fix:** remove `agentLines` and the entry's `items` (about 20 lines). Give the entry its own reason: `No call sets these. sudo gh-broker scrub show-snapshot prints what was set.` 385.md row 90 says "the values are listed", so that line changes with it. If you want lines in the list, give the number of addresses only.

### M5. The security configuration's status changes by itself

`security.org-configuration` compares `status`. The schema has `attaching`, `updating` and `failed` beside `attached` and `enforced`. A snapshot taken while GitHub is `updating` differs from `attached` a minute later: the approval is void for nothing.

**Fix:** compare the name, and of the status only whether it is attached: `attached`, `attaching`, `updating`, `enforced` and `failed` count as one. `detached`, `removed` and `removed_by_enterprise` stay different, and the list shouldn't call such a configuration something to set again.

## The questions

1. **Taken for "none".** M2 is the only one I found. The others:
   - Interactions: only `{}` is none; anything without its fields throws.
   - 405: "not available" only with the text `Server Error`; private repos aren't asked at all.
   - Patterns: only 404 `Feature not available`. Not known: whether a repo whose secret scanning was switched off later answers the same and still has patterns. Add it to the TRY file.
   - Code scanning: only 403 `Advanced Security must be enabled`. Any other 403 is unread.
   - AI scan: 404 is the plan only in a private repo, unread in a public one. That rests on a missing right giving 403, seen on Free only.
   - Agent variables and pins: an empty list is none. It rests on 403 and `FORBIDDEN` without the right; both are in the TRY file.
   - Coding agent, Copilot review, runner choice: every 4xx is unread. Organization's configuration: only 204 is none.
2. **Silent "couldn't read".** None in whole entries: each is in the list and can be named, except for M1. Single fields can be silent, see S1.
3. **Routes.** The paths match the types; no address ends with a slash or a variable part.
   - Bypass list: the schema says it holds 100 users at most, so 100 without a `Link` header is complete. If GitHub ever cuts it at 30 without a header, nobody notices. One line for the TRY file.
   - Patterns: the types have `page` as well as a cursor, so a second page may simply work. The comment in the entry and the TRY file say it can't.
   - `include_drafts` isn't in the installed types, and `pick` doesn't check names. Say where it comes from, or leave it out.
4. **Values.** Variables for agents and the MCP configuration are only in root's saved state and in `show-snapshot`. Refusals, `settings_diff` and `manual.md` give labels and names; a failed read names the field, never what was in it. The patterns' texts likewise. M4 is the exception.
5. **Voids for nothing.** M3 and M5. The order of lists and keys doesn't count, `updated_at` isn't saved, and a setup that isn't configured keeps no languages. One rest: GitHub may add a language to a **configured** setup by itself after a push. I'd leave that.
6. **One function per question.** Yes, but for the AI scan, see the cuts. `variableId` and `VARIABLE_PAGES` were moved, not copied.
7. **The list's words.** "Doesn't set these again yet" is right for all of them. Two are thin, see S2 and S3.

## Small things (no second round)

- **S1. Copilot review:** if GitHub leaves out one of the five fields, nothing says so; only an empty answer does. Whether a field that isn't set is left out has to be tried first. Then `required`.
- **S2. Own search pattern:** 385.md (rows 86) wants the warning `It can contain the removed thing.` The common sentence doesn't have it. Give this entry its own reason.
- **S3. Links:** agent variables, runner choice, Copilot review and the coding agent have no `page`. A refusal then sends the owner to `/settings`, where these aren't. Look the pages up on GitHub; I don't know them for certain.
- **S4. Code quality:** no private repo has been tried, and it isn't in the TRY file. If Free answers 403 there, every delete asks for "Administration", which the token has. Add it.
- **S5. Before the release:** each untried route that answers 4xx makes every delete name it in `unread`. With four or five of them that is the normal case, not the exception. Do the tries first.
- **S6. MCP configuration:** GitHub calls it free-form, but only lists under `args` keep their order. Letting every list below `mcp_configuration` keep it is the safer rule.

## Cuts

| What | Lines |
| --- | --- |
| `agentLines`, `onOff` and the row for them (M4) | about 22 source, 15 test |
| AI scan: its own `try`/`catch` answers "what does this 404 mean" beside the table's `absent`. Give `Absent` a `private?: true` that `answerOf` checks, and the entry is data like the others | about 6 |
| The last row, "leaves no entry of the list that nothing reads": no entry can have the result `look` any more, so it can't fail. The type of `look()` does this job | 4 test |

The musts add about 15 source lines. So it ends below today's size.
