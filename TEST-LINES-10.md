# Test lines, group 10: #397 and #424

All runs are green at exactly these heads: 397c 82da1340b4716bc8db5900b7ea38a9e2cbb5a472, 397c3 9824d4d041a9dca2c6752d02d2d083dc86d39a34, 424 5ad9829e25819c605d3de31463fec94d39c1a1db. An independent reviewer accepted the first two at these heads; 424's rebase is being checked.
`-` is before, `+` is after. Nothing else in existing tests changes in these branches.

## A. #397: an environment that lost a reviewer isn't "restored" (397c)

What scrub does now: if a snapshot's reviewer can't be mapped, the environment is created with the others, and that's recorded as a failure that only root can waive. Before, it counted as restored and the missing reviewer only stood in manual.md.

```diff
--- tests/scrub-restore.test.vitest.mts
@@ -212,0 +213 @@ function githubMock(over: Partial<ScrubGithub> = {}): ScrubGithub {
+		updateLabel: vi.fn(async () => undefined),
@@ -640 +641 @@ describe("settings_restore", () => {
-	it("some reviewers resolve: the env applies with those, the dropped ones are listed in manual.md", async () => {
+	it("some reviewers resolve: the env is created with those and recorded as a mapping failure", async () => {
@@ -661,3 +662,3 @@ describe("settings_restore", () => {
-		// The resolvable reviewer applied; the unmappable one is listed, not waived away.
-		expect(out.restored.environments).toEqual(["prod"]); // no var/policy sub-items in this fixture
-		expect(out.failed.environments).toEqual([]);
+		// The environment is less protected than the snapshot, so it isn't restored: only root can waive it.
+		expect(out.restored.environments).toEqual([]);
+		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
--- tests/scrub-walk.test.vitest.mts
@@ -189,0 +190 @@ function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture(
+		updateLabel: vi.fn(async () => {}),
@@ -338,0 +340 @@ describe("the pacer counts every upstream write (round-4 M-B)", () => {
+		"updateLabel",
```

The whole test after the change (tests/scrub-restore.test.vitest.mts):

```ts

	it("some reviewers resolve: the env is created with those and recorded as a mapping failure", async () => {
		const partial = JSON.parse(JSON.stringify(openapiFixtures.envDetail));
		partial.protection_rules[1].reviewers.push({ type: "Team" }); // a second reviewer with no reviewer.id
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							environments: [{ name: "prod", detail: partial, variables: { total_count: 0, variables: [] }, secretCount: 0 }]
						}
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }))) as {
			restored: Record<string, string[]>;
			failed: Record<string, Array<{ item: string; status: number; kind?: string }>>;
		};
		// The environment is less protected than the snapshot, so it isn't restored: only root can waive it.
		expect(out.restored.environments).toEqual([]);
		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
		expect(h.manual()).toContain("could not be mapped");
	});

	it("prevent_self_review rides the required_reviewers rule (the PUT body carries it from there)", async () => {
```

The three `updateLabel` lines: labels that already exist are now set to the snapshot's color and description, so the stand-ins need that call, and the test that counts every write names it.

## B. #397: a line in manual.md names its scrub (397c3)

