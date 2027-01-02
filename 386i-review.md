# #386 step 8B review (#410)

Reviewed: 9fbe35c9d5962e88d72feaf2377ce19923f563d9 (rows de3080d) on `fix/scrub-resolve-asks`, base 98e52602. By reading only, nothing was run.

**Verdict: not accepted yet, one must-fix (M1, a documentation line). The code is right for #410.** Nothing gets past owner rule A or B.

## Must-fix

**M1. `docs/scrub.md:286` contains the four characters `\n\n` as text.** The new paragraph "A transfer without an answer." ends with `…would fit one issue.\n\n**The recreated repo is gone.**…` on one line, so both paragraphs run together and the reader sees `\n\n`. The base has no such text. Replace it with a real blank line. Blocks the merge; no code or test is involved.

## Small, none blocks

- **S1. A rival record from another repo isn't seen.** `pendingAt` only looks at chains with the same `oldId`, but `theTransferred` accepts an issue when *any* of its transfers came from that repo. Sequence: issue X was moved by hand from repo R to repo Z; Z's chain moves it to holding without an answer and is retired with its `pending:` record; R's chain has an unsettled record of the same second whose node GitHub no longer knows. The search finds X (its history names R and Z), sees no rival, and records X as R's issue. This also assumes GitHub keeps both transfers in the history, which is not proven. The design says "same repo and second", so this follows it. Dropping the `oldId` condition closes it. Can be its own issue.
- **S2. A `pending:` record without a creation time is not counted as a rival.** Within one chain it is harmless, because that record then refuses the whole call before anything is saved. Only a retired chain's record could be missed. Every record this version writes has the time.
- **S3. The save doesn't check that the `pending:` record is still there.** The one-action rule keeps other calls out, but root's `resolve` can write during the search. If root adopts the same node, the save refuses correctly. If root adopts a different node for that record, the save adds a second entry for the same original. A check that `movedOut[a.from]` still exists would close it. The base had the same gap; it fits 8C, which changes `resolve`.
- **S4. No row goes through `abort`,** though design test 22 names it. Both actions call the same `adoptPendingRecords`, so it is missing proof, not a fault. The changed text about a third repo has no row either.

## The questions

1. **Wrong issue.**
   - Recorded on any chain of any scrub, or settled earlier in the same call: left out. Retired chains that still have issues in holding are never pruned, so their records stay available.
   - From another repo: not a match. Hidden source without this repo in the history: `ambiguous`, also when it is the only one.
   - Two candidates: `ambiguous`. Two unsettled records and one match: refused.
   - Moved twice: a match when the history names the old repo, which is right, apart from S1.
   - Moved by hand from the same repo in the same second, unrecorded, while the real one is nowhere: it would be taken. GitHub's transfer event names only the source repo, so the listing can't tell them apart. The issue's own fix ("exactly one match") accepts this.
   - Appearing between the two passes: a late second match gives `ambiguous`, and one that arrives after the listing gives a refusal. The exception is a second record whose issue was still in the old repo in the first pass and lands afterwards. That needs two unsettled records on one chain, and a transfer never starts while one is unsettled.
   - A failed or incomplete read, or a missing creation time, refuses. Unknown doesn't become "none".
2. **One rule.** `issue_transfer_out` and `abort` share `adoptPendingRecords`, which uses `theTransferred`. Status only lists unsettled records and decides nothing. `resolve --adopted` (`src/cli/scrub.ts:392`) still takes root's node without asking; that is #393, part 8C. The comment on `theTransferred` already names `scrub resolve`, which becomes true with 8C. 8C also needs the "left out" and "rival record" parts, which now sit inside `adoptPendingRecords`: they should be shared then, not written again. `secondOf` was moved, not copied.
3. **The re-check at save** runs under the store's lock on fresh state. It refuses when the found node was recorded meanwhile, and `resolveSentScope` refuses a retired, replaced or halted chain. Nothing is saved partly. See S3.
4. **The third-repo text is true.** The refusal appears only when the old node id still leads to the moved issue. After a transfer into holding, that lookup answers "in holding" and the next `issue_transfer_out` or `abort` adopts it. If the id stops resolving, the listing finds it by its history, or refuses with root's command. The refusal writes no halt, so running the action again works.
5. **`Resolves #410` is right.** The issue asks to leave out recorded issues, refuse unless exactly one is left, use the exact listing, and have a row for its sequence. All four are here. It doesn't ask for `resolve`; that is #393.
6. **Rows and pod files.** Read to the last line; the expectations fit the code. The 7 mutants' old texts each occur once. The title "hidden source alone" exists only through the `it.each` name, so it matches the reported name, not the file's text. The guard row "never left the old repo" is listed in `red-pass-ok.txt`. `casts.mjs` is not in this worktree's `tmp/pod`, only in `tmp/agents/fix-0212`; I found no new cast or non-null assertion in the source diff by grep. No existing test line changed, and the existing adoption rows still fit (the texts they check, "ambiguous", "page cap" and "outcome is unknown", are still there). Both commits are signed and neutral.

# Second round

Reviewed: ea9a84ce63d5804f610c48968d3aa2b773f97953 (rows 55e5527) on 9fbe35c. Only the changes, by reading, nothing run.

**Verdict: accepted.** M1 is fixed: `docs/scrub.md` has a real blank line there and no `\n\n` text. S1 is closed and S4 has its rows.

**`pendingAt` without the repo condition.** Yes, it now refuses one case that worked before and could safely work: two chains of different repos, both with an unanswered transfer of the same second. If the issue found came only from this chain's repo, the other record can't be it, and it was adopted before.

- It needs a lost answer on both chains, the same second, and this record's node id no longer resolving. A record whose node lookup answers never reaches this check.
- When the other chain can settle its record by lookup, running its action first clears the refusal. A transfer of the other chain that is merely still running clears by itself.
- When neither node id resolves, each chain refuses because of the other. A retired chain's leftover record blocks for good. The way out is root's `resolve`, which the refusal names.
- It is a refusal, never a wrong record, so it doesn't block. The exact rule would count another repo's record only when the found issue's history names that repo or hides a source. That needs `from` in the answer of `findTransferredIssue`.
- For 8C: `resolve --adopted` must not refuse on another repo's record in this case without a way past it, or the way out closes.

**Rows.** `abort` halts and both records stay as they were. The other-repo record (id 99) row would fail with the old condition. The third-repo row checks the new text. Against the base each should fail on its assertion, as the red stage needs.

**Pod files.** `src.patch` equals the diff from 98e52602, `head.sum` matches the tree, each of the 7 mutants' old texts occurs once (the "settled record" one follows the new `own` line), and the one guard row is listed. No existing test file changed. Both commits are signed and neutral.
