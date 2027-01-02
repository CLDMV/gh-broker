# Review 2 of #390, the rewritten design

Read on Dec 27, 2026: `390.md`, `390-texts.md`, `390-test-lines.md`, `390-brief.md` as saved at 19:57, `TRY-RESULTS.md` and the raw answers. Code: `origin/next` a682eb8f, 390c cab90bbb, 386n b9b869ba. By reading; the only things run were two trial merges (`git merge-tree`) and one line of Node for a URL. No GitHub call.

That version already has two changes: `scrub.packages` stays as an optional key, and extra scopes are accepted.

**Not ready to build.** The approach holds. M1 to M5 are changes to the text, not a new design.

## Must

**M1. The loss of an image was seen only in the list that leaves images out.** `390.md`, "What the tries showed" and "What a delete does".
- Try T2 compared the container list before and after the delete (`tries.mjs`, `lateVerdicts`). Nobody asked for the deleted repo's image by name. The same list left another image out in the same run.
- It is likely: that image was in the list before. It isn't shown. Each result also rests on one private package of one private repo.
- Fix: write "gone from the list after the delete; not asked for by name; one private package". Approval: `probably deleted with the repo; plan to push it again`. `manual.md`: `look whether it is still there`. Treat it as lost either way. One read by name after the first real delete settles it, and scrub can do that itself.
- Maven: the same wording, but its list was complete, so "gone" is safer there. npm, NuGet and RubyGems: "stays, loses its link" is really shown.

**M2. A name can lead to another address.** `390.md`, "The argument" and "The read".
- `encodeURIComponent("..")` stays `..`, and the URL parser resolves it: `/orgs/x/packages/npm/..` becomes `/orgs/x/packages/`. `.` does the same. A slash is encoded and is safe.
- The route check sees the template, so it doesn't notice. It stays a `GET`, but it isn't one of the four routes. Names from files are just as foreign as the agent's.
- Fix: one function for every name, whatever its source: a pattern and a length per type; refuse `.`, `..`, empty parts and control characters. From the agent: refused. From a file: a gap. Add a row, with a check of the address really sent.

**M3. Scrub can refuse a repo for good.** `390.md`, limits and row 20: "a request that fails does refuse".
- Runs of GitHub's own workflows (CodeQL default setup: `dynamic/github-code-scanning/codeql`) name a file that isn't in the repo. Reading it gives 404.
- A run's commit can be gone after a force-push: also 404.
- An empty repo answers 409 for the file list.
- Fix: skip `dynamic/`; a 404 for a file of an old run is a gap; an empty repo has no files. 401, 403, 5xx and timeouts still refuse. A row for each.

**M4. The number of requests has no usable limit.** `390.md`, "Limits" and "When".
- Up to 300 files, 200 names and an unnamed number of runs, one request each, per repo. A batch has 25 repos by default and up to 50. GitHub's normal limit is 5,000 requests an hour; past it, everything answers 403 and refuses.
- After the code, the saved names are looked up again before the code is checked. 200 requests in a row can outlast a code. At `batch_approve` it is that times the number of repos.
- "For every type and every name" can also be read as six requests per name. Row 17 says otherwise.
- Fix: each name only with its own type. The six lists once per owner and call. Several requests at a time. A limit for runs, and one for the whole batch. After the code, only names that were *found* need another look, plus the repo's own name; the lists run again anyway. Say how many requests the largest batch makes.

**M5. The most common image workflow gives no name and no gap.** `390.md`, "What the broker reads in the files".
- GitHub's own example, which the design links, sets `REGISTRY: ghcr.io` and `IMAGE_NAME: ${{ github.repository }}` under `env` and uses `${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}`. The table only finds a written-out `ghcr.io/<owner>/<name>`.
- With the repo's name it is found anyway. With any other name, nothing is found and nothing is said.
- Fix: fill in `env` values written in the same file. Any file that names `ghcr.io` or uses a login or push action for it without giving a full name is a gap. The same for a job that calls a workflow of another repo.

## Should

**S1. A batch delete approved before the open doesn't know the open's names.** `service.ts` allows a delete item without a chain (386n, about 2560–2665). The draw (3509) compares only with the names saved then. Fix: the draw also looks up the chain's names; a new find is growth and refuses. Row.

**S2. Eight places read the set; the design names two.** On `next`: 1065, 1590, 1983, 2246, 2833, 3759, 5979, 6217. List what each passes. 1590 also serves a single `npm_ack`, and 6217 is the ack itself: they shouldn't read files or runs. 2246 reads the set for a batch `npm_ack` and doesn't use it.

