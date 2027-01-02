# Review of #377 and #390 step 2

Both on `origin/next` (992cf8e). By reading only; no test was run.

| Commit | Verdict |
|---|---|
| #377 `26f451be5e9b32e0ce057f79c8b758175fd77927` | **Not yet.** Two small must-fixes (A1, A2). |
| #390 step 2 `abb7bf2b7b2d3f1ed7918b8ed81205d69bb8f7bd` | **Code accepted, commit not yet.** One docs sentence is wrong (B1). |

# A. #377

The issue is solved: the second line of a single `npm_ack` starts with the names, and both reserves refuse a name over 214 characters.

## Must-fix

**A1. A package called `none` reads as "nothing".** `none` is a valid name, so the line can say `npm packages acknowledged: none.`, the same text as for an empty list. The batch line has the same problem (`packages: none`). Fix it once, in `packageList`: show a name that is exactly `none` in quotes. That covers both lines, and no existing row changes. Add a row.

**A2. The limit of 214 is now written in three places:** `src/core/config.ts:29`, `src/core/verbs/npm_scaffold.ts:222` and the new `PACKAGE_NAME_MAX`. Export the constant once from `src/core/config.ts` and use it in all three. The grammars can stay apart: they answer different questions (unscoped names in the config, names that may be created, names that already exist, which may start with `~` or `-`).

## Can a name mislead whoever approves?

- **A name that passed reserve:** apart from `none`, no. It holds only `a-z 0-9 - . _ ~ @ /`, so no space, comma, line break or direction character. A name ending in a dot gives `pkg.. Lost if`, which is only untidy.
- **A stored name over the limit, or otherwise off the grammar:** it is shown in quotes, with line breaks and direction characters escaped. A quote inside it is escaped too.
- **Gap in that escaping, there before this change:** some invisible characters (U+00AD, U+180E, the tag characters from U+E0000) aren't escaped. They can only come from a changed state file. Escaping everything outside printable ASCII would be simpler and complete. Not needed here.
- **A very long list:** nothing limits how many names there are. The line then gets very long, and the counts and the request for the code come after it. Leaving names out would be worse. A count in front helps: `npm packages to acknowledge (14): …`.
- **Tense:** "acknowledged" sounds as if it had already happened. "To acknowledge" fits a line that is read before the code.

## What the older try (`e88aa19`) had

- **The count of packages.** Worth taking, see above.
- **Refused names in quotes, cut at 40 characters.** The new one still puts them raw into the refusal, line breaks included, and a refused name can now be very long. No approval depends on that text. `packageList(bad.map(String))` would quote them with the function that is there. Recommended; the cut is optional.
- **The reason** ("broken npm provenance") and a line of its own. Not needed: three lines is what the design asks for.
- It had no tests. Nothing else is missing.

## Rows, mutants, pod files

- No existing row matches a changed text wrongly. `scrub-batch` looks for `package-name grammar`, which is still there, and no row checks the second line of a single `npm_ack`.
- Without the fix these fail as AssertionErrors: the names row, both 215 rows and the stored-name row. The two 214 rows pass both ways and are guards for the limit.
- By hand all are green; the name at the limit has exactly 214 characters.
- The five mutants apply, and each is caught. One that would survive: joining the names raw in the single line instead of calling `packageList`. A row that gives `reserveResult` a stored odd name closes that.
- `head.sum` and `src.patch` match the commit. `scrub-delete` and `scrub-approval` also run a single `npm_ack`; add them to the related tests.

# B. #390 step 2

## Must-fix

**B1. `docs/scrub.md`, "The packages token":** "The account that owns the organization, or an organization owner, creates it." No account owns an organization on GitHub; it has owners. Suggested: "An organization owner creates it. For the repositories of a personal account, that account does."

Two more in the same list, worth doing along with it:

- "GitHub's packages REST API takes no other kind" should be "no other kind of personal access token". GitHub also lists these routes for App tokens.
- "It never needs `repo`" is true for scrub, but GitHub asks for `repo` for Maven and Gradle. Say that scrub won't ask for those two.

## Is the check for a separate credential complete?

Yes. `referencedCredNames` lists every key that names a credential: owners (read and write), App key, npm, OTP seed, scrub PAT, scrub seed and the image push tokens. I compared it with the parsers and with `validateRefs` and found none missing. A key added later has to be in that list anyway, or the installer wouldn't store it, so the check follows along. When #420 adds owners with packages credentials of their own, those have to be left out of the question too, because two owners may share one.

It runs in `loadConfig`, not in `parseConfigLib`, so a program that uses the library's parser doesn't get it. The check against `otp.seed` is in the same position. Fine for now.

## Import from `src/cli/`

- **Library boundary:** not touched. `src/core/` doesn't import `src/config.ts`, and the package exports only `core`.
- **Cycle:** none. `cli/secret-store.ts` imports `write-all.ts`, which imports only Node modules; its import of `config-merge.ts` is types only. That is also so on the installer branch (120f0bf).
- **Build:** one file per module, so nothing is copied. `src/scrub/store.ts` already imports from `src/cli/`.

## Joining the layers

- There is no `config.d` in the code. The layers are the shipped example, the deployed config, the `--config` file and the flags.
- `packages` is joined key by key, and a layer that doesn't mention it leaves it alone.
- **A layer can't remove it.** `null` is kept as written and the loader refuses it with a clear text. Removing it means editing the deployed config, as for the other blocks.
- **Small gap:** `...base.scrub?.packages` isn't checked to be an object. If the deployed value is a text by mistake, a correct `--config` file can't repair it: the letters of the text become keys and the loader refuses. Use `isObject` there as well. Not blocking.

