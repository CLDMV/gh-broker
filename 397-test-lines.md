# Existing test lines that change with #391, #395, #397, #398 and #399

Goes with `397.md`. Old text and line numbers are from 1c89de5, so they shift as other steps land. 14 existing lines change, 7 are added (2 stubs, 1 list entry, 4 in the GitHub fake). Nothing has been run. New test files aren't listed. Parts D and G change none.

If a part's first run shows another line, it comes back for sign-off and isn't adjusted.

## Part A: #391

### `tests/scrub-unknown-counts.test.vitest.mts:49`

An empty list now counts only when GitHub says that Issues is on. The tests built on this helper keep their assertions; the ones about a wrong count still see that text, because the count is looked at first.

Old:

```ts
const counts = (totalCount: unknown) => ({ data: { repository: { issues: { totalCount } } } });
```

New:

```ts
const counts = (totalCount: unknown) => ({ data: { repository: { hasIssuesEnabled: true, issues: { totalCount } } } });
```

### `tests/helpers/fake-github.mts`, one new line between 1241 and 1242

The fake answers from the repo's own setting, which is on by default.

```ts
								hasIssuesEnabled: repo.has_issues,
```

## Part B: #395

### `tests/scrub-verbs.test.vitest.mts:560`

The test looks for the signal where the code wrongly puts it. Octokit reads it only under `request`. The assertion below it (an `AbortSignal`) stays.

Old:

```ts
			seen = params.signal;
```

New:

```ts
			seen = (params.request as { signal?: unknown } | undefined)?.signal;
```

### `tests/scrub-open.test.vitest.mts:262`

The gate also gets the time the call arrived: a code counts if it was good then. It still works once, and is at most 15 minutes old when it counts (the default setting). The reasons are in `397.md` under "Questions for the maintainer". The four values checked today stay.

Old:

```ts
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("session_open", "123456", "repo", T0 + 30_000);
```

New:

```ts
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("session_open", "123456", "repo", T0 + 30_000, expect.any(Number));
```

### `tests/scrub-delete.test.vitest.mts:949`

Same reason.

Old:

```ts
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("repo_delete", "123456", "repo", expect.any(Number));
```

New:

```ts
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("repo_delete", "123456", "repo", expect.any(Number), expect.any(Number));
```

## Part C: #397

### `tests/scrub-restore.test.vitest.mts:639`

The test pins the fault: an environment with a reviewer missing counts as restored.

Old:

```ts
	it("some reviewers resolve: the env applies with those, the dropped ones are listed in manual.md", async () => {
```

New:

```ts
	it("some reviewers resolve: the env is created with those and recorded as a mapping failure", async () => {
```

### `tests/scrub-restore.test.vitest.mts:660–662`

Same reason. The scrub now stops here until root waives the environment, where today it goes on. Only a snapshot from before #382 can contain such a reviewer. The line after them ("could not be mapped" in `manual.md`) stays, and so do those words in the new text.

Old:

```ts
		// The resolvable reviewer applied; the unmappable one is listed, not waived away.
		expect(out.restored.environments).toEqual(["prod"]); // no var/policy sub-items in this fixture
		expect(out.failed.environments).toEqual([]);
```

New:

```ts
		// The environment is less protected than the snapshot, so it isn't restored: only root can waive it.
		expect(out.restored.environments).toEqual([]);
		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
```

### `tests/scrub-restore.test.vitest.mts`, new line after 212

The test "an already-present item (GitHub's default labels) counts as applied" (480) has a label with another colour, which is now changed. Its assertions stay.

```ts
		updateLabel: vi.fn(async () => undefined),
```

### `tests/scrub-walk.test.vitest.mts`, new line after 189

The stub for the next entry.

```ts
		updateLabel: vi.fn(async () => {}),
```

### `tests/scrub-walk.test.vitest.mts`, new line after 338

The list is meant to hold every write, so that none runs without its slot.

```ts
		"updateLabel",
```

## Part E: #398

The four tests keep their cases. Only the recorded reason changes, because the connection was fine. The tests where the connection did change (442, 1023) and the restart (scrub-config 301) stay.

### `tests/scrub-batch.test.vitest.mts:482` (another repo at the name) and `:942` (another scrub's chain)

Old, in both places:

```ts
		expect(grant.revoked).toBe("connection");
```

New:

```ts
		expect(grant.revoked).toBe("changed");
```

### `tests/scrub-batch.test.vitest.mts:1298` (renamed) and `:1309` (gone)

Old, in both places:

```ts
		expect(h.readState().grants![0]!.revoked).toBe("connection");
```

New:

```ts
		expect(h.readState().grants![0]!.revoked).toBe("changed");
```

## Part F: #399

### `tests/scrub-batch.test.vitest.mts:938`

The missing full stop. The issue names only the next one.

Old:

```ts
		).rejects.toThrow(/belongs to scrub scrub-2 — the grant's item cannot draw against it The grant is revoked/);
```

New:

```ts
		).rejects.toThrow(/belongs to scrub scrub-2 — the grant's item cannot draw against it\. The grant is revoked/);
```

### `tests/scrub-batch.test.vitest.mts:1940`

Same reason.

Old:

```ts
			/the chain is halted: a foreign issue The reservation is voided/
```

New:

```ts
			/the chain is halted: a foreign issue\. The reservation is voided/
```

### `tests/helpers/fake-github.mts`, three new lines before 1256

The fake answers the new question for the newest discussion. It has no numbered discussions, so the list is empty.

```ts
			if (query.includes("discussions(first:1 ")) {
				return { body: { data: { repository: { discussions: { nodes: [] } } } } };
			}
```

## #484 (`fix/scrub-discussions-off`): one line, awaiting the owner's yes

It is in its own commit on that branch; nothing with it is pushed before the yes.

### `tests/scrub-unknown-reads.test.vitest.mts:254`

The row's repository doesn't answer the Discussions flag, so the read now notes that beside the forks.

Old:

```ts
		expect(set.hidden).toEqual({ forks: 2 });
```

New:

```ts
		expect(set.hidden).toEqual({ forks: 2, discussions: "unknown" });
```
