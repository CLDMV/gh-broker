# Review of ORDER row 8, part 1a: the reader of the repo's settings

Worktree `/srv/repos/gh-broker/tmp/worktree/settings-read`, `2316642505a609815be401855968f3467a8c5dd7` on `53c3f447`. By reading only; no test and no type check was run. Checked against `@octokit/openapi-types` 29.0.1, the GraphQL schema 16.0.0, the raw answers of the third try (`tries-3/answers.json`), and GitHub's pages on Actions policies and autolinks. **M** = must fix, **S** = should, **N** = note.

**Not accepted yet: three small must-fixes.** Routes, field names, visibility and permissions are right. No failed read becomes "off" or "none".

## Must fix

**M1. `actions.oidc` drops `use_immutable_subject`.** GitHub's answer has it, the schema has it for reading **and** writing, and both repos of the third try answered `{"use_default":true,"use_immutable_subject":true,"sub_claim_prefix":…}`. It decides whether a cloud sign-in token names the repo by id or by name.

- **Case:** a repo has it on, the organization has it off. The approval shows the sign-in names without it, the recreated repo falls back to the organization's setting, and the cloud logins fail. Nothing said so.
- **Fix:** `use_immutable_subject: "boolean"` among the optional fields. `sub_claim_prefix` stays out on purpose, with a word why: it holds the repo's id, so it always differs after the recreate.
- **Row:** the answer above is read as `{ use_default: true, use_immutable_subject: true }`. Without the field it is absent from the value.

**M2. `issueCreationPolicy: null` is kept as `issues: null`,** and the comment at `Answer` says a null value means "there is none". The schema allows null and has `ALL` for "anyone", so null doesn't say who may open issues. No try has looked at this field. This is the one place where something unsaid reads as an answer.

- **Fix:** leave `issues` out when it is null, as `pulls` is left out when it is missing.
- **Row:** GraphQL with `issueCreationPolicy: null` gives `{ value: { pulls: "all" } }` (`toStrictEqual`).

**M3. A rate limit reported by GraphQL loses its reason.** `notRead` carries over `status` and `response` only. GraphQL reports a limit as a 200 with `errors: [{ type: "RATE_LIMITED" }]`, which `whyUnread` reads from `graphqlErrors`. The new error says "GitHub's rate limit was reached", but `whyUnread` on it answers `noanswer`. The rows prove the opposite only for REST.

- **Fix:** carry `graphqlErrors` over as well.
- **Row:** `"POST /graphql": { data: { errors: [{ type: "RATE_LIMITED", message: "limit" }] } }`: the call throws, and `whyUnread(thrown).why` is `"limit"`.

## 1. The 22 entries

| Entries | Result |
| --- | --- |
| topics, pulls-switch, forking, pull request policy | Right. All four fields are in the repo's answer for the strong **and** the weak token, public and private, so an absent one should be rare |
| issue policy | M2 |
| sponsor, social preview | Right; both booleans can't be null in the schema |
| autolinks | Right fields; S1 |
| invitations, deploy keys | Right. An invitation without a login is one to an e-mail address and counts as such |
| workflow token, log retention | Right |
| access, fork workflows (private), fork approval (public) | Right, and the 422 texts are those of the try |
| Actions policies | Right against GitHub's page: the list has `has_parents`, `rules` and `conditions` are optional. The try gave 200 with an empty list, public and private on Free |
| OIDC | M1 |
| disabled workflows | Right; all three `disabled_…` states |
| Dependabot alerts | Right: only the listed 404 text is "off" |
| Dependabot updates, immutable releases | Right; S3. The schema documents 404 for "not enabled", but the try got 200 with `enabled: false`. If a 404 comes, it is "unread": it asks too much, never too little |
| private reports | Right, public only |
| Pages | Right: "none" only from `has_pages: false`; a 404 with `has_pages: true` is unread |

- **S1. A list of 100 or more autolinks can never be read.** GitHub documents no paging for this route. `walkList` takes a full page without a `Link` header for "more to come" and asks for page 2. If GitHub then sends the same list, that is "the same entry twice", three times over, and the call throws at every try. It fails safe, but such a repo couldn't be scrubbed. `snapshot.ts` has the same case for custom properties and solves it ("not paged, so a list of 100 or more is complete"). Use that way. Row: 120 links, the same answer for every page, are read as 120.
- **S2. A lasting 4xx outside the list stops every scrub of that repo.** 402, 405, 409 and an unlisted 422 throw with "The call can be repeated", and repeating doesn't help. 385.md, "Nothing may be left out silently" point 3, says such an answer is "could not be read"; the later decision limits `unread` to 403 and 404. No entry of this part gave one of them on Free, but Team is untried. **For you to decide:** take any 4xx that GitHub really answered, except 401, 408 and limits, as unread. I would.
- **S3. `enforced_by_owner` is dropped from immutable releases.** With it on, the setting is the organization's, and GitHub answers 409 to a write. Part 2 would show it as the repo's own. One word in the entry; the test's answer has the field already.

## 2. The three answers

**The types do their work.** `.value` on an `Answer` doesn't compile before the other two are ruled out. `isUnread` and `differences` in `compare.ts` recognize the unread form as it is. A read-only entry can't be taken for one that restores: it has no `items` or `same`, `write` is `never`, `settingOf` looks only in `SETTINGS`, and the tests hold the two tables apart.

**There is a fourth answer that no type shows:** `{ value: {} }`, or a value with a field missing, where GitHub left out an optional field. That is as decided. But part 2 must print it as "GitHub doesn't say" and must not count it as read. It needs one function for this, not a check at each place.

