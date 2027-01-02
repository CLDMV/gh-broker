# Review of row 4, second half: packages in approvals (#390)

Head 4431eb4925ab72e3aa93d11523e053a1fee7d493 in `tmp/worktree/390d`, checked in git, tree clean. New part 6ca2eafe..4431eb49, on the merge 645debf9 (parents 66dba62c and 8afa8de8, checked). By reading only: nothing was run.

**Not accepted yet: one must-fix, and it is a test. No fault that lets a delete through was found in the source.**

## Must fix

**M1. A test calls a function that no longer exists.** `tests/scrub-packages-look.test.vitest.mts:146–150` calls `(reservations as any).otherGrown(...)`. 66dba62c had `otherGrown`; the merge replaced it with `grownFields`, and nothing in `src` exports it at 645debf9 or at 4431eb49. The `as any` hides it from the type check, so the test has to fail with "not a function" when it runs.

The same rule in functions that exist:

- another package on the list isn't growth of anything else: `destructionGrown(withoutPackages(set([pkg(1)])), withoutPackages(set([pkg(1), pkg(2)])))` is `false`;
- a read without the list is judged by its count: `destructionGrown(set([pkg(1)]), READ_SET({ packages: 2 }))` is `true`.

The file isn't on `origin/next`, so this needs no sign-off. Please also check which files the builder's last run covered: this one can't have been among the passing ones. `390.md` ("Growth", last points) still describes `otherGrown`; it should name `withoutPackages`.

## Should

**S1. The one limit is counted in two places that don't add up.** `refuseTooLong` counts the packages texts with `blockLines([], texts)`. `reserveResult` counts the blocks with `blockLines(input.blocks ?? [])`, without the packages. No caller passes `blocks` today, so nothing is wrong yet. With the first one that does, each half may have 40,000, where `390.md` wants 40,000 for all together. And `reserveResult` would refuse with "Nothing was reserved" if it is called after the save. Whoever adds the first `blocks` has to give them to `refuseTooLong` as well. Put that into that row of ORDER.md now.

**S2. An approval saved before this change gets an untrue reason when there are no packages.** It has no `linked`, so any read list counts as growth, also an empty one. That is the safe side, and `390.md` asks for it. But a draw then drops the item with `a package isn't in the approval`, and the refusals say the set "has grown" and name nothing. Only approvals pending or granted during the update are hit. One sentence in the changelog is enough: reserve again after the update.

**S3. Unread packages void a single approval.** At `repo_delete`, `npm_ack`, `session_open` and `batch_approve` they go through `unknownDestructionText` and `refuse`, which voids the reservation. No code is used up and no chain halts, and every other unknown field does the same today. But in `repo_delete` a read that throws leaves the reservation pending ("give the code again"), and the packages are now up to eight more requests that can fail. `390.md` and row 48 speak only of draws, so this isn't against the design. It is a question for ORDER.md's part on what stays after a failed read, not for this PR.

**S4. The docs name only batches as too long.** `docs/scrub.md:57`: "A batch that would get too long to read is refused and has to be split." A single open, delete and `npm_ack` are refused too. "An approval that would get too long to read is refused; a batch then has to be split."

## Notes

- **N1.** The last look comes after the issue count and the highest number, so those are some seconds older when `attempted` is saved. `390.md:135` puts it exactly there. Fine as decided.
- **N2.** `sendDelete` skips the last look when the approval has no `linked`. Not reachable with real reads: the comparison before it refuses such an approval. Only fixtures use it, as `390.md:215` says.
- **N3.** A `docker` name of the agent's that exists elsewhere, beside a `container` package of the same name here: the package is marked "named by the agent", and the name also stands as "exists, not linked to this repo". Text only, and nothing is hidden.
- **N4.** Row 18 has no row of its own. In the code it holds: all five places call `readForUse` without files or saved names, or with `files: false` at `batch_approve`. One more assertion in the `it.each` over the five places, on the arguments of `destructionSet`, would keep it so when row 11 adds the files. Worth it there at the latest.

## What was asked

- **A delete with an unread or grown list:** no way found. `github.repoDelete` has one caller, `sendDelete`, and that has two, the single delete and the draw. Both compare first. The last look then refuses on a failed read, an unknown list and a new package, before `attempted` is saved.
  - Open, single and draw: unread or grown refuses.
  - Further session: before the confirmed delete it refuses. After it, packages are left out at the reserve and at the open, and nothing can be deleted by then.
