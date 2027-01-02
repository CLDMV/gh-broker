# #382: existing test lines that change

## What stops being checked

"New test N" is the numbered list in `382.md`; the file is named with it. Line numbers are `origin/next` at c85cc90.

| Test today | What it guards | What guards it after |
|---|---|---|
| scrub-rest-bridge:87–92, in "no seam file carries a cast beyond `as const` and the named cast sites (the AST gate)" (54) | rest.ts has exactly one `res.data as Item[]`; every other cast there fails. | Nothing needed: the same test then allows none, which is stricter. That the body really is a list: scrub-owner-list "throws on a page whose body is not an array (item 5)", and new test 1 (scrub-list-reader). |
| scrub-rest-bridge:99–104, same test | destruction.ts has exactly one cast, on its page parameters. Its text includes `...params`, which is how every caller passes on the abort signal, so it fixes that too. | The cast: the same test then allows none. The signal: **gap, no other test**. Addition: new test 27 (scrub-unknown-reads), step 2. |
| scrub-rest-bridge:93–98, same test | snapshot.ts has exactly one cast, on its page parameters. Because the text is compared exactly, it also fixes that each page request passes on the abort signal. | The cast: the same test then allows none. The signal: **gap, no other test**. Addition: new test 26 (scrub-unknown-reads), step 4. |
| scrub-rest-bridge:86, the comma | Nothing. | Nothing needed: formatting. |
| scrub-crash:482, "the delete coverage proves the user route for the token's own repos (round-13 item 5b)" | Scrub of a repo no organization owns: open, transfer out, delete reserve, and `GET /user/repos` before the delete. Skipped, not removed. | It comes back with #420. Until then new test 15 checks the refusal and new test 25 the request. |
| scrub-verbs:108, 124 (a comment) and 125, "a user-owned repo never walks the environments route: its environment secrets read zero" | The count is 0 for a user-owned repo, and its environments are never requested. | The same test, with unknown in place of 0; its assertion that nothing is requested (126) stays. The 0 is reversed on purpose. |
| scrub-secret-identities:136, "past the page cap the names are left out (unknown), never a truncated list" | Past the cap the count still shows GitHub's total, 1001. | Nothing needed for the total: reversed on purpose, because a count without names hides a swap. That the names are left out: the next line of the same test (137), which stays. That the number read is reported: new test 9 (scrub-list-reader). |
| scrub-snapshot:224, "walks the issue list past the old 5,000-issue cap — a large repo is in scope" | The walk asks for 52 pages, one read of the list. | The same test, at 104. That all 5,101 issues are read stays (222). |
| scrub-verbs:78, 79, 80, 92, the answers behind "maps the repo GET's fields and reads the projects list only when projects are on" (129) | A secrets answer without its list passes as "no secrets". | Reversed on purpose, stricter: new test 11 (scrub-unknown-reads). |
| scrub-verbs:448, "issueArchive walks every comment page and maps labels and timestamps" | An issue without a comment count is archived. | Reversed on purpose, stricter: new test 20 (scrub-unknown-reads), which now has that case. |
| `format: 1` in scrub-delete, scrub-batch, scrub-batch-harness and scrub-actions | A delete reserve accepts a snapshot without a format number. | Reversed on purpose, stricter: new test 24 (scrub-unknown-reads). |
| helpers/fake-github, `comments` and `totalCount` | Nothing; they only add fields. | Nothing needed. |

## The lines

Goes with `382.md`. Old text is `origin/next` at c85cc90, and all line numbers are from there, so they shift as steps land. In total 21 lines are changed or added in tests, 50 are removed, and 2 are added in the fake GitHub helper. Nothing has been run. New test files aren't listed here. Steps 3 to 6 can land in any order.

The three entries in scrub-rest-bridge go one per step, each with the cast it names: step 1 the `res.data` entry, step 2 the destruction entry, step 4 the snapshot entry. The formatter wants no comma after the last entry of the list, so whichever step leaves an entry last drops that entry's comma. In the order 1, 2, 4 that is line 98 in step 2 (a line step 4 then removes, so it isn't in the totals) and line 86 in step 4.

