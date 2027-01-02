# #384: existing test lines that change

Goes with `384.md`. Old text is `origin/next` at c85cc90, and all line numbers are from there, so they shift when other work lands first. In total 37 lines are edited (18 of them without a new line in their place) and 217 are removed in three blocks. Nothing has been run. New test files aren't listed here.

## What stops being checked

Test numbers are from `384.md`. Tests 26 to 29 and two assertions in test 11 were added for this table.

### The 8 removed tests

| Removed test | What it guards today | Guarded afterwards by |
| --- | --- | --- |
| scrub-actions 2926, "keys chains by their id: a second cycle at the same name never inherits the old chain's terminal phase" | Two chains at one repo name with different ids each keep their own phase; a later phase already in the marker isn't lowered. | Test 26, "Two chains at one repo name". The second half goes on purpose: the state wins, which test 9 checks with an imported older copy |
| scrub-actions 2950, "an id shared by two chains (retire-then-continue) never lets the terminal phase bleed (round-4 R2)" | A retired and a live chain with the same id: the live one stays `open` and doesn't become `aborted`. | Test 26 |
| scrub-actions 2973, "duplicate legacy entries with the same name never match by name (round-4 R2)" | Two old marker entries without ids and with the same name don't give their phase to the live chain. | Test 27, "An old marker whose chain entries have no id" |
| scrub-actions 2991, "a marker written before the ids existed merges by name when the name is unique" | An old entry without an id is replaced by the chain with its id and its newer phase, not listed twice. | Test 27 |
| scrub-store 1057, "rewrites an existing marker's phase entry through its sha" | Completing a restore replaces the marker once, with its sha, and keeps the marker's `user` and `acquiredAt`. | Test 28, "Replacing keeps the user", for sha and user. `acquiredAt` now comes from the lock in the state. Test 7, "Recovery", for the phase after a `waive` |
| scrub-store 1088, "the marker is built from a fresh store read, never the command's earlier view (round-3 item 2)" | A chain the broker added while root's command ran is in the marker, next to root's own change. | Test 29, "A root save during a run". Test 18, "A root save against a changed file", for the state file |
| scrub-store 1145, "a 409 on the marker write re-reads and retries once (round-4 L10)" | After a 409 the marker is read again and written a second time, with the sha read and the new phase. | Test 11, the failure table (exactly two writes) |
| scrub-store 1205, "leaves the marker alone when it is not this scrub's" | A `waive` that completes the restore saves the new phase and doesn't write another scrub's marker. | Test 9, the found/wanted table, for the marker. scrub-store 1046 stays, for the phase |

### Assertions removed inside tests that stay

| Assertion | What it guards today | Guarded afterwards by |
| --- | --- | --- |
| scrub-actions 3418–3421 | When the second action returns, its phase is already in the marker, although the first action's write is still waiting. | **No longer promised:** an action doesn't wait for a run in progress. That both phases arrive without another action is still checked at 3426–3432, and by test 14, "Two real actions at once" |
| scrub-actions 3373–3433 as a whole | It drives the broker's own 409 path. After the change no 409 arises in it. | Test 14, with a forced 409, and test 11 |
| scrub-store 1047 | Completing a restore writes the marker exactly once. | scrub-store 1047 now expects no write by root. Test 7 checks that the broker writes the phase |
| scrub-store 1048–1049 | With no marker there, the write has no sha. | Test 9, row "absent" |
| scrub-store 1050–1054 | The marker's exact content: scrub id, token hash, chain with name, phase and id. | Test 9, with the exact writes. The old fixture holds no lock, so the write it expected was itself wrong; test 15 guards that |
| scrub-store 1189–1191 and 1196–1198 | A failing marker write makes `waive` fail with GitHub's error, so root sees it. | Nothing needed for root: `waive` makes no marker write. That a failure is still seen: test 11, `session_status` says `behind` with the reason. The audit assertions (1199–1202) stay |
| scrub-root-credential 229 | A completing `waive` writes the marker once, through root's GitHub client. | Nothing needed for root, which makes no call. Test 7 for the broker's write |
| scrub-root-credential 230 | That write uses the scrub credential. | Nothing needed: `waive` uses no credential, and the new line checks that. The same credential path stays checked for the other root commands (186, 202, 218) |

