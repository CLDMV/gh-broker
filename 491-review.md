# Review: #491, the holding repo is always protected

Head `009a23715ccff67c0c126d845e10d90e6195a8ae`, rows `9a33934`, base `47128db`. By reading, no tests run here, plus `casts.mjs` (finds nothing).

**Verdict: accepted.** No must-fix.

- **Every reader gets it.** The protected set is built once, in `settleIds`, and reaches the service only through `repoIds()`. Its five readers are the reserve for open, for delete and ack, both checks of a batch, and the check right before the delete. Each one also compares with the holding id. Nobody else reads `protectedRepos`: the CLI doesn't, and `config.ts` only checks its form.
- **The names that are resolved** already included the holding repo, so the id is always there. Listed twice, or in other letter case, gives the same id once.
- **A config that lists it** gives the same set as before. The rows in `scrub-config` and `scrub-start-read` stay as they are.
- **Docs:** `docs/scrub.md` already says that the holding repo is always one of them. That is now true.
- **Rows:** green by hand to their last line. On the old source all three are red, because scrub is off. The mutant matches and dies.
- **Pod files:** `head.sum` and `src.patch` (base `47128db`) match, no `dist/`. Commits signed and neutral. No existing test line changed.

## Low

`scrubRepoNames` already answers "the protected repos plus the holding repo", and `repos` is made from it. `settleIds` now puts the same list together a second time to filter `repos`, and the filter keeps everything. Use the ids of `repos` directly. The name set and the refusal "a protected repo's id is missing" can go: an unresolved name is refused earlier. That leaves one place that decides, but the mutant must then change `scrubRepoNames`.

---

# Second round: head `28e7b6a76632e47e3a584647797501371ffdd395`, accepted

By reading, plus `casts.mjs` (finds nothing). Only `settleIds` changed: the protected ids are those of `repos`, which comes from `scrubRepoNames`. The second list and the refusal that couldn't happen are gone, and the result is the same. The mutant now changes `scrubRepoNames` and dies: the holding repo's id is missing then, so scrub is off. Pod files match, commit signed and neutral.
