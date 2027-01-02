# Review: ORDER row 8, part 1b (rulesets, branch protection, ref names, #557)

Head `9069065e7642b572e1cf3b889d0827533d54124b`, everything after `3a97a9ba`. By reading; no tests were run. All commits signed, worktree clean.

**Not accepted yet: three must-fixes, all small.** No case was found where existing branch protection reads as "none".

## Must-fix

**M1. The saved rules lack the ids a restore needs.** `settings.ts`, `EXCEPTED_QUERY` with `actorOf`, `RULES_QUERY`, `rules.environment-apps`.
- `createBranchProtectionRule` takes only ids: `bypassForcePushActorIds`, `bypassPullRequestActorIds`, `pushActorIds`, `reviewDismissalActorIds`, and `appId` in a required check. A deployment protection rule takes the App's number as `integration_id`. Saved are only login, slug and `enabled`.
- Case: `main` lets only the App `deploy-bot` push. After the delete the rule is gone and the snapshot says `{type: "App", name: "deploy-bot"}`. The id must then be looked up by slug. Whether the scrub token can do that for a private App has not been tried, and a login or slug can have been renamed or taken over by somebody else.
- Fix: ask `id` on `User`, `Team`, `App` and on the check's `app`, and keep it beside the name. For environments also pick `id` (number) from `app`. About 4 lines.
- Row: a rule with a user, a team and an App in `pushAllowances` and a check bound to an App; the value holds each one's id, type and name. A second one: an environment's App with `id: 7` is saved as `{ id: 7, slug: "gate", enabled: true }`. Today no row has a team or an App as an exception at all.

**M2. An empty public repo reads as "missing, needs Administration".** `settings.ts`, `protectionOf`.
- The code expects such a repo to have no `default_branch`. GitHub's schema makes that field required, and an empty repo gives a name there. The protection call then answers 404 `Branch not found` (our own `TRIES.md`, step 13, says so). That isn't `Branch not protected`, so it is thrown and becomes unread with a permission that can't help.
- Case: a public repo used only for issues, without code. The person is sent to fix the token, nothing changes, and the switch to private waits for `unread`.
- Fix: in a public repo take 404 `Branch not found` like `Branch not protected`. The list alone then counts, as 385.md says. That is safe: a token without the right gets `FORBIDDEN` for the list itself (try A).
- Row: public, `default_branch: "main"`, empty list, 404 `Branch not found` gives `{ value: [] }`; the same in a private repo stays unread. The row "without a default branch" may stay, but it isn't the real case.

**M3. `rules.environment-apps` names the wrong permission.** `settings.ts`, `needs: "Administration"`.
- Both of its calls need **Actions: read**: GitHub's page of permissions for fine-grained tokens lists both there, and the tries saw `actions=read` in the header for `/environments`.
- Case: a token without Actions. The person adds Administration, and the entry is unread again.
- Fix: `needs: "Actions"`.
- Row: a 403 on `/environments` gives `{ unread: { why: "forbidden" }, needs: "Actions" }`.

## 1. `protectionOf`, case by case

| Repo | Answers | Result | Right? |
| --- | --- | --- | --- |
| Any | The list has rules | The rules | Yes |
| Any | Token without the right | GraphQL `FORBIDDEN`, unread | Yes, seen |
| Public | Empty, 404 `Branch not protected` | None | Yes. Rules for patterns would be in the list |
| Public | Empty, default branch answers 200 | Unsure | Yes |
| Public | Empty, any other 403 or 404 | Unread | Yes, but see M2 |
| Public | No `default_branch` | None | Safe, but doesn't happen (M2) |
| Private | Empty, 403 `Upgrade to GitHub Pro` | Not available | Yes, seen |
| Private | Empty, 200 or `Branch not protected` | Unsure | Yes, as designed |
| Private | Empty, no `default_branch` | Unsure | Yes |
| Made private between the two calls | Empty, 403 `Upgrade…` while `private: false` was read | Unread | Yes |

The list and its inner lists are checked against `totalCount`, so a cut list throws.

## 2. A ruleset without `bypass_actors`

**Right to make the whole entry unread.** GitHub leaves the field out when the token may not write rulesets. That is a right on the repo, so it is missing from every ruleset at once; naming one gains nothing.
- The user sees `GitHub didn't say who may bypass a ruleset`, needs Administration. To do: give the token Administration **read and write**, then `settings_snapshot`. Otherwise note the rulesets by hand and name `rules.rulesets` as `unread`.
- Read-only Administration isn't enough, and the answer can't say so. Part 2's text should say "read and write" here.

## 3. The two GraphQL queries

- **Fields:** all settings `CreateBranchProtectionRuleInput` takes are read, apart from the ids in M1. `requiredStatusCheckContexts` is covered by `requiredStatusChecks`.
- **Inner lists:** all four are read in full, each with its own cursor.
- **Errors:** any `errors` beside the data throws; `FORBIDDEN` and `NOT_FOUND` become unread, a limit throws as one.
- **For row 20:** a check with `app: null` has to be sent as `appId: "any"`. Leaving it out means "whichever App set it last".

