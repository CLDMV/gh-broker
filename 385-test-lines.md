# Existing test lines that change with #385

Goes with `385.md`. Old text and line numbers are from `fix/scrub-approvals` at ae267b5, checked by script. Sorted by the pull requests in part 5 of `385.md`. New test files aren't listed. No test has been run.

**For the sign-off use [TEST-LINES-3.md](TEST-LINES-3.md).** It has these lines sorted by kind of change, with the numbers of `origin/next` and the helper file in full.

| Pull request | Lines that change | Lines added |
| --- | --- | --- |
| 1 | 0 | 11 |
| 2 | 7 | 21 |
| 4 | 12 | 0 |
| 5 | 0 | 41 |
| 7 | 1 | 15 |
| **Together** | **20** | **88** |

**This is a lower limit.** 3 and 7 to 14 bring lines that depend on code that isn't written; they are named where they belong. If a first run shows another line, it comes back for sign-off and isn't adjusted. Later pull requests see the lines moved by the earlier ones.

**More than in the first count (15 and 76),** for three reasons: #383 brought two more files with the same stand-ins; the stand-ins in part B need the two new fields as well; and three tests move the clock past the 5 minutes a comparison counts.

**Close by, but unchanged:** `scrub-batch-open-list` 45–47 and 54–55, `scrub-npm-reads` 180 and 198, `scrub-e2e` 202–203, and the `settings_diff` tests in `scrub-restore` from 1452 on: a snapshot without `settings` keeps the "compare by hand" lines and reads nothing new.

## Pull request 1: part 0, stops

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 206 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch-harness.mts` | 150 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch.test.vitest.mts` | 159 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-delete.test.vitest.mts` | 122 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-open.test.vitest.mts` | 86 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-reservations.test.vitest.mts` | 98 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy.test.vitest.mts` | 74 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 119 | `destructionSet: vi.fn(async () => READ_SET()),` |

New, in each:

```ts
		stops: vi.fn(async () => ({ archived: false, format: "sha1", immutable: [] })),
```

Reason: The open and the delete ask one more question now, and the stand-in for GitHub needs an answer that stops nothing.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 1107 | `has_issues: repo.has_issues,` |

New, in each:

```ts
			archived: false,
```

Reason: GitHub always says whether a repo is archived, and an answer without it is refused.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 938 | `if (head === "git" && rest[1] === "ref") return { status: 404, body: { message: "No such ref" } };` |

New, in each:

```ts
			if (head === "hash-algorithm" && method === "GET") return { body: { hash_algorithm: "sha1" } };
```

Reason: The format is a request of its own, and the fake answers 404 to requests it doesn't know.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 811 | `assets: Array.from({ length: repo.releaseAssets }, (_, j) => ({ id: j + 1 }))` |

New, in each:

```ts
						immutable: false,
```

Reason: GitHub says for each release whether it is immutable, and an answer without it is refused.

## Pull request 2: B, labels and milestones

### `tests/scrub-verbs.test.vitest.mts:265`

Old:

```ts
			"POST /graphql": { data: { repository: { databaseId: 11, issue: { id: "I_kwDOA", createdAt: "2026-11-01T10:00:00Z" } } } }
```

New:

```ts
			"POST /graphql": {
				data: {
					repository: {
						databaseId: 11,
						issue: { id: "I_kwDOA", createdAt: "2026-11-01T10:00:00Z", labels: { totalCount: 0, nodes: [] }, milestone: null }
					}
				}
			}
```

Reason: The same read also returns labels and milestone, and refuses an answer without them.

### `tests/scrub-verbs.test.vitest.mts:271`

Old:

```ts
			createdAt: "2026-11-01T10:00:00Z"
```

New:

```ts
			createdAt: "2026-11-01T10:00:00Z",
			labels: [],
			milestone: null
```

Reason: The result has two more fields.

### `tests/scrub-actions.test.vitest.mts:210`

Old:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
```

New:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z", labels: [], milestone: null })),
```

Reason: The stand-in answers like the real read; an issue without labels may move as before.

### `tests/scrub-batch-harness.mts:159`

Old:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
```

New:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z", labels: [], milestone: null })),
```

Reason: The stand-in answers like the real read; an issue without labels may move as before.

### `tests/scrub-actions.test.vitest.mts:572`

Old:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9", repoId: 11 });
```

New:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9", repoId: 11, labels: [], milestone: null });
```

Reason: This test moves an issue with an answer of its own.

### `tests/scrub-actions.test.vitest.mts:1210`

Old:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-b", repoId: 11, createdAt: iso(T0) });
```

New:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-b", repoId: 11, createdAt: iso(T0), labels: [], milestone: null });
```