The remaining edited lines are imports, titles, comments and a comma. They check nothing.

## Step 1: lock checks and `lock-clear`

No existing line changes.

## Step 2: reconcile

### `tests/scrub-actions.test.vitest.mts:29`

`mergeMarkerContent` is gone.

Old:

```ts
import { mergeMarkerContent, ScrubService } from "../src/scrub/service.ts";
```

New:

```ts
import { ScrubService } from "../src/scrub/service.ts";
```

### `tests/scrub-actions.test.vitest.mts:35`

Only the removed block below uses the type.

Old:

```ts
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
```

New: removed.

### `tests/scrub-actions.test.vitest.mts:2925–3004` (80 lines, removed)

The whole `mergeMarkerContent` describe block, 4 tests. The function is gone: the state decides, and nothing is merged.

First and last line:

```ts
describe("mergeMarkerContent (round-3 item 7)", () => {
});
```

Covered now by: `scrub-marker` tests 26 and 27.

### `tests/scrub-actions.test.vitest.mts:3373`

The second action no longer writes past the first, so no 409 arises here. `scrub-marker` test 14 forces one.

Old:

```ts
	it("a 409 re-reads the sha and rebuilds from the store's current state", async () => {
```

New:

```ts
	it("a change that lands during a marker write is written next, with the current sha", async () => {
```

### `tests/scrub-actions.test.vitest.mts:3387–3388`

Comment follows the behaviour.

Old:

```ts
		// A's PUT parks BEFORE the sha check, so the check sees the marker as B left it: the
		// write conflicts, and the rebuild that follows must land the current state.
```

New:

```ts
		// A's PUT parks; B's phase change lands in the store meanwhile. B doesn't write past A:
		// the run in progress picks B's change up.
```

### `tests/scrub-actions.test.vitest.mts:3418–3421`

One marker write at a time: B's change is written after A's write, not before it. The same check follows at 3428–3432, after both have finished.

Old:

```ts
		expect(marker.content.chains).toEqual([
			{ repo: "example-org/repo", phase: "moved-out", id: 11 },
			{ repo: "example-org/other", phase: "moved-out", id: 12 }
		]);
```

New: removed.

### `tests/scrub-actions.test.vitest.mts:3424–3425`

Comment follows the behaviour.

Old:

```ts
		// The rebuilt write landed with the CURRENT sha (the fresh one, not the stale m0 the
		// first attempt carried) and both moves — the stale content never overwrote B's phase.
```

New:

```ts
		// The second write carries the CURRENT sha (the one A's write left, not the stale m0)
		// and both moves.
```

### `tests/scrub-store.test.vitest.mts:984`

Root commands change only the state file.

Old:

```ts
describe("root waive updates the holding marker on the walked→restored transition (round-2 item 2)", () => {
```

New:

```ts
describe("root waive leaves the holding marker to the broker (#384)", () => {
```

### `tests/scrub-store.test.vitest.mts:1027`

The same.

Old:

```ts
	it("waives a recorded 403, and only rewrites the marker when the phase actually moves", async () => {
```

New:

```ts
	it("waives a recorded 403, and never writes the marker", async () => {
```

### `tests/scrub-store.test.vitest.mts:1040–1041`

The same.

Old:

```ts
		// The second waive completes the restore: the phase moves to restored, and the
		// marker's own phase entry moves with the store's (design #291 §4a).
```

New:

```ts
		// The second waive completes the restore: the phase moves to restored in the store.
		// The broker brings the marker up to date.
```

