# The crash test: three places in old rows

File: `tests/scrub-crash.test.vitest.mts`, on origin/next; line numbers are origin/next's. Nothing here is committed. No expected value changes.

**What the run showed:** with these three places applied, on 25c478ce70f7caaec14b0a23109b7ba27e0d10df, all 16 live rows of the file passed (9 in the first half, 7 in the second). The 17th row was already switched off (`it.skip`, line 482) and is untouched. Before place 3 was in, the row it is about was the only red one of the first half.

## 1. `driveToDeleted` (helper, line 141), new lines above line 144
Before:
```ts
	const out = await call(c.client!, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
```
After:
```ts
	const labelled = await call(c.client!, "holding_labels", { scrubToken: SCRUB_TOKEN });
	if (!labelled.ok) throw new Error(`holding_labels refused: ${labelled.error}`);
	const out = await call(c.client!, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
```
Why: an issue isn't moved any more while the holding repo lacks its label, because GitHub would drop the label (#385). The test moves an issue labelled "bug" and skipped the step that makes the label there; a real scrub does it first.

## 2. "an upstream call held open: nothing is written, and the restart resumes clean" (line 535)
Before:
```ts
			expect(opened.ok).toBe(true);
```
After:
```ts
			expect(opened.ok).toBe(true);
			expect((await call(c.client!, "holding_labels", { scrubToken: SCRUB_TOKEN })).ok).toBe(true);
```
Why: the same step.

## 3. "a batch draw's drawn record lands, then the crash: …" (line 404), two lines out of the batch's reserve
Before:
```ts
					scrubId: "scrub-e2e-1",
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
```
After:
```ts
					scrubId: "scrub-e2e-1",
					session: SESSION,
```
Why: a batch names its repos in `items`, and this one still does. An argument the action doesn't take is refused since #387; before, these two were ignored.

**Recommendation:** yes to all three.