Reason: This test moves an issue with an answer of its own.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-walk.test.vitest.mts` | 175 | `issueNodeById: vi.fn(async () => ({ nodeId: "node-4", number: 4, repoDatabaseId: 2 })), // on holding (id 2)` |

New, in each:

```ts
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
```

Reason: On the way back, scrub reads the issue's labels and milestone before it moves.

### `tests/helpers/fake-github.mts:1208`

Old:

```ts
								...(issue ? { issue: { id: issue.node_id, createdAt: issue.created_at } } : {})
```

New:

```ts
								...(issue
									? {
											issue: {
												id: issue.node_id,
												createdAt: issue.created_at,
												labels: { totalCount: issue.labels.length, nodes: issue.labels.map((l) => ({ name: l.name })) },
												milestone: null
											}
										}
									: {})
```

Reason: The fake has to answer the two new fields.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/helpers/scrub-e2e.mts` | 219 | `// The walk out: the issue transfers to holding (the phase moves to moved-out).` |

New, in each:

```ts
	const labelled = await call(client, "holding_labels", { scrubToken: SCRUB_TOKEN });
	if (!labelled.ok) throw new Error(`holding_labels refused: ${labelled.error}`);
```

Reason: The example issue has the label `bug`, which the holding repo lacks, so the move is refused until `holding_labels` has run.

The fake also needs an answer for `issueMarks`. Its lines depend on the query and come for sign-off with the pull request.

## Pull request 3: pull request numbers

Not counted yet. The snapshot gets a list of pull requests, and the reserve of the delete the word `pulls`. The lines depend on that code and come for sign-off with the pull request.

## Pull request 4: A1, the list

### `tests/scrub-approval-text.test.vitest.mts:43–46`

Old:

```ts
	it("say they will be lost when they exist, never kept", () => {
		const line = destructionSummary(SET({ wiki: true, pages: true }));
		expect(line).toContain("wiki will be lost, pages will be lost.");
		expect(line).not.toContain("kept");
```

New:

```ts
	it("say that GitHub can't tell whether a wiki has pages, and never that Pages is lost", () => {
		const line = destructionSummary(SET({ wiki: true, pages: true }));
		expect(line).toContain("unclear: whether the wiki has pages");
		expect(line).not.toMatch(/kept|will be lost/);
```

Reason: Pages can come back, and a wiki that is switched on needn't have pages.

### `tests/scrub-approval-text.test.vitest.mts:49–50`

Old:

```ts
	it("say none when they don't exist", () => {
		expect(destructionSummary(SET())).toContain("wiki none, pages none.");
```

New:

```ts
	it("aren't there when neither exists", () => {
		expect(destructionSummary(SET())).not.toMatch(/wiki|pages/i);
```

Reason: What isn't there is no longer listed in this line.

### `tests/scrub-reservations.test.vitest.mts:756–761`

Old:

```ts
	it("the summary lists what was read and marks the rest", () => {
		const line = destructionSummary(READ_SET());
		// The null-free fixture reads every field: nothing is marked not-yet-read.
		expect(line).toContain(
			"Lost if the repo is deleted: 0 forks, 0 pull requests, 0 discussions, 0 projects, 0 releases, 0 release assets, 0 packages, 0 Actions artifacts, 0 security advisories, 0 deploy keys, 2 stars, 2 watchers, 0 repo secrets, 0 environment secrets, 0 Dependabot secrets, 0 Codespaces secrets; wiki none, pages none."
		);
```

New:

```ts
	it("the summary lists what is there and marks what wasn't read", () => {
		const line = destructionSummary(READ_SET());
		// The null-free fixture reads every field: nothing is marked not-yet-read.
		expect(line).toContain(
			"Lost if the repo is deleted: 2 stars, 2 watchers; by hand: nothing."
		);
```

Reason: Zeros are left out, and secrets are "by hand", not "lost".

### `tests/scrub-reservations.test.vitest.mts:803–806`

Old:

```ts
		// The null-free fixture reads every field: the line lists them all, none marked.
		expect(line2).toContain(
			"Lost if the repo is deleted: 0 forks, 0 pull requests, 0 discussions, 0 projects, 0 releases, 0 release assets, 0 packages, 0 Actions artifacts, 0 security advisories, 0 deploy keys, 2 stars, 2 watchers, 0 repo secrets, 0 environment secrets, 0 Dependabot secrets, 0 Codespaces secrets; wiki none, pages none."
		);
```

New:

```ts
		// Line 2 has the totals; the list below the three lines has every entry with its reason.
		expect(line2).toMatch(/LOST: \d+ kinds of things\. BY HAND: \d+\./);
		expect(out.summary.join("\n")).toMatch(/2 stars — .+\n.*2 watchers — .+/);
		expect(out.summary.at(-1)).toBe("END OF LIST");
```

Reason: Line 2 has only the totals now, and the list below has every entry.

