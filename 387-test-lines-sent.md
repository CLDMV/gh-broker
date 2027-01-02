# #387: existing test lines that change

58 old lines in 38 places, in 17 files that are on `next`. They come from the diff of `0ad73940`, with the line numbers from before the change. No test is removed.

#387 makes the broker check every scrub call against one list of arguments before anything else happens. An argument the action doesn't take is refused, a missing one is named, and a refusal no longer repeats what the caller sent.

## The four kinds of change

| Kind | Where | What stops being checked |
| --- | --- | --- |
| A test or helper sent an argument the action doesn't take, and now leaves it out | `scrub-advance-open-harness`, `scrub-restore-harness`, `scrub-advance-batch-open`, `scrub-marker`, `scrub-one-action`, `scrub-phases`, `scrub-save-again`; `scrub-actions` 1135 and 3173, `scrub-delete` 198, `scrub-open` 150, `scrub-reservations` 135, `scrub-walk` 964 | That such an extra argument is ignored. It is refused now, and new tests check that |
| A refusal names the argument instead of repeating its value | `scrub-actions` 3193, `scrub-batch`, `scrub-delete` 1318, `scrub-npm-ack-names`, `scrub-open` 392 and 759, `scrub-reservations` 901, 1158, 1199, 1203 and 1313, `scrub-walk` 449, 924, 928 and 932 | That the refusal shows the value. That it is refused, and that nothing changes, is still checked. In `scrub-npm-ack-names` the quoting of a refused package name is no longer checked; that of a stored one still is |
| A missing argument is refused earlier, in other words | `scrub-open` 499, `scrub-start-read` 345, `scrub-start-link` 133 and 148 | The old wording. `scrub-start-link` now sends a wrong code, so it still reaches the code check |
| The test that records which arguments an action reads | `scrub-help-arguments` | That the entry point itself never goes through the keys of a call. The new check has to. For the actions it is still checked |

## Results

At `0ad73940` or an earlier commit that differs from it only in tests: all nine groups of targeted tests passed, the new tests failed on the old code as they should, and every fault put in on purpose was caught. The full suite runs in CI once it is pushed.

## Every line, before and after

### `tests/helpers/scrub-advance-open-harness.mts`

**Line 137**, in 

```ts
		return openArgs({ reservationId: id, ...over });
```

becomes

```ts
		return openArgs({ reservationId: id });
```

### `tests/helpers/scrub-restore-harness.mts`

