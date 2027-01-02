# Review: #487, `import` names a scrub that it sets back

Head `83f8b7bd3ab899ca10c43bbae356571b436954ce` (fix `4e08d68`, rows `dc6ae96`), on `04e3a2f`. By reading, no tests run here, plus `casts.mjs` (finds nothing).

**Verdict: not accepted.** What it prints is right, but two things must be fixed.

## Must-fix

1. **Every row works on the wrong file.** The config in `tests/scrub-set-back.test.vitest.mts` (line 102) has no `otp.statePath`. `scrubStatePath` then gives `/var/lib/gh-broker/scrub-state.json`, not the file in the test's folder. In the pod the import finds nothing there and can't write, so all seven rows are red on the fixed source too. On a machine where that folder is writable, the test would replace the real scrub state. Add `otp: { statePath: join(dir, "otp-state.json") }`, as the other scrub tests do.
2. **The phase alone is not enough.** It stays the same through the longest steps, and an import can lose their work without a word:

| Phase that stays | What goes back | What happens then |
|---|---|---|
| `snapshotted`, until the last issue is out | issues already moved (`movedOut`) | **Silent loss.** The next transfers move the rest and the chain goes on. The walk makes placeholders at the forgotten numbers, `finish` passes, and those issues stay in the holding repo. Only `lock_release` notices that something is left |
| `created`, the whole walk | `nextNumber`, `movedOut`, `rebuilt`, `placeholders` | A rebuild or placeholder is found again by its marker, a transfer back by its node. Otherwise the chain halts. A forgotten placeholder that was already deleted halts as "gone" |
| `deleted` | the create attempt and its nonce | The new repo isn't recognized and the chain halts as squatted |
| `moved-out` | npm ack, a delete attempt | The ack is asked for again. A delete already done is not confirmed by itself |
| `walked`, `restored` | applied items, waives, failures, dispatches | Done or asked for again |

The first row is the case the issue names ("issues moved").

**One more field?** One isn't enough: `movedOut` covers the first row, `nextNumber` the second, `create.attempts` the third. Simpler and complete: for a chain at the same phase, compare the two records as a whole without `sessions` (`isDeepStrictEqual`), and print one more line when they differ, for example `differs: <name>, scrub <id>, at phase <phase> in both`, with the same advice and undo line. It can't say which one is newer, so it should not say "set back". An import of the same state stays silent. Rows: a moved issue missing at `snapshotted`, a lower `nextNumber` at `created`, equal records silent. The present row "at the same step" uses equal records and stays as it is.

## What needs nothing

- **Grants and the reservation:** import ends the grants and drops the reservation; it says so for the reservation.
- **A chain the file doesn't have,** or has under another scrub id: listed as "not in the new state", as before.
- **A chain that is over in the new state:** nothing goes on from there.
- **Finished before, open now:** named, with a row.
- **A closed session that is open again:** at most its old budget, until its old end time.

## Rest

- The order of the steps comes from the one list the parser uses; there is no second list. `aborted` comes last, so an aborted chain that is open again is named too.
- One undo line, with `--clock` after a repair. `reset` has no such chains and prints what it did.
- **Mutants:** all five match their line. They die once the config is fixed; until then the run stops at the green stage. Add one for the new comparison.
- **Pod files:** `head.sum` and `src.patch` (base `04e3a2f`) match, no `dist/`. Commits signed and neutral. No existing test line changed.

---

# Second round: head `3cd619aa8a1d2f9f2dff8b0f9c75fd169d353ada`, not accepted

By reading, plus `casts.mjs` (finds nothing). Both must-fixes from the first round are done. One new must-fix.

## Must-fix

**The text for an unreadable earlier state was changed, and a row still expects the old one.** `tests/scrub-gone-state.test.vitest.mts` line 394 wants `can't be said which unfinished scrubs are gone. It is at <file>.bak.`; the command now prints `what the new state leaves out can't be listed, no earlier file can be read. The earlier file is at …`. That row is red, so the pod run stops at the green stage. The new text can also be false: when the state file itself is corrupt, no earlier file is tried, and a readable one may lie beside it. Put the old text back; #487 doesn't need the change.

## False alarms

- **None from the format.** Both records come from the same parser, which fills in the same defaults for old records. Undefined fields drop out, the order of keys doesn't count, and lists only grow.
- **`import --clock` of the current file (low 1).** If a number was claimed at a time later than the clock, the repair sets that time to now, and root reads "differs" although nothing was lost. Leave `claim` out like `sessions`: it only lives for one call, and the next call checks the number on GitHub anyway.
- **An empty `haltMore`** stays after a resume. Against a file from before the halt that alone counts as a difference. Very rare, and the chain was halted and resumed in between, so it needs nothing.

## Are the words true?

- `not in the new state`, `set back`, `differs`, and the advice: yes.
- `records of moved issues missing` can be false (low 2). It compares keys. While a transfer runs the key is `pending:<id>`, afterwards it is the issue's id. When one file has the first and the other the second, the issue is recorded in both, but is called missing. Compare `originalNumber` instead.

## Rest

- Rows use only their own folder now, and are green by hand to their last line. All eight mutants match and die, once the green stage passes.
- `head.sum` and `src.patch` (base `74a91a0`) match, no `dist/`. The merge is clean. Commits signed and neutral. The changed rows are in this branch's own new file.

---

# Third round: head `aecd8a94b23d4b0c24cc1bc1060faea362ecdd04`, accepted

By reading, plus `casts.mjs` (finds nothing).

- **The old text** for an unreadable earlier state is back word for word, and `scrub-gone-state` line 394 matches it. No other existing test expects a text that this branch changes.
- **`claim`** is left out, like `sessions`. The docs say so.
- **Moved issues** are compared by `originalNumber`. A record without one can't occur: the parser refuses such a file. Two records with the same number count as one issue; if only one of them is lost, the chain is still named, as "differs", which is true.
- **Rows** are green by hand to their last line. The two new mutants (`claim-counted`, `moved-by-key`) match only their own line and die on the new rows; the other eight still match and die.
- **Pod files:** `head.sum` and `src.patch` (base `74a91a0`) match, no `dist/`. Commit signed and neutral.
