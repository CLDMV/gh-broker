# 383b on 386n, second review

Head `a8d0184263cbb80ecae0196a8b1926d063380d90` on 386n `b5578086f5055a6d3c0f112f08be69bd6167cc83`. Read only: nothing was run. Every "would" below comes from reading.

**Verdict: not accepted. Two must-fixes, both in `src/cli/scrub.ts`.** The first gets past rule 2.

## Must-fix

### 1. `resolve --gone` lets time close a move back (rule 2)

`resolveGone` (lines 628 to 635) asks `chain.transfers?.[record] !== undefined` itself. `openMoves` also counts an old `transfer-back` claim with no `transfers` entry. That is a request sent by an earlier version, v0.21.1 included; this version always saves the entry before the request. `resolveGone` refuses such a claim only while it is younger than 10 minutes, and the text says to run it again after that time.

Exact steps:

1. A broker without 383b runs `issue_transfer_back` for #4. No answer comes. The state has the claim and no entry.
2. The broker is updated.
3. More than 10 minutes after the request, no read finds #4. Root runs `resolve <chain> <node> --gone --reason <text>`.
4. The issue is recorded as lost and the claim is dropped.
5. The request finishes and the issue arrives.

`resolve <chain> claim` does this right: it turns the claim into an entry, and after that `--gone` refuses. So two places answer "is a move of this record open", and they differ.

Fix: for a transfer back, use `openMoves(chain, Number.POSITIVE_INFINITY).some((m) => m.key === record)` with the `repoToSearch` check, in place of the time check. The 10 minutes stay for a rebuild's claim.

Row: a transfer-back claim 11 minutes old, no entry, the recreated repo still there. It has to refuse and change nothing. 386n's row "is refused while … holds a claim" expects "run this again after" and changes for the transfer-back case. "searches only the holding repo once the recreated repo is shown gone, and drops the unanswered claim" stays as it is. `docs/scrub.md` line 334 ("a number claimed in the last 10 minutes by a call without an answer") changes too.

### 2. `resolve --adopted --reason` keeps the move's entry (the second half of M1)

The last save in `resolve` spreads `chain`. The two other branches spread `settled`, which has the entry taken out.

- Setup: `pending:node-9` with an entry for `node-9`, and the issue kept its id. Root runs `--adopted node-9 --reason <text>`.
- The record becomes `node-9`, in holding, with the entry of the move out still there. `openMoves` reads that as an open move back.
- What follows: the next `issue_transfer_out` settles it, finds the issue in holding and sends it back into the original. A delete waits with "is being moved".

Fix: spread `settled`. Row: the setup above; afterwards `transfers` is empty and `openMoves` finds nothing. Add a mutant.

## The points from the last round

| Point | State | Rows |
| --- | --- | --- |
| 1. A request that was never sent | Fixed. `confirmMove` returns `unsent`, and `neverSent` decides for all three actions | `scrub-never-sent`: the save refused for all three; a halt during the wait and a timed-out read for `issue_transfer_back` only |
| 2. A move sent again is named when the save fails | Fixed | Two rows, two mutants |
| 3. One function for "the chain is over" | Fixed. `chainOver` everywhere, `isLiveChain` is gone | Covered by the callers' rows |
| 4. The entry of a refused DELETE | Fixed. The save is tried again, then the text names `resolve <chain> delete` | Two rows, two mutants |
| M1. `--gone` and an open move | Fixed for a saved entry. Open for an old claim (must-fix 1) and for `--adopted` (must-fix 2) | Two rows, two mutants |
| M2. A copy made for a move back is no proof of a delete | Fixed in `archiveHolds`; both callers use it | A row per caller, a mutant |
| M3. The repo was made public before the second request | Fixed. The check runs before every request and before the entry is saved | One row, one mutant |

That each row fails without its fix was read from the row and its mutant, not seen in a run. The M1 and M2 rows are not in the pod's red stage; their mutants cover that. All 103 mutants match the source exactly once, `src.patch` equals the diff, and `head.sum` fits the tree.

## Nothing was lost in the move onto 386n

The lines that `b5578086..a8d01842` removes were read one by one.

- 424: the look at the repo's privacy is there, in `prepare`, before each request.
- 386n: `proveGone`, the lost records, the confirmation and the owner-list check are there. The text about an old claim moved from `restartRefusal` to `lostMoveWays`.
- 494: the saving and refund words are there.
- 386f: `stranded`, `leftBehind`, the steps by hand and `--strand` are there.

## The two decisions

1. **`--gone` refuses an open move unless the destination is shown gone.** Right. It must ask through `openMoves` (must-fix 1).
2. **Two texts for a request that was not sent.** Both are true. A 404, 422, 429, "repo gone" or "not private" says that nothing was written; every other failure says that it was not sent.

## One function per decision

- Broken: "is a move of this record open" (must-fix 1).
- Should be fixed: "`unsent` and not refundable, else refused" is written out three times in `service.ts`, near lines 6552, 6850 and 10115. One helper fits all three.
- Related, worth deciding there: on a halted chain, `neverSent` keeps the operation counted, while the refundable branch gives it back.

## Low

- On a halted chain the "was not sent" text of `issue_transfer_back` ends with "what this call did on GitHub is not recorded in it". That contradicts the start: nothing was done.
- `moveText` prints the reason twice when the first request of an open move is held back.
- `lostMoveWays` says "not found in the holding repo" also when the read failed. `--gone` reads again itself, so nothing goes wrong.
- In `abort`, `byHand` has conditions that can no longer be false.
- The comment of the removed `isLiveChain` (`service.ts`, near line 4765) stands above the next function's comment.
- Pod: `scrub-gone-issue`, `scrub-root-record` and `scrub-abort-public` are in no targeted part of `run-all.sh`. They cover code this branch changes, so add them.

