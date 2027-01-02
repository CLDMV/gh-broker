# Row 1, commit (b2): what changes, and which existing test lines

Goes with [base-brief.md](base-brief.md). Line numbers are 517 `e352053f`; the text counts, not the number. Commit (a) changes no existing line. Commit (b1), which only compares more, needs one: number 7.

## The two changes

**3.1: a failed read before the code no longer ends an approval.** Today, when GitHub doesn't answer while an approval is being used, the approval is thrown away, although nobody looked at the code. *Example:* you have read the text for opening the scrub of `example-org/repo` and give a code. GitHub answers the count of issues with an error 502. Today: the approval is void, there is a pause, the agent has to ask again, and you read the same text a second time. Then: the call says what couldn't be read, the approval stays, and the agent sends the call again. The code wasn't checked, so it can still be used while it is valid; after that you give a new one for the same text. `repo_delete` already does this for nearly every failed read; the one exception, asking GitHub about an issue that is still being moved, goes the same way now. *What could go wrong:* the approval keeps its place until its time is up (15 minutes) or it is cancelled, so another one has to wait. The agent can repeat the call as often as it likes meanwhile, which costs requests but gets it nothing: without a complete answer nothing happens, and a complete answer is compared with what you approved. With commit (b1), which goes in first, that is everything the text said: the repo, what would be lost, whether it is public, where the scrub stands, npm, pull requests. The call stops at the first read that fails. If the call had already compared something and found it new, more or different, the approval is void; otherwise the next call reads everything again, and finds it before the code counts. If there is only less to lose, for example because a pull request was merged, it stays.

**3.2: what can't be read at a delete from a list no longer stops that repo.** With a batch you approve several repos with one code, and the agent then takes them one by one. *Example:* at the third of ten repos GitHub gives the list of secrets incompletely. Today: that repo is dropped from the list and its scrub is halted. Only root can lift that, with `sudo gh-broker scrub resume example-org/repo --after-batch`, and then the repo needs its own approval. Then: nothing is deleted, the repo stays on the list, and the agent tries again. *What could go wrong:* if something never becomes readable, the agent tries until the list's time is up. The repo isn't deleted, but nobody is made to look, as a halt would do; the refusal names each time what is missing. Whatever really changed still drops the repo and halts it.

My recommendation is yes to both. Neither lets anything through that is refused today.

*One thing works against you a little:* a delete can no longer be asked for while the environments in the saved settings couldn't be read. Today that is only noticed later.

## The lines

Seven tests in five files. In five an expected value changes, in the sixth only its title, and the seventh gets one added line. The checks that no code was used, that nothing was deleted, and which text appears all stay.

### 1. `tests/scrub-open.test.vitest.mts`, 423 to 431 (3.1)

```diff
-	it("a walk-capped destruction read refuses and voids the open consume (should-fix 2)", async () => {
+	it("a walk-capped destruction read refuses the open consume and leaves the reservation (should-fix 2)", async () => {
```
```diff
-		// so the code is not spent and the reservation voids.
+		// so the code is not spent. The reservation stays: nothing is known to have changed.
```
```diff
 		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the cap check runs before the code
-		expect(h.readState().reservation).toBeNull();
+		expect(h.readState().reservation).toMatchObject({ id: args.reservationId });
```

### 2. The same file, 469 to 491 (3.1)

```diff
-	it("maxNumber is the broker's own read; a failed read voids after the code is spent", async () => {
+	it("maxNumber is the broker's own read; a failed read leaves the reservation, its code not checked", async () => {
```
```diff
-		// A failed maxNumber read: the code was already spent (it ran first), and the
-		// reservation voids. Past the first consume's cooldown — and past the first
+		// A failed maxNumber read comes before the code, so the reservation stays.
+		// Past the first consume's cooldown — and past the first
```
```diff
-		expect(h.readState().reservation).toBeNull();
+		expect(h.readState().reservation).toMatchObject({ id: args2.reservationId });
```

The old title and comment are wrong already: the read comes before the code.

### 3. `tests/scrub-delete.test.vitest.mts`, 1268 to 1276 (3.1)

```diff
-	it("an npm_ack consume refuses a walk-capped destruction read before the code, and voids", async () => {
+	it("an npm_ack consume refuses a walk-capped destruction read before the code, and leaves the reservation", async () => {
```
```diff
-		// so the code is not spent and the reservation voids.
+		// so the code is not spent. The reservation stays: nothing is known to have changed.
```
```diff
 		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the cap check runs before the code
-		expect(h.readState().reservation).toBeNull();
+		expect(h.readState().reservation).toMatchObject({ id: args.reservationId });
```

The test right after it, with a set that really grew, keeps its `toBeNull()`.

### 4. `tests/scrub-batch.test.vitest.mts`, 790 (3.1)

```diff
-		expect(h.readState().reservation).toBeNull(); // voided
+		expect(h.readState().reservation).toMatchObject({ id: reservationId }); // still pending
```

### 5. The same file, 2112 (3.2)

```diff
-		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
+		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
```

In the test "a walk-capped destruction read refuses the draw (should-fix 2)". The same line in "the draw re-runs the coverage proof before the CAS (M5)" stays: there the list is complete and lacks the repo.

### 6. `tests/scrub-unknown-refusals.test.vitest.mts`, 134 (3.2), title only

```diff
-	])("a delete draw refuses %s, drops the item and deletes nothing", async (_what, live, text) => {
+	])("a delete draw refuses %s, leaves the item ready and deletes nothing", async (_what, live, text) => {
```

### 7. `tests/scrub-one-action.test.vitest.mts`, 1576 (from commit (b1), neither 3.1 nor 3.2)

In "a save goes to the chain found, whatever id the approval carries (#440) > npm_ack". The approval names repo id 99, and GitHub's stand-in answered 11. An npm acknowledgement now also compares the repo's id and name before the code counts, so the stand-in has to answer 99, as in the two tests after it. What the test checks stays.

```diff
 		const h = harness(on(chainOf(), { reservation: { ...ackReservation(), repoId: 99 } as never })());
+		elsewhere(h);
 		await h.call(ackArgs);
 		expect(h.chain().npmAck).not.toBeNull();
```

## How sure this is

Run in pods on Dec 27 (commit 15dacf5b; five of the parts one commit earlier, which differs in one new test only): with these seven changes all of row 1's own parts and the other scrub tests pass (without the crash and e2e files, which run in CI). No other existing line had to change. All seven are committed on `fix/scrub-approval-kept` exactly as shown.
