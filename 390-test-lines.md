# Existing test lines that change with #390 and #377

Goes with `390.md`. Line numbers and old text are 05f864e3, the head of 383b. Every old text was compared with that commit and is in it word for word. Nothing has been run. New test files aren't listed.

- **Changed:** one test in `scrub-packages-query`, and one line each in `scrub-verbs`, `scrub-unknown-reads` and `scrub-environment-secret-identities`.
- **Removed:** 12 of the 15 tests in `scrub-packages-query`, and one helper. They test the GraphQL package list, which scrub no longer reads. Each has a counterpart among the new tests.
- **Added:** 2 lines in the daemon helper, and new lines in the GitHub fake.

**Why these can't be avoided:** they expect the count of packages from GraphQL. If that path stayed beside the reader, a missing reader would show GraphQL's 0 where nothing was read.

**No longer changed,** although 390c does it: `scrub-packages-credential` (its comment), the comments in `scrub-verbs` 151–152 and `scrub-packages-query` 15–20, the group title in `scrub-packages-query` 72, and four places in the GitHub fake. 390c takes those back. The comments are out of date then, and that is accepted.

Many fixtures still contain `packages: { totalCount: 0 }` in a GraphQL answer. It is ignored from then on, and those lines stay.

If a step's first run shows another line, it comes back for sign-off and isn't adjusted.

## Step 1: #377

None. The tests of a single `npm_ack` check its result, not its summary.

## Step 2: config and installer

None. Unknown keys under `scrub` refuse from now on; no existing fixture was found that has one, by reading only.

## Step 3: packages are read over REST

### `tests/scrub-packages-query.test.vitest.mts:57–59` is removed

Only the removed tests use this helper. `page` and `answer` stay.

Old:

```ts
const names = (from: number, to: number): Array<{ id: string; name: string }> =>
	Array.from({ length: to - from }, (_, i) => ({ id: `id-${from + i}`, name: `pkg-${from + i}` }));

```

### `tests/scrub-packages-query.test.vitest.mts:73–82` is removed

The query asks for no packages any more. A new test checks that.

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

### `tests/scrub-packages-query.test.vitest.mts:83–89`

The two assertions on pull requests and discussions stay. The ones on packages turn round: GraphQL's count of 2 must not be taken over.

Old:

```ts
	it("reads the names and the total when they agree", async () => {
		const set = await read(() => answer(page(2, names(0, 2))));
		expect(set.packages).toBe(2);
		expect(set.identities?.packages).toEqual(["pkg-0", "pkg-1"]);
		expect(set.pullRequests).toBe(2);
		expect(set.discussions).toBe(3);
	});
```

New:

```ts
	it("reads pull requests and discussions, and takes no packages from GraphQL", async () => {
		const set = await read(() => answer(page(2, [])));
		expect(set.packages).toBeNull();
		expect(set.identities?.packages).toBeUndefined();
		expect(set.pullRequests).toBe(2);
		expect(set.discussions).toBe(3);
	});
```

### `tests/scrub-packages-query.test.vitest.mts:90–133` is removed

Paging and incomplete lists. New tests check the same for the REST lists.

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

### `tests/scrub-packages-query.test.vitest.mts:140–183` is removed

Duplicates, equal names, malformed entries, changing totals and zero. New tests cover the first three. The REST lists have no total to compare. A zero from GraphQL is no longer trusted (a new test checks it).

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

The two tests between and after these blocks stay word for word: `an error from GitHub leaves the counts unknown, as before` (135–139) and `data together with errors is unknown for all three counts` (185–188). In both, `packages` is still null.

**No longer checked:** that GraphQL's package total matches the names it lists. Nothing uses either.

### `tests/scrub-verbs.test.vitest.mts:143`

Without a reader packages would be unknown, and line 155 expects 0. The 0 now comes from the reader. Line 155 stays, and so does the exact check of `identities` at 163, because the packages are kept in `linked`, beside the count.

Old:

```ts
		const set = await readDestructionSet(ok, "example-org", "repo", 11);
```

New:

```ts
		const set = await readDestructionSet(ok, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [] }) });
```

### `tests/scrub-unknown-reads.test.vitest.mts:76`

The tests here expect every other field to be known. A reader with an empty answer keeps that. All assertions stay.

Old:

```ts
const read = (octokit: any): Promise<DestructionSet> => readDestructionSet(octokit, "example-org", "repo", 11, {});
```

New:

```ts
const read = (octokit: any): Promise<DestructionSet> =>
	readDestructionSet(octokit, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [], looked: [] }) });
```

### `tests/helpers/daemon.mts`, two new lines

As in 390c. After 56 and after 94:

```ts
			"example-org-scrub-packages": "scrub-packages-token",
```

```ts
			packages: { credential: "cred:example-org-scrub-packages" },
```

The normal case, without the key, is tested in the new test file.

### `tests/helpers/fake-github.mts`, one new line at the start of `serve`

Every answer has the header; only the packages reader looks at it. No existing line of the fake changes.

```ts
		res.setHeader("x-oauth-scopes", "read:packages");
```

### `tests/helpers/fake-github.mts`, new lines after 461

The routes of the packages reader: the membership, the lists, and one package by name. A repo's `packages` number, 0 by default, becomes that many container packages. As on GitHub, a container entry has no `version_count`.

```ts
		if (p[0] === "orgs" && p[2] === "memberships" && p.length === 4 && method === "GET")
			return { body: { role: "admin", state: "active", user: { login: seg(3) } } };
		if ((p[0] === "orgs" || p[0] === "users") && p[2] === "packages" && method === "GET" && (p.length === 3 || p.length === 5)) {
			const rows = [...this.repos.values()]
				.filter((r) => r.owner.toLowerCase() === seg(1).toLowerCase())
				.flatMap((r) =>
					Array.from({ length: r.packages }, (_, i) => ({
						id: r.id * 1000 + i,
						name: `${r.name}-${i}`,
						package_type: "container",
						visibility: "private",
						repository: { id: r.id }
					}))
				);
			if (p.length === 5) {
				const one = rows.find((row) => row.package_type === seg(3) && row.name === seg(4));
				return one ? { body: one } : notFound;
			}
			const page = Number(query.get("page") ?? "1");
			return { body: rows.filter((row) => row.package_type === query.get("package_type")).slice((page - 1) * 100, page * 100) };
		}
		// Pull request 2b.
		if (p[0] === "rate_limit" && method === "GET")
			return { body: { resources: { core: { limit: 5000, remaining: 5000, used: 0, reset: Math.floor(Date.now() / 1000) + 3600 } } } };
```

**No longer checked:** nothing.

### `tests/scrub-environment-secret-identities.test.vitest.mts:89`

Found after the design. Without a reader packages are unknown, and they come before the secrets, so the two `toBe("secrets.environment")` assertions would name packages. All assertions stay.

Old:

```ts
	readDestructionSet(octokitWith(envs, broken), "example-org", "example-repo", 11, {});
```

New:

```ts
	readDestructionSet(octokitWith(envs, broken), "example-org", "example-repo", 11, { packages: async () => ({ known: true, items: [] }) });
```

## Steps 4 to 6: files and runs, `published`, `manual.md`

None. The packages sentence replaces the count `0 packages` only in a set with `linked`, and no existing fixture has it. It goes onto line 2, so three lines stay. The new argument `published` is optional.

By reading only. The first run has to confirm it.