## Clashes on the merge line

Checked with `git merge-tree` on each branch's own commits. The line was being moved at the time, so the heads may have changed: 482 `f4fa80479a2f0e6ff98312274d0e3483e6426187`, 397c `82da1340b4716bc8db5900b7ea38a9e2cbb5a472`, 397c2 `7bdef2f714de799654c4fb73a78d7c603c9c7714`, 397c3 `1545b7e502834cb7794d05186643f142994b59e7`, 397e `9659ce182295320f1382e5f732be1be9120e069c`.

383b stands on 386n. 405, 424, 386m and 386n have to be on the line first. The clashes of 397c, 397c2 and 397c3 below also appear on 386n alone, so they get solved there and not in 383b.

**397e: the real one, in `service.ts`**

- `issue_transfer_back`: 383b's `moveRequest` and `confirmMove` stay; 397e's old send block goes. Keeping both would send twice.
- 397e saves the issue's new id (`landedNode`) at three places in that block. They move into `recordArrival` / `writeArrival` and into the shift halt. 383b saves no id there today, so a plain "keep ours" loses 397e's fix without a conflict showing it.
- `preCheckNumber`: 383b added a parameter and returns a boolean; 397e returns the node id or `false`. Both are needed.
- `cameBackAs` (397e) and `lookListed` (383b) both answer "is this issue ours under a new id". One has to call the other.
- Where `cameBackAs` takes an issue up, the `transfers` entry has to go too. Otherwise the move stays open.
- Imports: `theTransferred`, `heldAt`, `pendingAt` and `rivalChains` come back for `cameBackAs`.

**482: `service.ts` and `docs/scrub.md`**

- The import line of `github.ts` (`givenUp`).
- `dropActionsApplied` next to 424's privacy block; this one comes from 424.
- No conflict shows these: `restartedRecreate` has to clear `switching`, and `resume` keeps 383b's step that takes the entries out around it. `leftBehind` keeps both 482's line and 383b's open moves. 482's `retire` row needs `--strand`.

**397c, 397c2, 397c3: `service.ts`, `reservations.ts`, `repo-id.ts`, `types.ts`, `docs/scrub.md`**

- `waiveRefusal` beside 397c's `waiveWords`.
- 397c2: the two calls of `reserveResult` (`recorded` and `waits` are both needed), `manualItemsLines`, and `publicNote` beside `waitingSentence`.
- 397c2 and 397c3: the calls of `restoreKind`.
- 397c3: `restartedRecreate` clears `settingsDiff` in place of `settingsDiffAt`.
- `repoPrivacy` answers whether a repo is private. Check that the line keeps one such function and not two.

# The fixes: a8d01842 to e5fd0a59

Head `e5fd0a5945629a0caf830a716b707dab90fe12b4`, four commits. Only the difference, by reading. Nothing was run, and no pod has run this head.

**Verdict: accepted by reading. No must-fix. The pod run is still to come.**

## The two must-fixes

- **`--gone` and an old claim: fixed.** `resolveGone` asks `openMoves` without a time limit. The steps of must-fix 1 now end in a refusal that names `retire`. One row for a new claim and one for a claim 11 minutes old. The mutant puts the old check back, and only the second row can catch it, which is the one it names.
- **`--adopted --reason`: fixed.** It saves `settled`, as the two other branches do. The row checks the entry, `openMoves` and that the next `issue_transfer_out` sends nothing. There is a mutant.

## Which claim blocks `--gone`

| Claim on the record's number | `--gone` |
| --- | --- |
| Transfer back, any age | Refused, unless the recreated repo is shown gone |
| Rebuild, younger than 10 minutes | Refused, with the time to run it again |
| Rebuild, older | Goes on to the reads, as before |
| Placeholder | Can't be there: `placeholder_create` refuses a number that has a record |

The 10 minutes for a rebuild don't break rule 2. A rebuild creates a new issue; it doesn't move the one that is recorded as lost.

**Root is never stuck for good.** `retire <chain> --strand <n>` works while a move is open and needs no answer from GitHub. If the recreated repo is shown gone, `--gone` goes through as well. The price is that a chain whose issue is truly lost during a transfer back can't be finished, only retired. That follows from rule 2.

## `heldUnsent`

The same condition as before in all three places, now written once. The branch after it is unchanged. A mutant covers it.

## The split of 386n's claim row

No check was lost. The rebuild half is word for word the same. The transfer-back half still checks the refusal and that nothing changed; only the text differs, and it is now checked for an old claim too.

## The operation on a halted chain

Harmless, not a finding to fix now. Next already keeps an operation counted when a halt stops a call before it sends (`scrub-holding-delete-refund`, `scrub-snapshot-refund`). A refusal gives it back. Both texts say what happened, and no issue is touched either way.

For `issue_transfer_back` keeping it counted even fits: the claim stays on a halted chain, so the next call takes the move as open and sends it without using another operation. The refused case is the odd one: the operation comes back and the claim stays, so the next send is free. That is one operation too many in the budget, at most, per halt.

## Low, for an issue of its own

On a halted chain `releaseClaim` can't drop the claim, although nothing was sent. The claim then counts as an open move. If somebody deletes that issue from the holding repo before the next call, `--gone` now refuses for good, where it went through after 10 minutes before. `retire` is left. Dropping the claim also on a halted chain, when nothing was sent, would solve this, the free send above and the text that contradicts itself (first list of lows).
