# Existing test lines to sign off: #420, #390, #385

**12 groups, 100 places: 148 existing lines change or go, 150 are added.** Nothing has been run or changed.

| | Groups | Places | Lines that change or go | Lines added |
| --- | --- | --- | --- | --- |
| **First part:** tests get weaker, or expect something else | 1–5 | 21 | 128 | 16 |
| **Second part:** no expectation changes | 6–12 | 79 | 20 | 134 |

Below them: the helper file in full, what can't be known yet, and **one rule to approve** for later additions.

- This joins `420-test-lines.md`, `390-test-lines.md` and `385-test-lines.md`. The lines of [#383](https://github.com/CLDMV/gh-broker/issues/383) and [#384](https://github.com/CLDMV/gh-broker/issues/384) themselves aren't in it.
- **Line numbers** are those of `origin/next` at 8b0b401. Every old text was found there by script, and also at ae267b5, which has [#383](https://github.com/CLDMV/gh-broker/issues/383) and [#384](https://github.com/CLDMV/gh-broker/issues/384). Where the number differs there, it stands in brackets. `scrub-delete-send` exists only at ae267b5. Each pull request moves the lines for the next one; the text counts.
- Only lines that change are shown. A changed line counts once, not as one gone and one new.
- New lines have the indentation of the line beside them.

## First part: lines that make a test weaker or change what it expects

### 1. Removed: twelve tests of the GraphQL package list

**Weaker in this file:** scrub no longer reads packages over GraphQL, so these tests have nothing left to test. The REST lists go through the shared list reader (`readList`), which has its own tests in `scrub-list-reader`; those stay. One by one:

| Removed test | What checks it from then on |
| --- | --- |
| asks for a page | `390.md` 4 |
| walks every page | `390.md` 6 |
| names fewer than the total | `scrub-list-reader` 134. GitHub's package lists give no total |
| a count with no names | Same. Without a list there is no count |
| **a later page that fails** | `390.md` 16, on the second page (added for this) |
| a next page with no cursor | Nothing. REST has no cursor |
| past the page cap | `390.md` 6 |
| one package twice, one missing | `scrub-list-reader` 163 and 170 |
| **different types with one name are two** | `390.md` 10: same name, two types, two ids, count 2 (added for this) |
| **an entry with no name** or no id | No id: `390.md` 9. No name: 9 too (added for this) |
| a later page with another total | `scrub-list-reader` 194. GitHub's package lists give no total |
| zero packages is 0 | `390.md` 29 |

The new tests come in the same pull request that removes these.

**`tests/scrub-packages-query.test.vitest.mts` 57–59** · #390. The helper only these tests use.

Old:

```ts
const names = (from: number, to: number): Array<{ id: string; name: string }> =>
	Array.from({ length: to - from }, (_, i) => ({ id: `id-${from + i}`, name: `pkg-${from + i}` }));

```

New: nothing, the lines go.

**`tests/scrub-packages-query.test.vitest.mts` 73–82** · #390. One test.

Old:

```ts
	it("asks for a page: the packages connection carries `first`", async () => {
		const queries: string[] = [];
		await read((query) => {
			queries.push(query);
			return answer(page(1, names(0, 1)));
		});
		const packages = /packages\s*\(([^)]*)\)/.exec(queries[0] ?? "");
		expect(packages?.[1]).toMatch(/first:\s*100/);
	});

```

New: nothing, the lines go.

**`tests/scrub-packages-query.test.vitest.mts` 90–133** · #390. Six tests.

Old:

```ts

	it("walks every page by pageInfo and compares the names with the total", async () => {
		const seen: unknown[] = [];
		const set = await read((query, variables) => {
			if (variables.after === undefined) return answer(page(150, names(0, 100), "c1"));
			seen.push(variables.after);
			expect(query).toMatch(/first:\s*100/);
			return { data: { repository: { packages: page(150, names(100, 150)) } } };
		});
		expect(seen).toEqual(["c1"]);
		expect(set.packages).toBe(150);
		expect(set.identities?.packages).toHaveLength(150);
	});

	it("names fewer than the total: the packages are unknown, not unchanged", async () => {
		const set = await read(() => answer(page(3, names(0, 2))));
		expect(set.packages).toBeNull();
	});

	it("a count with no names read is unknown", async () => {
		const set = await read(() => answer({ totalCount: 4 }));
		expect(set.packages).toBeNull();
	});

	it("a later page that fails leaves the packages unknown", async () => {
		const set = await read((_query, variables) =>
			variables.after === undefined ? answer(page(150, names(0, 100), "c1")) : { errors: [{ message: "boom" }] }
		);
		expect(set.packages).toBeNull();
	});

	it("a next page with no cursor leaves the packages unknown", async () => {
		const set = await read(() => answer({ totalCount: 150, pageInfo: { hasNextPage: true, endCursor: null }, nodes: names(0, 100) }));
		expect(set.packages).toBeNull();
	});

	it("a walk past the page cap leaves the packages unknown", async () => {
		const set = await read((_query, variables) => {
			const n = variables.after === undefined ? 0 : Number(String(variables.after).slice(1));
			const body = page(5000, names(n * 100, n * 100 + 100), `c${n + 1}`);
			return variables.after === undefined ? answer(body) : { data: { repository: { packages: body } } };
		});
		expect(set.packages).toBeNull();
	});
```

New: nothing, the lines go.

**`tests/scrub-packages-query.test.vitest.mts` 140–183** · #390. Five tests.

Old:

```ts

	it("one package twice, one missing, with the total still matching: unknown", async () => {
		const set = await read((_q, v) =>
			v.after === undefined
				? answer(page(150, names(0, 100), "c1"))
				: { data: { repository: { packages: page(150, [{ id: "id-99", name: "pkg-99" }, ...names(100, 149)]) } } }
		);
		expect(set.packages).toBeNull();
	});

	it("packages of different types sharing a name are two packages", async () => {
		const set = await read(() =>
			answer(
				page(2, [
					{ id: "id-a", name: "same" },
					{ id: "id-b", name: "same" }
				])
			)
		);
		expect(set.packages).toBe(2);
		expect(set.identities?.packages).toEqual(["same", "same"]);
	});

	it("an entry with no name or no id is unknown", async () => {
		expect((await read(() => answer(page(2, [{ id: "a", name: "a" }, { id: "b" }])))).packages).toBeNull();
		expect((await read(() => answer(page(2, [{ id: "a", name: "a" }, { name: "b" }])))).packages).toBeNull();
	});

	it("a later page with another total, or none, is unknown", async () => {
		const other = await read((_q, v) =>
			v.after === undefined ? answer(page(150, names(0, 100), "c1")) : { data: { repository: { packages: page(151, names(100, 150)) } } }
		);
		expect(other.packages).toBeNull();
		const missing = await read((_q, v) =>
			v.after === undefined
				? answer(page(150, names(0, 100), "c1"))
				: { data: { repository: { packages: { pageInfo: { hasNextPage: false }, nodes: names(100, 150) } } } }
		);
		expect(missing.packages).toBeNull();
	});

	it("zero packages is 0", async () => {
		expect((await read(() => answer(page(0, [])))).packages).toBe(0);
	});
```

New: nothing, the lines go.

### 2. Changed expectation: packages from GraphQL count as unknown

A package number from GraphQL must no longer be believed, so the expected result turns from 2 into "unknown"; the two checks on pull requests and discussions stay. The answer still has two complete packages, so the test fails if they are taken after all.

**`tests/scrub-packages-query.test.vitest.mts` 83–86** · #390

Old:

```ts
	it("reads the names and the total when they agree", async () => {
		const set = await read(() => answer(page(2, names(0, 2))));
		expect(set.packages).toBe(2);
		expect(set.identities?.packages).toEqual(["pkg-0", "pkg-1"]);
```

New:

```ts
	it("reads pull requests and discussions, and takes no packages from GraphQL", async () => {
		const set = await read(() =>
			answer(
				page(2, [
					{ id: "id-0", name: "pkg-0" },
					{ id: "id-1", name: "pkg-1" }
				])
			)
		);
		expect(set.packages).toBeNull();
		expect(set.identities?.packages).toBeUndefined();
```

### 3. Changed expectation: environments of personal repos are read

Today scrub can't read them for a repo that belongs to a person and says "unknown"; [#420](https://github.com/CLDMV/gh-broker/issues/420) reads them, so the same tests expect a count and the request. No longer checked: that nothing is requested for such a repo, and its reason text. The test at `scrub-unknown-reads` 208 (no owner type) still wants "unknown", but doesn't look at the text.

**`tests/scrub-verbs.test.vitest.mts` 108** · #420

Old:

```ts
	it("a user-owned repo never walks the environments route: its environment secrets read unknown", async () => {
```

New:

```ts
	it("a user-owned repo walks the environments route: its environment secrets are counted", async () => {
```

**`tests/scrub-verbs.test.vitest.mts` 112** · #420

Old:

```ts
			// spread — the explicit assertion below is what enforces that no walk happened.
```

New:

```ts
			// spread — the explicit assertion below is what enforces that the walk happened.
```

**`tests/scrub-verbs.test.vitest.mts` 124** · #420

Old:

```ts
		// The environments of a repo no organization owns are not read, so the count is unknown.
```

New:

```ts
		// Personal repos can have environments. The one here, prod, has no secrets.
```

**`tests/scrub-verbs.test.vitest.mts` 125** · #420

Old:

```ts
		expect(set.secrets.environment).toBeNull();
```

New:

```ts
		expect(set.secrets.environment).toBe(0);
```

**`tests/scrub-verbs.test.vitest.mts` 126** · #420

Old:

```ts
		expect(ok.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

New:

```ts
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

**`tests/scrub-unknown-reads.test.vitest.mts` 200** · #420

Old:

```ts
	it("a repo no organization owns has its environment secrets unknown, and no environments walk", async () => {
```

New:

```ts
	it("a repo no organization owns has its environment secrets counted, from an environments walk", async () => {
```

**`tests/scrub-unknown-reads.test.vitest.mts` 203** · #420

Old:

```ts
		expect(set.secrets.environment).toBeNull();
```

New:

```ts
		expect(set.secrets.environment).toBe(0);
```

**`tests/scrub-unknown-reads.test.vitest.mts` 204** · #420

Old:

```ts
		expect(set.unread?.["secrets.environment"]).toBe("did not cover environments: the owner is not an organization");
```

New:

```ts
		expect(set.unread?.["secrets.environment"]).toBeUndefined();
```

**`tests/scrub-unknown-reads.test.vitest.mts` 205** · #420

Old:

```ts
		expect(octokit.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

New:

```ts
		expect(octokit.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

### 4. Changed expectation: the words of the approval

The approval becomes a list with a reason for each entry, so the old sentence is gone. **Weaker in these places:** the first two no longer want "will be lost" and "none", and the first no longer wants Pages named at all; the third and fourth no longer want every zero and the secrets; the fourth takes any numbers in the totals; the fifth no longer counts the lines. The new test 11 of `385.md` compares a whole example word for word, 12, 13 and 56 the single entries.

**`tests/scrub-approval-text.test.vitest.mts` 43–46** · #385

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

**`tests/scrub-approval-text.test.vitest.mts` 49–50** · #385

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

**`tests/scrub-reservations.test.vitest.mts` 756–760** · #385

Old:

```ts
	it("the summary lists what was read and marks the rest", () => {
		const line = destructionSummary(READ_SET());
		// The null-free fixture reads every field: nothing is marked not-yet-read.
		expect(line).toContain(
			"Lost if the repo is deleted: 0 forks, 0 pull requests, 0 discussions, 0 projects, 0 releases, 0 release assets, 0 packages, 0 Actions artifacts, 0 security advisories, 0 deploy keys, 2 stars, 2 watchers, 0 repo secrets, 0 environment secrets, 0 Dependabot secrets, 0 Codespaces secrets; wiki none, pages none."
```

New:

```ts
	it("the summary lists what is there and marks what wasn't read", () => {
		const line = destructionSummary(READ_SET());
		// The null-free fixture reads every field: nothing is marked not-yet-read.
		expect(line).toContain(
			"Lost if the repo is deleted: 2 stars, 2 watchers; by hand: nothing."
```

**`tests/scrub-reservations.test.vitest.mts` 803–806** · #385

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

**`tests/scrub-e2e.test.vitest.mts` 195** · #385

Old:

```ts
			expect(summary).toHaveLength(3);
```

New:

```ts
			expect(summary.at(-1)).toBe("END OF LIST");
```

### 5. Changed expectation: an issue's answer has two more fields

The read of an issue also returns its labels and its milestone. Stricter, not weaker: the test compares the whole answer.

**`tests/scrub-verbs.test.vitest.mts` 265** · #385. The answer GitHub gives in this test.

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

**`tests/scrub-verbs.test.vitest.mts` 271** · #385. What the test expects.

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

## Second part: no expectation changes

### 6. A test that was set aside runs again

[#382](https://github.com/CLDMV/gh-broker/issues/382) switched it off until personal repos work; its body doesn't change.

**`tests/scrub-crash.test.vitest.mts` 482** · #420

Old:

```ts
	it.skip("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

New:

```ts
	it("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

### 7. Words only

Comments and a title that would otherwise describe what the code no longer does.

**`tests/scrub-packages-query.test.vitest.mts` 16–18** · #390

Old:

```ts
 * The destruction read's packages connection: it names its nodes, so it carries `first`,
 * walks `pageInfo`, and compares the names with `totalCount`. Names that don't add up to
 * the total, or that can't be read, leave the packages unknown (null), never unchanged.
```

New:

```ts
 * The destruction read's GraphQL part: pull requests and discussions. Packages are not
 * taken from it, whatever it answers: without a packages reader they are unknown (null).
```

**`tests/scrub-packages-query.test.vitest.mts` 72** · #390

Old:

```ts
describe("the packages connection in the destruction read", () => {
```

New:

```ts
describe("the GraphQL part of the destruction read", () => {
```

**`tests/scrub-verbs.test.vitest.mts` 151–152** · #390

Old:

```ts
			// The completed read (slice 3): PRs, discussions and Packages via GraphQL, the
			// secret counts from the totals endpoints, deploy keys and advisories from the lists.
```

New:

```ts
			// The completed read (slice 3): PRs and discussions via GraphQL, Packages from their
			// own reader, the secret counts from the totals endpoints, deploy keys and advisories from the lists.
```

### 8. Stand-ins for GitHub answer a new question

The code asks something it didn't ask before, and a stand-in without an answer would fail the test; each answer says "nothing special here".

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 207 (ae267b5: 206) | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch-harness.mts` | 150 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch.test.vitest.mts` | 159 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-delete.test.vitest.mts` | 122 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-open.test.vitest.mts` | 86 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-reservations.test.vitest.mts` | 98 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy.test.vitest.mts` | 74 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 119 | `destructionSet: vi.fn(async () => READ_SET()),` |

New, at each:

```ts
		stops: vi.fn(async () => ({ archived: false, format: "sha1", immutable: [] })),
```

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-walk.test.vitest.mts` | 175 | `issueNodeById: vi.fn(async () => ({ nodeId: "node-4", number: 4, repoDatabaseId: 2 })), // on holding (id 2)` |

New:

```ts
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
```

**`tests/scrub-actions.test.vitest.mts` 211 (ae267b5: 210)** · #385

Old:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
```

New:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z", labels: [], milestone: null })),
```

**`tests/scrub-batch-harness.mts` 159** · #385

Old:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
```

New:

```ts
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z", labels: [], milestone: null })),
```

**`tests/scrub-actions.test.vitest.mts` 573 (ae267b5: 572)** · #385

Old:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9", repoId: 11 });
```

New:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9", repoId: 11, labels: [], milestone: null });
```

**`tests/scrub-actions.test.vitest.mts` 1211 (ae267b5: 1210)** · #385

Old:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-b", repoId: 11, createdAt: iso(T0) });
```

New:

```ts
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-b", repoId: 11, createdAt: iso(T0), labels: [], milestone: null });
```

| File (#385) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 208 (ae267b5: 207) | `readSnapshot: vi.fn(async () => ({ ...SNAPSHOT, kinds: { ...SNAPSHOT.kinds, labels: [{ name: "retake", color: "00ff00" }] } })),` |
| `tests/scrub-batch-harness.mts` | 151 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-batch.test.vitest.mts` | 160 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-delete.test.vitest.mts` | 123 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-open.test.vitest.mts` | 87 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-otp-busy.test.vitest.mts` | 75 | `readSnapshot: vi.fn(async () => ({` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 120 | `readSnapshot: vi.fn(async () => ({` |

New, at each:

```ts
		readSettings: vi.fn(async () => NO_SETTINGS),
```

| File (#385) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/scrub-reservations.test.vitest.mts` | 308 | `gh.readSnapshot = vi.fn(async () => ({` |

New:

```ts
		gh.readSettings = vi.fn(async () => NO_SETTINGS);
```

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 207 (ae267b5: 206) | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch-harness.mts` | 150 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-batch.test.vitest.mts` | 159 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-delete.test.vitest.mts` | 122 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 119 | `destructionSet: vi.fn(async () => READ_SET()),` |
| `tests/scrub-reservations.test.vitest.mts` | 98 | `destructionSet: vi.fn(async () => READ_SET()),` |

New, at each:

```ts
		copyState: vi.fn(async () => NO_COPIES.state),
```

**`tests/scrub-verbs.test.vitest.mts` 143** · #390

Old:

```ts
		const set = await readDestructionSet(ok, "example-org", "repo", 11);
```

New:

```ts
		const set = await readDestructionSet(ok, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [] }) });
```

**`tests/scrub-unknown-reads.test.vitest.mts` 75** · #390

Old:

```ts
const read = (octokit: any): Promise<DestructionSet> => readDestructionSet(octokit, "example-org", "repo", 11, {});
```

New:

```ts
const read = (octokit: any): Promise<DestructionSet> =>
	readDestructionSet(octokit, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [] }) });
```

| File (#420) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-packages-query.test.vitest.mts` | 43 | `"GET /repos/{owner}/{repo}/security-advisories": [],` |

New:

```ts
	"GET /repos/{owner}/{repo}/environments": { total_count: 0, environments: [] },
```

### 9. Saved states in the tests get the new fields

A delete is refused without saved settings and complete copies, so a test that is about something else starts with both.

| File (#385) | Line | Stays; the new line goes below it |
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

New, at each:

```ts
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";
```

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 68 (ae267b5: 67) | `takenAt: iso(T0),` |
| `tests/scrub-batch-harness.mts` | 67 | `takenAt: iso(T0),` |
| `tests/scrub-batch.test.vitest.mts` | 79 | `takenAt: iso(T0),` |
| `tests/scrub-delete.test.vitest.mts` | 66 | `takenAt: iso(T0),` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 64 | `takenAt: iso(T0),` |
| `tests/scrub-npm-reads.test.vitest.mts` | 130 | `takenAt: iso(T0),` |
| `tests/scrub-snapshot-service.test.vitest.mts` | 38 | `takenAt: iso(T0),` |

New, at each:

```ts
	settings: NO_SETTINGS,
```

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-actions.test.vitest.mts` | 110 (ae267b5: 109) | `snapshot: SNAPSHOT,` |
| `tests/scrub-batch-harness.mts` | 95 | `snapshot: SNAPSHOT,` |
| `tests/scrub-batch.test.vitest.mts` | 107 | `snapshot: SNAPSHOT,` |
| `tests/scrub-delete.test.vitest.mts` | 94 | `snapshot: SNAPSHOT,` |
| `tests/scrub-otp-busy-delete.test.vitest.mts` | 91 | `snapshot: SNAPSHOT,` |
| `tests/scrub-reservations.test.vitest.mts` | 174 | `snapshot: null,` |

New, at each:

```ts
	copies: NO_COPIES,
```

**`tests/scrub-snapshot-service.test.vitest.mts` 455** · #385. The chain this test makes itself.

Old:

```ts
		chains[1] = { ...chains[1]!, phase: "moved-out" };
```

New:

```ts
		chains[1] = { ...chains[1]!, phase: "moved-out", copies: copiesAt(h.clock.t) };
```

From pull request 7 on, the import lines read `import { NO_COPIES, NO_SETTINGS } …`; `scrub-snapshot-service` takes `copiesAt` as well.

### 10. The fake GitHub learns new requests and fields

It answers 404 to a request it doesn't know; the new answers are what GitHub gives for a repo that has none of it, or what the fake already knows about its repo.

| File (#385) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 1107 | `has_issues: repo.has_issues,` |

New:

```ts
			archived: false,
```

| File (#385) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 938 | `if (head === "git" && rest[1] === "ref") return { status: 404, body: { message: "No such ref" } };` |

New:

```ts
			if (head === "hash-algorithm" && method === "GET") return { body: { hash_algorithm: "sha1" } };
```

| File (#385) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 811 | `assets: Array.from({ length: repo.releaseAssets }, (_, j) => ({ id: j + 1 }))` |

New:

```ts
						immutable: false,
```

**`tests/helpers/fake-github.mts` 1208** · #385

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

| File (#385) | Line | Stays; the new lines go above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 939 | `return notFound;` |

New:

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
				if (path === "actions/permissions/access") return { body: { access_level: "none" } };
				if (path === "actions/permissions/artifact-and-log-retention") return { body: { days: 90, maximum_allowed_days: 365 } };
				if (path === "actions/permissions/fork-pr-contributor-approval") return { body: { approval_policy: "first_time_contributors" } };
				if (path === "actions/permissions/fork-pr-workflows-private-repos")
					return {
						body: {
							run_workflows_from_fork_pull_requests: false,
							send_write_tokens_to_workflows: false,
							send_secrets_and_variables: false,
							require_approval_for_fork_pr_workflows: false
						}
					};
			}
```

**`tests/helpers/fake-github.mts` 364** · #390

Old:

```ts
			res.writeHead(out.status ?? 200, { "content-type": "application/json" });
```

New:

```ts
			res.writeHead(out.status ?? 200, { "content-type": "application/json", ...out.headers });
```

**`tests/helpers/fake-github.mts` 445** · #390

Old:

```ts
	private route(method: string, pathname: string, bodyRaw: string, query: URLSearchParams): { status?: number; body?: unknown } {
```

New:

```ts
	private route(
		method: string,
		pathname: string,
		bodyRaw: string,
		query: URLSearchParams
	): { status?: number; body?: unknown; headers?: Record<string, string> } {
```

**`tests/helpers/fake-github.mts` 461** · #390

Old:

```ts
		if (p[0] === "user" && p.length === 1 && method === "GET") return { body: { login: "scrub-bot" } };
```

New:

```ts
		if (p[0] === "user" && p.length === 1 && method === "GET")
			return { body: { login: "scrub-bot" }, headers: { "x-oauth-scopes": "read:packages" } };
```

| File (#390) | Line | Stays; the new lines go below it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 461 | `if (p[0] === "user" && p.length === 1 && method === "GET") return { body: { login: "scrub-bot" } };` |

New:

```ts
		if (p[0] === "orgs" && p[2] === "memberships" && p.length === 4 && method === "GET")
			return { body: { role: "admin", state: "active", user: { login: seg(3) } } };
		if ((p[0] === "orgs" || p[0] === "users") && p[2] === "packages" && p.length === 3 && method === "GET") {
			const type = query.get("package_type");
			const rows = [...this.repos.values()]
				.filter((r) => type === "container" && r.owner.toLowerCase() === seg(1).toLowerCase())
				.flatMap((r) =>
					Array.from({ length: r.packages }, (_, i) => ({
						id: r.id * 1000 + i,
						name: `${r.name}-${i}`,
						package_type: "container",
						visibility: "private",
						version_count: 1,
						html_url: `https://github.com/orgs/${r.owner}/packages/container/package/${r.name}-${i}`,
						repository: { id: r.id }
					}))
				);
			const page = Number(query.get("page") ?? "1");
			return { body: rows.slice((page - 1) * 100, page * 100), headers: { "x-oauth-scopes": "read:packages" } };
		}
