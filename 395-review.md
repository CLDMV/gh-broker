# Review of #395, a limit per request

Branch `fix/scrub-request-timeout`, commit `954c360555e04b7d686cbc0f0d45c326bc75a7d4`, two commits on `dc339cc`. By reading only; nothing was run.

**Not accepted yet: two must-fixes (M1, M2).** The approach is right. Nothing gets past owner's rule A or B, so there is no YES item.

## Must-fix

**M1. An existing test turns red.** `tests/scrub-verbs.test.vitest.mts`, "a write call is bounded by the configured timeout (the abort signal rides on the request)", reads `seen = params.signal` on `createHoldingLabel` and then expects an `AbortSignal`. The signal now sits in `params.request.signal`, so `seen` is `undefined`. The test describes the old mistake: the signal as a top-level parameter, which Octokit never hands to fetch. The code is right and the line has to follow:

```diff
-			seen = params.signal;
+			seen = (params.request as { signal?: unknown } | undefined)?.signal;
```

That is an existing test line, so it needs the owner's yes first. The brief says no existing line is touched, and the file is in the pod's targeted list, so the pod run would have stopped here.

**M2. The repo delete gets 10 seconds.** See point 3.

## 1. Does every request go through `limited`?

Yes.

- Every use of the client in the seam and in `src/core/verbs/scrub/` goes through `req` (rest.ts 83), which calls `octokit.request(route, params)` with a string route. GraphQL goes the same way (`POST /graphql`). There is no `.graphql`, `.paginate`, `.hook` or `.request.endpoint`, so an object with only `request` is enough. The token hook stays, because the wrapped `request` is the real client's own.
- npm's one `fetch` goes through it as well, its body included.
- Outside the seam there are only the id and login reads in `index.ts`: single requests with their own limit. `GH_BROKER_SCRUB_ID_TIMEOUT_MS` still has the old flaw (text or an empty value isn't refused). Own issue.
- The snapshot and the six calls that sent `signal` as a parameter are fixed.

## 2. Writes with no answer

Recorded as before for every write. What the service decides on is `response` (`answerStatus`) and `status` (`errStatus`, `isRefundable`). A cut-off request still gives Octokit's error with status 500 and no `response`, so nothing is refunded, and the delete still says "No answer came from GitHub."

| Write | After no answer |
| --- | --- |
| transfer out | the entry written before it stands, the next call adopts |
| transfer back | the claim and the spent op stand, the next call adopts |
| transfer in an abort | the op stays spent |
| rebuild, placeholder | the claim stands, the look at the number adopts |
| repo create | the attempt and its nonce stay |
| delete | `attempted` stays, follow-up read |

Who reads the message: `isRefundable` looks for "rate limit" only at a 403, and `ownerListHas` for "more than 1000", which a cut-off text can't contain. `name` and `cause` are not used.

A read whose body is cut off now fails. Octokit swallows that and returns an empty body, so the check after `send` is needed and right. A write whose answer body is cut off is still passed on as answered, as before.

- **L1.** If the time runs out while the body of an error answer is being read, the error does carry `response`, but its message becomes "got no answer". A delete could then say "got no answer within …" and "GitHub answered 403." in one text. Only replace the message when there is no `response`.

## 3. The delete's limit

**Yes, give the delete a longer limit: 60 seconds. I would fix it in this PR, because this PR creates the problem.** Before, its signal never reached fetch, so it waited about 5 minutes.

- GitHub's documentation says it ends a request itself after 10 seconds. With a limit of 10 seconds here the two race, and the broker can hang up just before GitHub's own answer arrives.
- An unanswered delete is expensive: the record stays `attempted`, nothing may be done for 10 minutes (`CLAIM_STALE_MS`), then it needs a new reservation and a new code, and that is the only retry. If the follow-up read sees the repo gone, it is confirmed right away, but a slow delete is exactly the case where it can still be there.
- 60 seconds stays far below those 10 minutes, so "after that time" remains true.

**The place:** `limitedClient`, the one function that already knows the route and whether it is a write. For example `const own = route === "DELETE /repos/{owner}/{repo}" ? Math.max(ms, DELETE_LIMIT_MS) : ms`, with `own` passed to `limited`, so the error names the real limit. No call site changes. It needs a row (the delete isn't cut off at the normal limit), and the present delete row, which waits for 20 ms, needs another write or fake timers.

**Create and transfers: leave them at 10 seconds here.** They had that already, so nothing gets worse, and both are adopted by the next call without a new code. The create's window also depends on the same value and would have to move with it. A longer limit for them can be its own issue.

## 4. The 60 minutes in total

Right place: one signal per seam call, passed to every request of it.

- **Long enough?** For the ordinary case yes. The snapshot's issue list has no total, so it is read twice: a repo with 100,000 issues and pull requests needs about 2,000 pages, not the 1,000 in the note, so roughly 40 minutes at the note's speed. If the list changes in between, it is read again, up to 6 times, and that would not fit. That is a repo at the edge, and a failed snapshot can be taken again, so it doesn't block. The note should have the right number.
- **Store queue:** not blocked. No GitHub call runs inside a `store.run` section.
- **Ending meanwhile:** still caught. The approval, the session and the started chain are checked again in the section after the reads. After a snapshot only the snapshot itself is saved, and nothing new is sent.
- **Claims:** a claim counts as stale after 10 minutes. Between a claim and its record there are at most two requests, so 20 seconds with the default. Not affected by the 60 minutes.
- **What can wait:** while an open runs, its reservation keeps the one global slot, so other reserves are refused, now for up to 60 minutes per read. Before, the snapshot had no limit at all, so this is better than it was. Status, cancel and closing a session stay possible.
- **Root's commands and stopping the daemon:** not blocked. The daemon has no handler that waits for running calls.
- **L2.** The text after the 60 minutes ends with "root sets GH_BROKER_SCRUB_TIMEOUT_MS". That setting doesn't change the 60 minutes. Leave it out there.
- **L3.** The comment at `CLAIM_STALE_MS` and the one at `index.ts` ("must not wedge the store mutex") are still roughly true. Optional.

## 5. The create attempt's window

Still right. The create is one POST. The attempt's time is taken when the write slot is, just before it, and the timer starts with the request, as before. The window is that time plus the limit plus 30 seconds. Both now use the one parsed value, so they can't differ. If the create ever gets its own limit, the window has to use that one.

## 6. A bad value

Stopping at startup matches what a wrong value in `config.json` does. Only checking it with a `scrub` block is right too: without one the setting has no meaning.

The empty string is refused. It used to mean 0 and so "no limit", without a word, so refusing it is right. An installation that has the variable set but empty will not start after the update: worth a line in the changelog. The text names the variable, the value, the range and the default. Clear.

## 7. The conflict with #390 step 3 (`cab90bb`)

The reader in `src/scrub/packages.ts` builds its own client and gives each request `AbortSignal.timeout` in a hook. Merged as it stands it would be limited per request, but by a second copy of the rule, and without the 60-minute total. Its lists can be 100 pages each, several times over.

Whichever PR comes second should do this:

1. Move `limited` and `limitedClient` into their own file (say `src/scrub/request-limit.ts`) and export `limitedClient`. Doing that already in #395 makes the merge smaller.
2. In `packages.ts`, build the packages client as `limitedClient(() => …, timeoutMs)()` inside the module, so the token's client still isn't handed out. Drop the hook's `AbortSignal.timeout`; the hook keeps its header checks.
3. The same for its membership request with the scrub credential: a limited client, no signal of its own.
4. Let `readDestructionSet` pass `opts.signal` to the reader, and the reader to `authenticatedLogin`, `readList` and `req`. Then the 60 minutes cover it.
5. In `index.ts` keep one value, #395's `requestTimeout` (parsed), in place of `scrubTimeoutMs`. In `scrubGithub`, `destructionSet` passes both `...signal()` and `packages`.

The changed error texts don't matter to the reader: it never shows a message, only whether there was a `response` and its status.

## 8. Rows, mutants, docs, pod files

- **Rows (new file), by hand:** green. No fixed sleeps; they wait for the cut-off itself, with a real timer of 20 ms, which can't be too short because nothing else has to finish first. The page row reaches page 2 through the `link` header. The total's row aborts after the request has been sent, so its listener is there.
- **Red:** all should fail as assertions, and `red-pass-ok.txt` is rightly empty.
- **Mutants (5):** each old text occurs once and each named row should fail as an assertion. None covers the snapshot's signal or the 60-minute total, but both have a row.
- **Missing rows:** the cut-off body of a read (point 2) has none. That is new behaviour and easy to lose. Worth one row: a read that resolves with an empty body after its signal was aborted must be refused.
- **Pod files:** sum and patch match the tree. The first stage will be red until M1 is settled.
- **Docs:** right. After M2 they need one sentence on the delete's longer limit.
- **L4.** The new test file has no file header, unlike the others.

## Own issues, not from this change

- `marker.ts` 241 uses `errStatus`, so a timeout of the marker file shows as "GitHub answered 500".
- `GH_BROKER_SCRUB_ID_TIMEOUT_MS` isn't checked.

## Second round: `9aacc9d0c9900d39f383f27b3744ba5a98995816`

**Accepted, no must-fix.** By reading only; nothing was run.

**1. Solved?** Yes, all of it.

- **M1:** the line in `scrub-verbs` is right: it reads the signal where Octokit does, and the assertion after it is unchanged. It is the only existing line needed. The other fakes either pass no `timeoutMs` (then nothing is wrapped) or already look at `params.request.signal`. `scrub-root-credential` replaces `github.ts` but keeps its other exports, so `parseTimeout` is there through the re-export. That line still needs the owner's yes, if it hasn't been given: I can't see that from here.
- **M2:** `Math.max(ms, 60_000)` for that one route only, and the error names the limit really used.
- **L1, L2, L4** and the row for a cut-off body: done. The move to `request-limit.ts` changed no behaviour besides these.
- No existing test uses 0 as "no limit" or an odd id timeout. The daemon helper sets `20000`.

**2. The id limit.** Same default (10000), and both settings are only checked with a `scrub` block. A refused value can stop an installation that starts today:

- `GH_BROKER_SCRUB_ID_TIMEOUT_MS` empty, `0` or text: until now the broker started and only scrub was unavailable. Now the whole broker stops, with a clear text.
- `GH_BROKER_SCRUB_TIMEOUT_MS` empty, `0` or text: until now this worked, without a limit.
- Spellings such as `1e4` or a value with a space worked and are now refused.

That fits how wrong values in `config.json` are treated, so it doesn't block. It belongs in the changelog as one line.

**3. The delete's 60 seconds.** Nothing assumes less. `attempted` is saved before the request, and the text's "after that time" is that moment plus 10 minutes, so the 60 seconds and the follow-up reads fit in the normal case. While it runs, the repo's in-flight entry keeps other actions out. The result is saved even if the session ends meanwhile. The create's window depends on the create's own limit, which hasn't changed. The service tests use a fake `repoDelete`, so no fake clock there meets the new limit.

**4. Rows, mutants, pod files, docs.**

- **Rows:** green by hand. The delete rows use fake timers and check both sides of the limit. On the old code all fail as assertions except "keeps the text of an error that carries GitHub's answer", which is in `red-pass-ok.txt` and has its own mutant.
- **Mutants (8):** each old text occurs once, and each named row should fail as an assertion.
- **Pod files:** sum and patch match the tree.
- **Docs:** right, including the delete and the id setting.

## Third round: `734664b5d4c94f5abd8c1a09aab46826ad561fbd`

By reading only; `casts.mjs` was run and finds nothing. Only the last commit (`9aacc9d..734664b`).

**Behaviour today is the same as before. One change asked for: let only `request` through.**

**What passes without the limit.** Nothing uses it: in `src/scrub` and `src/core/verbs/scrub` no code reads `graphql`, `rest`, `paginate`, `hook`, `log` or `auth` of the client, and none reads `request.endpoint` or `request.defaults`. GraphQL goes through `request("POST /graphql", …)`. But a later `octokit.graphql(…)` would type-check, work and have no limit, and no row would notice. Before this commit it would have failed at the first call. So the outer Proxy should refuse:

- `get`: `request` gives the limited one; any other text key throws, for example `only request has the scrub's time limit; "graphql" isn't available here`. Symbols give `undefined`, so printing a client in a test doesn't throw.
- The inner Proxy has the same gap in `defaults`: it returns a request function without the limit. `endpoint` sends nothing. Refusing both is one more `get`.
- One row: `graphql` and `request.defaults` are refused.

**Fakes.** Only `scrub-rest-routes` 54, `scrub-verbs` 250 and 565 and `scrub-request-limit` 24 pass `timeoutMs`, so only they meet the Proxies. All are plain objects with a function or a `vi.fn` as `request`: the call is recorded as before. None is frozen or lacks `request`. With a frozen client the `get` would throw (a fixed property must be returned as it is), and without `request` the client now fails when it is made instead of at the call. Octokit's own client is neither.

**`Reflect.apply(send, undefined, …)`** is the same as the old detached call: `this` was `undefined` there too, and Octokit's `request` doesn't use it.

**The registry read** is the same: a body that isn't JSON still gives `undefined`.

**Pod files:** sum and patch match, all 8 mutants' old texts occur once. Signed, conventional, neutral.

## Fourth round: `cb95bb129299413062944635905138dcb43102b9`

By reading only; `casts.mjs` finds nothing.

**Accepted.**

- **Refused:** every text key of the client except `request`, and every text key of `request` (`defaults`, `endpoint`, also `call`, `apply` and `bind`). Only a call of `request` is left, and that has the limit.
- **Used in `src`:** none of the refused ones. The client is only passed on, and `request` is only called.
- **Symbols and `then`:** harmless. They give `undefined` and never the client's own value, so nothing can be sent through them, and a client can still be awaited.
- **Rows:** the two refusing rows fail on the old code and when either guard goes; each has its mutant. "can still be awaited" is a guard and also passes on the old code.
- **Pod files:** sum and patch match, all 10 mutants' old texts occur once. Signed, conventional, neutral.
