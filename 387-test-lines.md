**Superseded by the page sent to General Dec 28: `387-test-lines-sent.md` (from the diff of 0ad73940).**

# #387: existing test lines that change

Goes with `387.md`. Old text and line numbers are from ccfeb86, for the last section from #406 at e76c4e7. 10 old lines on the base in 8 places, 4 in #406's file. No test is removed. All of it belongs to build step 2. Nothing has been run.

## What stops being checked

| # | Place | Stops being checked |
| --- | --- | --- |
| 1 | scrub-reservations 134-135 | Nothing. The helper sent `scrubId` and `budgets` with a delete, which ignores them |
| 2 | scrub-open 149 | Nothing. The helper passed the reserve's `repo` and `continuation` on to `session_open` |
| 3 | scrub-delete 195-196 | Nothing. The helper passed `owner`, `repo` and `packages` on to `repo_delete` and `npm_ack` |
| 4 | scrub-actions 1130 | That `session_status` answers when a token is sent. It takes none and is refused with one (test 3) |
| 5 | scrub-actions 3247 | Nothing. The eight calls are only there for their sections. With the token they would be refused before those |
| 6 | scrub-open 498 | That a refusal for a missing `session` also names `reservationId`, which was there |
| 7 | scrub-batch 872 | The words "the repo name is not owner/repo (a/b/c)". The refusal itself, the item's number and that nothing is reserved are still checked |
| 8 | scrub-walk 953 | That `relink state` ignores a `value`. Test 8 checks that it is refused |
| 9 | #406, scrub-help-arguments 256, 261, 406, 420 | That `handle` itself never goes through the keys of a call. The check has to. For the handlers it is still checked |

## On the base

### 1. scrub-reservations 134-135

```ts
		scrubId: "scrub-1",
		budgets: { transfersOut: 10 },
```

becomes

```ts
		...(over.kind === undefined ? { scrubId: "scrub-1", budgets: { transfersOut: 10 } } : {}),
```

Used with `kind: "delete"` at 926, 951, 973, 994, 1018, 1047, 1083, 1108 and 1119. Those lines stay.

### 2. scrub-open 149

```ts
		return openArgs({ reservationId: id, ...over });
```

becomes

```ts
		return openArgs({ reservationId: id });
```

The five calls with arguments (486, 564, 661, 725, 743) pass only `repo` or `continuation`, which belong to the reserve.

### 3. scrub-delete 195-196

```ts
			scrubToken: "tok-1",
			...over
```

becomes

```ts
			scrubToken: "tok-1"
```

The calls with arguments (392, 1254, 1269, 1280, 1301, 1316) pass only `owner`, `repo` or `packages`.

### 4. scrub-actions 1130

```ts
		const out = (await h.call(actionArgs({ action: "session_status" }))) as { chains?: unknown };
```

becomes

```ts
		const out = (await h.call({ action: "session_status" })) as { chains?: unknown };
```

### 5. scrub-actions 3247

```ts
		for (let i = 0; i < 8; i++) h.call(actionArgs({ action: "session_status" })); // eight no-op sections queued
```

becomes

```ts
		for (let i = 0; i < 8; i++) h.call({ action: "session_status" }); // eight no-op sections queued
```

### 6. scrub-open 498

```ts
		await expect(h.call(withoutSession, h.caller)).rejects.toThrow(/needs "reservationId", "session"/);
```

becomes

```ts
		await expect(h.call(withoutSession, h.caller)).rejects.toThrow(/needs "session"/);
```

scrub-router 323-325 send no arguments at all and keep their text.

### 7. scrub-batch 872

```ts
		).rejects.toThrow(/item 1: the repo name is not owner\/repo \(a\/b\/c\) — nothing was reserved/);
```

becomes

```ts
		).rejects.toThrow(/item 1: "repo" must be a repo name without the owner\. Nothing was reserved/);
```

### 8. scrub-walk 953

```ts
		await expect(h.call(actionArgs({ action: "relink", original: 5, field: "state", value: "closed" }))).rejects.toThrow(
```

becomes

```ts
		await expect(h.call(actionArgs({ action: "relink", original: 5, field: "state" }))).rejects.toThrow(
```

## In #406's `tests/scrub-help-arguments.test.vitest.mts`

The recording proxy now wraps the checked arguments and goes to `run`. The assertion that no handler goes through the keys, and the comparison in both directions, stay as they are.

### 256

```ts
async function run(chain: Variant["chain"], args: Json, prepare: Json[] = []): Promise<Error | undefined> {
```

