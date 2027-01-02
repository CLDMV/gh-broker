# Review: #496, `reset` names the repos where Actions may still be on

Head `3e6586454c43e8cbaeb971a61ffca20b783a6880` on the parser rows `714171fd36a0b1182580b899a21683962c17ad21` and the merge `78d1ba24049cbb869560578dd713e6b57aee5ed5` (#482 `d094207` with 396c `cb4c41f`). By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** No must-fix.

## 1. The merge

- Compared with git's own merge of the two parents, the commit differs only where 482-396c-merge.md says: the imports in `src/cli/scrub.ts`, the end of `createScrub` in `src/scrub/setup.ts`, and `src/scrub/types.ts`.
- Compared line by line with both parents, each side's change is there in full. The only lines that differ are the three in `types.ts` where the two meet: the kind `read` in the check, the shorter copy of the kind, and the place for a broken note.
- **`settleSwitches()` runs once per start.** It sits in the `else` of the id check, so a try that fails doesn't reach it. `check()` runs again only while there is a problem, so not after the try that worked.
- **It runs after the state was read.** The old grants are ended before the id check starts, and `settleSwitches()` reads the state itself. When that read fails it does nothing, and the next call settles the note.

## 2. The parser

- A file as #482 writes it loads, with the note and the failure kind `read`.
- A note of another shape refuses the whole file with `scrubs."…".chains[n].switching`. The value isn't shown.

## 3. The fix

- One line for every chain that has a note, with the repo and the link to its Actions settings. It is the same function `retire` uses, so there is one wording.
- It is true: after a reset the broker no longer knows the chain and won't switch Actions off. A chain retired with a note is named again, which is right, since nothing ever settled it.
- The notes also come from the earlier file when the state file is gone. The lines are printed only after the new state is written.
- When the state can't be read, no note can be named. See low 1.

## 4. `import`, and what #487 covers

The note is a field of the chain's own record (`chains[n].switching`). #487 (`aecd8a94b23d4b0c24cc1bc1060faea362ecdd04`) compares that whole record without `sessions` and `claim`, so **once both are merged a dropped note is reported**: `differs: <repo> …`, or `set back` or `not in the new state`, with "compare with GitHub before going on" and the command to undo.

Two things stay open:

- The report doesn't say that Actions may be on.
- A chain that is over in the old state and missing from the new one, or over in the new one, isn't reported at all. A chain retired with a note is such a case.

Easiest after both are merged: move the new lines from `reset` into `reportLost`, for every note the new state doesn't have. Then `reset` and `import` share them. The issue only asks for `reset`, so this can be its own small issue.

## 5. Rows, mutants, pod

- Two rows for `reset`: two notes give two lines, and a chain without a note isn't named. The command gets `otp.json` in the harness's folder, so it works on the harness's own state file. Moving, reading and writing are real.
- Five for the parser: one that loads, four broken notes with their place.
- All four mutants match their line, and by reading each fails a row.
- `head.sum` and `src.patch` match the head.
- No existing test line changed by the two commits. The merge brings each side's test changes over as they were.
- All three commits are signed and neutral, and the tree is clean.

## Low

1. When the state before can't be read, `reset` could add that Actions may still be on in a recreated repo. Today it only says that it can't name the unfinished scrubs.
