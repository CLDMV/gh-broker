# #497: afcc7cd6b319b92832918fa423b9e63e97172d30 on 496 f963173

**Accepted.** Read only, nothing run. Reviewed: da2d5b2 and afcc7cd. The commits taken from #487 were only compared with their originals: they differ in neighbouring docs and imports. No way past rule A or B; nothing here writes to GitHub.

## Is every lost note named?

| Case | Result |
|---|---|
| Finished, retired and aborted chains | named: the loop doesn't look at the phase |
| Several scrubs | named: all scrubs, each chain looked up in its own scrub |
| A file with some of the notes | only the missing ones are named |
| A later chain of the same repo in the file | the earlier one is named (the nonce differs) |
| State before unreadable, `reset` or `import` | says that it can't tell |
| State file gone, a readable copy beside it | compared with the newest readable copy; a skipped one is said |
| First start, nothing there | silent, rightly |
| `--clock` | same: `atTheClock` keeps the note |

## Is anything named that isn't lost?

Not by the record. Two edges, both low, neither blocks:

- The file is newer than the state and its note is gone because it was settled (undoing a wrong import). The repo is named all the same. One needless look, and `import` can't tell the two cases apart.
- The other way round: the file has the note, but the chain has ended in it while it was live before. The note isn't lost, so nothing is said, though the broker no longer checks an ended chain. `retire` named the repo when it ended the chain.

## Can the report and the result disagree?

No. The report comes after `swapState`, which throws when the write fails, so a failed command names nothing. A folder that can't be synced after the rename only warns, so the report still comes out. The state compared is the state replaced: a change in between is refused through `seen`.

## `sameChain` here and in 383b

One question with an addition. "Which record is this same chain" (scrub id, old id, nonce) is the same in both. 383b's version (service.ts) also asks that the chain is unfinished; 497 must not ask that, as it names ended chains.

Keep 497's, moved to `src/scrub/reservations.ts` beside `chainOver`, since service.ts shouldn't import it from the CLI. 383b's then calls it, adds `!chainOver(chain)`, and takes a name that says so, for example `openChain`. `startedChain` stays on top with its `newId` check. 383b still has the comparison written out in cli/scrub.ts (`reportLost`), which #487 and 497 replace. Whichever lands second does this; it blocks neither.

## Rows and mutants

- The rows fit the real texts and use the real file, parser and writer. All six mutants apply, and each has a row that fails on it.
- Not covered by a row: two scrubs, and `--clock`. Right by reading; one row for each would be cheap.
- `head.sum` and `src.patch` (against 496) match, commits signed, worktree clean, no existing test line changes.
- Nit: a stray `/**` above the new test file's description.
