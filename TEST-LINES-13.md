# Test lines, group 13: #424, final form (replaces part C of group 10)

Head 5ad9829e25819c605d3de31463fec94d39c1a1db, green, accepted by an independent reviewer. Only lines in files that are on `next` are listed.

What it is about: GitHub moves an issue only from a private repo into a private repo. Scrub checks that right before each move. The broker makes the original private itself at the start of every scrub (own pull request, directly after); this check then only makes sure of it.

Most of it: the stand-in for GitHub said nothing about whether the repo is private. Now it says `private: true`, as it is during a scrub.

```diff
--- tests/helpers/scrub-advance-harness.mts
@@ -149 +149 @@ export function harness(seedState: ScrubState | undefined = scrubFixture([chainF
-		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })), // the live id is the new id
+		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true })), // the live id is the new id
--- tests/helpers/scrub-restore-harness.mts
@@ -169 +169 @@ export function githubMock(over: Partial<ScrubGithub> = {}): ScrubGithub {
-		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
+		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true })),
--- tests/scrub-actions.test.vitest.mts
@@ -202 +202,3 @@ function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture(
-		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
+		identity: vi.fn(async (fullName: string) =>
+			fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo", private: true } : undefined
+		),
--- tests/scrub-delete.test.vitest.mts
@@ -701 +701 @@ describe("the consuming reserves", () => {
-		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
+		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo", private: true });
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

`identity#1` → `identity#2` (scrub-one-action): this test ends the session while abort reads the repo. Abort now reads it once more, at its start, so the read right before the move is the second one. What the test expects stays.