```

**`tests/helpers/fake-github.mts` 1268–1269** · #390

Old:

```ts
								discussions: { totalCount: repo.discussions },
								packages: { totalCount: repo.packages }
```

New:

```ts
								discussions: { totalCount: repo.discussions }
```

| File (#420) | Line | Stays; the new lines go above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 504 | `// The user owner's list: GET /user/repos?affiliation=owner, paginated. The repos` |

New:

```ts
		// Creating a repo for the authenticated login itself: the same answer as the organization route.
		if (p[0] === "user" && p[1] === "repos" && p.length === 2 && method === "POST") {
			const fullName = `scrub-bot/${String(body.name ?? "")}`;
			const repo = this.repo(fullName, {
				ownerType: "User",
				description: typeof body.description === "string" ? body.description : null,
				created_at: new Date().toISOString()
			});
			return { status: 201, body: { id: repo.id, full_name: fullName, private: true, created_at: repo.created_at } };
		}
```

| File (#420) | Line | Stays; the new line goes above it |
| --- | --- | --- |
| `tests/helpers/fake-github.mts` | 938 | `if (head === "git" && rest[1] === "ref") return { status: 404, body: { message: "No such ref" } };` |

New:

```ts
			if (head === "issue-types" && method === "GET") return { body: [] };
```

### 11. The test config gets a packages token and a second owner

The end-to-end tests start the real daemon, which needs a token for each new reader and owner; all are made-up words.

| File (#390) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/helpers/daemon.mts` | 56 | `"example-org-scrub-otp-seed": "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU",` |

New:

```ts
			"example-org-scrub-packages": "scrub-packages-token",
```

| File (#390) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/helpers/daemon.mts` | 94 | `credential: "cred:example-org-scrub-pat",` |

New:

```ts
			packages: { credential: "cred:example-org-scrub-packages" },
```

| File (#420) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/helpers/daemon.mts` | 54 | `"example-org-scrub-pat": "scrub-pat-token",` |

New:

```ts
			"scrub-bot-scrub-pat": "scrub-bot-pat-token",
```

| File (#420) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/helpers/daemon.mts` | 96 | `holdingRepo: "example-org/example-holding",` |

New:

```ts
			owners: { "scrub-bot": { credential: "cred:scrub-bot-scrub-pat", holding: "scrub-bot/example-holding" } },
```

| File (#420) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-crash.test.vitest.mts` | 74 | `caseFake.repo("example-org/example-holding");` |

New:

```ts
	caseFake.repo("scrub-bot/example-holding", { ownerType: "User" });
```

### 12. A test takes one more step

What a person or an agent has to do from then on: make missing labels in the holding repo, or compare the copies again after a long wait.

| File (#385) | Line | Stays; the new lines go above it |
| --- | --- | --- |
| `tests/helpers/scrub-e2e.mts` | 219 | `// The walk out: the issue transfers to holding (the phase moves to moved-out).` |

New:

```ts
	const labelled = await call(client, "holding_labels", { scrubToken: SCRUB_TOKEN });
	if (!labelled.ok) throw new Error(`holding_labels refused: ${labelled.error}`);
```

| File (#385) | Line | Stays; the new line goes below it |
| --- | --- | --- |
| `tests/scrub-delete-send.test.vitest.mts` | 223 (ae267b5 only) | `h.clock.t = Date.parse(iso(h.clock.t)) + 900_000 + COOLDOWN + 30_001;` |
| `tests/scrub-delete-send.test.vitest.mts` | 231 (ae267b5 only) | `h.clock.t += 900_000 + COOLDOWN + 30_001;` |
| `tests/scrub-delete.test.vitest.mts` | 917 (ae267b5: 915) | `h.clock.t = T0 + 30_000 + 900_000 + 120_000 + 1;` |

New, at each:

```ts
		recompared(h);
```

Both `scrub-delete-send` and `scrub-delete` need `recompared` in an import line; its place is known when the file is changed, and it is on the list of pull request 7 then.

## The helper file in full

`tests/helpers/scrub-settings.mts` is new, so it changes no existing line. It stands here because groups 8, 9 and 12 use it, and its content decides what those tests still prove.

```ts
import type { ScrubState } from "../../src/scrub/types.ts";
import type { ScrubStore } from "../../src/scrub/store.ts";
import { writeScrubFile } from "../../src/cli/scrub.ts";
import { SETTINGS } from "../../src/core/verbs/scrub/settings.ts";

/** When the tests' clocks start. */
const START = Date.parse("2026-12-01T12:00:00.000Z");

/** A complete answer of `readSettings`: every row was read, and the repo has none of it. */
export const NO_SETTINGS = {
	rows: Object.fromEntries(SETTINGS.map((row) => [row.id, { state: "none" }])),
	issues: []
};

/** One kind of copy with nothing in it. The digest is SHA-256 of an empty file. */
const empty = (ms: number) => ({
	count: 0,
	bytes: 0,
	digest: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
	checked: new Date(ms).toISOString()
});

/** Complete copies of a repo that has none of the kinds, read back and compared at `ms`. */
export const copiesAt = (ms: number) => ({
	folder: "2026-12-01-example-org%2Frepo-000000",
	manifest: "0".repeat(64),
	kinds: { releases: empty(ms), comments: empty(ms) },
	state: { pushed: "2026-11-01T10:00:00Z", releases: [], comments: [] },
	compared: { started: new Date(ms).toISOString(), ended: new Date(ms).toISOString(), differences: [] }
});

/** The same, compared when the tests start. */
export const NO_COPIES = copiesAt(START);

/** Compares every chain's copies again, at the time the test's clock shows now. */
export const recompared = (h: { statePath: string; clock: { t: number }; store: ScrubStore; readState: () => ScrubState }): void => {
	const state = h.readState();
	for (const scrub of Object.values(state.scrubs ?? {}))
		for (const chain of scrub.chains) if (chain.copies) chain.copies = copiesAt(h.clock.t);
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
	h.store.read();
};
```

- **Pull request 5** makes the file with `NO_SETTINGS`, **7** adds the rest. 9 to 14 each add their kind to `kinds` and `state`, always empty.
- **What a yes covers:** the content, "none of it", "nothing in it", "no difference". `SETTINGS`, `readSettings` and the field names come from the design, not from code. If the code names a field differently, the name follows and the content stays. Any other content is asked.
- **What these tests can't show any more:** that a missing setting or a changed copy stops a delete, because here everything is always complete and equal. The new tests 22 to 32, 48, 58, 70 and 82 to 85 of `385.md` show that, without this helper's ready answers. Test 22 has the list of settings written out, so a row missing from `SETTINGS` isn't hidden by it.

## Not known yet

These lines depend on code that isn't written. They aren't part of this yes.

| Pull request of `385.md` | What will come |
| --- | --- |
| 2 | The fake GitHub's answer to `issueMarks` |
| 3 | The list of pull requests in the snapshot, the word `pulls` at the reserve, and a line about the numbers in the approval text, which can change an expectation |
| 5 | The fake's answers to the GraphQL reads and some more settings |
| 7 | How the unit tests answer the check of the copies on disk; `pushed_at` in the answers about a repo; `archive_save` before each delete in the end-to-end and crash tests; copies with counts where a test's repo has releases |
| 9 to 14 | The fake's answers for each kind, and a stand-in for `git` |

If a first run shows any other line, it is asked and not adjusted. The builder makes one full run first and brings all lines of a pull request at once.

## One rule to approve

It is only for the pull requests of #385, #390 and #420, and ends with v0.21.2:

> A builder may add lines to an existing test file without asking, if **every** one of these is true:
>
> 1. The change only adds. No existing line is changed, moved, removed or switched off. **Nothing added takes the place of an answer or field that is there already,** for example by standing before it, or after it in the same object.
> 2. Each added line is one of three things: the answer of a stand-in or of the fake GitHub to a request that this pull request introduces; a field that this pull request introduces, in a test's starting data; or the import of a helper for one of these.
> 3. The answer or field says "there is none": an empty list, 0, `null` where GitHub itself documents `null` for "none", `false` where it means "this repo doesn't have it", or a finished helper value listed above. Never an error, never "unknown", never a count above zero, never an empty object in place of GitHub's fields. **Never a value that says a check was done or passed,** such as "complete", "not cut short" or "no difference", outside the helper values. It doesn't contradict what the test says about its repo elsewhere.
> 4. No added line has an `expect`, a wait, a time or a loop. The only condition allowed is the one with which the fake GitHub recognizes the new request, by its method and its **whole** path. No beginnings of paths, no answer for "everything else".
> 5. Without the line the test fails because the answer or field is missing, and for no other reason. The builder saw that failure. **It has to be right that the code insists on it:** a state saved by an earlier version lacks the field too, so a new test shows what happens to such a state.
> 6. **The test is about something else.** It doesn't expect a refusal, an unknown value or an old saved state that the new line could cause, hide or change. If it expects a refusal, its exact text is checked and stays the same.
> 7. A new test in the same pull request fails if the code asks the new question for the wrong repo, ignores the answer, or doesn't ask at all.
> 8. The pull request lists each such line with file, number and text, and the reviewer has checked each against 1 to 7.
>
> Everything else is asked first. That holds above all if any expected value, text, count or error would have to change, also when the new value looks right.

**What it doesn't cover on purpose:** calling `archive_save` before a delete, `recompared` at further places, and a longer clock. Those change what a test does. They come once, with the list of pull request 7.

**Approved by the user on Dec 27 ("Yes"):** this rule, as written, all eight conditions, only for #385, #390 and #420, until v0.21.2. The groups 1 to 12 above are not approved by it.