### `tests/scrub-e2e.test.vitest.mts:195`

Old:

```ts
			expect(summary).toHaveLength(3);
```

New:

```ts
			expect(summary.at(-1)).toBe("END OF LIST");
```

Reason: The open shows the list below its three lines.

## Pull request 5: A2, settings are read with every snapshot

A new helper file, `tests/helpers/scrub-settings.mts`, exports `NO_SETTINGS`: a complete answer of `readSettings` in which every row is "none" and no issue has details.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 34 | `import { GraphqlNoDataError, type ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-batch-harness.mts` | 30 | `import type { ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-batch.test.vitest.mts` | 46 | `import type { ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-delete.test.vitest.mts` | 34 | `import type { ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-open.test.vitest.mts` | 37 | `import { base32Encode, totpAt } from "../src/otp/totp.ts";` |
| `tests/scrub-reservations.test.vitest.mts` | 48 | `import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-npm-reads.test.vitest.mts` | 24 | `import { chainFixture, cleanHarnessDirs, harness, iso, T0 } from "./scrub-batch-harness.mjs";` |
| `tests/scrub-snapshot-service.test.vitest.mts` | 28 | `import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";` |
| `tests/scrub-otp-busy.test.vitest.mts` | 29 | `import type { ScrubGithub } from "../src/scrub/github.ts";` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 31 | `import type { ScrubGithub } from "../src/scrub/github.ts";` |

New, in each:

```ts
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";
```

Reason: The lines below use it.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 207 | `readSnapshot: vi.fn(async () => ({ ...SNAPSHOT, kinds: { ...SNAPSHOT.kinds, labels: [{ name: "retake", color: "00ff00" }] } })),` |
| `tests/scrub-batch-harness.mts` | 151 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-batch.test.vitest.mts` | 160 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-delete.test.vitest.mts` | 123 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-open.test.vitest.mts` | 87 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-otp-busy.test.vitest.mts` | 75 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 120 | `readSnapshot: vi.fn(async () => ({` |

New, in each:

```ts
		readSettings: vi.fn(async () => NO_SETTINGS),
```

