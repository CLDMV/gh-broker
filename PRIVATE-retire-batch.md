# PRIVATE: a batch delete approval outlives its chain

Read on origin/next `dc339ccefd2ca7b5dcd840c84fdaf13fafaca784` and v0.21.1 `02c369c48de9558324648117368ad014363d807d`. By reading only; nothing was run, so a failing row should prove it first. Nothing about this goes into a commit or public text.

**YES, on both. And `abort` has the same gap, without root.**

Owner's rules: the draw itself runs on one live chain with a live session, so A, and B as worded for a running action, hold. What gets through is an approval: it is carried from the chain it was given for to a later one. The owner should decide the priority.

## The builder's sequence

1. Chain 1 of repo R (scrub S) is in `open`, `snapshotted` or `moved-out`. A batch `delete` is reserved and approved with one code. The item records R's id, name, destruction set, issue count and npm state. It records no chain nonce, no snapshot and no highest number.
2. Root runs `retire R`. The chain goes to `aborted`; `grants` isn't touched. The item stays `ready`. **This step decides it.** Issues out or not makes no difference on these two versions.
3. The agent reserves and opens R again under S, with a code for the open. `checkGrantHolds` refuses only a ready item of the same step (`open`), or one of another scrub, so a ready `delete` item of S passes. A new chain with a new nonce, snapshot and highest number reaches `moved-out`.
4. `batch_draw` of the old item, from the same connection and session name, inside the grant's 24 hours. `batchDraw` finds the chain by R's id or name among S's unfinished chains and gets chain 2. Every check passes, and the DELETE goes out **without a delete code for chain 2**.

A broker restart, a lost connection, `batch-revoke`, `batch_cancel` or a halt in between ends it.

## The same through `abort`

`abort` drops the ready items only where it finds nothing left to return (`pending.length === 0`). When it returns the **last issue**, the save that follows also sets `aborted` (`stillPending` false; next about 5580, v0.21.1 about 4830, 386f about 5758) and drops nothing. A later `abort` call is refused because the chain has ended. So steps 3 and 4 work after any abort that had an issue to return, which is the normal case, and root isn't needed. The existing row (scrub-batch:562) covers only the empty case.

The comment there says what was meant: "a later chain on the same repo needs fresh approval".

## What the draw compares

| | Compared? |
|---|---|
| Repo id, name, owner list | yes, live |
| Destruction set | yes, against the **approval's** set: counts, wiki and pages, and new identities of forks, releases, deploy keys, packages, advisories and secrets |
| Chain, nonce | no. `sameGround` and `startedChain` hold the draw to the chain found when the draw began, which is already chain 2 |
| Snapshot | only that chain 2 has one |
| Highest number | against **chain 2's**, read again at its open |
| npm | chain 2 needs its own ack, with its own code |

## What could be deleted that the approval didn't show

- Anything the destruction set doesn't compare: commits, branches and tags pushed in between, changed wiki or pages content, stars and watchers. That is also possible inside one chain, within the 24 hours.
- New with this gap: things that got a new number after chain 1. In one chain the last read refuses when the highest number grew. Chain 2 starts from the new highest number, so that check no longer looks back to the approval.
- A pull request, discussion, project, artifact or release asset replaced by another at the same or a lower count: these have no identity list.
- Issues aren't lost: the draw needs zero left in the repo, and chain 2 moved them out.

More forks, releases, secrets, packages, pull requests and so on are caught. So the loss is limited, but the delete itself has no approval of its own.

## Smallest right fix

A chain that ends drops its ready items, in the same save, wherever it ends:

- `retire`: always `dropReadyItems(reading.state.grants, chain, "retired")`, not only with `--strand`. One line in 6A.
- `abort`: both endings. Best inside `writeChain`: when the chain written is `aborted`, `grants: dropReadyItems(state.grants, chain, "aborted")` goes into the same write, and the separate block in the empty case goes away. That also closes the gap between its two saves.

Comparing a nonce isn't the fix: a batch delete may be approved before the chain exists. `finish` needs nothing: the repo then has another id, and the draw refuses.

Rows: a plain `retire` with a ready item; `abort` returning the last issue with a ready item; each followed by a new open to `moved-out` and a refused draw with `repoDelete` not called.

## Does it belong in 6A?

The `retire` half does: 6A already drops the items for a stranding, and leaving the plain case out would be a visible hole beside it (386f-review.md, M2, worded neutrally). The `abort` half is daemon code that 6A doesn't otherwise change. Make it its own small PR on 6A, because it needs the helper, in the same release. Neutral wording for both: "a chain that ends drops its ready batch items".

Until then: run `batch_cancel` (agent) or `batch-revoke` (root) for the repo's items after any `retire` or `abort`.

## Added 2026-12-28 (8a review, F2): the same for a SINGLE delete's approval

A single delete's approval holds the repo's id and the scrub's key, not the chain's `nonce`. Root's `retire` ends the chain and leaves a waiting approval as it is. An already approved batch opening can then open the same repo again, and once that chain reaches `moved-out` the old approval counts for it. Every other check still runs. Same fix as above, in the same save: `endChain` drops the single approval too (retire, retire --strand, both endings of abort), as `hand-over` does. One row per ending. Private like the rest: nothing about it in a commit, issue or test title.
