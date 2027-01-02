# Review of #484 at `b1f5b10cae6271927e72139745e1003bbd2626de`

By reading only, nothing was run. Read: `65a6cdf..b1f5b10`.

**Not accepted.** One must-fix, about a name. The behaviour is right.

## Must-fix

**`discussionsHidden` is a new camelCase name that callers see** in `detail.destructionSet`, and it is a second place for "what the count can't show" beside `hidden: { forks }`. Use `hidden: { forks?: number, discussions?: true }`.

- The forks part of the read assigns `set.hidden` afresh, so it has to keep what is already there.
- The store's parser has to keep each of the two without the other.
- **One existing line changes:** `scrub-unknown-reads.test.vitest.mts:254` expects `hidden` to equal `{ forks: 2 }`, and its repository doesn't answer the Discussions flag. It would read `{ forks: 2, discussions: true }`. That needs the owner's yes.

## Is the line true, and is it noisy?

- **True** for a repository that never had any: it says old ones *may* not show.
- **Noisy:** most repositories have Discussions off, so nearly every delete shows it. One line is fine on a single delete. In a batch the full text repeats on every repo's line. Better: a short mark there (`Discussions off`) and the sentence once before the end, as with the root package line.
- **Not plain enough.** "Isn't reported as on" makes the reader stop. Suggested: `Discussions is off, so old discussions may not show here and would be lost. Turn it on to check.` For a flag that wasn't answered, "is off or unknown" covers both.

## Reserve and draw

The flag isn't compared, and needn't be. If Discussions is turned on in between, a higher count is refused as growth. If it is turned off, the approved count was the full one.

## Rows, mutants, docs, files

- **Rows:** green by hand. Off, not answered and on are covered, and single and batch. The new-behaviour rows are red on the old source.
- **Existing tests:** none compares a whole set or a whole delete approval read from a repository without the flag, so none changes with the code as it is.
- **Mutants:** all six apply and each has a row that fails.
- **Docs:** true, but the sentence stands in the middle of the npm provenance paragraph. It belongs with the destruction set.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral. `Resolves #484` is right.

---

# Second look: `d0999bb39bc4103be466f2c66fd85c5027e9bbe7`

By reading only, nothing of the project was run. Read: `65a6cdf..d0999bb`.

**Accepted.** The changed existing line, `scrub-unknown-reads:254`, still needs the owner's yes before a push.

- **Must-fix:** done. `hidden.discussions` is `"off"` or `"unknown"`. The forks part of the read keeps it, and the store keeps each of the two without the other. No trace of the old name is left.
- **Texts:** plain and true. "Off" is said only when the flag said so, otherwise "off or unknown".
- **Batch:** a short mark on the repo's own line, and the sentence once before the end. Opens and npm acknowledgements show neither.
- **Docs:** the sentence now stands with the destruction set, and is true.
- **The existing line:** right, since that row's repository doesn't answer the flag. No other existing row changes.
- **Rows and mutants:** green by hand. All ten mutants change one line each, and each has a row that fails.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral.

**Small, not required**

- No row has a batch with one repo "off" and one "unknown", so `every` could become `some` unnoticed.
- The rows for "on" look for "Discussions is", which wouldn't catch a stray mark on a repo's line. `not.toMatch(/Discussions (is|off)/)` would.
