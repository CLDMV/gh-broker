# Review: #390 pull request 1, the part built so far

390c, head 0e0f59b7, base 2d69aa89, against 390.md, 390-brief.md, 390-texts.md, 390-test-lines.md. By reading only, no test run. **M** = must fix, **S** = should, **N** = note. "Not built yet" (`linkedNow`'s call, the refusals, the draw order, the `packages` option at `session_open` and the draw) isn't counted as missing.

**Result: sound. Two must-fixes, both small. Three points for the next part.**

## The builder's three decisions

1. **A name that can't be looked up is a gap, the repo's own too.** Right for recorded names, as the design says ("one from anywhere else is a gap"). **Not for the repo's own name (S1):** `IMAGE_NAME` is the registry's own grammar. No image can be called `.github`, so nothing was missed. With the gap, every such repo says `Packages not read completely` and never `No packages found`, and nobody can do anything about it. Better: neither a gap nor "looked up".
2. **"Looked up by name: …." in a batch, and "named by the agent" in the brackets.** Right. The design gives the parts of a batch line but no words for the names. Put the sentence into 390-texts.md.
3. **An agent's name linked elsewhere stands under "Looked in".** Right. The package exists, so "not found" would be false, and `named by the agent; exists, not linked to this repo` says all of it.

## Must fix

**M1. A package that the list shows is reported as not looked up.** In `packagesReader` the name check comes before the look into the lists. A package recorded at the open whose name isn't in our pattern, and which the list still shows, is found **and** gives the gap `a name of the broker's own that can't be looked up (npm)`. The approval then says `Packages not read completely`, which is wrong. Fix: look in the lists first, check the name only when it would be sent. The check belongs **in `byName`**, the one function that builds the address, as the design says; today its caller has to remember it.
The gap also doesn't say which name. A name recorded at the open came from GitHub's list, so show it through `packageList`. Two such names of one type are one line now, and the design wants every gap shown.

**M2. `batch_approve` reads each owner's lists once per repo** (3025: `destructionSet(item.name, item.id)` without a `look`). The design counts 58 requests for 50 repos of one owner; this makes 450, more with long lists. Row 17 belongs to this pull request, and the test at `scrub-packages-read` 406 covers the reader, not the approve. Fix: one `lists` map for the loop, `files: false`, no names; `packageLook` takes `files` as an argument. If it was meant for the next part, it isn't on the list of what is left out.

## Should fix

- **S2. The agent's name becomes the broker's.** `recordedNames` turns every linked package into `by: "broker", source: "open"`, also one that only the agent's name found at the open. At the delete `named by the agent` is gone, and pull request 4 needs it for `manual.md`. Leave out packages whose name is in `looked` as the agent's. The function's comment promises that already.
- **S3. "An image's name has no case" is written three times:** `sentName` (packages.ts), `sameName` (reservations.ts), `repo.toLowerCase()` (destruction.ts). One function in `destruction.ts`, which all three can import.
- **S4. Comments left in the wrong place:** `src/index.ts`, "The bound on each of the scrub service's GitHub calls." now stands above the API address; `src/verbs/ghcr_push.ts`, the line about the path component stands above the tag rule; `src/core/config.ts`, the description of `parseScrubConfig` now stands above `SCRUB_KEYS`.

## For the next part

- **N1. Unknown packages count as "something else grew".** With `packages: null` the new set has no `linked`, so `otherGrown` compares the count and answers true. At a draw that is step 2, which halts the chain, before step 3, which leaves the item ready. `otherGrown` has to leave out packages when they are unknown as well. Row 48 shows it.
- **N2. The further session after the delete.** Reserved with unknown packages and readable at `session_open`: every linked package is then "new", and the session is refused. The other way round it counts as grown. The `packages` option has to reach the comparison at 4793, not only the "unknown" check.
- **N3.** `docs/scrub.md` already says that the lists are read once more before the delete. True only once `linkedNow` is called; don't merge before that.
- **N4.** Names the list gave stand under "by name for …" too, though nobody asked by name. Harmless, but at a delete every package of the open is then in the text twice, which counts towards the 40,000.

## The token

Good. No path found on which an agent, an error, a refusal or a log gets it.

- The client refuses everything but `GET` on five fixed route texts before sending, follows no redirect, has a silent log, and isn't handed out. The design says "four routes" and lists five; the code is right.
- Reasons are fixed text, owner, type, name and status. GitHub's message is dropped in `failed`; a list's reason comes from our own list check.
- The membership question goes out with the scrub PAT, on its own client.
- `packagesCredential` alone picks the token. A set but missing `scrub.packages` refuses and doesn't fall back. An unreadable one has its own reason.
- An SSO header, missing scopes, a fine-grained token and another account are refused, also on a 404.

## One function per question

`packagesOwner`, `entryOf`, `packageFate`, `newPackages`, `ghcrOwner` and `strictKeys` are each there once and used. Exceptions: S3 and M1. `otherGrown` is today's body, without the package identities. The `ghcr` messages of `strictKeys` read as before.

## Existing tests, size

- Changes to existing test files match 390-test-lines.md as far as read: 12 removed and one changed in `scrub-packages-query`, one line each in the three others, new lines only in the helpers. `scrub-packages-credential` is back to its old text.
- **Size:** +607 −201 in `src` since the old head of the branch (bed883cd), planned +310 −110, and the rest is still to come. Most of it is `packages.ts` (+216 −109), `reservations.ts` (+130 −23) and `destruction.ts` (+98 −21). I found nothing that could go; the estimate was too low. Raise the row in ORDER.md.

## Second look: 0e0f59b7 to 66dba62c

Only that difference, by reading; no test run. **Accepted.** M1, M2 and S1 to S4 are closed. N1 to N4 stay for the next part.

- **The new rows fail for the right reason on the old source,** as far as reading shows: one gap instead of seven; a gap for `.github`; a gap for a package the list shows; `batch_approve` without a third argument; the agent's package also returned as the broker's. The changed row is in a test file this branch adds, so no owner's yes is needed.
- **M2, one map per approve: no stale list that matters.** The map lives for one call. A package linked after the first repo's read can be missed for a later repo of the same owner, for as long as the loop runs. Nothing is deleted there: each draw reads with a map of its own (3625), and `linkedNow` reads the lists again right before the delete once it is called (N3). A failed list read is shared too, but the first one already refuses the approve, and the next call starts with a new map.
- **The batch sentence** is in 390-texts.md, "The approval's text".

**New, older than this difference:**

- **S5 (should). A found package can be called "not found".** GitHub can list one image as `container` and as `docker` under one id; the reader keeps the first, `container`. If the agent named it as `docker`, `sameName` compares the types and finds nothing, and `looked` has no `link`, just as for a name that no package has. The approval then says `Named by the agent and not found`, although the package stands under `Packages found`. Fix: `looked` says that the name was found here, `link: "here"`. "Not found" is then simply "the agent's, without `link`". Row: an agent's `docker` name for an image listed under both types.

**Size. What I would cut:**

1. **`batchPackagesRefusal` and `BATCH_PACKAGES_MAX`** (about 12 lines, its call at 2828 and its rows), once `blockLines` of base-brief.md part 6 is there. 390.md 255 says that packages have no limit of their own. If this merges first, it stays until then.
2. **`link: "none"` against `"elsewhere"`:** the approval prints the same words for both, and nothing else reads the difference. With S5 it becomes `"here" | "elsewhere"`.
3. **The filter for `names` in `packagesText`:** with S5 it is `from.by !== "agent" || link === "elsewhere"`, without the two searches through `packages`.
4. **`NAME_RULES`:** maven, nuget and rubygems are the same row three times, container and docker twice. Two constants save little; only if the file is touched anyway.

The rest of `packages.ts` is needed: the client's own checks, the owner check, and one reason per way to fail. The estimate was too low.

# Review: #390 pull request 2a, names from files

390n, 66dba62c to 9c45cd68, against 390.md, 390-brief.md and 390-reader.md. By reading only: no run, so the times below are counted from the patterns, not measured. **M** = must fix, **S** = should, **N** = note.

**Not accepted yet: one must-fix (M1), in several places.** The rules for each kind of file are built as 390-reader.md has them.

## Must fix

**M1. A file of up to 1 MB can stop the whole broker for minutes or longer.** The text is foreign and all of this runs without a pause, so every other call waits too, and no time limit ends it. The worst first:

| Where | Text that does it | Work |
| --- | --- | --- |
| `envValues`, the pattern `\$\{\{\s*([^{}]*?)\s*\}\}` | Under `env:`, a value `${{`, then many spaces, then a letter | Three parts that all match spaces: grows with the **cube**. 10,000 spaces are about 10^11 steps. |
| `mavenNames`, the tag pattern | `<` and one long word, no `>` | The name and `[^<>]*` match the same letters: square |
| `mavenNames`, `<!--[\s\S]*?-->` | Many `<!--`, no `-->` | Each one searches to the end: square |
| `mavenNames`, `lineAt` for each `groupId` | Thousands of them under `<project>` | Each one splits the text again: square |
| `imageNames`, `before` with patterns that only end in `$`, and `IMAGE_NAME` on the rest | One line with thousands of `ghcr.io/example-org/` | Each find reads the line from its start and to its end: square |
| `envValue` and `setsLine` | Thousands of different `${{ env.X }}` | Each name goes through all lines: square |
| `writtenOnce`, `whole.exec(row)` for each start | One line with long spaces and many `<id>` | Square |

Fixes, all small:
- `\$\{\{([^{}]*)\}\}`, with `trim()` in the function that replaces.
- After a tag's name only a space, `/` or `>` can follow: `(?:[\s/][^<>]*)?`. Comments with `indexOf`. Count lines along the way instead of from the start.
- One pass over the lines collects what every variable is set to, in a map. `valueOf` then only looks it up.
- `whole` once for each row.
- **A longest line,** 10,000 characters for instance, for the files read by line. A file with a longer one is a gap at that line, with its own text. That bounds the work per line, also for a pattern added later. It is a new rule, so it belongs in 390-reader.md.

Rows: one for each line of the table, with a text near 1 MB, that has to come back within a generous limit.

## Should fix

- **S1. Two names of a Gradle project: the first one is taken** (`projects.slice(0, 1)`). That is a guess. Two different `rootProject.name` are a gap, like two groups.
- **S2. A `group` in another form is silently passed over.** `group = "com.$x"` in `build.gradle` and `group=com.example` in `gradle.properties` give `com.example.lib` without a gap, though the build file wins in Gradle. A line of the build file that starts with the word `group` followed by `=`, a space or a quote, and doesn't fit the form, has to be a gap. 390-reader.md doesn't say it either, so add it there.
- **S3. `$REGISTRY` in a script is silent when the file names another image.** `REGISTRY: ghcr.io` under `env:`, `docker push $REGISTRY/example-org/one`, and somewhere `ghcr.io/example-org/two`: only `two`, no gap. In a shell script the same `REGISTRY=ghcr.io` is always a gap. The code follows step 4 as written; **the design has the hole.** Smallest rule: a line that sets an `X` to a bare host is always a gap when the file has `$X` or `${X}`.
- **S4. `get named` in `Finds` is used nowhere.** Remove it.

## The points asked about

- **Rules of each kind:** paths, fills, `env`, host with and without a slash, write rights, workflows of other repos, npm, Maven, Gradle, NuGet and RubyGems follow the text, apart from S1.
- **Deep nesting:** no recursion of its own. The tags stand in a list, and `JSON.parse` stands in a `try`.
- **Control characters, markdown:** a name only gets out through `validPackageName`, and a bad one isn't shown. **The path does get out as it is,** in names and gaps. That is right here, but 2b has to put it through `packageList` when it writes the gap; `escapeText` alone leaves `;` and quotes, which would look like the approval's own text.
- **Never silently nothing:** holds, apart from S1 to S3.
- **The builder's whys:** both good, short and in the same form as the image's. The file name beside them says which package is meant. Put them into 390-reader.md, which says "gap" there without words.
- **One function per question:** `validPackageName`, `sentName` and `PackageType` are imported, not repeated. But the module's own `IMAGE_NAME` has the name of the other one in `ghcr/config.ts` and means something else (where a name ends in a text). Call it `IMAGE_TEXT` or so. The plain word is written out five times; one constant would do.

## Notes

- **N1. Rules without a row,** as far as read: `<!DOCTYPE`, CDATA and an open comment; a closing tag that doesn't fit; an artifact twice; two different groups; a `groupId` in another form; two `<PackageId>` or two gem names; `write-all`; a local `./.github/workflows/` call; `REGISTRY ?= ghcr.io` and `${REGISTRY:-ghcr.io}`; a host alone on its line.
- **N2. Many gaps:** each bad line is one, so a strange file can fill the 40,000 characters and the approval is refused. Loud, and as designed. For 2b: whether gaps of one file with the same reason become one, `lines 3, 9 and 14`.
- The new test file changes no existing test.

## Second look at PR 2a: 9c45cd68 to bc4e26f6

By reading only; nothing was run. Times are counted from the code.

**bc4e26f61172676de5854d8f1e93542045497517: not accepted, one must-fix (M2).** M1 as listed is closed, and so are S1 to S4.

**The patterns.** Each one on its own takes time in line with its text, also over a hundred lines just under the limit: every run of letters or spaces is either bounded by what may stand before it or read once. The looks backwards from a host stop at the start of their run. Names are cut at 256, and a longer one is a gap.

**M2. Filling in `${{ env.X }}` goes past the longest line.** The limit is checked before the values are filled in. `X` may have nearly 10,000 characters, and `${{env.X}}` has 10, so a line of 10,000 becomes one of 10 MB. A file just under 1 MB, with 98 such lines, becomes about **1 GB**, all kept in `lines` and then read by several patterns. If the value is made of `ghcr.io/example-org/a,` that is some 45 million finds. The broker stands still for minutes or runs out of memory. The first version had this too, and I missed it.
- **Fix:** work out a line's length before it is filled, or check it right after each line. Over the limit: the same gap, `a line is too long to be read`, and stop there.
- **Row:** one value of 9,900 characters and 98 lines full of its use give that gap in time.

**S5. Nested `env:` headers.** Each header goes through all lines below it, and empty lines never end it. About 800 headers, each one deeper than the last, and 650,000 empty lines are some 500 million steps, so seconds for one file. Leave out empty lines and comments once, before the loop, or keep the open headers in a list and go through the lines once. A row for it.

**S6. S3 is closed for `$X` and `${X}`, but two ways to read `X` still pass in silence** beside another named image: `$env:X` in PowerShell, where the code reads the name `env`, and an expression such as `${{ format('{0}/…', env.X) }}`. Simplest: a line that sets `X` to a bare host is a gap when `X` stands anywhere else in the file other than as a use that was filled in.

**A line that is too long** always ends as a gap with its own text, for images, Gradle, NuGet and RubyGems. It gives no name, so it can't look like "nothing found". Maven and `package.json` aren't read by line and don't need it. In a Gradle folder it is a gap even without publishing; that is loud, and fine.

**S7. The 20 seconds** are loose enough: the new code should need well under one. They aren't tight enough for every row:
- Caught: spaces in `${{`, the long tag name, comment openings, thousands of env names. With the old code the first two practically never end, and Vitest can't stop work that doesn't pause, so a red run hangs instead of failing. A tenth of the spaces is enough for the first.
- On the edge: thousands of `groupId`, about 25 seconds with the old code.
- **Not caught:** hosts on a line, long runs before hosts, `<id>` and the gem's name. With lines under 10,000 the old patterns take an estimated few seconds. The spaces after `group` never were slow.
- 5 seconds catches more and is still wide. For the rest the line limit is the guard, and it has rows of its own.

**S8. 390-reader.md** doesn't have the new rules yet: the longest line, two names of a project, a `group` in another form, and the script variable set to a host.

**Note.** `linesOf` splits at `\n` and `\r\n` only. YAML also ends a line at a lone `\r`, so `# x\rimage: ghcr.io/example-org/a` is one comment here and passes in silence. A lone `\r` could be a gap, or split too.

## Third look at PR 2a: bc4e26f6 to 4657be33

By reading only; nothing was run.

**4657be33305cfaa6505b68e4810ec54281051903: accepted.** M2 is closed. The length is worked out from the values' lengths before anything is built. A value that holds another `${{ env.Y }}` isn't filled in again, so nothing nests, and each use is one lookup. `github.repository` is filled in before the count, but one line can only grow about sixfold there and is then counted. Both new rows reach their limit: the first the line's, the second the file's. 5 seconds is wide enough for the new code, by estimate.

**S5 to S8:** none has to be in this PR, because nothing calls the module yet. **S5 (nested `env:`) and S6 (`$env:X`, `format(… env.X)`) have to be in before or with 2b,** which is the first to read real files: S6 can miss an image in silence, S5 can hold the broker for seconds. S7 is done apart from the note on hanging red runs. S8 is text in 390-reader.md, no code.
