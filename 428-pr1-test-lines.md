# #428, first part: existing test lines (27 out, 31 in, three files)

Exact lines: `428-pr1-test-lines.diff` beside this file. None of them tests something different than before. The first part moves the installer's checks to before the first change, from `install.ts` into the new file `preflight.ts`. These rows read the source text, so they have to look in the new file.

1. `tests/only-missing.test.vitest.mts`, 2 lines (253, 254): the list of `.cred` files comes from the shared function `credNamesIn` now, and the installer's call is in `preflight.ts`.
2. `tests/helpers/real-place-rows.mts`, 3 places (576 to 584, 594): the same checks, looked for in `preflight.ts`. The stop for a missing secrets folder gets a row of its own. "Which storage does the config name" is now `backendOf(cfg)`.
3. `tests/secrets-path-install.test.vitest.mts`, 5 places (330 to 366, from #429): the same calls and the same order, looked for in `preflight.ts`, with the three values the call now hands on.

Files 1 and 2 are on `next` since #444 and #447; file 3 comes with #457 (#429).