### `tests/scrub-store.test.vitest.mts:1047–1054`

`waive` no longer writes the marker.

Old:

```ts
		expect(markerWrites).toHaveLength(1);
		const [content, sha] = markerWrites[0]!;
		expect(sha).toBeUndefined(); // the default deps never read a marker: no sha to replace
		expect(content).toEqual({
			scrubId: "scrub-1",
			tokenHash: "h",
			chains: [{ repo: "example-org/repo", phase: "restored", id: 11 }]
		});
```

New:

```ts
		expect(markerWrites).toHaveLength(0);
```

### `tests/scrub-store.test.vitest.mts:1057–1179` (123 lines, removed)

Three tests of `waive`'s own marker write: through the marker's sha, from a fresh store read, and with a retry after a 409. Line 1180 (blank) goes with them for the formatter and isn't counted.

First and last line:

```ts
	it("rewrites an existing marker's phase entry through its sha", async () => {
	});
```

Covered now by: `scrub-marker` tests 28 (sha and user), 29 and 18 (fresh state), and 11 (409).

### `tests/scrub-store.test.vitest.mts:1181`

The marker write that threw is gone.

Old:

```ts
	it("the audit row is written even when the marker write throws (round-3 item 2)", async () => {
```

New:

```ts
	it("the audit rows of both waives are written (round-3 item 2)", async () => {
```

### `tests/scrub-store.test.vitest.mts:1188–1191`

The same. The formatter wants no comma after the last entry.

Old:

```ts
			audit: (e: Record<string, unknown>) => audits.push(e),
			holdingMarkerWrite: async () => {
				throw Object.assign(new Error("409 conflict"), { status: 409 });
			}
```

New:

```ts
			audit: (e: Record<string, unknown>) => audits.push(e)
```

### `tests/scrub-store.test.vitest.mts:1193–1194`

The same.

Old:

```ts
		// Both labels must be waived for the phase move that reaches the marker write; the
		// write throws, and the audit rows of BOTH waives stand.
```

New:

```ts
		// The second waive completes the restore; the audit rows of BOTH waives stand.
```

### `tests/scrub-store.test.vitest.mts:1196–1198`

A saved `waive` can't fail on the marker any more (#363). The audit assertions at 1199–1202 stay.

Old:

```ts
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, dd as never)).rejects.toThrow(
			/409 conflict/
		);
```

New:

```ts
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, dd as never)).resolves.toBe(0);
```

### `tests/scrub-store.test.vitest.mts:1205–1218` (14 lines, removed)

One test: `waive` leaves another scrub's marker alone. `waive` doesn't touch any marker now. Line 1204 (blank) goes with it and isn't counted.

First and last line:

```ts
	it("leaves the marker alone when it is not this scrub's", async () => {
	});
```

Covered now by: `scrub-marker` test 9 (someone else's marker is never written or deleted).

### `tests/scrub-root-credential.test.vitest.mts:18`

Comment (17–18) listing the root commands that read GitHub: `waive` no longer does.

Old:

```ts
 * --after-batch, waive) get the scrub PAT with both secret backends (#351). They run
```

New:

```ts
 * --after-batch) get the scrub PAT with both secret backends (#351). They run
```

### `tests/scrub-root-credential.test.vitest.mts:221`

`waive` makes no GitHub call.

Old:

```ts
	it("waive that completes the restore saves its change AND updates the marker", async () => {
```

New:

```ts
	it("waive that completes the restore saves its change and needs no credential", async () => {
```

### `tests/scrub-root-credential.test.vitest.mts:229–230`

The same.

Old:

```ts
		expect(fake.writeMarker).toHaveBeenCalledTimes(1);
		expect(fake.auths).toContain(TOKEN);
```

New:

```ts
		expect(fake.writeMarker).not.toHaveBeenCalled();
		expect(fake.auths).toEqual([]);
```

## Step 3: the `manual.md` queue

No existing line changes.
