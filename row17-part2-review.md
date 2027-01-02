# Review: row 17, second part (`search_words`, `search_report`)

Read: `git diff dcd574f5 a730529c -- src` in `/srv/repos/gh-broker/tmp/worktree/search-actions`, plus the two commits after it (HEAD `e949cd4b`: a report for an empty list is refused) and the tests file. By reading only, nothing was run. Line numbers are those at `e949cd4b`.

**Verdict: not yet.** Two musts and one text that isn't true. Who may ask, the words' way out, the form check and the comparison of list, rules and refs hold.

## Must

### M1. A report that doesn't name the wiki pushes out a worse one
`src/scrub/report.ts` `wikiVerdict` (first line: `if (typeof said === "string") return { verdict: said }`) and `src/scrub/service.ts` `searchReport` (`const match = digestOf([ref.id, report.refs, wiki.verdict, searchedWiki?.refs ?? null])`).

`match` is meant to say "the same state", but it holds what the report **says** about the wiki. Two cases, nothing having changed on GitHub:

1. Report 1: 3 places in the repo, 2 in the wiki. Report 2: `places: 0`, `wiki: "unread"`. The broker doesn't ask GitHub, `match` differs, report 2 replaces report 1, and `earlier` stays empty.
2. Without any intent: the second run's clone of the wiki fails, or the broker's own request for the wiki times out. The wiki's 2 places are gone from what is saved.

Rule 6 of the brief is broken in both. The first case also needs less than a made-up report, one failed clone is enough.

**Fix.**
- The broker always reads the wiki's refs itself, whatever the report says.
- Save two values in place of `match`: `state` = digest of list id and the repo's refs, and `wiki` = digest of the wiki's refs **as the broker read them**, `"absent"`, or nothing when the report or the broker couldn't read it.
- An earlier report is of the same state when `state` is equal **and** `wiki` is equal or missing on one side. Then the one with more places counts, as now.

The rows `["unsure", "same", OFF, …]` and `["unread", "same", ON, …]` and the `0 : 1` calls line in the test table hold today's behaviour and have to change with it.

### M2. The command prints JSON, not the text
`src/scrub/service.ts`, end of `searchReport`: `return { result: { text }, … }`. The router answers with `JSON.stringify(result)` (`src/router.ts`, `callScrub`). The command (`src/cli/search.ts`: `const said = typeof reply === "string" ? reply : sent.text`) only unpacks a plain string. So the person reads:

`{"text":"The report is saved: 1 places in the repo and 1 in the wiki. The refs are those GitHub has now."}`

The end-to-end row doesn't see it, because it asks with `toContain`. The command's own rows use a stand-in that answers with a plain string (`tests/search-command.test.vitest.mts:63`).

**Fix:** `result: text`. In the end-to-end row compare the whole last line, not a part of it.

## Should

### S1. "unsure" is saved although the broker sees a wiki
Same first line of `wikiVerdict`. The agent's git login can't see the wiki and gets "Repository not found"; the repo is private and `has_wiki` is false, so the command says `"unsure"`. The broker's token does see refs. Saved is "unsure", which the command's own text explains as "GitHub shows none", and that isn't true. In a public repo the broker takes "unsure" too, where `goneWiki` would say "none".

**Fix,** falls out of M1: the broker's read decides.

| Report says | Broker reads | Verdict |
|---|---|---|
| searched | same refs | `same` |
| searched | other refs, or absent | refused |
| `null` or `"unsure"` | absent | `goneWiki(…)` |
| `null` | refs | refused, as now |
| `"unsure"` | refs | `unread` |
| `"unread"` | anything | `unread` |
| anything | unread | `unread` |

### S2. "The report is saved" when it isn't
When the earlier report counts, `keepReport` writes no file and keeps only the number `later`. The text still begins with "The report is saved: 1 places in the repo". Say in that case: `The report wasn't saved: an earlier one of the same state named 3 places, so that one counts. This one named 1.`

### S3. The wiki's places when the broker couldn't read the wiki
`places` adds the wiki's places even with the verdict `unread`, but the text then names only those in the repo. Saved is 5, printed is 3, and a later line "An earlier report named 5 places" can't be explained. Adding them is right. Name them in the text whenever the report has them: `3 places in the repo and 2 in the wiki`.

### S4. The refusal for unread refs hides the reason
`GitHub's list of refs isn't complete (or didn't come in time)` is also said for a 401, 403 or 404. Whoever reads it tries again and again. `readNow` already gives the reason; add it with `whyText` in brackets.

## Small

- `advertised`: `(\S+)$` refuses a ref name with a no-break space, which git allows. That wiki counts as unread for ever. Cut the line at the first space instead.
- The approved list only: `listInForce` gives an unapproved one while the chain's own delete isn't sent (`wordsInForce`). By reading, the three phases always have a confirmed delete, so nothing gets out today, but it rests on the phase list alone. One condition on `ref.approved` in the path of these two actions makes it hold by itself. (`keepReport` would otherwise write a state that `isChainWords` refuses to load.)
- "1 places": `Places in the repo: 1, in the wiki: 1` works for every number.
- The method `searchReport` has the same name as the function `searchReport` from `search.ts` that `issue_search` uses in the same class.