becomes

```ts
async function run(chain: Variant["chain"], args: Json, prepare: Json[] = [], watch?: (args: Json) => Json): Promise<Error | undefined> {
```

### 261

```ts
		await h.call(args);
```

becomes

```ts
		if (watch) {
			const checked = checkCall(args);
			if (!checked.ok) throw new Error(checked.text);
			await h.service.run({ ...checked.call, args: watch(checked.call.args as Json) } as ScrubCall, { user: "repo", connection: "c1a2b3c4d5e6f7a8" });
		} else await h.call(args);
```

### 406

The body of the proxy is also indented one step further, and the call `h.service.run(…)` is wrapped.

```ts
	const proxy = new Proxy(args, {
```

becomes

```ts
	const watch = (checked: Json): Json => new Proxy(checked, {
```

### 420

```ts
	await run(variant.prepare || variant.chain !== "none" ? variant.chain : "created", proxy, variant.prepare);
```

becomes

```ts
	await run(variant.prepare || variant.chain !== "none" ? variant.chain : "created", args, variant.prepare, watch);
```

A new import line comes with it: `import { checkCall, type ScrubCall } from "../src/core/verbs/scrub/check.ts";`

## A refusal never repeats a value (added Dec 27, 2026)

Line numbers are 517 `e352053f`. By reading; a run may show more. The refusal itself and what it costs are still checked in each.

| Place | Old | New |
| --- | --- | --- |
| scrub-delete 1318, scrub-open 392 | `/no pending reservation with id nope/` | `/no pending reservation with this id/` |
| scrub-open 759 | `/no unfinished chain of scrub scrub-1/` | `/no unfinished chain of this scrub/` |
| scrub-reservations 1158 | `/no repo at example-org\/missing/` | `/no repo at the "owner" and "repo" given/` |
| scrub-reservations 1198 | `/budget "madeUp" is not one of this broker's scrub budgets/` | `/"budgets" has a name that is not one of this broker's scrub budgets/` |
| scrub-reservations, the next `rejects` in the same test | `/sum to 10001, over scrub\.maxOps/` | `/sum is over scrub\.maxOps/` |
| scrub-walk 449 | `/no in-holding issue.*3/` | `/no in-holding issue of this chain has this "originalNumber"/` |

## Four more lines, waiting for the owner's yes (commit b6ac30a9)

Line numbers are the branch's. In each, the refusal and what it costs are still checked; what stops being checked is that the refusal shows the value that was sent.

### scrub-actions 3193, in "names the chain's repo when several are live, and refuses a match that is not exact"

Call: `session_close` with `repo: "nowhere/repo"`, two live chains.

```ts
			/no live session of yours in a chain at nowhere\/repo/
```

becomes

```ts
			/no live session of yours in a chain at the "repo" given/
```

### scrub-walk 926, 930, 934, in "issue_type must exist in the org; labels and the milestone must exist in the repo"

```ts
			/the org has no issue type "mystery"/
			/the repo has no label\(s\) gone/
			/the repo has no milestone "v9"/
```

become

```ts
			/the org has no issue type of the name in "value"/
			/"value" entry 1 is not a label of the repo/
			/the repo has no milestone of the title in "value"/
```

### scrub-reservations 1310, in "refuses a wrong id, a wrong token and another agent, without clearing the slot" (describe "cancel"), also waiting for the owner's yes

It is the branch's last commit, on its own. The refusal, and that the reservation stays, are still checked.

```ts
		await expect(h.call({ action: "cancel", reservationId: "nope", scrubToken: "tok-1" }, h.caller)).rejects.toThrow(
			/no pending reservation with id nope/
		);
```

becomes

```ts
		await expect(h.call({ action: "cancel", reservationId: "nope", scrubToken: "tok-1" }, h.caller)).rejects.toThrow(
			/no pending reservation with this id/
		);
```

### scrub-argument-list 45, in the `table` of "%s accepts its form and nothing else" (describe "the builders of the argument list") (not on `next` yet, so it needs no yes)

It is in the commit `b3609071` with the fix. `"012 345"` moves from the accepted codes to the refused ones: a code is six digits, which is also all `verifyCode` takes.

```ts
	["code", code(), ["123456", "012 345", 12345, 0], [...WRONG, -1, 1_000_000, 1.5, true, ["123456"]]],
```

becomes

```ts
	["code", code(), ["123456", 12345, 0], [...WRONG, "012 345", -1, 1_000_000, 1.5, true, ["123456"]]],
```


