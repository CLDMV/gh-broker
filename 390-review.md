# Review of 390.md and 390-test-lines.md

Code read at 67180e8. GitHub's docs and public pages were read on 2026-12-23. Nothing was run, and no call was made with a token.

## Does the Maven and Gradle claim hold?

**Yes for the token that was decided on.** With only `read:packages`, scrub can't prove "none" for these two. The docs ask for `repo` as well and don't say what is answered without it. T1 can still change that.

**For container, npm, NuGet and RubyGems it holds by the docs only.** T2 and T3 have to confirm it.

The design said that no other source helps. That was too strong: a person can see it on one page per owner.

| Source | What it proves |
| --- | --- |
| One package read by name | That it exists. A 404 proves nothing, and the name must be known. |
| `GET /repos/{owner}/{repo}` | Nothing. It has no package field. |
| The repo's Packages page | For a signed-in owner, what is linked to this repo. Scrub can't sign in there. |
| The owner's Packages page, filtered to Maven | The same for all repos of the owner at once. It worked signed out on two public accounts. The docs don't describe the filter. **Signed out, private packages are missing.** |
| Audit log | A publish in the last 180 days. Silence proves nothing. The API needs Enterprise Cloud. |
| Webhooks | Only what comes after they were set up |
| A workflow's Actions permissions | That it may publish. Not that it did, and not that nobody else did. |
| Build files in the repo | That a look is needed. Their absence proves nothing. |
| GraphQL, billing | Nothing, as the author says |
| A GitHub App's token | Unknown. GitHub lists the packages routes for it. One discussion reports 403. It is the only possible answer by machine without `repo`, but a new kind of credential. Not worth it unless the owner wants no manual step at all. |

## Options for Maven and Gradle

None of these shows "none".

**A. A line in every approval.** The code the owner gives anyway covers it. No extra argument, no second code. Once per approval, also for a batch:

```
Maven and Gradle packages can't be read and may be lost. Signed in as an owner, check that none of these repos is listed: https://github.com/orgs/example-org/packages?ecosystem=maven
```

- For a personal account: `https://github.com/example-user?tab=packages&ecosystem=maven`.
- The owner confirms: "I looked, and none of these repos is on that page, or I accept the loss."
- Cost: about 20 lines of code and one look per approval. It is always fresh.

**C as the author has it.** Silent, so no.

**C with the date printed.** Not silent any more:

```
Maven and Gradle: not checked. Root declared on 2026-12-23 that example-org doesn't use them. https://github.com/orgs/example-org/packages?ecosystem=maven
```

- Cost: about 30 lines and one config key. Nothing to do per scrub.
- Weak point: people stop reading a line that is always the same. A new Java repo would slip through.

**D. The same, cancelled by signs.** The declaration doesn't count, and the approval shows A's line with the reason, when:

- the default branch has `pom.xml`, `build.gradle`, `build.gradle.kts`, `build.sbt` or `project.clj` in any folder;
- a file in `.github/workflows` contains `maven.pkg.github.com`;
- the file list is cut off or can't be read;
- the Maven list shows any package of that owner. That list is read anyway.

Cost: about 80 lines and 100 lines of tests, one more request per repo and one per workflow file. The PAT already has Contents. Scan at the reserve of a delete only.

What D still misses: a package published from another branch, from a file deleted since, or by hand from somebody's machine. So the line keeps saying "not checked".

**I would put D before the owner, with A for every owner without a declaration.** Most repos then ask for nothing, and the repos most likely to have such a package still get the look. If the extra code isn't wanted, take A alone, not C with a date.

## Fixed in the files

1. The table of sources, and the options (D is new; A is one line, not an extra confirmation).
2. `0 packages` was to stay as it is while Maven is unread. That shows "none". It now says `(without Maven and Gradle)`.
3. A Maven or Gradle package published after the approval isn't caught. The text said that every package is.
4. The address from GitHub's answer is checked before it goes into `manual.md`.
5. T3 now covers the other registries, a personal account, and an owner without packages. The order of the tries, and which come before the merge.
6. The question for the owner.
7. Test lines, steps 4 and 5: with A or D no call gets a new argument, so by reading no line changes.

## The author must change