```diff
--- tests/scrub-escape-text.test.vitest.mts
@@ -117 +117 @@ describe("a manual.md entry is one line", () => {
-			`-  ${REPO}: the snapshot's selected actions could not be applied (${ESCAPED}) — Actions was put back OFF; retry settings_restore actions or waive it\n` +
+			`- scrub-1 ${REPO}: the snapshot's selected actions could not be applied (${ESCAPED}) — Actions was put back OFF; retry settings_restore actions or waive it\n` +
```

The entry had an empty place at the start instead of the scrub's name.

## C. #424: issues only move back into a private repo

GitHub refuses to move an issue from a private repo to a public one. Scrub now looks whether the target is private before it sends anything. The stand-ins therefore say `private: true`, as GitHub does.

```diff
--- tests/helpers/scrub-advance-harness.mts
@@ -149 +149 @@ export function harness(seedState: ScrubState | undefined = scrubFixture([chainF
-		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })), // the live id is the new id
+		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true })), // the live id is the new id
--- tests/helpers/scrub-restore-harness.mts
@@ -169 +169 @@ export function githubMock(over: Partial<ScrubGithub> = {}): ScrubGithub {
-		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
+		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true })),
--- tests/scrub-abort-listing.test.vitest.mts
@@ -85 +85 @@ function setup(over: Over = {}) {
-	const identity = vi.fn(async () => ({ id: OLD_ID, fullName: REPO }));
+	const identity = vi.fn(async () => ({ id: OLD_ID, fullName: REPO, private: true }));
--- tests/scrub-abort-lookup.test.vitest.mts
@@ -48 +48,5 @@ function setup(numbers: number[], over: Partial<ChainRecord> = {}, node: (id: st
-	const identity = vi.fn(async (): Promise<{ id: number; fullName: string } | undefined> => ({ id: OLD_ID, fullName: REPO }));
+	const identity = vi.fn(async (): Promise<{ id: number; fullName: string; private?: boolean } | undefined> => ({
+		id: OLD_ID,
+		fullName: REPO,
+		private: true
+	}));
--- tests/scrub-actions.test.vitest.mts
@@ -202 +202,3 @@ function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture(
-		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
+		identity: vi.fn(async (fullName: string) =>
+			fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo", private: true } : undefined
+		),
--- tests/scrub-archive-days.test.vitest.mts
@@ -136 +136 @@ describe("an archive's 30 days, with the recorded time ahead of the clock", () =
-		const h = world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO })) });
+		const h = world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: true })) });
@@ -162 +162 @@ describe("abort names the day its archive is deleted", () => {
-		await named(world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO })) }));
+		await named(world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: true })) }));
--- tests/scrub-delete.test.vitest.mts
@@ -701 +701 @@ describe("the consuming reserves", () => {
-		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
+		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo", private: true });
--- tests/scrub-hand-steps.test.vitest.mts
@@ -34,0 +35 @@ const PRIVACY = "GitHub doesn't transfer issues from a private repo to a public
+const NEW_REPO = "If it's a fork, which can't be made private, move them into a new private repo instead.";
@@ -115 +116 @@ describe("the steps after a stranding", () => {
-		expect(printed[0]).toBe(`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them.${gone}`);
+		expect(printed[0]).toBe(`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them. ${NEW_REPO}${gone}`);
@@ -152 +153 @@ describe("the steps after a stranding", () => {
-			`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them. ${NOT_FOUND}, create it again.`,
+			`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them. ${NEW_REPO} ${NOT_FOUND}, create it again.`,
--- tests/scrub-one-action.test.vitest.mts
@@ -241 +241 @@ function harness(seed: ScrubState) {
-		return { id: chain?.newId ?? (name === REPO ? 11 : 12), fullName: name, ownerType: "Organization" };
+		return { id: chain?.newId ?? (name === REPO ? 11 : 12), fullName: name, ownerType: "Organization", private: true };
@@ -859 +859 @@ const MOVED: Record<string, Moved> = {
-	abort: { from: "identity#1" },
+	abort: { from: "identity#2" },
--- tests/scrub-walk.test.vitest.mts
@@ -163 +163 @@ function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture(
-		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })), // the live id is the new id
+		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true })), // the live id is the new id
```

- `abort: identity#1 → identity#2`: abort now reads the repo once more at its start (is it private?). The test ends the session at the n-th read; the read right before the move is now the second one.
- scrub-hand-steps: the sentence about a fork, which can't be made private, is new in the printed steps.
- scrub-abort-listing, scrub-abort-lookup, scrub-archive-days and scrub-hand-steps aren't on `next` yet. They come with the branches before this one, so they're listed too.
