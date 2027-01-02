# Review of #396 step 7a: reset and import without `--clock`

Head `3d72fdba85474fa52470801f89661ce447971c52`, rows `9f38a77d2c2be55fb843ae449a14561a6dd6710b`, base `2cbad08`. By reading only: no test, build or script of the branch was run.

**Verdict: not accepted yet, two small must-fixes.** The design holds, and the daemon never takes a gone file for a first start.

## Must-fix

1. **Which `.bak` is the newest.** `asideFiles` takes every name from `scrub-state.json.` to `.bak` and sorts by name. A copy made by hand, `scrub-state.json.bak` or `scrub-state.json.old.bak`, sorts after every date, so it always counts as the newest. After an interrupted `reset` the broker then tells the user to import that old copy, `reset` takes the time and the lost chains from it, and the undo line names it. The file that was really moved aside isn't mentioned, and an open scrub in it is easily lost. Take the newest among the names `asidePath` makes. Any other `.bak` should still block a first start, but be named only when there is no dated one. Add a row with both.
2. **The mutant `gone-remembered` survives, by reading,** so the pod run ends red. A missing file is looked at every time anyway, so the mutant only changes one thing: a write in that state is let through. No row writes there. The guard is right and worth a row: read an empty state, put a `.bak` beside it, read again (refused), then write the first state. It must throw, and no state file may appear.

## 1. Interruptions

| Stopped | What is there | Daemon |
|---|---|---|
| before the move | the old file | goes on |
| between move and new file | only the `.bak` (and perhaps a temp file) | refuses, names it |
| after the new file | new file and `.bak` | reads the new one |
| the write fails | the old file is back, or the error names the `.bak` | goes on, or refuses |
| during the move back | one of the two | either |

- **The daemon meanwhile:** a write based on the old file is refused, because the file has changed. In the gap it doesn't start empty, and its signature is cleared, so it can't write. The gap can show an agent "gone, import or reset" for some milliseconds during a normal reset. Low.
- **Two root commands:** the second one either sees the change and stops, or finds the gap and works from the `.bak`. Then the first one's write is refused and names its `.bak`.
- **Move back over something newer:** only if another root command writes between the check and the rename, which follow each other directly. The daemon can't. Low; the lock of the next step closes it.
- The list of lost chains comes after the write. Killed in between, the new state is there and nobody was told; the `.bak` is. Low.

## 2. One function, and no way to get stuck

- Yes: `readScrubFile` decides, for the daemon, `reset`, `import`, `lock-clear` and every other command. The others only say "no readable scrub state at …"; the reason would help there too (low).
- An empty folder, a missing folder and `reset` without a file work as before. After a successful reset the `.bak` doesn't matter, because it is only looked at when the state file is missing. Somebody who deletes the state file by hand to start over now needs `reset`. That is right.
- **Low, but cheap:** `reset` and `import` stop when one `.bak` can't be read for another reason than permission (an I/O error, a folder with such a name), and the message may not name the file. `reset` is the way out here, so such a file should count as unreadable and be skipped.
- **Names from the wrong time (low):** a `.bak` made while the clock was ahead stays the "newest" until that date. Nothing in the files shows the true order. When the newest name lies ahead of the clock, the refusal should say so and name the next one too.
- "Gone" isn't logged by the daemon, while corrupt and unreadable are. One line would help (low).
- Refusing a folder that can't be listed is right. Permission refuses with the folder's name, another error is read again on the next call.

## 3. Grants and reservations

- `import` ends every grant that isn't revoked yet and drops the reservation, whichever file it reads. `reset` keeps neither.
- At start every grant that isn't revoked is marked, expired ones too. My earlier low point is closed.
- The move back restores the old file with its live grants. That is right: the same process and connections are still there. After a restart they end.
- `import` brings back sessions and budgets as they were in the file, as before this branch.

## 4. The list of lost chains

- True: unfinished chains whose id and nonce the new state doesn't have. Finished and aborted ones aren't listed. Importing the state file itself lists nothing.
- Escaped, one call per line: all scrub output goes through `escapedOutput`.
- A chain that both states have, but at an earlier phase in the new one, isn't mentioned, although its progress since then is lost. The design only asks for missing chains. A line for it would be good, own step (low).
- "can't be said" is right for a corrupt file and for unreadable `.bak` files.

## 5. The recorded time

- **Shorten the cooldown? No.** With a time ahead the stored cooldown looks over at once. But a new reservation starts at the recorded time, and its code has to be from after that, so the real wait is longer, not shorter.
- **Block? Yes.** A `.bak` from the wrong time puts the recorded time back to it, and no code fits a new reservation until then. Before this branch, `reset` with the state file gone was a way out of that. Now it isn't, until `--clock` exists. So 7a shouldn't be released without 7b. The first must-fix also keeps a wrong copy from setting the time.
- An unreadable newest file is skipped for the next one, as designed.

## 6. Rows, mutants, docs, pod files, commits

- The rows are green by reading and reach their point. Apart from `gone-remembered`, all of the 18 mutants fit the source and have a row that kills them.
- No existing test line changed; the only test file is new. Its header has an empty comment opener left over (`/**` twice). Harmless.
- The docs are true, with "names the newest one" subject to the first must-fix.
- `head.sum` and `src.patch` (against `2cbad08`) match, and there is no `dist/`. Commits are signed and neutral, the tree is clean.