**Line 320**, in const snapshot = (): ChainSnapshot => (

```ts
	const call = async (args: Record<string, unknown>) => (await service.handle({ scrubToken: "tok-1", ...args }, caller)).result;
```

becomes

```ts
	const call = async (args: Record<string, unknown>) =>
		(await service.handle(args.action === "session_status" ? args : { scrubToken: "tok-1", ...args }, caller)).result;
```

### `tests/scrub-actions.test.vitest.mts`

**Line 1135**, in "a halted chain refuses every action but session_status, naming the reason", async () =>

```ts
		const out = (await h.call(actionArgs({ action: "session_status" }))) as { chains?: unknown };
```

becomes

```ts
		const out = (await h.call({ action: "session_status" })) as { chains?: unknown };
```

**Line 3173**, in "a close whose session another close stamped mid-call refuses in the mutex (round-8 M4)", async () =>

```ts
		for (let i = 0; i < 8; i++) h.call(actionArgs({ action: "session_status" })); // eight no-op sections queued
```

becomes

```ts
		for (let i = 0; i < 8; i++) h.call({ action: "session_status" }); // eight no-op sections queued
```

**Line 3193**, in "names the chain's repo when several are live, and refuses a match that is not exact", async () =>

```ts
			/no live session of yours in a chain at nowhere\/repo/
```

becomes

```ts
			/no live session of yours in a chain at the "repo" given/
```

### `tests/scrub-advance-batch-open.test.vitest.mts`

**Line 58**, in "takes the snapshot after a batch open whose read failed", async () =>

```ts
		await expect(h.call({ action: "settings_snapshot", session: "sess-1", scrubToken: "tok-1" })).resolves.toBeDefined();
```

becomes

```ts
		await expect(h.call({ action: "settings_snapshot", scrubToken: "tok-1" })).resolves.toBeDefined();
```

### `tests/scrub-batch.test.vitest.mts`

**Line 874**, in "a malformed grant item name is refused at the reserve and the parse (SF9)", async () =>

```ts
		).rejects.toThrow(/item 1: the repo name is not owner\/repo \(a\/b\/c\) — nothing was reserved/);
```

becomes

```ts
		).rejects.toThrow(/item 1: "repo" must be a repo name without the owner\. Nothing was reserved/);
```

### `tests/scrub-delete.test.vitest.mts`

**Line 198**, in function harness(seedChain: Record<string, unknown> | Array<Record<string, unknown>> = chainFixture())

```ts
			scrubToken: "tok-1",
			...over
```

becomes

```ts
			scrubToken: "tok-1"
```

**Line 1318**, in "refuses an ack outside the moved-out phase, a second ack, and a wrong kind", async () =>

```ts
		await expect(h3.call({ ...openArgs, reservationId: "nope" })).rejects.toThrow(/no pending reservation with id nope/);
```

becomes

```ts
		await expect(h3.call({ ...openArgs, reservationId: "nope" })).rejects.toThrow(/no pending reservation with this id/);
```

### `tests/scrub-help-arguments.test.vitest.mts`

**Line 39**, in 

```ts
// nothing here before
```

becomes

```ts
import { checkCall, type ScrubCall } from "../src/core/verbs/scrub/check.ts";
```

**Line 257**, in async function run(chain: Variant["chain"], args: Json, prepare: Json[] = []): Promise<Error | undefined>

```ts
async function run(chain: Variant["chain"], args: Json, prepare: Json[] = []): Promise<Error | undefined> {
```

becomes

```ts
async function run(chain: Variant["chain"], args: Json, prepare: Json[] = [], watch?: (args: Json) => Json): Promise<Error | undefined> {
```

**Line 262**, in async function run(chain: Variant["chain"], args: Json, prepare: Json[] = []): Promise<Error | undefined>

```ts
		await h.call(args);
```

becomes

```ts
		if (watch) {
			const checked = checkCall(args);
			if (!checked.ok) throw new Error(checked.text);
			await h.service.run({ ...checked.call, args: watch(checked.call.args as Json) } as ScrubCall, {
				user: "repo",
				connection: "c1a2b3c4d5e6f7a8"
			});
		} else await h.call(args);
```

**Line 407**, in async function readsOf(variant: Variant, args: Json): Promise<Set<string>>

```ts
	const proxy = new Proxy(args, {
		get(target, key, receiver) {
			if (typeof key === "string") read.add(key);
			return Reflect.get(target, key, receiver);
		},
		has(target, key) {
			if (typeof key === "string") read.add(key);
			return Reflect.has(target, key);
		},
		ownKeys(target) {
			read.add("*"); // enumerating the arguments would read every key, so it fails the suite outright
			return Reflect.ownKeys(target);
		}
	});
	await run(variant.prepare || variant.chain !== "none" ? variant.chain : "created", proxy, variant.prepare);
```

becomes

```ts
	const watch = (checked: Json): Json =>
		new Proxy(checked, {
			get(target, key, receiver) {
				if (typeof key === "string") read.add(key);
				return Reflect.get(target, key, receiver);
			},
			has(target, key) {
				if (typeof key === "string") read.add(key);
				return Reflect.has(target, key);
			},
			ownKeys(target) {
				read.add("*"); // enumerating the arguments would read every key, so it fails the suite outright
				return Reflect.ownKeys(target);
			}
		});
	await run(variant.prepare || variant.chain !== "none" ? variant.chain : "created", args, variant.prepare, watch);
```

### `tests/scrub-marker.test.vitest.mts`

**Line 529**, in "11: a 403 gets no second attempt, actions wait for the pause, and session_status says behind with the reason"

```ts
		const status = (await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" })) as {
```

becomes

```ts
		const status = (await h.call({ action: "session_status" })) as {
```

**Line 759**, in "15: after lock-clear a later action doesn't bring the marker back", async () =>

```ts
		await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" });
```

becomes

```ts
		await h.call({ action: "session_status" });
```

### `tests/scrub-npm-ack-names.test.vitest.mts`

**Line 100**, in "is quoted, with a line break escaped", async () =>

```ts
	it("is quoted, with a line break escaped", async () => {
		await expect(reserve(setup(), ["ok", "Bad\nName", "Other"])).rejects.toThrow('(bad: "Bad\\nName", "Other")');
```

becomes

```ts
	it("is refused by its place, and not repeated", async () => {
		const refused = reserve(setup(), ["ok", "Bad\nName", "Other"]);
		await expect(refused).rejects.toThrow(/"packages" entry 2 must be a name/);
		await expect(refused).rejects.not.toThrow(/Bad|Other/);
```

### `tests/scrub-one-action.test.vitest.mts`

**Line 326**, in function harness(seed: ScrubState)

```ts
		service.handle({ scrubToken: "tok-1", ...args }, who).then((o) => o.result);
```

becomes

```ts
		service
			.handle(args.action === "session_status" || args.action === "pending" ? args : { scrubToken: "tok-1", ...args }, who)
			.then((o) => o.result);
```

**Line 420**, in const TABLE: Record<string, Row> =

```ts
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: "bug" }),
```

becomes

```ts
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: ["bug"] }),
```

### `tests/scrub-open.test.vitest.mts`

**Line 150**, in function harness()

```ts
		return openArgs({ reservationId: id, ...over });
```

becomes

```ts
		return openArgs({ reservationId: id });
```

**Line 392**, in "a wrong reservation id is refused without voiding", async () =>

```ts
		await expect(h.call({ ...args, reservationId: "nope" }, h.caller)).rejects.toThrow(/no pending reservation with id nope/);
```

becomes

```ts
		await expect(h.call({ ...args, reservationId: "nope" }, h.caller)).rejects.toThrow(/no pending reservation with this id/);
```

**Line 499**, in "the session name is part of the binding: missing, wrong or case-differing refuses", async () =>

```ts
		await expect(h.call(withoutSession, h.caller)).rejects.toThrow(/needs "reservationId", "session"/);
```

becomes

```ts
		await expect(h.call(withoutSession, h.caller)).rejects.toThrow(/needs "session"/);
```

**Line 759**, in "a continuation with no chain of its scrub is refused at reserve, and reserves nothing", async () =>

```ts
		await expect(h.call(h.reserveArgs({ continuation: true }), h.caller)).rejects.toThrow(/no unfinished chain of scrub scrub-1/);
```

becomes

```ts
		await expect(h.call(h.reserveArgs({ continuation: true }), h.caller)).rejects.toThrow(/no unfinished chain of this scrub/);
```

### `tests/scrub-phases.test.vitest.mts`

**Line 49**, in const CALLS: Partial<Record<string, { args: Record<string, unknown>; fresh?: boolean }>> =

```ts
	relink: { args: { original: 1, field: "body" } },
```

becomes

```ts
	relink: { args: { original: 1, field: "state" } },
```

### `tests/scrub-reservations.test.vitest.mts`

**Line 135**, in function harness()

```ts
		scrubId: "scrub-1",
		budgets: { transfersOut: 10 },
```

becomes

```ts
		...(over.kind === undefined ? { scrubId: "scrub-1", budgets: { transfersOut: 10 } } : {}),
```

**Line 901**, in "a real 404 through repoIdentity refuses the reserve (round-3 item 9)", async () =>

```ts
			/scrub reserve: no repo at example-org\/repo \(or the scrub credential cannot see it\)/
```

becomes

```ts
			/scrub reserve: no repo at the "owner" and "repo" given \(or the scrub credential cannot see it\)/
```

**Line 1158**, in "refuses a rename redirect and a missing repo", async () =>

```ts
		await expect(h.call(h.reserveArgs({ repo: "missing" }), h.caller)).rejects.toThrow(/no repo at example-org\/missing/);
```

becomes

```ts
		await expect(h.call(h.reserveArgs({ repo: "missing" }), h.caller)).rejects.toThrow(/no repo at the "owner" and "repo" given/);
```

**Line 1199**, in "refuses budgets over maxOps, malformed budgets, and names outside the \u00a74 vocabulary", async () =>

```ts
			/budget "madeUp" is not one of this broker's scrub budgets/
		);
		await expect(h.call(h.reserveArgs({ budgets: { transfersOut: 10_001 } }), h.caller)).rejects.toThrow(
			/sum to 10001, over scrub\.maxOps/
```

becomes

```ts
			/"budgets" has a name that is not one of this broker's scrub budgets/
```

**Line 1203**, in "refuses budgets over maxOps, malformed budgets, and names outside the \u00a74 vocabulary", async () =>

```ts
// nothing here before
```

becomes

```ts
		await expect(h.call(h.reserveArgs({ budgets: { transfersOut: 10_001 } }), h.caller)).rejects.toThrow(/sum is over scrub\.maxOps/);
```

**Line 1313**, in "refuses a wrong id, a wrong token and another agent, without clearing the slot", async () =>

```ts
			/no pending reservation with id nope/
```

becomes

```ts
			/no pending reservation with this id/
```

### `tests/scrub-save-again.test.vitest.mts`

**Line 143**, in const remove: Row =

```ts
			return call({ action: "repo_delete", reservationId, otp: "123456", owner: "example-org", repo: "repo", session: "sess-1" });
```

becomes

```ts
			return call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1" });
```

### `tests/scrub-start-link.test.vitest.mts`

**Line 133**, in async function reserved(w: ReturnType<typeof world>)

```ts
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1" };
```

becomes

```ts
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1", otp: "000000" };
```

**Line 148**, in "stays, and says to send the code again, while another process holds the state's lock", async () =>

```ts
		await expect(call(wiring, open)).rejects.toThrow(/one-time code/);
```

becomes

```ts
		await expect(call(wiring, open)).rejects.toThrow(/was not accepted/);
```

### `tests/scrub-start-read.test.vitest.mts`

**Line 345**, in "survives, and doesn't run without a code", async () =>

```ts
		).rejects.toThrow(/one-time code/);
```

becomes

```ts
		).rejects.toThrow(/needs "otp"/);
```

### `tests/scrub-walk.test.vitest.mts`

**Line 449**, in "refuses an issue that is not in holding, or not next in the walk", async () =>

```ts
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 3 }))).rejects.toThrow(/no in-holding issue.*3/);
```

becomes

```ts
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 3 }))).rejects.toThrow(
			/no in-holding issue of this chain has this "originalNumber"/
		);
```

**Line 924**, in "issue_type must exist in the org; labels and the milestone must exist in the repo", async () =>

```ts
			/the org has no issue type "mystery"/
```

becomes

```ts
			/the org has no issue type of the name in "value"/
```

**Line 928**, in "issue_type must exist in the org; labels and the milestone must exist in the repo", async () =>

```ts
			/the repo has no label\(s\) gone/
```

becomes

```ts
			/"value" entry 1 is not a label of the repo/
```

**Line 932**, in "issue_type must exist in the org; labels and the milestone must exist in the repo", async () =>

```ts
			/the repo has no milestone "v9"/
```

becomes

```ts
			/the repo has no milestone of the title in "value"/
```

**Line 964**, in "refuses an issue whose landing is not recorded", async () =>

```ts
		await expect(h.call(actionArgs({ action: "relink", original: 5, field: "state", value: "closed" }))).rejects.toThrow(
			/landing is not recorded/
		);
```

becomes

```ts
		await expect(h.call(actionArgs({ action: "relink", original: 5, field: "state" }))).rejects.toThrow(/landing is not recorded/);
```