## Step 1: the reader

### `tests/scrub-rest-bridge.test.vitest.mts:87–92`

The cast goes away, and the gate asks for its entry to be pruned.

Old:

```ts
			{
				file: "src/core/verbs/scrub/rest.ts",
				text: "res.data as Item[]",
				count: 1,
				reason: "the typed bridge's collectList: the route's data is the item array by the bridge's own list-route contract"
			},
```

New: removed.

## Step 2: destruction set and reserve

### `tests/scrub-verbs.test.vitest.mts:78`

GitHub's schema requires `secrets`; a missing list is now unknown.

Old:

```ts
	"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0 },
```

New:

```ts
	"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
```

### `tests/scrub-verbs.test.vitest.mts:79`

GitHub's schema requires `secrets`; a missing list is now unknown.

Old:

```ts
	"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0 },
```

New:

```ts
	"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
```

### `tests/scrub-verbs.test.vitest.mts:80`

GitHub's schema requires `secrets`; a missing list is now unknown.

Old:

```ts
	"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0 },
```

New:

```ts
	"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
```

### `tests/scrub-verbs.test.vitest.mts:92`

GitHub's schema requires `secrets`; a missing list is now unknown.

Old:

```ts
	"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 0 },
```

New:

```ts
	"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 0, secrets: [] },
```

### `tests/scrub-verbs.test.vitest.mts:108`

Nothing was read, so "zero" was never known.

Old:

```ts
	it("a user-owned repo never walks the environments route: its environment secrets read zero", async () => {
```

New:

```ts
	it("a user-owned repo never walks the environments route: its environment secrets read unknown", async () => {
```

### `tests/scrub-verbs.test.vitest.mts:124`

The comment is wrong: personal repos can have environments.

Old:

```ts
		// A user-owned repo has no environments at all: zero is a known total, not unknown.
```

New:

```ts
		// The environments of a repo no organization owns are not read, so the count is unknown.
```

### `tests/scrub-verbs.test.vitest.mts:125`

The count is unknown.

Old:

```ts
		expect(set.secrets.environment).toBe(0);
```

New:

```ts
		expect(set.secrets.environment).toBeNull();
```

### `tests/scrub-secret-identities.test.vitest.mts:136`

A total without names hides a swapped secret.

Old:

```ts
		expect(set.secrets.repo).toBe(1001); // the total_count read still answers
```

New:

```ts
		expect(set.secrets.repo).toBeNull(); // past the cap the whole field is unknown
```

### `tests/scrub-crash.test.vitest.mts:482`

Until #420, scrub refuses a repo that no organization owns, so this test can't pass. It comes back with #420, so it is skipped and none of its lines is removed or changed. New test 15 checks the refusal, new test 25 the request to `GET /user/repos`.

Old:

```ts
	it("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

New:

```ts
	it.skip("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

### `tests/scrub-rest-bridge.test.vitest.mts:99–104`

The cast goes away. Line 98 loses its comma while the snapshot entry is still there.

Old:

```ts
			{
				file: "src/core/verbs/scrub/destruction.ts",
				text: '{ ...params, per_page: PAGE, page } as Endpoints[R]["parameters"] & SignalOption',
				count: 1,
				reason: "the destruction walk's collect: the same generic spread as collectList"
			}
```

New: removed.

## Step 3: zero-issue gate

### `tests/helpers/fake-github.mts`, one new line between 1242 and 1243

The second count asks for it.

Old:

```ts
								issues: {
									pageInfo: { hasNextPage: after + 100 < issues.length, endCursor: page.at(-1)?.node_id ?? null },
```

New:

```ts
								issues: {
									totalCount: issues.filter((i) => i.pull_request === undefined).length,
									pageInfo: { hasNextPage: after + 100 < issues.length, endCursor: page.at(-1)?.node_id ?? null },
```

## Step 4: snapshot, format number, restore

### `tests/scrub-snapshot.test.vitest.mts:224`

A list of several pages without a total is read twice.

Old:

```ts
		expect(pages).toBe(52); // 51 full pages plus the short one
```

New:

```ts
		expect(pages).toBe(104); // 51 full pages plus the short one, read twice
```

### `tests/scrub-delete.test.vitest.mts`, one new line between 66 and 67

These chains go to a delete reserve, which now needs the snapshot's format number.

Old:

```ts
	takenAt: iso(T0),
	kinds: { labels: [] },
```

New:

```ts
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
```

### `tests/scrub-batch.test.vitest.mts`, one new line between 79 and 80

These chains go to a delete reserve, which now needs the snapshot's format number.

Old:

```ts
	takenAt: iso(T0),
	kinds: { labels: [] },
```

New:

```ts
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
```

### `tests/scrub-batch-harness.mts`, one new line between 67 and 68

These chains go to a delete reserve, which now needs the snapshot's format number.

Old:

```ts
	takenAt: iso(T0),
	kinds: { labels: [] },
```

New:

```ts
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
```

### `tests/scrub-actions.test.vitest.mts`, one new line between 68 and 69

These chains go to a delete reserve, which now needs the snapshot's format number.

Old:

```ts
	takenAt: iso(T0),
	kinds: {
```

New:

```ts
	takenAt: iso(T0),
	format: 1,
	kinds: {
```

### `tests/scrub-rest-bridge.test.vitest.mts:93–98`

The cast goes away.

Old:

```ts
			{
				file: "src/core/verbs/scrub/snapshot.ts",
				text: '{ ...params, per_page: PAGE, page, ...withSignal(opts) } as Endpoints[R]["parameters"] & SignalOption',
				count: 1,
				reason: "the snapshot's collect: the same generic spread as collectList"
			},
```

New: removed.

### `tests/scrub-rest-bridge.test.vitest.mts:86`

It becomes the last entry. This goes with whichever of steps 2 and 4 lands last.

Old:

```ts
			},
```

New:

```ts
			}
```

## Step 5: archive

### `tests/scrub-verbs.test.vitest.mts:448`

GitHub always sends the count, and the archive now checks it. One line changed, one added.

Old:

```ts
				labels: [{ name: "bug" }]
```

New:

```ts
				labels: [{ name: "bug" }],
				comments: 101
```

### `tests/helpers/fake-github.mts`, one new line between 1076 and 1077

Same reason, for the fake's issues.

Old:

```ts
			labels: i.labels,
			milestone: i.milestone,
```

New:

```ts
			labels: i.labels,
			comments: i.comments.length,
			milestone: i.milestone,
```

## Step 6: npm

None.

## Steps 4-6, added after the first pod run: tests/helpers/fake-github.mts

The org-secret and org-variable detail branches also caught the `/{name}/repositories` routes, so the repositories branches below them were never reached. Each detail branch gets `&& p.length === 5`. Old and new text, three lines:

- line 971: `if (p[3] === "secrets" && p[2] === "actions" && p[4] && method === "GET") {` becomes `if (p[3] === "secrets" && p[2] === "actions" && p[4] && p.length === 5 && method === "GET") {`
- line 976: `if (p[3] === "secrets" && p[2] === "dependabot" && p[4] && method === "GET") {` becomes `if (p[3] === "secrets" && p[2] === "dependabot" && p[4] && p.length === 5 && method === "GET") {`
- line 981: `if (p[2] === "actions" && p[3] === "variables" && p[4] && method === "GET") {` becomes `if (p[2] === "actions" && p[3] === "variables" && p[4] && p.length === 5 && method === "GET") {`

Lines 971 and 976 are the same shadow on the secrets side; the coordinator asked only for 981. Read the rest of the org branch (946-1020): the other branches already check `p[5]` or `p.length`.
