# Review of the #382 design

Verdict: **NEEDS CHANGES.** The central reader (`readList` / `walkList` / `collectList`) is sound: unknown is refused or thrown, never turned into zero. The problems are in the advice for old snapshots, one refusal that can block a chain for good, and several reads the table misses.

Read against `origin/next` at c85cc90, `fix/scrub-environment-secret-names` ([#354](https://github.com/CLDMV/gh-broker/issues/354)) and `fix/scrub-packages-query` ([#390](https://github.com/CLDMV/gh-broker/pull/390), 126d0c7). By reading only: no tests were run and no live GitHub call was made. Line numbers are `origin/next`.

## High

### H1. `settings_snapshot` does not repair a short snapshot

The design (line 213 and question 2) says to run `settings_snapshot` before the delete. That retake keeps only the **intersection** with the open-time snapshot for collaborators, teams, webhooks and org secret access (service.ts:4275-4319). A collaborator the old reader dropped is absent from the open-time record, so the retake drops it again. The delete then loses it. Labels, variables and the other kinds are replaced, so they are repaired.

Fix: tell operators to abort and open again. If no chain is open at release, a changelog line saying that is enough. If one may be open, the delete reserve and the batch draw must refuse a snapshot the new reader didn't take.

### H2. The archive's comment count can block a chain for good

`issueArchive` will require the listed comments to equal the issue's `comments`. I found no GitHub statement that the two always agree. A hidden comment should still be listed; a comment from a spam-flagged account, or a stale counter, might not be. Neither is verified. `holding_delete` runs after the original repo is gone. A lasting mismatch refuses every time, holding never empties, and root's `retire` is the only exit.

Fix: keep the check and the second read, but define the way out of a stable mismatch. For example, compare with GraphQL `comments.totalCount` (`issueMeta` already reads comment counts) and let root accept a named difference. Add the case to [#404](https://github.com/CLDMV/gh-broker/issues/404).

## Medium

### M1. More than 300 variables always refuses

GitHub returns at most 30 variables a page, so the table's 10 pages stop at 300, not 1,000. GitHub allows 500 variables per repo and 1,000 per organisation ([limits](https://docs.github.com/en/actions/reference/workflows-and-actions/variables)). An organisation with more than 300 variables could not open a scrub on **any** of its repos. The message "more than 1000 items" would also be wrong.

Fix: 40 pages for the variable lists (17 cover a repo, 34 an organisation), and word the cap by pages or by items read.

### M2. The packages query decides whether scrub works at all

- **An error blocks everything.** Packages share one request with pull requests and discussions, and any answer with `errors` is dropped (destruction.ts:118). All three become unknown, not only `packages` as the design says. Every open, delete, npm_ack and batch reserve refuses. The message names pull requests first, which points at the wrong cause.
- **A silent zero reads as "none".** If GitHub answers `totalCount: 0` because the token can't see packages, scrub reports no packages. The [fine-grained permissions page](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) has no Packages section, GitHub Packages [supports only classic tokens](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages), and the scrub PAT is fine-grained (docs/scrub.md). The [GraphQL reference](https://docs.github.com/en/graphql/reference/packages) also marks the NPM and DOCKER types as deprecated. Which of the two GitHub does needs a live read.

Fix: the design already settles the query live before step 2 ships. Keep that as a hard gate, and make the linked-package case prove a non-zero count, not only the lack of an error. Put GitHub's error text in `unread` for all three fields. Splitting packages into its own request would name the cause properly, but changes #390's tests.

### M3. A row can be skipped between pages without a trace

With page numbers, deleting a row on page 1 between two reads moves row 101 onto page 1, and it is never seen. The ids stay distinct. Lists without a total (forks, releases, deploy keys, labels, milestones, webhooks, collaborators, teams) have nothing to compare, so the short list is "known". `ownerListHas` already reads twice for this reason (service.ts:3585-3602).

Fix: read a list twice when it has more than one page and no total, and require the same ids.

### M4. A missing owner type or repo flag still reads as "none"

- `snapshot.ts:114,294` reads org secret and variable access only when `owner.type === "Organization"`. A missing type leaves those lists empty and they are never restored.
- `destruction.ts:142,147,245-254` turns a missing `has_wiki`, `has_pages` or `has_projects` into "none" or 0. The table says "unchanged".

Fix: the snapshot throws unless the type is `Organization` or `User`. A missing `has_projects` gives unknown. `has_wiki` and `has_pages` need the same, but existing fixtures (scrub-verbs:182, 191-193 and rest-routes:320) omit them, so those lines need the user's sign-off.

### M5. Environment details are saved unchecked

`snapshot.ts:173-203` stores the environment answer as it comes. `{}`, or a malformed `protection_rules` or `deployment_branch_policy`, is saved, and the environment is restored without reviewers or branch rules and counted complete (service.ts:6469-6531). The table doesn't list this read.

Fix: require the matching name. `protection_rules` must be absent or a list of objects, and `deployment_branch_policy` absent, null or an object. The fixture at scrub-snapshot:200 omits `protection_rules`, so absent must stay allowed.

### M6. A variable without a value is restored as empty text

Only `name` is checked. A row without `value` is restored as `""` and counted as applied (service.ts:6441, 6542).

Fix: require a string `value` for repo and environment variables. Organisation variables need only a name (the fixture at scrub-snapshot:99 has no value).

### M7. The list of existing test lines is incomplete

`tests/scrub-packages-query.test.vitest.mts` on #390 uses a `User` owner (line 35), has no environments route, and answers an unexpected route with status 500. Reading environments for every owner breaks that file.

Fix: don't read them. For any owner that isn't `Organization`, set `secrets.environment` to null with a reason. #391 refuses those repos anyway. Then test 13 goes, the packages file and scrub-verbs:126 stay as they are, and only the zero expectations for a user-owned repo change (scrub-verbs:108, 124, 125). The other line numbers I opened are right.

## Low

- **L1. Holding marker.** A 200 that isn't a valid marker file reads as "no marker" (holding-lock.ts:118-123), so the lock looks free. The zero-issue check still guards it. Not in the table. Throw instead.
- **L2. Adoption search.** `findTransferredIssueOf` (github.ts:1282-1336) treats a missing `hasNextPage` as the last page. It ends in a halt, so it is safe. Not in the table; one line fixes it.
- **L3. Webhooks.** One without a `config.url` is left out of the completeness count, so it can end as "complete". Require the URL when the snapshot is taken.
- **L4. Status.** `restoreItemsOf` will throw on a malformed snapshot, and the status output calls it through `restoreComplete` (service.ts:2944). Status must show "unreadable" and not fail for every chain.
- **L5. Following pages.** The design lets the Link header decide whether there is more, then asks for `page=N+1`. GitHub's guide says to [use the URLs in the header](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api). Large issue lists may refuse high page numbers (a third-party report, not GitHub's documentation). It fails closed.
- **L6. Row ids in step 1.** `collectList`'s new default id is `row.id`. The fake server's labels and milestones have no `id`, so every caller must pass its own id in the same commit.

## Would a normal repo always be refused?

| Case | Result |
| --- | --- |
| Private, archived, or wiki/projects/discussions off | No refusal found |
| Issues switched off | Not settled: the issue list documents only 200, 301, 404 and 422. Already #404 item 3 |
| Many forks or releases | Fine up to 5,000 |
| 100 or more advisories | Refused, as today |
| More than 300 variables, repo or organisation | Always refused (M1) |
| Token can't query packages | Every repo refused (M2) |
| Comment count that never matches | Refused after the delete (H2) |

## GitHub claims

- **Right:** 30 variables a page ([variables](https://docs.github.com/en/rest/actions/variables)); a too-large `per_page` is lowered and the Link header is left out when everything fits ([pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)); 100 secrets per repo and per environment, 1,000 per organisation ([secrets](https://docs.github.com/en/actions/reference/security/secrets)); advisories page by cursor ([advisories](https://docs.github.com/en/rest/security-advisories/repository-advisories)); what happens to forks ([forks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/what-happens-to-forks-when-a-repository-is-deleted-or-changes-visibility)). GitHub's schema, as shipped in `@octokit/openapi`, requires `total_count` on the secrets and variables lists and not on environments, and requires `comments` on an issue.
- **Not stated:** a maximum page size for advisories. "100 or more is unknown" is safe only because a `rel=next` link also counts as more.
- **Live only:** the packages query, comment counts, issue counts with Issues off, and any delay in `issues.totalCount`.

## Build order

Step 1 is safe if L6 is done with it. Step 2 must wait for the packages check, as the design says (M2). Steps 3 to 6 don't depend on each other. No step leaves the code less safe than today.

## What could go

- Reading a personal repo's environments, and test 13 (M7).
- The hidden-fork display. It is information only.
- The npm notes, apart from the cases that throw.

## The five questions

1. **Registry 404:** agree. It means "none", with the note.
2. **Old snapshots:** a changelog line is enough only if no chain is open at release, and it must say abort and open again (H1). Otherwise the code must refuse before the delete.
3. **User-owned repos:** don't read their environments. Report unknown for every owner that isn't an organisation (M7).
4. **A rise in `forks_count`:** agree. Show it, don't compare it.
5. **`batch_approve` for npm_ack:** agree. Check only open and delete; an ack deletes nothing and the delete checks again.
