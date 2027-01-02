# #386 step 8A: 885cfe550a6ea9860230323c08e2f092a7abe6ec

**Not accepted: one small must-fix, M1.** By reading only; no pod result was seen.

The branch was rebased after the message: `ea0a490` sits on 64d6bbc, and its rebased copy on 5a087eb is `885cfe5`, the worktree's HEAD. `src/scrub` and the new test file are identical in both. This review is of 885cfe5. The gain over 5a087eb is `github.ts` and one new test file. Nothing gets past A or B.

## Must-fix

**M1. `issueOrigin` can answer "no such issue" for an issue that exists.** `readIssueNode` returns `undefined` as soon as *any* error has the type `NOT_FOUND`, without looking at `data.node`. The old query asked only for the issue and its repo. `issueOrigin` also asks for each transfer's `fromRepository`, and a source repo that was deleted or that the token can't see is the normal case after a scrub's delete. If GitHub reports that source as an error beside the data (path `node.timelineItems.nodes.0.fromRepository`), the issue reads as gone. Whether GitHub answers that way or only with `null` is suspected, not proven; the code should not depend on it. The same goes for `NOT_FOUND` next to another error.
Fix: `undefined` only when every error is `NOT_FOUND` and `data.node` is `null` or missing; everything else throws as an unknown outcome. The existing rows have no data beside the error, so none changes. One row: `NOT_FOUND` beside a full node throws. Nothing calls `issueOrigin` yet, but the next steps read `undefined` as "gone", `--gone` above all.

## 1. `issuesAt`

| Case | Answer |
|---|---|
| several pages, the second across a page boundary | right: stops only at an older issue or at the last page |
| equal times | right: all of that second are taken, whatever their order |
| an issue created while it reads | listed once, by node id |
| closed issues; pull requests | included; never in this connection |
| an empty page with a next page | goes on |
| any GraphQL error, also beside data; a missing or null field, issue, page info or cursor; an unreadable time; a full list of transfers; the cap; a cut-off request | throws |
| the repo is missing or hidden | throws |

So "incomplete" always differs from "none". Two limits to know:

- **An issue that arrives in that second behind the reading position is missed.** That needs a transfer landing during the read. No listing can rule it out, and the wait for unanswered transfers is what covers it. The same goes for a removal during the read, if GitHub's cursors were positions; the docs don't say.
- **S1. The listing doesn't say which repo it read.** GitHub follows a renamed repo's old name, and a different repo can hold the name later. For holding this is as before. Before `abort` or `--gone` list the chain's repo by name, `issuesAt` should ask for `databaseId` in the same query and refuse another id than the one the caller passes. Otherwise "none" can come from the wrong repo. Not needed in this step, since only holding is read.

## 2. `findTransferredIssue`

Same answers for its one caller, `adoptPendingRecords`, except:

- a record's time in another spelling of the same second now matches;
- holding with over 2,000 issues now answers when the second is among the newest 2,000 (before: always the cap);
- the same issue on two pages is one match, not "ambiguous";
- a record with no time gives "is not a time" where it said that no issue matches: the chain stays blocked either way;
- an issue without a creation time, or with 100 transfers, throws; the tenth transfer is no longer the last one seen.

A hidden source still counts as no match, and recorded nodes aren't left out yet. That is the rest of #410, so "Refs" is right.

## 3. `issueOrigin`

Transferred twice: every source is listed, hidden ones as `null`. Deleted: `undefined`. **S2.** In a repo the token can't see GitHub answers `NOT_FOUND` as well, so the comment "only when the id is proven not to exist" says too much. Say "doesn't exist, or the token can't see it", and let `--gone` say so to the person. `issueNodeById` behaves as before.

## 4. Requests

At most 20 for one listing, and one for `issueOrigin`. `adoptPendingRecords` makes one read per pending record, plus up to 20 for each whose node isn't found, as before. All 20 pages share one signal, so today they share the 10 seconds; running out throws.

**Merging with 9aacc9d:** keep its `scrubGithub(source, …)`, `const octokit = opts.timeoutMs ? limitedClient(source, opts.timeoutMs) : source` and the `signal()` with `OPERATION_LIMIT_MS`. The two new entries call `octokit()` and `signal()`, so each page then gets its own limit, and the whole listing the operation's. Both queries start with `query`, so they are treated as reads.

## 5. Tests

- No existing line changes. The rows of the adoption search in `scrub-verbs` and `scrub-unknown-counts` stay green by reading. One title there, "walks every page before answering — no-match is only real at the end of the list", is now true only up to the first older issue; its case still holds.
- New rows read to the last line: they match the source, and each fails with an AssertionError on the base.
- 12 mutants: each old text occurs once, each title exists. `src.patch` and `head.sum` match. Both commits are signed and neutral, with `Refs`, and no closing keyword.

## Second round: 4d08708ba45c498419cf0b5d40b20b3452e56414

**Accepted, no must-fix.** By reading only; no pod result was seen. M1, S1 and S2 are closed.

- **Absent node.** `undefined` needs a null or missing node, and only `NOT_FOUND` errors at `["node"]` or with no path. An error below the node, or beside a full node, or next to another type, throws.
- **Is "no path" safe?** Yes. By the GraphQL specification an error tied to a field must carry its path, so a hidden source repo comes with a deeper one and throws. An error with no path is about the whole request, and beside a full node it throws too. `path: null` throws as well. That GitHub keeps to this is taken from the specification, not seen in a recorded answer; worth a look on #404.
- **`issuesAt(fullName, repoId, createdAt)`** compares the repo's id on every page, before any issue is read. A missing id throws. `findTransferredIssue` passes no id for holding, so it behaves as before.
- 16 mutants: each old text occurs once, each title exists. Rows match the source. `src.patch` and `head.sum` match. No existing line changes. Both new commits are signed and neutral.

### Small, does not block

1. An empty `errors: []` with no node now reads as absent, because `every` is true for an empty list; before, it threw. The specification forbids an empty list, so this is only for safety: add `nodeErrors.length === 0 ||` to the condition.
2. No row has the other repo answering on the second page only. The code checks it.