**S3. `manual.md` would say "was deleted" before the DELETE is sent.** If GitHub refuses it, the line is false and tells a person to push again. Fix: save the packages in the chain with `attempted`, and queue the lines in the save that confirms the delete. There are several (386n: 2109, 4033, 6539, 7024), so one function. A crash loses nothing, because the chain has them.

**S4. The agent's names can crowd the approval.** A single approval names everything, so 100 names of the agent can stand before "Not ruled out". Fix: first the finds, then gaps and "Not ruled out", then the names. The agent's apart, `named by the agent, not checked by the broker`, at most 10, then a number.

**S5. Where a name comes from needs a fixed form.** `from: string` holds `files` in the approval and `release.yml` in `manual.md`. With an agent's name, `(named in release.yml)` would look checked. Fix: `from: { by: "broker" | "agent", source, file? }`, set by the broker only, and `manual.md` says "named by the agent".

**S6. The base and the conflicts.**
- Against `origin/next` the two named conflicts are right.
- Against the merge line (386n, 195 commits ahead) `src/scrub/types.ts` conflicts too, and all line numbers move. By the brief's own rule the builder would have to stop.
- Fix: say whether #390 goes in before or after that line. After it is better: rebase once, on its top. Then the line numbers have to be read again.

**S7. Pull request 2 is too small on paper.** Ten kinds of files in XML, YAML, Gradle and Ruby, the file list, the runs, gaps, the argument in four places, and texts won't fit in +260. I expect 500 to 700, and as many test lines again. Split: 2a files and gaps; 2b runs and `published`. The order is right otherwise.

**S8. The test list isn't word for word.** `390-test-lines.md`, GitHub fake: the route for one package by name is described, but its code isn't there. The line numbers are of 67180e8, not of the base.

**S9. A mistyped key is ignored.** With `scrub.package`, `parseScrubConfig` says nothing and scrub uses the `ghcr` token, though the owner meant another. The result isn't wrong, because the login is checked, but nobody notices. Fix: refuse an unknown key in the `scrub` block (a change of behaviour for existing configs, so its own issue), or name the credential used in every packages refusal.

## Low

- **L1.** Row 2 tests a client that "isn't handed out". Say how the test reaches it: through the injected `fetch`, or an exported builder of the client.
- **L2.** `limitedClient` hides `hook`. The checks on headers and routes go on the inner client, before it is wrapped. Put this in the brief.
- **L3.** `ghcrOwner`: look up with `Object.hasOwn`. An owner called `constructor` would otherwise find something.
- **L4.** `packageList` quotes everything that isn't an npm name, so Maven names with capitals and images with a slash stand in quotes. Harmless.
- **L5.** With more than 300 files, say which come first: workflows, then files nearest the root.
- **L6.** A name that was found but is linked to another repo, or to none, isn't mentioned. Half a sentence would help.
- **L7.** "A workflow with `packages: write` ran": one that publishes with a stored token, or through the repo's default rights, isn't seen. Say it in the docs.
- **L8.** A 404 by name can also mean "no access". GitHub's answer for an organization owner without rights on that package isn't tried. "Not ruled out" covers it; name it among the missing answers.
- **L9.** `TRY-RESULTS.md` names `answers-final.txt`, where the lists count as "unclear". The proof that an image was left out is in `state-final.json` (lists and by name side by side) and in try T3.

## Checked and fine

- **The fallback:** a set key whose credential isn't stored refuses with its name and never falls back (the table in "The token", row 1). In 390c `src/index.ts` still gives `undefined` for both cases, so `packagesCredential` has to replace that line, not stand behind it.
- **A wrong owner's token** can't give a wrong count: its login has to be an active owner of the organization, or the personal account itself. One set key serves every owner, so where its account isn't an owner, scrub refuses even if a `ghcr` entry would work. The docs text says "for every owner".
- **Extra scopes:** design, row 6, texts and brief agree now.
- **An unknown as "none":** a list that fails, a wrong scope, SSO, a wrong account, a malformed row and a `repository` without an id are all unknown. An entry without `repository` as "not linked" is backed by T2. Apart from M5 I found no silent "none".
- **The token:** four reading routes, no redirects, the login checked, GitHub's message dropped. It reaches no answer, error, audit row or log on paper. Row 3 covers it.
- **Another repo, another owner:** compared by repo id. Packages of another account aren't seen, and the approval says so.
- **Growth:** a new id or more versions voids the approval at the open, the delete, `batch_approve` and the draw. A new version of an image isn't noticed; the design says so, and its loss is approved.
- **Nothing released uses `scrub.packages`:** v0.21.1 has no trace of it.
- **One function per decision:** `entryOf`, `packageFate` and `ghcrOwner` are right. So is `packagesCredential`. Missing: the names (M2) and the confirmed delete (S3).

---

# Second look, at the version of 20:04

By reading, plus one trial merge. Base 05f864e3.

