# Review: 397f and disc, moved onto the current code

What the move changed. By reading only, plus `casts.mjs` (exit 0 in both).

## 397f: `357e6ce8bb8324418477e184fe918c58e29af7dd`

**Not accepted yet: one must-fix, one line.**

**Must-fix.** `refuseAfter` (`service.ts` 5015–5019) makes the same decision as `sentence()`: strip a stop, add one. It is the twin of `unsavedWords` (missed in my first review). Use `` `${sentence(message.replace(…).trim())} The code was used; nothing was done.` ``.

- **Moved commits:** same content.
- **Texts:** none said twice, cut or without its stop.
- **Docs, pod files, 16 mutants, existing lines:** fine.

**Low**
1. `service.ts` 3209, 4585, 7184 and `writeReplaced` (`cli/scrub.ts`, twice) add a stop without looking. I found no doubled one today; `sentence()` fits there too.
2. Own issue: with a recorded time ahead of the clock, the archive can go before the day named. `retire` stamps the clock's time, the sweep uses the recorded one; `import --clock` sets a later `finishedAt` to now.

## disc: `e570f89eeed322cb2743d52d9fd7e6f2d7b4fb1a`

**Accepted at exactly this SHA**, for its own three commits. No must-fix. It moves again when 397f gets its fix.

- **Moved:** code and tests are the same; one docs paragraph is next's text plus the Discussions sentence.
- **Reads:** the note is set before the forks are read, and kept with them.
- **Refunds:** they don't touch the set. The note is never compared, so a delete can't look grown by it.
- **State file:** the note survives saving and reading.
- **Texts:** true, said once per approval, with their own full stop.
- **Existing lines:** its one (`scrub-unknown-reads` 254) needs the owner's yes, like 397f's.
- **Pod files:** sum and patch match, all ten mutants apply. Commits signed, neutral.

# Second look: 397f `e5d8b3c95b0ed03e46c70f03bdfcfc2b3e87b2bf`, disc `0fd1d7e2df08a7ad07499d7a05fbcf866ff283fc`

**Both accepted at exactly these SHAs.** By reading only.

- **397f:** the must-fix and low 1 are done; no own strip-or-add is left in the scrub code. Every message keeps its words. An ending without a stop gets one as before; after "!", "?", "…" or ".)" the extra stop is gone, and after a plain stop none is doubled.
- **Existing rows:** the two that quote such a text (`scrub-gone-state` 353 and 366, "disk full.") still match.
- **disc:** its three commits are unchanged (`git range-diff`).
- **Pod files:** sums and patches match, all mutants still apply, `casts.mjs` exits 0 in both.
- **Small:** the new commit says `Refs #378` (npm provenance); the sentences belong to #399.

## Third look: disc 80d19a78a5fcc7ff9fc534ac6ec007916ef25007 (before: 0fd1d7e)

**Accepted.** By reading only; no tests were run.

- The only difference is in `tests/scrub-unknown-reads.test.vitest.mts`: the stand-in gets `has_discussions: true`, and line 254 is back to what it was. `src` is unchanged. This is better than changing expectations: those rows are about forks. The row at 260 holds again; the second look should have caught it.
- "Not answered" is still tested in `tests/scrub-discussions-off.test.vitest.mts` (missing flag; single and batch approval; stored note), and the mutant `missing-is-on` targets it.
- The added line is in an existing test file, so it needs the owner's yes. It replaces the request for line 254.
