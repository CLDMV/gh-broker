# Review: #396 step 7b, `reset --clock` and `import --clock`

Head `99e0db42301ac6d8833364c469d3dc5ffe1f702d`, rows `b8a9fecb4a77b95b5912cc476925f5b21a4ffa70`, on merge `148de90943b694d619a97934d08884931e2ab2b4`. By reading, no tests run here.

**Verdict: not accepted.** The repair itself is right. Four things to fix.

## Must-fix

1. **An OTP state that can't be read stops the command after its work is done.** `readState` returns "corrupt" only for bad content. A read that fails (EIO, a folder at that path) throws, and `aheadLines` doesn't catch it. The new scrub state is already written then. The command ends with a bare error and leaves out the unchecked line, the lost chains, `To undo` and the holding lock note. Catch it in `aheadLines` and give the same "weren't checked" line. Add a row where `readState` throws. The row now there only covers "corrupt".
2. **Two mutants survive, so the pod run can't be green.**
   - `imported-mark-kept`: `recordedTime` is spread after the imported state, so the current file's `clockSet: 5` wins with or without the `delete`. The row must have no `clockSet` in the current file and one in the imported file, and expect none afterwards.
   - `repair-every-read`: no row reads a second file with the same `clockSet`. Needed: the daemon reads a repair, writes at a later time, then reads a file with the same `clockSet` and an earlier time. Its next write must keep the later time.
3. **`To undo` brings the wrong time back.** `reset --clock`, or `import <another file> --clock`, with unfinished chains prints `To undo: sudo gh-broker scrub import <moved file>` without `--clock`. That file holds the wrong time, so following the line blocks `reserve` again. After a repair the line needs ` --clock`.
4. **`docs/scrub.md` doesn't say to put the clock right first.** `docs/TOOLS.md` does, and the hint says "If the clock is right". The paragraph in `scrub.md` needs the same, because the command takes whatever the clock says (see point 1 below).

## 1. Can it shorten a cooldown or make a used code valid?

With the clock right, no.

| Recorded time | `reset --clock` | `import --clock` |
|---|---|---|
| highest time | the clock's | the clock's |
| cooldown | a full new one from now | the same |
| reservation | gone | dropped |
| grants | gone | all ended |
| session opened later than now | gone | closed now |
| session opened earlier | gone | unchanged |
| claim, `finishedAt`, `abortedAt` later than now | gone | now |
| `create`/`delete` attempted, npm ack, holding lock, settings and onboarding times | gone | unchanged |

- The cooldown is the same as without the flag.
- Used codes are recorded in the OTP state, which neither command writes. A new reservation also refuses codes from before it was made.
- The unchanged times are safe. The attempted times are left alone on purpose (400.md, "Left out"). The others are records or are compared for equality. A new lock never takes an earlier time than its marker.
- **Clock behind:** the recorded time goes down to the wrong clock. Sessions opened after it are closed, but one opened before it that had really expired is live again until the clock is right. No code comes back. The new cooldown may be over as soon as the clock is corrected; a plain command has that too. This is why must-fix 4 matters.
- **Nothing was wrong:** the same as the plain command, plus the mark.
- **Twice in a row:** the second takes the clock again and starts a new cooldown. Nothing adds up.
- **Running daemon:** it takes the file's time over for a new mark only. A write based on the state from before the repair is refused, so it can't put the old time back.

## 2. The way out of the block

Yes. Both commands ignore the time in the `.bak`, also when the newest name is ahead of the clock. `reset --clock` works with unreadable ones too. The one ahead stays in the folder and is named, with the doubt, if the state file goes missing again.

## 3. The OTP lines

They come from `seedsAhead` and `aheadLine`, with no second copy. True for ok, missing and corrupt; not for a read that fails (must-fix 1).

## 4. Import with running scrubs

- A session from before the jump is live again if its real time isn't over. That is right: only the wrong time had ended it.
- If a later session on that chain was closed by the repair, the earlier one can't be used, because only the last one counts. It holds its share of the write limit until it expires.
- Closed sessions stay closed. Grants and the reservation don't come back. A claim set to now goes stale after ten minutes.

## 5. Texts

The refusal in `reserve` is one method now, and the hint is one function. The order in `TOOLS.md` is right.

## 6. Merge, rows, pod files

- The merge commit's tree is exactly what git makes of both parents.
- All commits are signed and neutral. Only a new test file, so no existing test line changed.
- `head.sum` and `src.patch` (base `148de90`) match. No `dist/`.
- The other 13 mutants match their lines and die on an `expect`.

## Low

1. First start while the clock is ahead, with no state file: the daemon remembers that time. After the clock is right, `reserve` is refused and names `import <path> --clock`, which fails with "does not exist". `reset --clock` or a restart works. Name `reset --clock` when there is no file.
2. No row or mutant for a later `abortedAt`.
3. When the current state is missing or corrupt, the line says "the recorded time was unknown", although an imported file has one.
4. `TOOLS.md`: "Each of the two commands" now follows a sentence about a third one. Move the new sentence to the end.
5. The new test file starts with a leftover `/**`.

# Second review: `b689fb6`

Head `b689fb61734eaf669072ed220585ee619bac7148`, since `99e0db4`. By reading, no tests run here.

**Verdict: accepted, no must-fix.** The pod run and CI on this commit must be green. To be released together with step 7a.

## The four must-fixes

1. **OTP state that can't be read:** done. `aheadLines` catches the failed read and gives the "weren't checked" line with the path and the reason. The marks are also read before anything is written. The new row checks the time, the line and `To undo`.
2. **The two mutants:** done. `imported-mark-kept` dies on the import into a state without a mark. `repair-every-read` dies on the row that reads a second file with the same mark.
3. **`To undo`:** done. It carries ` --clock` after a repair and not otherwise. Both are in a row.
4. **Clock first:** done in `docs/scrub.md`, in the command list and in both help texts.

Of the low points, 1 (the hint names `reset --clock` when there is no file), 2, 4 and 5 are done. 3 (the "unknown" recorded time on an import) is left, which is fine.

## Merge, rows, pod files

- The merge commit `b689fb6` is exactly what git makes of `d240f91` and `b65d1a9`.
- `head.sum` matches. `src.patch` is the diff from step 7a (`b65d1a9`) merged with step 8 (`7e95b79`), which is right.
- 19 mutants, four of them new: `otp-throw-uncaught`, `undo-plain-after-repair`, `hint-always-import`, `abort-left`. All 19 match their lines and die. `otp-throw-uncaught` dies because `reset` rejects, which is the fault meant; the others die on an `expect`.
- All rows are green by hand. No `dist/`. Commits signed and neutral.

---

# Head `a07dcf98fccb258b6a4cfdf2bb9b0d7b09262846`: accepted

By reading. Since `b689fb6` only `src/scrub/store.ts` changed: the `!` after `reading.why` is gone, and the type now says that a corrupt or gone reading always has a reason. Nothing behaves differently. `casts.mjs` finds nothing, `head.sum` matches, the commits are signed and neutral.