**Merge with `d63a8e6`:** two conflicts.
- `store.ts`, only the imports: keep `statSignature`, `warnOnce` and `writeFileAtomic` from `write-all`, and `isThere` with `listIfThere`. `writeAllSync` goes. Keep `basename`.
- `service.ts`: keep `unusableState` with its `gone` branch first, `refundUnsaved` and `notRefunded`, each with its own closing brace. In the refund's own read, `gone` needs its reason, as `busy` does; not "the state file is unreadable".
- Merges by itself, but check: the cleared signature for busy and gone together with `requireUnchanged`.
- With #505 and #506: the `gone` branch of `unusableState` needs the "unsent" case (`…: ${read.gone}, so nothing was changed on GitHub`, the #506 wording) and a row, and `ScrubStore.save`'s bracket reason and `savingAfter`'s come from one function.

**Merge with `09124ab`:** two conflicts.
- `cli/scrub.ts`, only the imports: keep `chainOver`, `closeOpenSessions`, `endGrants`; from `types.ts` only `ArchiveIdentity`, since `asRecord` and `ChainPhase` are no longer used.
- `types.ts` (from step 5, not from 7a): **`parseRestoreFailures` must accept the kind `read`.** Keep the named places, and add `read` to the check that refuses unknown kinds. Taking this side as it is refuses every state file with such an entry, and scrub stops until a reset.

# Second review: `61b05b2`

Head `61b05b2e2319602d4954bca1a9d34037e6bd0661`, rows `b2a3a3e67c888685ceac793a841642176bd6394f`, both signed. By reading, no tests run here.

**Verdict: accepted, no must-fix.** The pod run and CI on this commit must be green. Not to be released without step 7b. The merge notes from the first round still hold.

## Both must-fixes

1. A hand-made `.bak` no longer counts as the newest when a dated one is there. Fixed in `asideFiles`, so the refusal, `reset` and `import` all use the same list.
2. The write after a remembered empty state now has a row. It must throw and leave no file, so `gone-remembered` dies.

## Which `.bak` is named, and which one `reset` and `import` use

| Beside the missing state file | Named in the refusal | Used for time, queue and lost chains |
|---|---|---|
| dated and hand-made | newest dated | newest dated |
| only hand-made | last by name | last by name |
| newest dated is unreadable or a folder | that one | the next readable dated one; the skipped one is logged |
| newest dated is ahead of the clock | that one, with the doubt and the one before it | that one |
| all dated unreadable, hand-made readable | newest dated | none (low 1) |

## `reset` as the way out

It works with any set of unreadable earlier files. It still stops when the folder can't be listed or the state path itself can't be read (EIO, or a folder at that path). That was so before this step. With a readable file ahead of the clock it keeps that time, which is what `--clock` in 7b is for.

## Logged once

Two reads give one line. A state file in between, usable or corrupt, clears it, so the next "gone" is logged again. See low 2.

## Other root commands

`resume`, `resolve`, `show-snapshot`, `lock-clear`, `retire`, `waive` and `batch-revoke` share one function and give the reason for both corrupt and gone. A missing file has no reason to add. The text is right for root and for agents.

## The six new mutants

All six edits match and leave valid code.

- `hand-copy-newest`, `ahead-unsaid`, `gone-unlogged`, `gone-logged-always`, `no-reason`: each dies on an `expect`.
- `unreadable-bak-stops`: dies because `reset` rejects with EISDIR in the row, before its first `expect`. That is the fault meant, not a broken edit, so it counts.

## Low, not blocking

1. When every dated file is unreadable, a readable hand-made copy is neither tried nor mentioned. `reset` then says it can't tell what is gone. The log lines name only the dated ones.
2. `toldGone` isn't cleared in the "missing" branch. If the `.bak` is taken away (a first start, calls work) and the same one comes back, the second refusal isn't logged. Calls are still refused with the reason. One line fixes it: `this.toldGone = undefined;` beside `this.toldBusy = false;` there.
3. No row covers "logged again after it was fine in between", and no mutant removes the clearing.

# After the pod's first run: `b65d1a9`

Head `b65d1a9e0f70977020261640195ed86c47e53815`, since `61b05b2`. By reading, no tests run here.

**Verdict: accepted, no must-fix.** The pod run and CI on this commit must be green. Not to be released without step 7b.

- The merge commit `c1da053` is exactly what git makes of `61b05b2` and `47128db`.
- On top is one line: the holding repo in the fixture's `protectedRepos`. The source changed only by the merged line in `service.ts`.
- The rows that start a service now get past the id check: the refusal that names the earlier file, the ended grant, and the log line after a later id check. All reach their last line and are green by hand.
- `head.sum` matches. `src.patch` is the diff from `47128db`, which is right for this branch. The 24 mutants are unchanged and still match. No `dist/`. Commits signed and neutral.

---

# Head `cb4c41fa0971d4111c320f3e4d7816bf78ca4c82`: accepted

By reading. Since `b65d1a9` only `src/scrub/store.ts` changed: the `!` after `reading.why` is gone, and the type now says that a corrupt or gone reading always has a reason. Nothing behaves differently. `casts.mjs` finds nothing, `head.sum` matches, the commits are signed and neutral.