**Not ready yet: three losses still pass without a word (A1 to A3), and pull request 2 lacks a decision (A4).** All four are a few lines each. Pull request 1 can be built once A2, A3, B1 and B3 are in the text, because they change its sentence and its reads. The other findings of the first look are worked in correctly.

## Must

**A1. The draw lets a known package through.** "A batch delete approved before the open", row 37.
- The approval looked up `example-old` and got 404. Then the image is published, and the open finds it by name and records it. At the draw the list may leave it out. By the rule "the approval looked the name up", the draw goes on: scrub knows the package, the approval doesn't name it, and the repo is deleted.
- The exception is only right the other way round: the open came first, and the approval's later look found it gone.
- Fix: when the open is later than the approval, every package recorded at the open whose id isn't in the approval is growth. Turn row 37 round: open before the approval, looked up and gone: goes on. Add the case above: refused.

**A2. An image that appears after the approval isn't noticed, and the sentence denies it.**
- After the code only the lists and the repo's name are read. An image published later under a name that was looked up is missed when the list leaves it out. For a batch that window is 24 hours, up to 48, not "the last seconds" as the limits say.
- "Not ruled out: an image whose name wasn't looked up" is then false, because this name was.
- Fix: at a **draw** no code is waiting. Look up the saved image names there, at most 6 to 12 for each repo in a batch of 25 or more. For the single delete and the approve, keep it as decided. In the sentence: `Not ruled out: an image published after this was read, or one whose name wasn't looked up, …`. In the limits: from the reserve to the delete, not seconds. Row.

**A3. A batch line cuts off packages.** "A batch line names at most 10 packages".
- The owner reads the lines. The detail goes to the agent. So the eleventh package is lost without its name in the approval.
- Fix: never cut finds in a batch line either; cut only names looked up. Say that gaps and "Not ruled out" stand in every batch line, and test that in row 16.

**A4. How the files are read and parsed isn't decided.** Brief, pull request 2.
- The repo has no YAML or XML parser among its dependencies. `env`, `permissions` for each job, called workflows and a Maven `<parent>` need one, or a fixed simple reading. A new dependency is a decision, so the builder has to stop there.
- My advice: no dependency. Read line by line and by indentation, one pattern for each kind of file written into the design, and everything unusual is a gap.
- The routes are missing too: which one gives the file list, a file, a run's file at its commit, and the runs. So is where the default branch's name comes from.

## Should

**B1. A further session must not read files.** Line 1748 also serves a continuation, even after the delete, when the new repo is there. Its text doesn't show the losses at all, so 180 requests are wasted, and a failed file read blocks the way back while issues sit in the holding repo. Fix: a continuation reads the lists and the repo's name only. Better still, after the delete unknown packages don't refuse it, because nothing is left to lose. Row.

**B2. The hourly limit: one batch fits, several don't.** From the code I count about 11 requests for each set without packages, and about 18 for each repo with the checks around it.

| Batch of 50, delete | Requests, about |
| --- | --- |
| Reserve | 1,800 |
| Approve | 700 |
| 50 draws | 1,500 to 2,000 |
| Together | 4,000 to 4,500 of 5,000 |

- The issue moves, a second try after one failed read (again up to 900) and everything else that person's tokens do come on top. A batch of 25 needs about half.
- Fix: before the files, look at `x-ratelimit-remaining`. If it isn't enough for the share and the approve, refuse and name the time when the limit starts again. A 403 or 429 from the limit gets that text too, not "try again". `isRateLimit` in `service.ts` already tells them apart. In the docs: one batch of 50 an hour.

**B3. "No packages found for it." can be read as "none"** when a gap follows. Fix: with a gap or a note, begin `No packages found so far as scrub could read:`. Without one, today's sentence.

**B4. A find silences the note on a run.** Row 32: "With a find, no note". An npm package found hides that `release.yml` may push an image under an unknown name. Fix: the note goes by workflow: it ran, may write packages, and gave neither a name nor a gap. Whether something else was found doesn't matter.

**B5. Upper case in image names.** `${{ github.repository }}` can hold capitals, and the image pattern allows none, so a good name becomes a gap. Fix: image names go to lower case before the check, and the owner is compared without case.

**B6. The chain's new field has no name.** "The chain keeps the approved packages": which field, how it is read back, what an older state file without it means. Also say that `confirmDelete` keeps the second argument of `afterConfirm`, which differs between the four places (`deleteFailed === undefined` at 4158, `false` at the others).

## Low

- **C1.** "Named by the agent, not checked by the broker" isn't quite right: the broker did look the name up. Better: `named by the agent, and not found`.
- **C2.** Add `action.yml` under `.github/actions` to the kinds of files. Actions of the repo itself often do the push.
- **C3.** Any other status than those in the table (3xx, 422, 451): say that it refuses.