Reason: Opens, `settings_snapshot` and the reserve of the delete read the settings, and the stand-in needs an answer.

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/scrub-reservations.test.vitest.mts` | 308 | `gh.readSnapshot = vi.fn(async () => ({` |

New, in each:

```ts
		gh.readSettings = vi.fn(async () => NO_SETTINGS);
```

Reason: This file sets the answer in the one test that opens.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 67 | `takenAt: iso(T0),` |
| `tests/scrub-batch-harness.mts` | 67 | `takenAt: iso(T0),` |
| `tests/scrub-batch.test.vitest.mts` | 79 | `takenAt: iso(T0),` |
| `tests/scrub-delete.test.vitest.mts` | 66 | `takenAt: iso(T0),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 64 | `takenAt: iso(T0),` |
| `tests/scrub-npm-reads.test.vitest.mts` | 130 | `takenAt: iso(T0),` |
| `tests/scrub-snapshot-service.test.vitest.mts` | 38 | `takenAt: iso(T0),` |

New, in each:

```ts
	settings: NO_SETTINGS,
```

Reason: A snapshot without saved settings refuses the reserve of the delete. (In `scrub-npm-reads` with one more tab.)

| File | Line | Old: it stays, the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 939 | `return notFound;` |

New, in each:

```ts
			// The settings scrub saves (#385): this repo has none of them.
			if (method === "GET") {
				const path = rest.join("/");
				if (path === "topics") return { body: { names: [] } };
				if (["autolinks", "invitations", "rulesets", "actions/policies", "secret-scanning/custom-patterns"].includes(path)) return { body: [] };
				if (path === "interaction-limits") return { body: {} };
				if (path === "actions/permissions/workflow")
					return { body: { default_workflow_permissions: "read", can_approve_pull_request_reviews: false } };
				if (path === "actions/oidc/customization/sub") return { body: { use_default: true } };
				if (path === "actions/workflows") return { body: { total_count: 0, workflows: [] } };
				if (path === "actions/runners") return { body: { total_count: 0, runners: [] } };
				if (path === "agents/variables") return { body: { total_count: 0, variables: [] } };
				if (path === "agents/secrets") return { body: { total_count: 0, secrets: [] } };
				if (path === "immutable-releases" || path === "private-vulnerability-reporting") return { body: { enabled: false } };
				if (path.startsWith("actions/permissions/") || path.startsWith("actions/cache/")) return { body: {} };
			}
```

Reason: The fake answers 404 to a request it doesn't know, and for most settings that is refused.

This block isn't complete. The GraphQL reads (protection patterns, issue details) need answers in the fake too, and so do further settings calls. Their lines depend on the queries and come for sign-off with the pull request.

## Pull request 6: C, safe Actions

None by reading: the example repo has none of what it writes.

## Pull request 7: K1a with K2, the base of the copies

`tests/helpers/scrub-settings.mts` also exports `NO_COPIES` (complete, checked copies of a repo that has none of the kinds, compared at the tests' start), `copiesAt(ms)` (the same, compared at that time) and `recompared(h)` (writes the time of the test's clock into the saved state). The import lines of pull request 5 get these names; they aren't counted twice.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 109 | `snapshot: SNAPSHOT,` |
| `tests/scrub-batch-harness.mts` | 95 | `snapshot: SNAPSHOT,` |
| `tests/scrub-batch.test.vitest.mts` | 107 | `snapshot: SNAPSHOT,` |
| `tests/scrub-delete.test.vitest.mts` | 94 | `snapshot: SNAPSHOT,` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 91 | `snapshot: SNAPSHOT,` |
| `tests/scrub-reservations.test.vitest.mts` | 174 | `snapshot: null,` |

New, in each:

```ts
	copies: NO_COPIES,
```

Reason: A chain without complete copies refuses the reserve of a delete and a draw.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 206 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch-harness.mts` | 150 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch.test.vitest.mts` | 159 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-delete.test.vitest.mts` | 122 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 119 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-reservations.test.vitest.mts` | 98 | `destructionSet: vi.fn(async () => READ_SET()),` |

New, in each:

```ts
		copyState: vi.fn(async () => NO_COPIES.state),
```

Reason: While a delete waits for its code, the job compares the copies with GitHub again, and the stand-in needs an answer.

### `tests/scrub-snapshot-service.test.vitest.mts:455`

Old:

```ts
		chains[1] = { ...chains[1]!, phase: "moved-out" };
```

New:

```ts
		chains[1] = { ...chains[1]!, phase: "moved-out", copies: copiesAt(h.clock.t) };
```

Reason: The new chain needs copies too, compared no longer than 5 minutes ago on the test's clock.

| File | Line | Old: it stays, the new line goes below it |
| --- | --- | --- |
| `tests/scrub-delete-send.test.vitest.mts` | 223 | `h.clock.t = Date.parse(iso(h.clock.t)) + 900_000 + COOLDOWN + 30_001;` |
| `tests/scrub-delete-send.test.vitest.mts` | 231 | `h.clock.t += 900_000 + COOLDOWN + 30_001;` |
| `tests/scrub-delete.test.vitest.mts` | 915 | `h.clock.t = T0 + 30_000 + 900_000 + 120_000 + 1;` |

New, in each:

```ts
		recompared(h);
```

Reason: The test moves the clock by more than 15 minutes, so the comparison would be too old for the next reserve. (At 223 with one more tab.)

Known only at the first run, for sign-off with the pull request:

- `tests/scrub-delete-send.test.vitest.mts` needs one import line for `recompared`.
- `repo_delete` checks the copies on disk. How a unit test answers that depends on how the service gets the function: probably one more line in each of the six harnesses above.
- `tests/helpers/scrub-e2e.mts` and `tests/scrub-crash.test.vitest.mts`: `archive_save` before each delete, and again until it is done.
- `tests/helpers/fake-github.mts`: `pushed_at` on the repo, answers for release notes and comments on commits.
- Fixtures with pull requests or releases whose delete is expected to run need a copy with those counts.

## Pull requests 8 to 14: the other copies

8 changes none by reading. 9 to 14 each need answers in `tests/helpers/fake-github.mts` for what they read. 13 and 14 also need a stand-in for `git`, a new file, so that no test calls the real GitHub. `NO_COPIES` gets each new kind in the helper file. The lines come for sign-off with each pull request.

## Found by the rest run (Dec 27, 2026): one more line for 385a

`tests/scrub-help-actions.test.vitest.mts`, "describes an item as {owner, repo} plus budgets (open) or packages (npm_ack)" fails, because an item of a batch also takes `accept`:

- `expect(Object.keys(item.properties).sort()).toEqual(["budgets", "owner", "packages", "repo"]);`
+ `expect(Object.keys(item.properties).sort()).toEqual(["accept", "budgets", "owner", "packages", "repo"]);`

It changes an expected value, so the rule for harmless additions doesn't cover it: it needs the owner's yes.

## Row 23 part 1 (added 2026-12-28), to be sent with its run
`tests/scrub-help-arguments.test.vitest.mts` line 80 on origin/next: `optional: { continuation: false }` -> `optional: { continuation: false, settle: { lost: true } }` (the exact form comes with the builder's report).

## Row 8, third part (`unread`), 40ef4569
`tests/scrub-help-actions.test.vitest.mts` line 114, the same line as 385a/385c change: the list ends as `["accept", "budgets", "owner", "packages", "pulls", "repo", "unread"]`. Send as one line with the others, with the run's result.