- **No halt for a failed read:** right. At a draw the order is that of `390.md`: another unknown field, other growth, unread packages (the item stays ready), a new package (dropped, no halt). Unread stops count as unread only beside unread packages; stops that alone are unread already throw in `readForUse`.
- **`withoutPackages` against `destructionGrown`:** no second answer. `withoutPackages` only leaves the packages out of a set. Whether something grew is decided in `grownFields` for both. `destructionGrown` had already lost its callers in `src` at 8afa8de8, so it isn't this PR's leftover. It differs in one point: a known value that is unknown now counts as growth there. Removing it changes existing tests and needs the owner's yes.
- **"An approval without the list covers nothing":** right, see S2 for the side effect.
- **`bucket4`:** the fix is right. Its one earlier caller with `halts` false is at an open, where there is no chain, so nothing changes there.
- **`docker` marks `container`:** right. One image has one id and only one of the two entries is kept. See N3.

## The builder's choices

- **Packages text stays in `destructionSummary` and counts toward the limit:** fine, with S1.
- **"Split the batch.":** fine, only batches get it.
- **Row 18 without a row:** acceptable, see N4.
- **Docs:** S4.

## The merge

Nothing in `src` is lost from either side. Read as the difference to git's own merge, and as every line removed against 8afa8de8. What went is replaced on purpose: the GraphQL package list, the comparison of `identities.packages`, and `otherGrown`. Its test stayed behind, which is M1.

## Existing tests

Changed against 8afa8de8: `helpers/daemon`, `helpers/fake-github`, `scrub-packages-query`, `scrub-verbs`, `scrub-unknown-reads` and `scrub-environment-secret-identities`. All six are in `390-test-lines.md`, and no further existing file changes. The new part 6ca2eafe..4431eb49 touches only #390's own new files. No line of `origin/next` that #390 changes is missing from the list. Other differences to `origin/next` come from the branches below this one.

## What can be cut

None of it is needed for the acceptance.

1. The option `{ packages: false }` of `unknownDestructionText` and of `refuseUnknownDestruction`. Callers can pass `withoutPackages(set)`, which is all the option does.
2. `drawRead("the packages", () => Promise.reject(new Error(...)))` starts a read that only fails. A plain refusal with `whenUnread("draw").tail` says the same.
3. The parameter `counted` of `blockLines`, if S1 is solved by giving the packages texts in as a block for counting.

# Second look: d5c43a0499c5ad8fc0f5b0d443cd2a1b1bbf736d

Checked in git, tree clean, parents 13c60e07 and 8ba9b180. By reading only. `tmp/pod/head.sum` is the sum of exactly this tree.

**Accepted: d5c43a0499c5ad8fc0f5b0d443cd2a1b1bbf736d.** No must-fix.

- **M1, S4 and cuts 1 and 2** are closed in 13c60e07.
- **The merge loses nothing.** I compared the changed lines of each side with what the merge brings to the other. Missing are only `readForUse`, the draw's own order of checks and the old comparisons. `setRefusal` replaces all of them, and the missing stops that `readForUse` caught are in it. The package look of `batch_approve`, the names in the refusals and the last look in `sendDelete` are kept.
- **One decision:** `setRefusal` is called at all five uses and nowhere is a set compared beside it. **S3 is closed by it:** unread packages keep a single approval and `batch_approve`. After the code is used, `session_open` still voids.
- **Mixed cases.** None reaches a delete:

| Read at a draw | Result |
| --- | --- |
| New package, another field unread | Item drops, no halt. The unread field isn't called growth |
| Unread packages, something else grew | Item drops, chain halts |
| New package, something else grew | Item drops, chain halts |
| Packages and another field unread | Item stays ready |

  At the four other uses the first three void and the last keeps. The last look refuses on a failed read and on a new package, as before.
- **`packagesOnly`** is true only if every seen change is `packages`. Right.
- **The refusal texts are true.** "Still pending" and "stays ready" come only where nothing was saved or spent. After the confirmed delete no package is named.
- **The 12 rows are real guards.** They pass on the base because `setRefusal` came from there. The mutant "what couldn't be read voids" breaks the four single ones and the four of row 48; "every growth is of packages only" breaks the four of row 49. Each row asserts the state, not only the text.

## Should, not blocking

- **S5.** The first line of the table has no row: a new package beside another unread field (`set([pkg(1), pkg(2)], { releases: null, unread: { releases: "…" } })`) drops the item without a halt. One more case beside "49: a new package alone".
- **S6.** `docs/scrub.md:276` lists the last reads before a DELETE and leaves out the package lists.
- **S1** is still open: ORDER.md doesn't say yet that whoever passes the first `blocks` has to count them together with the packages texts.

## Note

- **N5.** The drop reason `a package isn't in the approval` also stands for a package that only has more versions. The refusal itself names the versions.

`390.md`, "Growth", is corrected: `otherGrown` is gone, `setRefusal`, `packagesOnly` and `withoutPackages` are in, and the order at a draw and the failed read are as built. `390-brief.md:51` and `ORDER.md:94` still name `otherGrown`; not touched.