## The eight questions

1. **Words:** no way out found. The audit row has the list's id, the router logs no result, field refusals hold no key or value (an unknown key gives the name of its parent), and the state holds ids and numbers. `readRefs`' ref names are saved in the report's file; a ref name can hold a listed word, but that folder holds the list itself. Files are 0600 in a 0700 folder.
2. **Who:** token, live session of this agent, phase, repo name and new id all come before the list is read. A proposal isn't handed out. A damaged approved list fails its fingerprint. A list replaced between check and answer: the words are read after the last wait, so list and words belong together; for the report the list's id is compared again under the lock.
3. **Form:** complete. `__proto__` from JSON is an own key and refused, numbers as text are refused, 41 places stop before any is read, sums stay whole. The path is masked and cut at 500, and has to be escaped by whoever prints it; it is stored unescaped.
4. **False report:** list, rules and refs are compared with the broker's own, through one digest function (`refsDigest`) that sorts and drops the same refs on both sides. Refs cut or slow: refused. A ref that changes between the read and the save isn't seen; the publish looks again. The wiki: M1, S1.
5. **Wiki request:** fixed address, no redirect, nothing of an error goes on, time and size end the request by reading. HEAD, `^{}` lines and the `capabilities^{}` line of an empty repo drop out in `refsOf`. Another protocol or type: unread. Open points under "To be run".
6. **Second report:** M1. Two calls at once: the second is refused (`guarded`). A crash between file and state leaves the old report and a file that is removed later. **Known and as agreed:** after another state in between (a push and back) the first report is forgotten. That takes intent, like a made-up report (`publish.md`, "A report made up").
7. **Old state:** a new list drops the report, an older broker keeps the field and removes the file, and a missing file no longer counts as an earlier report. **For the later rows:** the approval of a proposal must not carry `report` over to the new list; `publish` must refuse while a proposal waits, and check that the file is there and belongs to the state.
8. **Texts:** S1 to S4, M2.

## B. Cuts

About 30 lines. The rest of the diff over the agreed 300 is the wiki read and the form check, and both are needed.

| Where | What | Lines |
|---|---|---|
| `wiki.ts` `advertised` | The start is always `001e# service=git-upload-pack\n0000`: compare it once, then read packets up to `0000`, which must be the end. No list of flushes | 8 |
| `report.ts` `searched` | One helper `numbers(value, keys, field)` in place of `seen`, `missed` and the two objects | 9 |
| `report.ts` `readReport` | `SEARCHED.every((key) => key in part)`: a missing key fails anyway, with a better field name. The row `["wiki", { wiki: { counted: 1 } }]` then says `wiki.counted` | 1 |
| `phases.ts` | Two equal entries: one small function with the action's name | 4 |
| `service.ts`, file of the report | `hasWiki`: the verdict already says what follows from it | 1 |
| `service.ts` `searchScope` | `!token \|\| !repo`: `checkCall` refuses both before. Other actions have the same line, so only if the types allow it simply | 1 |
| `cli/search.ts` | The branch "This broker has no search_words yet": the broker's own refusal says the same. With its row | 4 |

Keep `refs` in the file: `publish` needs the names for "branch main moved". `listInForce`, `readRefs`, `savedList`, `requireNewIdentity` and `refsDigest` are used, not written again.

## C. What the tests must prove

Already there: each refusal, the fields, no word in log, state, manual or status, the cut-off save, the lost file, the real command over the socket.

Missing:
1. M1, both cases: first 3 + 2 places, then (a) `wiki: "unread"` with 0 places, (b) the broker's read fails. The first report stays, `later` is set. And the other way round: first a report with the wiki unread, then one with fewer places and the wiki read.
2. M2: the command's last line in full, against the real service.
3. The table in S1, each line, with the broker's read called once in every case.
4. Refs with an annotated tag, `refs/pull/1/head`, `refs/pull/1/merge` and HEAD: the digest of a real mirror clone equals the one over the API's rows and, for the wiki, over git's own advertisement (`git upload-pack --advertise-refs` on the same repo). Today every row has a single branch.
5. An empty wiki repo: the `capabilities^{}` line gives an empty list, and the same digest as an empty clone.
6. The list is replaced while the refs are being read: refused, nothing saved, no file left.
7. Two reports at once: the second is refused and the first is saved.
8. A report while a proposal waits: taken for the approved list, and the proposal is still there.

## To be run

In a pod, no credentials:
1. **The limits really end the request.** A local HTTP server, with `fetch` stubbed to send the fixed address there: (a) sends the headers, then one byte a second, with `limit: 500`; (b) sends without end, with `bytes: 65536`. Expected: `"unread"` in both, and the server sees the connection close within a second.
2. Rows 4 and 5 above with the image's git.

With the real token, on a test repo, by whoever may do that:

3. `GET https://github.com/OWNER/REPO.wiki.git/info/refs?service=git-upload-pack` with Node's `fetch` as in `wiki.ts`: status and exact `content-type` for a wiki with pages, a wiki that is on but has no page, a wiki that is off, each in a private repo. The code needs 200 with exactly `application/x-git-upload-pack-advertisement`, and 404 for "not there".
4. The same wiki through `git ls-remote`: the same refs. Git asks with protocol 2, the broker with the old one.

# Second look

At `c666eafe239e3c46ed02b662cb393786809890db`, by reading only, nothing was run.

**Nearly: two small fixes in the code (N1, N2) and one in a row (N3), then yes.** M1, M2, S1, S2, S3 and the cuts are done as meant. S4 only halfway (N2).

## To fix

**N1. A report can get stuck, and that comes from the fix I proposed.** `src/scrub/report.ts`, `wikiVerdict`: `if (said === "unread" || found === "unread") return { verdict: "unread" }`.
Case: the report names 3 places in the repo and 2 in the wiki, and the broker's own read of the wiki fails. Saved: 5 places, no `wiki`. The wiki is then cleaned and searched again: 3 places, and the broker reads the wiki. The saved one has no `wiki`, so it matches any, and it counts: "This report wasn't saved". That repeats until a branch, tag or pull request changes or another list comes, although the wiki did change.
**Fix:** when only the broker couldn't read, keep the digest the report gave:
`if (found === "unread") return { verdict: "unread", ...(isObject(said) ? { digest: said.refs } : {}) };`
and `said === "unread"` as now. Reports that name no wiki places can't get stuck this way: the same refs give the same places in the repo again. An earlier report with the same wiki still counts, so M1 stays closed.
**Rows:** the case above, with the third report saved. And: first 3 + 2 read, then the broker's read fails with the same wiki and 0 places: the first stays (there already).

**N2. The reason in the refusal is a code word.** `service.ts`, `saveSearchReport`: `whyText(listed.unread)`. `readNow` puts the message beside `unread`, not in it, so `whyText` falls back to `why`. A cut list and a timeout both read `couldn't be read (noanswer)`, a 401 reads `(token)`. The rows pass because they ask for `\(.+\)`.
**Fix:** `whyText({ ...listed.unread, text: escapeText(listed.text) })`, and the rows ask for "the list was cut" and "no answer within 10000 ms". `issue_search` (service.ts:10719) has the same fault in code that was there before: an issue of its own.

**N3. The row "has no end" can pass without the size limit.** See 5.

## The questions

**1. M1, both orders** (repo refs and list the same):

| First | Second, fewer places | Result |
|---|---|---|
| wiki read | wiki read, same | first counts |
| wiki read | unread by the report or the broker | first counts |
| wiki unread | wiki read | first counts; stuck in the case of N1 |
| wiki unread | wiki unread | first counts |
| wiki read | wiki read, other refs | second replaces |

As many places or more: the second replaces, in every row. No table row has both unread; one line more would cover it.

**2. `hasWiki` in the file:** no harm. It is GitHub's answer from the same call and nothing decides by it. My cut was wrong for that reason.

**3. Texts.**
- "an earlier one of the same state counts" isn't true in every case: with an unread wiki on one side nobody knows that the state is the same, and in N1 it isn't. `This report wasn't saved: an earlier one that names more places counts. Places it named: N.` is always true.
- "The wiki counts as unread.": true wherever it is said.
- The comment above `keepReport` (`words-store.ts:188`) is one line of over 140 characters: wrap it.

**4. Wiring in `index.ts`: right.** The scrub credential, resolved at each request and inside the `try`, so a missing one is "unread". Only the fixed `https://github.com/` address, no redirect. Without a `scrub` block `createScrub` gets no GitHub part, so nothing is asked.
One remark: with the test hooks' `GH_BROKER_SCRUB_API_BASE_URL` the API calls go to the stand-in, but the wiki request still goes to the real github.com, with the stand-in's token. No row does that today; a later daemon row with `search_report` would.
**The wiring needs the row.** If it is missing or has the wrong token, nobody notices: every wiki is "unread", or a private one answers 404 and counts as none. A wrong `has_wiki` name stops both actions at the first call, so that shows by itself. For it, one line in "the repo identity read" (`tests/scrub-config.test.vitest.mts`) is enough and worth having: `has_wiki: false` gives `hasWiki: false`.
For the wiring, without a request to the outside: a small exported function that builds the `wiki` option from config and secrets, with a row that its `token()` is the scrub credential among several different ones.

**5. The endless bodies.**
- **A byte a second:** proves it. Without the time limit the read never ends and the row runs into its 30 s. If the request never reached the server, `gone` wouldn't come.
- **No end:** doesn't prove the size limit. Without it the request ends at the default time limit of 10 s, also as "unread" and with the connection closed, and `testTimeout` is 30 s. Pass `limit: 60_000` with `bytes`, so that only the size can end it in time.
- Both: a failed row leaves the server and its timer running. Close them in a `finally`, with `server.closeAllConnections()`.
- **To be run,** in a pod, each as a mutant that must fail: `signal` taken out of the `fetch`; `if (size > most) return undefined` taken out.
