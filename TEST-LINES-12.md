# Test lines, group 12: #383, second part

Head c6223a3c2f78fb2c6cbd17a142f58205d584e05e, on #386's last part dfecef48. Review and test run: see the message.
Only files that are on `next` are listed. `-` is before, `+` is after.

## A. One test with a new expectation (tests/scrub-walk.test, 1517 to 1535)

Before: a transfer back got no answer, so the call failed, the issue stayed claimed, and only a retry after ten minutes went on. Now, as decided: the broker looks where the issue is and sends it again in the same call.

```diff
--- tests/scrub-walk.test.vitest.mts
@@ -1517 +1517 @@ describe("the walk's claims and recovery", () => {
-	it("a non-refundable failure leaves the claim held; a stale-claim retry takes over and succeeds", async () => {
+	it("a transfer back without an answer is looked up and sent again in the same call", async () => {
@@ -1522,2 +1522 @@ describe("the walk's claims and recovery", () => {
-		// The transfer lands nothing (a 5xx): the claim stays held (a non-refundable error
-		// does not refund, so the catch does not release the claim).
+		// The first send lands nothing (a 5xx). The look finds the issue on holding, so it is sent again.
@@ -1525,9 +1523,0 @@ describe("the walk's claims and recovery", () => {
-		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/boom/);
-		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toMatchObject({ number: 1, intent: "transfer-back" });
-		// A retry while the claim is FRESH refuses.
-		// The refusal comes from the pre-check's claim guard now.
-		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/claimed by an in-flight/);
-		// Once the claim is STALE (its holder is dead) and the pre-check proves nothing
-		// landed on #1 (the number is free), the retry takes over and succeeds.
-		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
-		h.clock.t += 11 * 60_000; // past the ten-minute staleness
@@ -1535,0 +1526 @@ describe("the walk's claims and recovery", () => {
+		expect(h.github.transferNode).toHaveBeenCalledTimes(2);
```

The whole test after the change:

```ts
	it("a transfer back without an answer is looked up and sent again in the same call", async () => {
		const h = harness(
			scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })])
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 2 });
		// The first send lands nothing (a 5xx). The look finds the issue on holding, so it is sent again.
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 }));
		const retry = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { transferred: number };
		expect(retry).toMatchObject({ transferred: 1 });
		expect(h.github.transferNode).toHaveBeenCalledTimes(2);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("a crash after the claim leaves a stale claim the restart takes over", async () => {
		const h = harness(
			scrubFixture([
```

## B. A title and a comment (tests/scrub-actions.test, 665 and 674)

The same rule: a transfer that never landed is sent again. What the test expects stays.

```diff
--- tests/scrub-actions.test.vitest.mts
@@ -205,0 +206 @@ function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture(
+		issueOrigin: vi.fn(async (nodeId: string) => ({ nodeId, number: 4, repoDatabaseId: 11, createdAt: "2026-11-01T10:00:00Z", from: [] })),
@@ -665 +666 @@ describe("issue_transfer_out", () => {
-	it("a pending record whose node still lives in the OLD repo was a transfer that never landed — dropped", async () => {
+	it("a pending record whose node still lives in the OLD repo was a transfer that never landed — sent again", async () => {
@@ -674 +675 @@ describe("issue_transfer_out", () => {
-		// transfer landed — the record is dropped and the transfer proceeds normally.
+		// transfer landed — the same transfer is sent again.
@@ -3058 +3059,3 @@ describe("settings_restore (pre-walk)", () => {
-		(h.github.createLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 })); // the second fails
+		(h.github.createLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
+			Object.assign(new Error("boom"), { status: 502, response: { status: 502 } })
+		); // the second fails
```

(`issueOrigin` is the new question "where did this issue come from"; `response` belongs to C.)

## C. Made-up errors look like GitHub's own

The library the broker uses gives an error a `response` only if GitHub really answered. Without an answer it also says status 500, but has no `response`. The broker now tells the two apart, so the made-up errors that stand for a real answer need that field. No expected result changes.

```diff
--- tests/merge-recovery.test.vitest.mts
@@ -126 +127 @@ describe("merge_pull_request recovery", () => {
-			throw Object.assign(new Error("Must have admin rights"), { status: 403 });
+			throw Object.assign(new Error("Must have admin rights"), { status: 403, response: { status: 403 } });
@@ -138 +139 @@ describe("merge_pull_request recovery", () => {
-			throw Object.assign(new Error("Bad credentials"), { status: 401 });
+			throw Object.assign(new Error("Bad credentials"), { status: 401, response: { status: 401 } });
--- tests/scrub-escape-text.test.vitest.mts
@@ -110 +110 @@ describe("a manual.md entry is one line", () => {
-					throw Object.assign(new Error(FORGED), { status: 422 });
+					throw Object.assign(new Error(FORGED), { status: 422, response: { status: 422 } });
--- tests/scrub-manual-queue.test.vitest.mts
@@ -602 +603 @@ describe("settings_restore failures reach manual.md (#384)", () => {
-		throw Object.assign(new Error("failed"), { status });
+		throw Object.assign(new Error("failed"), { status, response: { status } });
--- tests/scrub-marker.test.vitest.mts
@@ -520 +521 @@ describe("failures (#384)", () => {
-		gh.plans.put.push({ error: failure(403) });
+		gh.plans.put.push({ error: Object.assign(failure(403), { response: { status: 403 } }) });
--- tests/scrub-restore.test.vitest.mts
@@ -444 +444 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("Not Found"), { status: 404 });
+					throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404 } });
@@ -792 +792 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("bad ref"), { status: 422 });
+					throw Object.assign(new Error("bad ref"), { status: 422, response: { status: 422 } });
@@ -798 +798 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("forbidden"), { status: 403 });
+					throw Object.assign(new Error("forbidden"), { status: 403, response: { status: 403 } });
@@ -883 +883 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("bad patterns"), { status: 422 });
+					throw Object.assign(new Error("bad patterns"), { status: 422, response: { status: 422 } });
@@ -1041 +1041 @@ describe("settings_restore", () => {
-				throw Object.assign(new Error("forbidden"), { status: 403 });
+				throw Object.assign(new Error("forbidden"), { status: 403, response: { status: 403 } });
@@ -1101 +1101 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("bad body"), { status: 422 });
+					throw Object.assign(new Error("bad body"), { status: 422, response: { status: 422 } });
@@ -1246 +1246 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("org policy"), { status: 403 });
+					throw Object.assign(new Error("org policy"), { status: 403, response: { status: 403 } });
@@ -1269 +1269 @@ describe("settings_restore", () => {
-					throw Object.assign(new Error("not found"), { status: 404 });
+					throw Object.assign(new Error("not found"), { status: 404, response: { status: 404 } });
@@ -1285 +1285 @@ describe("secret_access", () => {
-				if (name === "ORG_VAR") throw Object.assign(new Error("Not Found"), { status: 404 });
+				if (name === "ORG_VAR") throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404 } });
```

## D. Only added, nothing changed

- An import of the helper with real errors: merge-recovery 26, scrub-manual-queue 23, scrub-marker 23; two imports in scrub-one-action 30 and 31.
- scrub-one-action 1313: `h.mocks.issueNodeById.mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 99 } as never);` The delete there now asks where the issue is.
- New tests at the end of existing groups: merge-recovery (2), scrub-manual-queue (22b, 22c), scrub-marker (11, twice), scrub-one-action ("the entry of a refused delete", and the table "nothing that depends on an unanswered move or delete runs", every action against every kind of open request).