## Installer, errors

- It is on the optional list, so it is asked for at the hidden prompt and can be skipped. Skipped, it isn't stored and nothing stops, because the store only checks the name's form.
- No error holds a token. The two parser texts and the separate-credential text don't repeat the value. The unsafe-name text repeats the name, as for every other credential. A `--config` file with something shaped like a token is refused earlier, naming only the key.
- The three texts match the design's table. Nothing is camelCase in what a person types or reads.

## Rows, mutants, pod files

- No existing row changes.
- Without the fix the rows fail as AssertionErrors. Guards that pass both ways: "is optional", "is left as written when it isn't an object" and "stays when a layer changes another key of scrub".
- By hand all are green; the whole test config passes the other parsers.
- The seven mutants apply, and each is caught. Taking the name off the optional list isn't among them, but the row for the two lists catches it.
- `head.sum` and `src.patch` match the commit. `src/secrets.ts` changed too, so add `tests/secrets.test.vitest.mts` to the related tests.

# Both

The commits are signed, the texts neutral, and #390 rightly says `Refs`. The two merge with each other without a conflict, and each merges with the installer branch without one.

---

# Round 2

By reading; no test was run. The import order was worked out from the import lines of both commits, and the effect was tried in Node with four made-up files.

| Commit | Verdict |
|---|---|
| #377 `59a76b87d0f180a45f5b4b1a258a09a56076a78e` | **Not yet.** The place of the constant makes an import cycle (C1). Everything else is right. |
| #390 step 2 `80428e0a35f09a4f3bacdc4fee72c4bdfbc54239` | **Accepted.** No must-fix. |

## #377

**C1, must-fix: `npm_scaffold.ts` now imports `core/config.ts`, and that closes a cycle.** I suggested `core/config.ts` as the place for the constant in round 1; that was wrong.

- The cycle: `core/verbs/npm_scaffold.ts` → `core/config.ts` → `core/router-core.ts` → `verbs/npm_scaffold.ts` → `core/verbs/npm_scaffold.ts`. Before this commit there was none.
- `router-core.ts` also loads `core/manifest.ts`, which reads `NPM_SCAFFOLD_SCHEMA` while it loads (line 197). When `npm_scaffold.ts` is the first file loaded, the manifest runs before that schema exists. In Node that is `ReferenceError: Cannot access … before initialization`.
- **Who meets it:** not the daemon, the installer or the package's own entry. They load the config or the manifest first, and then the order works out. `tests/npm-scaffold.test.vitest.mts` does load `npm_scaffold.ts` first. Whether vitest throws there or leaves the schema undefined in the manifest I can't tell by reading. `tests/otp-router.test.vitest.mts` replaces that file and loads the original inside the replacement, so it is at risk too.
- **Fix:** put `PACKAGE_NAME_MAX` in a small file of its own in `src/core/` that imports nothing, for example `src/core/npm-name.ts`. `config.ts`, `npm_scaffold.ts`, `reservations.ts` and `service.ts` import it from there.
- Add `otp-router` and `catalog` to the related tests in the pod.

**The four points**

- `none` is quoted in `packageList`, so in the single and the batch line. An empty list still shows `none`.
- The limit is one constant; no other 214 is left in `src/`.
- The count is in front of the names. "Acknowledged" stayed; that is only wording.
- Refused names go through `packageList` in both reserves, with line breaks escaped.

**Rows and mutants**

- No existing row looks at a changed text. `scrub-batch` still finds `package-name grammar`. One row from round 1 changed, for the count; it isn't on `next` yet.
- All new rows fail on the old source as AssertionErrors and are green by hand, apart from C1.
- The ten mutants apply, and each is caught by a row. That includes the raw names in the single line, which was open in round 1.
- `head.sum` and `src.patch` match the commit.

## #390 step 2

- The docs sentence is right now. Only that line changed; `src/` is the same as in `abb7bf2`, and the pod files match it.
- `secrets.test` is in the related tests.

**What the builder left alone**

- **The `isObject` gap is wrong behaviour, but only after a mistake, and it can ship.** How to get there: a `--config` file has `"packages": "cred:x"`. The installer writes the config before it checks it, so the text stays in the deployed config and the run stops. A second run with a correct file is joined onto that text, and is refused as well with `must be an object with "credential"`, although the file is right. Nothing unsafe happens and the running service goes on. The way out is to edit the deployed config by hand. The other joined blocks, `scrub` itself included, have done the same before this change, so it belongs in an issue of its own that fixes all of them in one place.
- **The two docs notes are taste.** The quote beside "takes no other kind" says what is meant, and "never needs `repo`" is true for what scrub asks for.

---

# Final versions

- #377 `aa5bdf764ce2601fc811a79d7ad23333ded6d342`: **accepted.** The constant is in `core/verbs/npm-registry.ts`, which imports nothing, so the cycle is gone; `otp-router` is in the targeted files, and the pod files' sums match.
- #390 step 2 `4358079e5e119f3f524dab5707e99c1b53f2ad8f`: **accepted.** A base value that isn't an object is replaced; the row fails without the fix, the new mutant is caught by it, and the pod files' sums match.
