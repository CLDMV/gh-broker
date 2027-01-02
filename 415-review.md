# Review of #415: names and reasons escaped in manual.md and in root's scrub output

Branch `fix/scrub-escape-text`, `aed87dd29270d01782050907886a13494b829ac7` on `origin/next` 8910d7c. By reading only; no test was run.

**Not accepted yet.** One must-fix (point 2). The rest holds.

## Must-fix: a line break in a value still starts a line of its own in `log` and `error`

The wrapper (`escapedOutput`, `src/cli/scrub.ts` 773) keeps every `\n`, whether it comes from the layout or from a value. Such a line has no mark, so it looks like the command's own message ("deleted the marker …") or like a command to copy. Values from outside that reach `log` or `error` raw:

| Command | Value | Where it comes from |
| --- | --- | --- |
| `lock-clear`, "The marker names user …" | `user`, `acquiredAt`, each `chains[].repo` and `phase` | `SCRUB-LOCK.json` in the holding repo. `isHoldingMarker` checks only that they are strings. This is the line that tells root whether deleting the marker is right |
| `lock-clear`, "is of scrub …, not this one" | the marker's `scrubId` | the same file |
| `lock-clear`, "is still there (…)" on `error` | GitHub's error text | GitHub |
| `resume`, "… is still standing" | the next halt's `reason` | the state. A `batch-refused` reason can hold the marker's `scrubId` (`markerRefusal`, `lock-check.ts`, through `bucket4`) |
| `waive`, "waived …" | the item's name (GitHub's), the reason (root's own argument, possibly pasted) | restore failures, command line |
| `show-archive`, the problem lines on `error` | a parse error's text, which quotes a piece of the file | the archive file |
| the warning in `flushManual` | the append error's text only; the entries themselves are escaped | the file system |

Chain names, record ids, grant ids and file paths are printed too, but they are root's own arguments, are matched against the state, or come from the config. They need nothing of their own with the fix below.

**Smallest fix: turn the default round, in the wrapper, instead of escaping seven values one by one.** One `log` or `error` call is one line: everything is escaped except tabs. Only three outputs have line breaks of their own, and each prints line by line:

1. `showArchive`: `for (const line of f.text.split("\n")) d.log(line);`
2. `showSnapshot`: the same over the `JSON.stringify(…, null, 2)` text.
3. the warning in `flushManual`: the sentence in one `d.error`, then one `d.error` per queued entry (`manualEntry(e.line).trimEnd()`).

A message added later is then covered without anyone thinking of it. In JSON a line break inside a string is already written `\n`, so splitting at real breaks splits only the layout. No existing test line has to change: the existing `show-archive`, `show-snapshot` and warning rows join the calls or look for a part. `scrub-cli-dispatch`'s `toContain("ARCHIVE-TEXT")` has a text of one line.

It departs from part 6 of the design ("line breaks and tabs of the output stay"): the printed text stays the same, only the place that decides it changes.

Along with it:

- Rows: a marker whose `user` holds a line break (`lock-clear` without the lock in the state), a halt reason with one, and an item name with one in `waive`. Each asserts that every `log`/`error` call is one line and that the value shows `\u000a`. All three are red on aed87dd.
- The row "16: show-archive" reads `root.out[1]`; it becomes `root.out.slice(1).join("\n")`.
- The sentence in `docs/scrub.md` 241: "their output keeps its own line breaks and tabs" becomes "one message is one line; an archive or a snapshot keeps its layout".
- Mutants: `split-tabs` and `raw-output` need the new expression; add one that lets `\n` through.

## 1. The way into manual.md

Yes, `manualEntry` is the only one. `appendManualLine` is the only function that writes the file, it maps every line through `manualEntry`, and it has two callers: the daemon's `flush` (`store.ts` 371) and root's `flushManual` (`cli/scrub.ts` 711). `manualLine` in `service.ts` only queues, and so do abort, finish and the restore. `retire`, `resume`, `resolve`, `lock-clear` and `waive` go through `saveWithLine`. The escape sits at the write, so lines queued by an older version, and lines carried over by `reset` and `import`, are covered. No line queued today holds a line break of its own, so nothing is joined up.

## 3. One function per rule

One list and one replacement, both in `escape-text.ts`, which imports nothing. `quoteName` calls it after `JSON.stringify`. Its output is unchanged: the only addition is C0, and `JSON.stringify` has already escaped all of C0. #377's names go through the same `quoteName`. The `?` replacement of the agent commands is a different rule and stays apart, as designed.

## 4. show-archive, show-snapshot, exit texts

- Both parse to the same content. Every listed character may be written `\uXXXX` inside a JSON string, U+2028 and U+2029 included, and outside strings the broker's files have only line breaks, tabs and spaces. Lone surrogates aren't in the list: `JSON.stringify` has written them as `\udXXX` and they pass through.
- An archive file edited by hand with CRLF line ends would print `\u000d` between the lines and not parse. The broker never writes one. Not worth code.
- The tests that match on exit texts use none of the listed characters. The `scrub --help` texts and the unknown-command message are printed outside the wrapper and hold only root's own arguments.

## 5. Rows, mutants, pod script, wording

- By hand all rows are green on aed87dd, and red on the old source with an AssertionError each. Row 17 checks `typeof` first, so a missing export isn't a TypeError. The fixtures match the state parser and the harness; no undefined name found.
- All six mutants apply to the source as it stands, and each has a row that fails.
- No existing test line changes.
- The pod's `head.sum` matches the worktree's `src`, and `src.patch` is exactly the diff against 8910d7c. `restore` removes `dist/` together with `src/`, so no old build stays behind.
- Commits are signed and conventional. Commit texts, comments, titles and docs are neutral.

## Not for this PR

- When a queued line can't be saved, the daemon logs its raw text (`logLines`, `store.ts`), so a line break splits the journal entry. `manualEntry(e.line).trimEnd()` there would do. Own issue.
- Halt reasons and the marker's `scrubId` in the daemon's refusals belong to #381.

# Round 2: `d925fedd6f60a71560c54361ac3121cc679cfa23` (against aed87dd)

**Not accepted yet, for one line in a test.** The source is right and the must-fix of round 1 is done. By reading only.

## Must-fix: one new row can't pass

"a line break in an archive's parse error gives no line of its own" (`tests/scrub-escape-text.test.vitest.mts` 238) calls `mkdirSync(join(h.dir, "archive"))`. The harness has already created that folder: the `ScrubStore` constructor calls `ensureStoreDirs`, which makes `archive/`. So the call throws EEXIST, and the row fails before its first `expect`, on the fixed source too. The green stage fails and the pod script then skips every mutant.

Fix: remove the `mkdirSync` line. (`{ recursive: true }` works too, but the folder is always there; `mkdirSync` stays imported for row 14.) After that the row is green, and red on the old source with an AssertionError: the parse error quotes the first characters of the file, line break included.

## The rest

- **All four places:** the wrapper escapes everything but tabs. `showArchive` and `showSnapshot` print line by line, and the warning is one call for the sentence and one per entry. The order of the output is the same as before.
- **Other texts with line breaks of their own:** none. I went through every `d.log`, `d.error` and thrown message of the scrub commands. The only literal line breaks left in `src/cli/scrub.ts` are in `scrubHelp` and the state file's writer. No scrub command has a prompt.
- **Outside the wrapper:** the usage, `scrubHelp`, the unknown-command message, the root check and "cannot read the broker config". They hold fixed text, root's own arguments, or a parse error of the broker's own config, which is root's file. No outside value.
- **show-archive** parses to the same content: the text is split at real line breaks, which exist only in the layout, and printed in the same order. The final line break gives one empty line, as before.
- **Rows:** apart from the one above, all are green by hand. The new ones are red on the old source with an AssertionError each, and the marker, halt and waive fixtures pass the state parser.
- **Mutants:** all nine apply to the source as it stands, and each has a row that fails. `raw-warning` is caught only through the tab in the reason, which is what that tab is for.
- **Existing test lines:** none changed. The warning rows in `scrub-manual-queue` join the calls and look for parts.
- **Pod files:** `head.sum` and `src.patch` match the worktree at this SHA. Both commits are signed; the wording is neutral.

# Round 3: `065f28f0c240cb93e1406096be611231581b4996`

**Accepted.** Against d925fed only the `mkdirSync` line of the parse-error row is gone. By reading only.

# Round 4: `36be1a694469af465632cc984cde36a0bcbddb36` (against 065f28f)

**Accepted.** By reading only; the pod has to confirm it.

- **Tests only.** One file changes, `tests/scrub-escape-text.test.vitest.mts`. `src` is byte-identical: its sum still equals `head.sum`, and `src.patch` matches.
- **Row 13, cause right.** `restoreActions` queues the entry with GitHub's text (with an empty scrub id, hence the two spaces after the dash). Then `recordRestoreResult` queues "the restore of actions "actions" failed with 422 — waivable with restore_waive". Both texts in the row match the source.
- **Row 16, cause right.** `isChainArchive` needs a numeric `originalNumber` and a string `archivedAt` in every issue. Without them `appendArchive` refuses the file it reads back or `show-archive` reports "not an archive file". The type on the fixture now lets the type check catch this.
- **Both still fail without the fix.** Row 13: the raw line break stays in the first entry, so the whole-file comparison fails. Row 16: the raw characters reach the output and `not.toMatch(UNSAFE)` fails. Both are AssertionErrors.
- **The other rows** were traced again through the state parser, the action's own checks and the store. Each reaches the line it is about.
- **Correction:** rounds 1 to 3 called rows 13 and 16 green by hand. That was wrong: I had checked the fixtures against the state parser, not against the archive's own check, and had missed the second entry.