## The calls take only their action's arguments (added Dec 28, 2026, waiting for the owner's yes)

15 old lines that `next` has, in 11 files. They are one commit, `405fe61b`. Line numbers are before the change. No test is removed.

### A helper or a call sends what the action doesn't take

The check refuses a call with an argument its action doesn't take, so these rows would be refused before what they are about. The expected values stay.

`tests/helpers/scrub-advance-open-harness.mts` 137 (the reserve's own arguments were passed on to `session_open`):

```ts
		return openArgs({ reservationId: id, ...over });
```

becomes

```ts
		return openArgs({ reservationId: id });
```

`tests/helpers/scrub-restore-harness.mts` 320 (the helper added a token to `session_status`, which takes none):

```ts
	const call = async (args: Record<string, unknown>) => (await service.handle({ scrubToken: "tok-1", ...args }, caller)).result;
```

becomes

```ts
	const call = async (args: Record<string, unknown>) =>
		(await service.handle(args.action === "session_status" ? args : { scrubToken: "tok-1", ...args }, caller)).result;
```

`tests/scrub-one-action.test.vitest.mts` 326 (the same, for `session_status` and `pending`):

```ts
		service.handle({ scrubToken: "tok-1", ...args }, who).then((o) => o.result);
```

becomes

```ts
		service
			.handle(args.action === "session_status" || args.action === "pending" ? args : { scrubToken: "tok-1", ...args }, who)
			.then((o) => o.result);
```

`tests/scrub-one-action.test.vitest.mts` 420 (`relink` of labels takes a list of names; a single text is refused before the in-flight check the rows are about):

```ts
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: "bug" }),
```

becomes

```ts
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: ["bug"] }),
```

`tests/scrub-phases.test.vitest.mts` 49 (`body` is no field of `relink`; `state` is one and takes no value):

```ts
	relink: { args: { original: 1, field: "body" } },
```

becomes

```ts
	relink: { args: { original: 1, field: "state" } },
```

`tests/scrub-advance-batch-open.test.vitest.mts` 58 (`settings_snapshot` takes no `session`):

```ts
		await expect(h.call({ action: "settings_snapshot", session: "sess-1", scrubToken: "tok-1" })).resolves.toBeDefined();
```

becomes

```ts
		await expect(h.call({ action: "settings_snapshot", scrubToken: "tok-1" })).resolves.toBeDefined();
```

`tests/scrub-marker.test.vitest.mts` 529 and 759 (`session_status` takes nothing):

```ts
		const status = (await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" })) as {
		await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" });
```

becomes

```ts
		const status = (await h.call({ action: "session_status" })) as {
		await h.call({ action: "session_status" });
```

`tests/scrub-save-again.test.vitest.mts` 143 (`repo_delete` takes no `owner` or `repo`):

```ts
			return call({ action: "repo_delete", reservationId, otp: "123456", owner: "example-org", repo: "repo", session: "sess-1" });
```

becomes

```ts
			return call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1" });
```

### A refusal no longer repeats what was sent

`tests/scrub-reservations.test.vitest.mts` 900: the name is shown only when the store holds it, so a 404 for a name nothing holds names the two arguments.

```ts
			/scrub reserve: no repo at example-org\/repo \(or the scrub credential cannot see it\)/
```

becomes

```ts
			/scrub reserve: no repo at the "owner" and "repo" given \(or the scrub credential cannot see it\)/
```

`tests/scrub-npm-ack-names.test.vitest.mts` 100-101: a refused package name is given by its place. Quoting and escaping of names is no longer part of this refusal; quoting of a stored name is still checked at line 72.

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

### A consuming call without a code is refused by the check

The check asks for a missing `otp` before anything is read, so the gate's "one-time code" words are no longer reached through scrub.

`tests/scrub-start-read.test.vitest.mts` 345, "survives, and doesn't run without a code":

```ts
		).rejects.toThrow(/one-time code/);
```

becomes

```ts
		).rejects.toThrow(/needs "otp"/);
```

`tests/scrub-start-link.test.vitest.mts` 133 and 148. The row is about a state that can't be saved, so the call sends a code to get that far; after the lock is gone the same wrong code reaches the gate, which shows that the reservation is still there to be tried.

```ts
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1" };
		await expect(call(wiring, open)).rejects.toThrow(/one-time code/);
```

becomes

```ts
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1", otp: "000000" };
		await expect(call(wiring, open)).rejects.toThrow(/was not accepted/);
```
