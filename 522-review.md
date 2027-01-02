# Review: #522, `8e15e1943d3aa4710fa4764902ebd9e649032b73`

**Not accepted yet: one must-fix.**

**Must-fix.** After `import --clock` the archive goes earlier than the day `finish` wrote in `manual.md`. People work from that file, so queue the new day there too, for each moved chain. Add a row with a late `finishedAt`: only `abortedAt` is tested, so dropping `late(chain.finishedAt)` from the `moved` check would survive.

- **Other ends:** none. `endChain` stamps all four; only the repair sets a stamp besides it.
- **Clock far ahead:** the archive stays until the day named, or until 30 days after `--clock`. The named day shows it; `abort` names none.
- **Own issue:** a clock that jumps ahead after an end still makes the next call delete the archive at once.
- **Rows, mutants:** green by hand; all nine apply, each has a failing row.
- **Pod files:** match. No existing line changed. Commits lack `Refs #522`.

## Second look: adac12c1e981690c88dbb7f235631be3a495f67e (before: 8e15e19)

**Accepted.** By reading only; no tests were run.

- Must-fix solved. `import --clock` puts a line with the new day in the queue for each chain whose `finishedAt` or `abortedAt` moved, in the same state write as the repair. A row covers a finished chain: output, `manual.md` and `finishedAt`.
- A failed import writes nothing to `manual.md`: `swapState` throws before the flush.
- The flush also appends lines of other chains that were already waiting. That is right: they were due, and root's other commands do the same.
- `abort` names the day in its answer and in `manual.md`, at both ends (nothing to bring back, last issue back). A chain that is kept gets no day.
- The two older commits are unchanged except for `Refs`/`Resolves`. Pod checksum and patch match, all 15 mutants apply.

Small, not blocking:
- `tmp/pod/existing-lines.txt` still lists the dropped change of `scrub-unknown-reads` line 254.
- `docs/scrub.md`, "The archive is the backstop": "copy one you need" and "copy it before then if you need it" say the same thing twice.
