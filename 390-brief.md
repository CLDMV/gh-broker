# Brief: packages, pull requests 1, 2a, 2b, 3 and 4

Design: `390.md`. Texts, word for word: `390-texts.md`. Existing tests: `390-test-lines.md`. How names are read from files, with the routes: `390-reader.md`. Results of the tries: `TRY-RESULTS.md`. When this brief and the design differ, the design wins; tell the orchestrator.

**Wait for two things:** 383b is on the merge line, and the owner's yes to `390-test-lines.md`. 390c changes more existing lines than that list; take those back (they are named there).

## Pull request 1, worktree `tmp/worktree/390c`, branch `fix/packages-reader` (cab90bbb)

### 1. Rebase

**Base: the head of 383b once it is on the merge line** (05f864e3 when this was written; ask the orchestrator for the final one). The branch's own seven commits start after 4358079e:

`git rebase --onto <head of 383b> 4358079e fix/packages-reader`

These conflicts are expected. A trial merge of 05f864e3 and cab90bbb showed them, and no others:

| File | What clashes | Solve it so |
| --- | --- | --- |
| `src/index.ts`, twice | The base has `requestTimeout`; 390c has `scrubTimeoutMs` and the reader | Keep `requestTimeout` in both places. In the first one add 390c's `packages: packagesReader({ … })` after it, with `timeoutMs: requestTimeout`. **Delete the line `const scrubTimeoutMs = …`, which merges in without a conflict** and would read the setting past `parseTimeout`. |
| `src/scrub/github.ts` | The signature of `scrubGithub` and its comment | The base's comment and its first parameter `source`; the options become `{ timeoutMs?: number; packages?: PackagesReader }`. The body keeps the base's `limitedClient`. |
| `src/scrub/types.ts` | `shown` and `hidden` against `hiddenForks` and `linked` | Keep the base's `shown` and `hidden`. Drop 390c's `hiddenForks`. Keep 390c's `linked` block below them. The object at the end returns `hidden` as the base does, and `linked`. |

Then: `grep -rn "scrubTimeoutMs\|hiddenForks" src` finds nothing. Read `src/core/verbs/scrub/destruction.ts` and `src/scrub/reservations.ts` from top to bottom, because they merge without a conflict and both sides changed them. Line numbers in the design are those of 05f864e3; read them again.

**Another file clashes:** solve it when both sides' intent is clear, and name it in the report. Stop only when it needs a decision on behaviour.

### 2. Build

Rows 1 to 20, 42 to 44 and 47 to 49. In this order:

1. **`version_count` first** (row 7). As built, the reader refuses every repo of an owner that has a container package.
2. `entryOf` takes over the link check and `linkOf` goes; six types (rows 8, 9).
3. **The credential** (rows 1, 3 to 6): `ghcrOwner` in `src/core/verbs/ghcr/config.ts`, with `Object.hasOwn`, used by `GhcrService.ownerConfig` and the reader. `packagesCredential(config, owner, has)` in `src/scrub/packages.ts` decides which token is used and gives the reason when there is none. It **replaces** the lines in `src/index.ts` that give `undefined` for "not set" and for "not stored" alike. `scrub.packages` and its test file stay as they are. Extra scopes are accepted.
4. **The fixed routes** (row 2). The reader's own `AbortSignal.timeout` calls go; both clients go through `limitedClient`. That one hides `hook`, so put the checks on routes and headers on the inner client before wrapping it. Export the builder of the client, so the test reaches it with its own `fetch`.
5. **`validPackageName(type, name)`** (row 12), called by the one function that builds an address by name. The image pattern moves out of `src/verbs/ghcr_push.ts` to where both use it. The existing `isPackageName` in `reservations.ts` is for `npm_ack` and stays.
6. **What a read gets** (rows 10, 11, 13, 17, 18). `destructionSet(fullName, repoId, look?)` in `src/scrub/github.ts`. `look` is a plain object that `service.ts` makes once for each call of the tool, so the scripted GitHub of the existing tests needs nothing new:

   ```ts
   interface PackageLook {
   	repos: number; // how many repos this call covers, for the share
   	files: boolean; // read files and runs (pull request 2b)
   	names: LookName[]; // names for this repo: recorded at the open, from `published`
   	lists: Map<string, Promise<OwnerPackages>>; // by owner in lower case: the owner check and the six lists
   }
   type LookName = { type: PackageType; name: string; from: NameSource };
   ```

   A batch makes one `lists` map and one `PackageLook` for each repo with it. Without `look`: lists and the repo's name. What each call passes is in the table under "When". The names recorded at the open are `chain.destructionSet.linked`, its `packages` and its `looked` with `by: "agent"`.
