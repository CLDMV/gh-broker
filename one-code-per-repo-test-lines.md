# One code per repo: the old test lines that have to change

A delete is now reserved only for a repo whose snapshot exists. These rows reserve a delete for a repo without one. Sections 1 to 5 are the five pairs, in files on origin/next, with origin/next's line numbers. Nothing here is committed; `tmp/pod/early.patch` in the settings-compare worktree applies it for one run.

**What the run showed:** with these lines applied, every row named here passed, on 43e5d20dec5b4a4eba568c3ab070a95b2ef9b4c9 (128 of the 129 rows in the three files are green). The one red row is "claims the slot, waits out the step boundary, and returns the three first lines" in scrub-reservations; it belongs to another change and is not part of this page.

## 1. `tests/scrub-batch-approve-audit.test.vitest.mts`
Row: "carries the OTP result next to the scrub context"
Line 31:
- before: `const h = harness({ chains: [] });`
- after: `const h = harness();`
Why: the default harness has the repo's chain with a snapshot, and the row is about the audit row.

## 2. `tests/scrub-batch.test.vitest.mts`
Row: "the rendered result carries the step, the count, the instruction, the items and the end marker"
Line 334:
- before: `const h = harness();`
- after: `const h = harness({ chains: [chainFixture(), chainFixture({ oldId: 12, oldName: "example-org/other", nonce: "nonce-2" })] });`
Why: the second repo of the batch needs a snapshot too.

## 3. `tests/scrub-batch.test.vitest.mts`
Row: "a 25-item result renders every line"
Line 1269:
- before: `const h = harness();`
- after: `const h = harness({ chains: Array.from({ length: 25 }, (_, k) => chainFixture({ oldId: 101 + k, oldName: `example-org/repo-${k + 1}`, nonce: `nonce-${k + 1}` })) });`
Why: each of the 25 repos needs a snapshot.

## 4. `tests/scrub-batch.test.vitest.mts`
Row: "a second scrubId cannot register on a token an existing scrub holds (SF6, approve)"
Line 1493:
- before: `step: "delete",`
- after: `step: "open",`
Line 1497:
- before: `items: [{ owner: "example-org", repo: "repo" }]`
- after: `items: [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 1 } }]`
Why: a delete can no longer register a new scrub, and as an open the row still tests the token check at the approve.

## 5. `tests/scrub-reservations.test.vitest.mts`
Row: "the coverage proof uses the org route from the recorded owner type (round-12 item 7)"
Line 1066:
- before: `chains: [chainFixture({ phase: "moved-out" })]`
- after: `chains: [chainFixture({ phase: "moved-out", snapshot: { takenAt: iso(T0), format: 1, kinds: {}, issueState: {}, settings: NO_SETTINGS } })]`
Added after line 106:
- `readSettings: vi.fn(async () => NO_SETTINGS),`
Added after the last import:
- `import { NO_SETTINGS } from "./helpers/scrub-settings.mts";`
Why: a single delete needs a snapshot with its settings, read and found the same, before the owner type assertion is reached.