1. **Say how an unread Maven is stored.** Today unknown means `packages: null`, and that refuses. A and D need a count for the readable types plus a mark, for example `linked.unread: ["maven"]`. The parser must keep it, `destructionSummary` must use it, and `destructionGrown` must treat a changed mark as growth.
2. **Fix the config form before step 2 is merged.** `scrub.packages` as plain text has no room for the declaration. Use `"packages": { "credential": "cred:…", "maven": { "unused": "2026-12-23" } }`, for each owner in 420 as well. The date is checked and can't be in the future.
3. **Drop the comparison of token texts and test 13.** The prefix check stops a pasted scrub PAT, and the scope check stops every other classic token. The comparison also gets in the way when one person owns both the organization and the personal account.
4. **Write tests for the choice:** the line for A; for D each sign, a cut-off list, a visible Maven package, no declaration, a future date. Test 29 then expects the mark, not a refusal. Add one for `(without Maven and Gradle)` and one for an address outside github.com.
5. **Packages of another account (T7).** The table of failures doesn't have them. Until T7 is done, the approval should say that only packages owned by the repo's owner were read.
6. **Rows without `repository`.** Until T2, one unlinked package in the organization refuses every repo. That is right, but it has to be in the table of failures.
7. **Consider dropping T5.** The website offers no Docker type any more. Test 10 covers counting once.

## Checked and fine

- **Leaks.** The client stays in one file with three fixed calls, and the reasons are fixed text. The token can read every package its account can, in all its organizations. The design says so.
- **Unknown, not none:** wrong account, too much or too little scope, missing header, SSO, expiry, partial results, one failed type.
- **The owner check.** `GET /orgs/{org}/memberships/{username}` works with the scrub PAT's Members permission, by GitHub's list.
- **Between approval and delete.** Both paths read the set again (`service.ts` 2463 and 5216) and refuse growth. The last seconds stay open, and the design says so.
- **An installed config** keeps working, because the key is optional. Deletes are refused until the token is stored. That is what was decided.
- **397.** Both add to the same approval text. No conflict in meaning.
- **Names** are nested, without camelCase.
- **Tries.** Each can be done by a person on throwaway repos. T7 and the personal half of T3 need a second throwaway account.

## Test lines

Every "old" block matches 67180e8 word for word, at the lines given. The count of 12 removed tests out of 15 is right. The two tests that stay still hold by reading. I found no other existing line that has to change in step 3. Only a run can prove that.

## Not verified

- What GitHub answers in T1 to T7.
- That the Maven filter shows private packages to a signed-in owner. Look once during T1.
- The sizes are estimates.

# Second look, after the author's changes

## 390.md and 390-test-lines.md: ready

- All seven points are in. T5 is dropped, and so is the comparison of token texts.
- The design is one look per approval. The dated declaration is only a later step, and it is marked as not built.
- Packages are compared by id. A higher version count and a longer `unread` count as growth too.
- "Maven not read" is stored apart from the count, and the count never stands alone.
- `packages` is an object with `credential`. An unknown key is an error.
- Test lines: only the config form, the address in the fake, and the texts of steps 4 and 5 changed. All fit the design.
- Steps 3 and 4 still wait for T1 to T4 before they are merged.

Nothing had to be corrected.

## PACKAGES-TRY.md: ready, with my corrections

The block ran here against a stand-in for `curl`, in a real terminal session. No real request, no real token. The token wasn't on the screen, in the arguments or in the environment of `curl`. It isn't written to a file. The workflow for publishing was only read, not run.

**Corrected:**

1. The block asked for the organization first. A token pasted too early would have been visible. It now asks for the token first, and an extra Enter does no harm.
2. The block accepted any organization. It now wants `pkg-try` in the name, so private package names of a real one can't end up in the results.
3. `curl` ignores a personal `.curlrc`, which could have switched on logging. A `TOKEN` variable set earlier can't pass the token on to other programs.
4. The page with the token has to stay open until step 8, not 7, and other links go into a new tab.
5. Sending the results now comes before the clean-up. The organization goes only when Claude says so.
6. The output shows the package id and the repo id, because scrub compares those.
7. Results that had no next step: only `maven` fails in run 1, a Maven package without a repo, a repo still shown after the delete, run 4 without a change, run 5 without 401, different numbers for the personal account.
8. If the packages disappear with the repo, "not linked" is still untried. The table says so now.
9. GitHub may ask for the password. Stopping early: delete the token first.

**Still open:** whether the publishing steps work on GitHub, and whether the pages look as described. The sheet says to stop if not.