7. **The last look** (row 42): `linkedNow(fullName, repoId)` in `src/scrub/github.ts` reads the six lists again, without the owner check, and `sendDelete` calls it after `dest` and before the save. `sendDelete` gets the approved set. It asks only when that set has `linked`; no existing fixture has it, and a real approval without it was refused earlier.
8. `linked` in its new form (row 14): `destruction.ts`, `types.ts`, `reservations.ts`. `unread` for packages, `owner` and `UNREAD_PACKAGE_TYPES` go.
9. **`newPackages(approved, now)`** in `reservations.ts` (row 47), called by `destructionGrown` and by the five refusals, which add the names. Today's body of `destructionGrown` becomes `otherGrown`. **At a draw** the four checks come in the order under "Growth": other unknown fields and `otherGrown` go to `bucket4` as today; unknown packages refuse through `drawRead` and leave the item ready (row 48); a new package drops the item without halting the chain (row 49), by a sibling of `bucket4` that shares its save and leaves out the halt.
10. The text, `packagesText(linked)`, with `packageFate` (rows 15, 16). In a batch, part 3 and the sentence about the six types go through `notes` of `batchResultLines`, which today are printed for a delete only: print them for an open too. There is no limit of its own: the text goes into row 1's blocks, and `reserveResult` has the one limit of 40,000 characters (row 43). That row is written after the rebase onto row 1.
11. A further session (row 44): `unknownDestructionText` gets an option that leaves out packages. It is used at the reserve of an open and at `session_open` when the chain's `delete.confirmed` is set, and at a draw for the first of the four checks in step 9. Nowhere else.
12. Unknown keys under `scrub` (row 19): `strictKeys` takes the name of the block and is shared with the `ghcr` config, whose messages stay word for word. If an existing fixture has an unknown key, stop and report it.
13. All texts of `390-texts.md`.

In `tests/scrub-packages-read` (new in 390c, no sign-off) these change: `row`, `TYPES`, `linkedSet`, the scope rows, the five types, a row without repository or version count, "only three routes", the count with maven, a set saved without the list, the state file. **All its other tests stay.** They cover what the 12 removed tests of `scrub-packages-query` did.

## Pull request 2a, branch `feat/packages-names`, on top of 1

`src/scrub/package-names.ts` with `kindOf`, `namesIn` and `gradleNames`, exactly as in `390-reader.md`. No GitHub, no other file of `src` changes. **No new dependency.** Rows 21 to 23: one test for each line of the example tables, named after its "In". When a real file seems to need a pattern that isn't there, it is a gap; don't add the pattern.

## Pull request 2b, branch `feat/packages-files`, on top of 2a

- `src/scrub/package-files.ts`: reads the file list and the files with the routes and status codes of `390-reader.md`, and hands them to `namesIn` and `gradleNames`. Rows 24 to 27.
- `share(repos)` gives the three numbers, one place sends at most ten a second (rows 28, 29). In tests the wait is injected, no real time passes.
- **The hourly limit** (rows 45, 46). `rateLimited(err)` in `src/core/verbs/scrub/rest.ts` gives `{ until?: string }` for a limit answer, else undefined. The packages reader's `failed` in `packages.ts` calls it too, because it drops GitHub's own message. `isRefundable` in `service.ts` calls it in place of its own check and answers as before. **Nothing is added up in advance and `GET /rate_limit` isn't asked;** the lines for it in `390-test-lines.md` fall away. The refusal goes through the text that is there: `item 1: the destruction set could not be read (…)`.
- `look.files` is set at the reserves of a first open and of a delete, single and batch.

## Pull request 3, branch `feat/packages-runs`, on top of 2b

- The runs, in `package-files.ts` (rows 30 to 32), as in the last section of `390-reader.md`.
- `published` in `actions.ts` and at the reserves of an open and a delete, single and batch, checked by one function (rows 33 to 35). `scrub-help-arguments` compares declared arguments with those really read.
- The draw's comparison with the open (rows 36, 37). A delete item gets `chain?: string`, the chain's `nonce` at its reserve. It is saved in the reservation and in the grant, and parsed as optional text. At the draw: another value, or none, and the chain's `destructionSet.linked` is added to the set just read before `newPackages` compares.

## Pull request 4, branch `feat/packages-manual`, on top of 3

- `delete.linked` in the chain, optional, saved with `attempted`, parsed by the function that parses `linked` elsewhere.
- `confirmDelete(state, scrubId, chain, answered)` replaces the four copies of the confirm in `service.ts` (2166, 4158, 7056, 7593) and queues the lines through `manualLine` inside the same `store.run`, before its write. `answered` is what each place passes to `afterConfirm` today. The save at 4158 also clears the reservation: that stays in the same write.
- The docs: what comes back, the limits. Rows 38 to 41.

## Rules

- Each row red first, on the pull request before it (row numbers stand with each one here). A guard row that passes at once is marked as a guard. Then one mutant per rule.
- Tests only through `k3s-test`, only the files closest to the change. Never on this machine.
- An existing test line changes only if it is in `390-test-lines.md`, word for word. Any other one that breaks: stop and report it.
- One function per rule. In `src/scrub` and `src/core/verbs/scrub` no `!` and no `as X`.
- No call to GitHub with a real token. No real names: `example-org`, `example-repo`. The tries' organization is named nowhere.
- `npm ci` in the worktree before the first commit. Signed commits, conventional subjects, no trailers, never `--no-verify`. Lint, `format:check` and `build:ci` on the head handed over.
- No push. Hand over the SHA with the files run and their counts.
- Own scratch folder under `tmp/agents/`, only that one is removed at the end, from outside it.
- Anything else you find is reported, not built in.
- **Stop** when a decision on behaviour is missing.