**S4.** `READ_SETTINGS` is typed `Record<string, ReadSetting>`, so its ids are lost and a mistyped id compiles. `satisfies` keeps them, as `SETTINGS` does.

## 3. Lists, GraphQL, signal, requests

- All five lists go through `fullList`: whole or thrown. The signal reaches lists, single requests and GraphQL.
- The GraphQL query is valid, and the existing schema test finds it, because it is a template literal in that folder. Any error in the answer discards all of it. That is right.
- **Requests for a normal repo: 15, one after the other,** public or private: the repo, GraphQL, 5 lists, 8 single ones. One more with a Pages site, one more per Actions policy and per further page. The repo itself is read a second time beside `readSnapshot`.
- `repo` and `graph` are kept, a failure too. So `settingReads` must be made anew for every look, never held.

## 4. Permissions

Compared with GitHub's own header in the try: all right, `Metadata` for private reports too. For Actions policies GitHub wants Administration **write**; the docs' list has it. Pages (read) is the only new one.

- **N1.** The Pages line stands under "all for listing what a delete loses" and already promises "named as unread". That is true only with part 2, so both have to ship together. The Administration line could name the settings read with it.
- **N2.** The inventory marks `actions.policies` as depending on the plan. The try says otherwise.

## 5. What can go, and what part 2 changes

About 30 to 40 of the 320 lines:

- **Give `one` and `each` the route instead of a function.** Ten closures `(at, reads) => reads.get("GET …", at)` go. See part 6 for the larger gain.
- **A kind `"texts"` in `pick`.** `repo.topics` becomes `ofRepo({ topics: "texts" })` (7 lines less), and the OIDC claim keys are checked as texts too.
- `absent` holds one entry everywhere: no list needed yet.
- `"plan"` has no user here; it is for 1b.

Part 2 has to add or watch:

1. **Names and `same` for each entry.** Nothing here says what an item is called or when two values are equal. Lists come in GitHub's order, so compare without order. **An invitation's `expired` turns true by itself** and must not count as a change.
2. **`covers` takes null for "unread".** No Pages site and no picture are `{ value: null }`, so an answer can't be handed to it as it is.
3. Reuse the repo's answer from `readSnapshot`.
4. Count the 15 requests in a batch's reserve and draw.

**S5. The visibility is written twice:** `only` here and `repo` in the inventory, for the same four ids. They agree today. The core can't import the inventory, so one row should hold them together: for every entry, `only` equals the inventory's `repo` when that is "public" or "private".

## 6. Is a wrong field noticed?

**Partly.**

- **A field the code reads and the test's answer lacks:** yes, every entry's value is compared whole, and a wrong route fails.
- **A field name that is wrong at GitHub:** no. The test's answers are written by hand and tests aren't type-checked. I compared them all; they are right today.
- **A field GitHub has and the entry leaves out:** no. M1 and S3 are two of those.
- **A wrong permission:** only for deploy keys, alerts, Pages and the GraphQL entries. For the rest the row only asks that the name is on the docs' list.

**S6. Let the compiler do it.** `get` and `list` turn GitHub's typed answer into `unknown`. If `one` and `each` take the route, the field names can be limited to the keys of `Endpoints[R]["response"]["data"]` (of its rows for a list). A wrong name then doesn't compile, for this part, 1b and every later entry. Only the two policy routes, which the package lacks, and GraphQL stay with the tests. It costs a few lines of types and saves the closures.

## Second look at `3a97a9ba0c33e84ff007c40b1bf865a7e5119fbd`

Everything after `23166425`, by reading; no tests were run. **Accepted, no must-fix.**

| Point | State | What fails without the fix |
| --- | --- | --- |
| M1, sign-in subject | done | the row on whether a sign-in token names the repo by id |
| M2, issue creation policy null | done | the row expecting exactly `{pulls: "all"}` |
| M3, GraphQL limit | done | the row with `RATE_LIMITED` expecting "limit" |
| S1, autolinks | done | the row with 120 links, asked once |
| S2 and the open question, 4xx | done | rows for 400, 402, 405, 409, 422; 408 and a 403 limit are still thrown |
| S3, `enforced_by_owner` | done | the whole-value row |
| S4, S6, field names | done | compile time only, so no row is possible |
| S5, `only` against the inventory | done | no failing row: it was already true, and the row now guards it |

**`refused` at the other callers: no harm.** `isRateLimit` asks only for "limit" and `isForbidden` only for "forbidden"; both are decided apart from `refused`. The other callers ask only whether something is unread. Nothing in `src` compares with "noanswer". The one place that prints the reason is `issue_search` (`service.ts` 10812), through `whyText`, with rows for 409 and 422.

**`linkOnly` for custom properties (`snapshot.ts` 258): not the same for every answer, but only better.**
- No `Link`, or a `Link` without a next page: same result, one request.
- A `Link` with a next page: `pages: 1` kept page 1 and silently dropped the rest. Now the further pages are read, up to 10, and a failing page is thrown.

Notes, none needed for this part:
- No row covers a properties list with a next page. One with two pages, expecting both pages' properties in the snapshot, would pin the change.
- The properties read calls `walkList` directly, so a list past the page cap isn't reported as cut, as before. `fullList`, which autolinks use, judges that.
- Entries with their own `pick` (pull policy, invitations, disabled workflows, Pages, policies, GraphQL) still have no compiler check on field names.