## Your questions

- **A package lost without its name or a gap:** A1, A2, A3. Otherwise no: an image nobody could name is covered by "Not ruled out".
- **A gap as "none":** B3 only.
- **900 requests for a batch:** fits once, see B2. Ten a second stays under 900 a minute.
- **The brief:** pull requests 1 and 3 are clear after the points above, 2 lacks A4, 4 lacks B6. The three conflicts are right: my trial merge shows the same.
- **The existing lines:** the smallest set. Every old text of the query tests is in 05f864e3 word for word. `scrub-reservations` 760 and 805 pin `0 packages`, and stay right because their sets have no `linked`.
- **The 12 removed tests:** each behaviour is covered or has no counterpart in REST.

| Removed test | Now covered by, in 390c's `scrub-packages-read` |
| --- | --- |
| Asks for a page of 100 | "asks for each of the five types, 100 a page" (six with row 8) |
| Walks every page; stops at the cap | "reads a list of several pages…", "a list that stops exactly at the cap…" |
| A later page fails | "a %i on the login or on a later page is unknown" |
| One package twice; equal names of two types | "one image listed as docker and as container…" |
| No name or no id | "a row with %s is unknown", "a row without an id" |
| Zero | "without a reader they are unknown, although GraphQL says 0", and row 15 |
| Fewer names than the total; a count without names; no cursor; another total | Nothing to compare: the REST lists give no total and no cursor |

The brief should say that these tests of 390c stay, apart from the ones it lists.

---

# Third look, at the version of 20:12

Only A1 to A4, B3, the hourly limit and `390-reader.md`. By reading against 05f864e3; the pattern of step 3 was also run on seven lines.

**A1 to A3, B3 and the hourly limit: solved.** 1,700 and 2,500 requests are added up right. The last read sits in the right place: `lastRead` and `fail` in `sendDelete` give the texts as written. The routes are right. Pull request 1 lacks one decision (D1). The reader has two real holes (D2, D3), which only concern 2a.

**Every "In → Out" line of the example tables is right by the rules.** The holes are in what the tables don't show.

## Must

**D1. A failed package read at a draw halts the chain** (pull request 1).
- The packages reader answers "unknown" instead of failing. At a draw that goes to `unknownDestructionText` and `bucket4` (3585): one timeout in nine new requests halts the chain, and only root lifts that. A read that fails in `drawRead` leaves the item ready.
- Fix: at a draw, unknown packages refuse like `drawRead`: `Nothing was drawn; the item stays ready, so draw it again.` No halt. Row in pull request 1.

**D2. An image can be skipped without a gap** (2a, step 3).
- "No letter, digit, `.` or `-` stands before it": in `image: ${IMAGE:-ghcr.io/example-org/worker}`, usual in compose files, a `-` stands before it. Result: neither a name nor a gap.
- Fix: allow `:-` before it, the default of a shell or compose variable, and make every other `ghcr.io/` with one of these characters before it a gap. Add this line to the table: `container` `worker`.

**D3. A value of `env` can be a guess** (2a, step 2).
- `X` is filled in when one readable value is there, although another place sets it in a form that isn't read: `- env:`, `env: { X: b }`, `X: >-`, `echo "X=b" >> "$GITHUB_ENV"`. Then the wrong image is looked up and nothing says so.
- Fix: fill `X` in only when every line of the file that has `X:` or `X=` as a whole word is a read value, and all are equal. Otherwise not, which gives a gap. One example line for each form.

## Should

- **E1. Mixed growth.** `newPackages` is asked first, so an item with a new package *and* a new secret drops without a halt, though the secret alone would halt. Say which wins. I'd let any other growth halt as today.
- **E2. Shell variables.** `REGISTRY=ghcr.io` and `docker push $REGISTRY/example-org/worker` give a gap only when the file has no other name. Fix: an assignment `NAME=ghcr.io` in a script line is always a gap.
- **E3. Gradle.** `create("x") { artifactId = "one" }` on one line doesn't start with `artifactId`, so the project's name is taken: a guess. Fix: a line that has `groupId` or `artifactId` anywhere and isn't of the given form is a gap.
- **E4. Line of a JSON name.** `FoundName` wants a line, `JSON.parse` gives none. Say: always 1.

## Low

- `docker.pkg.github.com/<owner>/<repo>/<name>` has no example line. It gives two names, so it needs one.
- `<word>.name = "x"`: say that several spaces around `=` are allowed; aligned gemspecs have them.
- The 40,000 characters count the summary only. The detail repeats the same sets as JSON, so the whole answer is a multiple of that. An agent's client may cut or move a long answer. Worth a look at the first big batch.
