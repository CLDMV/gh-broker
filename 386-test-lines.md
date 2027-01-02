# #386, #393, #405 and #410: existing test lines that change

Goes with `386.md`. Old text and line numbers are `origin/next` at c85cc90, except the last entry. 25 existing lines are changed or removed (24 on `origin/next`, 1 on the branch of #389), and 13 lines of stubs are added. New test files aren't listed. Nothing has been run. None of these lines is in `382-test-lines.md` or `384-test-lines.md`.

If a step's first run shows another line, it comes back for sign-off and isn't adjusted.

## Step 4: waiving Actions

1 line added. A waive of `actions` now reads whether Actions is off on GitHub first.

### `tests/scrub-restore.test.vitest.mts`, new line between 266 and 267

```ts
		actionsEnabled: vi.fn(async () => false),
```

## Step 5: `resume` per halt

20 lines. `--accept-shift` now lifts the shift halt even when a batch halt is in front of it, and `--after-batch` lifts only the batch halt. The order no longer matters.

### `tests/scrub-cli.test.vitest.mts:327`

Old:

```ts
	it("resume --accept-shift refuses a batch-kind primary, then --after-batch promotes the shift (M2)", async () => {
```

New:

```ts
	it("resume --accept-shift lifts the shift behind a batch halt, then --after-batch lifts the rest (M2)", async () => {
```

### `tests/scrub-cli.test.vitest.mts:354–370`

Old:

```ts
		// --accept-shift on a batch-kind primary is refused: --after-batch is the recovery.
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], h.config, h.deps)).rejects.toThrow(
			/is a batch halt \(batch-refused\); resume --after-batch is its recovery/
		);
		// --after-batch promotes the shift halt to the primary.
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.kind).toBe("shift");
		expect(chain.haltMore ?? []).toHaveLength(0);
		// The promoted shift halt's recovery then runs.
		const h2 = mk(chain.halt as unknown as Record<string, unknown>, []);
		(h2.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		const code2 = await scrubCommand("resume", ["example-org/repo", "--accept-shift"], h2.config, h2.deps);
		expect(code2).toBe(0);
		const chain2 = readScrubFile(h2.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain2.halt).toBeNull(); // the shift recovery unhalted the chain
```

New:

```ts
		// --accept-shift lifts the shift, though the batch halt is the primary.
		const code = await scrubCommand("resume", ["example-org/repo", "--accept-shift"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.kind).toBe("batch-refused");
		expect(chain.haltMore ?? []).toHaveLength(0);
		expect(chain.offset).toBe(1); // landed 9, original 8
		// The batch halt still needs its own flag.
		const code2 = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code2).toBe(0);
		const chain2 = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain2.halt).toBeNull();
```

### `tests/scrub-store.test.vitest.mts`, the two `resume --after-squat` rows

A proven chain whose name is free is now started over, so the fixtures say `newId: null` and test a plain squatter. The same change in both rows (only the formatter's line breaks otherwise).

Old (twice):

```ts
		write(statePath, stateWith({ halt: { at: iso(T0), reason: "the chain's name is held by a squatter (id 99)", kind: "squat" } }));
```

New (twice):

```ts
		write(
			statePath,
			stateWith({ newId: null, halt: { at: iso(T0), reason: "the chain's name is held by a squatter (id 99)", kind: "squat" } })
		);
```

## Step 6: `retire --strand`

4 lines. `retire` asks for the number of issues left behind when a record says one is in holding, or when a delete was attempted.

### `tests/scrub-restore.test.vitest.mts:1739`

The fixture's original is deleted; no issue is in holding.

Old:

```ts
			["example-org/repo"],
```

New:

```ts
			["example-org/repo", "--strand", "0"],
```

### `tests/scrub-actions.test.vitest.mts:1174`

The chain still records one issue in holding.

Old:

```ts
			scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp-state.json") } }, cliDeps)
```

New:

```ts
			scrubCommand("retire", ["example-org/repo", "--strand", "1"], { otp: { statePath: join(h.dir, "otp-state.json") } }, cliDeps)
```

### `tests/scrub-marker.test.vitest.mts:250` and `:841`

The batch harness's chain has one issue in holding. Expected values stay.

Old:

```ts
r.run("retire", ["example-org/y"])
["retire", ["example-org/w"]]
```

New:

```ts
r.run("retire", ["example-org/y", "--strand", "1"])
["retire", ["example-org/w", "--strand", "1"]]
```

## Step 8: `resolve` asks GitHub (#393)

4 lines changed, 12 added. Five existing tests call `resolve` with stubs that lack the new GitHub reads. Only stubs are added; no expected value changes. This replaces the list in `fix-0212/393/TEST-LINES.md`: `holdingIssuesAt` is now the exact listing, so it must contain the node that is named.

The broker's own adoption (#410) changes no existing line. `findTransferredIssue` keeps its name, answer and messages, so its tests (`scrub-verbs` 328–391, `scrub-actions` 656, 723, 869, 909) and its stubs stay.

### `tests/scrub-store.test.vitest.mts:480`

Holding is repo 2, the old repo is 11. Issue node-5 is still #5 in the old repo; node-4 has left it.

Old:

```ts
			identity: async () => undefined
```

New:

```ts
			identity: async () => undefined,
			holdingRepoId: async () => 2,
			issueNodeById: async (id: string) => (id === "node-5" ? { nodeId: id, number: 5, repoDatabaseId: 11 } : undefined),
			issueOrigin: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 2, createdAt: new Date(now).toISOString(), from: [11] }),
			holdingIssuesAt: async () => [{ nodeId: "node-4-adopted", number: 4, from: [11] }]
```

### `tests/scrub-walk.test.vitest.mts:1745`

Old:

```ts
				readArchive: (path: string) => readFileSync(path, "utf8")
```

New:

```ts
				readArchive: (path: string) => readFileSync(path, "utf8"),
				holdingRepoId: async () => 2,
				issueNodeById: async () => undefined,
				issueOrigin: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 2, createdAt: iso(T0), from: [11] }),
				holdingIssuesAt: async () => [{ nodeId: "node-9b", number: 9, from: [11] }]
```

### `tests/scrub-cli-flags.test.vitest.mts`, new lines between 131 and 132

Holding is repo 22, the old repo is 11. By default the source issue is still #4 there, which the `--not-transferred` tests need.

New:

```ts
		holdingRepoId: async () => 22,
		issueNodeById: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: 11 }),
		issueOrigin: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 22, createdAt: iso(T0), from: [11] }),
		holdingIssuesAt: async () => [{ nodeId: "node-77", number: 4, from: [11] }],
```

### `tests/scrub-cli-flags.test.vitest.mts:250` and `:284`

With `--adopted` the source issue must have left the old repo.

Old:

```ts
		const h = harness(full());
```

```ts
		const a = harness(full());
```

New:

```ts
		const h = harness(full(), { issueNodeById: async () => undefined });
```

```ts
		const a = harness(full(), { issueNodeById: async () => undefined });
```

## Step 9: root's word

### `tests/scrub-archive-identity.test.vitest.mts:449`, on `fix/scrub-archive-identity` (same line at 1170658)

Retiring is no longer the only way out.

Old:

```ts
			/gone from holding and not archived.*has to be retired/
```

New:

```ts
			/gone from holding and not archived.*--gone/
```

## #481: two lines of row 22, awaiting the owner's yes

They are in the last commit of `fix/scrub-restore-failures`, under `fix/scrub-default-branch-read`; neither branch's copy is pushed before the yes. Once #481 records a failed read of the default branch, only a rate limit still stops the call there.

### `tests/scrub-manual-queue.test.vitest.mts:605`

Old:

```ts
	it("22: halfway through, an item that failed with a 422 is in manual.md before the 500 comes back", async () => {
```

New:

```ts
	it("22: halfway through, an item that failed with a 422 is in manual.md before the 429 comes back", async () => {
```

### `tests/scrub-manual-queue.test.vitest.mts:608`

Old:

```ts
			defaultBranch: vi.fn(failing(500))
```

New:

```ts
			defaultBranch: vi.fn(failing(429))
```