**Never seen in a real answer, for the list of tries.** The tries asked only for `totalCount` and `pattern`.
1. All 18 switches and the three nullable fields of a rule.
2. `node(id)` on a rule with its four lists, and each kind of actor: user, team, App.
3. What the token gets for a team without Members: read, and what `actor` is for a deleted user or a removed App: `null` or an error.
4. A required check with and without an App.
5. `deployment_protection_rules` of an environment, with a rule and without, also in a private repo on Free.
6. A ruleset read by a token without the write right (`bypass_actors` left out). Only the documentation says it.
7. An empty list and the protection call in a private repo on Team.
8. `Branch not found` for the protection of an empty repo's default branch.
9. Whether a token without the right sees rulesets that are switched off. If not, `[]` in a public repo would not prove "none" for it.

## 4. Permissions

| Entry | Named | GitHub | |
| --- | --- | --- | --- |
| `rules.branch-protection` | Administration | Administration: read (REST). GraphQL has no list; the weak token was refused | Right |
| `rules.rulesets` | Administration | Reading: Metadata was enough in a public repo. `bypass_actors`: write access to the ruleset | Right, for writing |
| `rules.environment-apps` | Administration | Actions: read | **Wrong, M3** |
| `readRefs` | None | Contents: read | See S3 |

## 5. #557

- **The restore and `manual.md`: yes.** Both take the right from the same accessor and compare with the same `LADDER`. All three points of the issue are fixed, and the row covers them. `Resolves #557` is right.
- **The snapshot that is taken again: no.** `settings_snapshot` (`service.ts`, about 7267) still has its own table `rank` and its own field names. It ignores case, doesn't know `triage_plus`, and reads only a team's `permission`. For a team with only `role_name`, a changed role keeps the old record without naming it. Nothing is granted wrongly. The issue doesn't mention it, so it can be an issue of its own; part 2 touches `settingsSnapshot` anyway.
- The comment above `customRolesLine` still says "teams' `permission`".

## 6. Size, and what part 2 needs

About 245 new lines, of which 38 are the moved pager and 14 a file header; about 190 are really new.
- **Can go, about 25 lines:** `RULE_FLAGS`, `RULE` and the loop over the three nullable fields. The query already says which fields come, and GitHub's schema makes the 18 switches non-null: a missing one is an error, which throws. `const { id, ...rule } = node` keeps them all. The row "throws a rule that lacks a setting" goes with it.
- **Leave:** the pager's move, `Told`, `branchesAndTags`.

**The move of the pager is unchanged:** the same lines, `Incomplete` only has a message now, and `history.ts` handles it as before.

## Should, not must

- **S1. An exception whose actor GitHub doesn't give is saved as `{}`** and still counts as a value. A restore would drop it without a word, and two different unknown ones compare as equal. Either `unsure` like a ruleset, or part 2 and row 20 must treat `{}` as "not known". No row covers it. Row: `actor: null` in `pushAllowances`.
- **S2. "Unsure" in a private repo names Administration, though no permission helps.** On Team every private repo without a rule gets it. Make `needs` optional and leave it out in the two cases of `protectionOf`; the text should say to look at the repo's settings and name the entry as `unread`.
- **S3. `readRefs`** isn't an entry, so part 2 has to turn its 403 into "unread, needs Contents" itself; `Permission` has no "Contents". Also, if GitHub does page a very large list, the read ends at 10 pages, and such a repo could never be read. A higher `pages` for this one call costs nothing.
- **S4. `repo()` is read once per reader.** The second look right before the switch (row 12) must make a new `settingReads`, or it judges by the old visibility. Worth a word in the comment.

## Second look at `5310581b4c9fba6de19bc1931fb071ae840e60c8`

The diff `223a54b8..5310581b`, by reading; no tests were run. **Accepted, no must-fix.**

| Point | State | Row that fails without it |
| --- | --- | --- |
| M1, ids | done, in all four lists, the check's App and the environment's App | "keeps the ids a restore writes with…", which also checks the text of the queries; the environment row with `id: 7` |
| M2, empty public repo | done, exact text with Octokit's address taken off | "an empty public repo, whose default branch isn't there"; the private one stays unsure; a 404 that only starts alike is thrown |
| M3, Actions | done | "names Actions where the environments can't be listed" |
| Ruleset text | done, "read and write" | the row "aren't read where who may bypass one is left out" |

Where the builder differs:
1. **`RULE_FLAGS` and `RULE` stay: holds.** GitHub's schema promises the switches, but only this check refuses an answer that breaks the promise. My saving isn't worth losing it.
2. **A left-out field stays left out: holds.** `null` is kept as GitHub's "none", a missing field is absent, and the comment on `Answer` says that an absent field says nothing. Nothing in `src` calls `readSettings` or reads these fields yet. For part 2: the comparison must not treat `null` and absent as equal, and row 20 must not send an absent field as off.
3. **An actor without an id is refused: holds, and a null actor doesn't block.** The schema allows `actor: null`; `actorOf` gives `{}` for it before the id is asked for. Only an actor object without an id throws, and `id` is required on user, team and App. Whether GitHub sends null or an error for a deleted user or a hidden App hasn't been seen (try 3).

Open, not blocking: no row has `actor: null`, so a later change could make it throw unnoticed. One row, `{ id: "1", actor: null }` in `pushAllowances` giving `[{}]`, would pin it. S1 to S4 stay as notes for part 2 and row 20, S1 above all: `{}` means "somebody GitHub doesn't name" and must not be dropped silently.
