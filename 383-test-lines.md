# #383: existing test lines that change

Goes with `383.md`. Old text and line numbers are from 1c89de5. 31 old lines in 10 places: 13 that check or set something, 3 titles, 15 comment lines. The numbers 3 and 9 are free: those two lines (scrub-delete 687, scrub-actions 776) no longer change, because `abort` now stops only for a delete that got no answer and not for every recorded one. No test is removed. Nothing has been run. None of these lines is in the lists for #382, #384, #386 or #387, as far as reading shows.

## What stops being checked

| # | Place | Step | Lines | Stops being checked |
| --- | --- | --- | --- | --- |
| 1 | scrub-delete 394-395, 397 | 2 | 3 | That a reserve alone uses up the retry. The spent-retry text is still checked at 456 and 740 |
| 2 | scrub-delete 562-566 | 1 | 5 | That a halt during the checks costs a code. It no longer does |
| 4 | scrub-delete 747-748, 753, 757 | 2 | 4 | That the reserve counts the retry. The count after the failed delete (1) and the refused third reserve are still checked |
| 5 | scrub-delete 839-840, 843 | 2 | 3 | Same as 1 |
| 6 | scrub-delete 907, 912, 919 | 2 | 3 | That reserve, cancel, reserve is refused. No delete was sent, so it is allowed now. Place 4's test still checks the refusal after a real retry |
| 7 | scrub-batch 1767 | 1 | 1 | Nothing, a comment |
| 8 | scrub-batch 1984-1986 | 1 | 3 | Same as 2, for `batch_approve` |
| 10 | scrub-open 540, 549 | 1 | 2 | The text for a used code that couldn't be saved. That can't happen any more. **With "no" on marking first, these two stay** |
| 11 | scrub-unknown-refusals 204, 206, 210, 213 | 2 | 4 | That a failed last read in a draw leaves the delete recorded as attempted. Nothing was sent, so nothing is recorded |
| 12 | scrub-unknown-refusals 315, 321, 325 | 2 | 3 | That the same case with a used retry sends the agent to root. It no longer needs root |

## tests/scrub-delete.test.vitest.mts

### 1. 394-395 and 397

Old:

```ts
		// The reserve's crash path took the one retry (the repo was still there), so the
		// consume's crash read sees the retry already spent (round-14 item 3).
```

```ts
			/the owner's repo list still shows the old id.*the retry is already spent.*remove the repo at `other-user\/renamed-repo` by hand/
```

New:

```ts
		// The reserve doesn't count the retry, only a sent delete does, so the consume's
		// crash read still offers it.
```

```ts
			/the owner's repo list still shows the old id.*reserve again under `other-user\/renamed-repo`/
```

### 2. 562-566

Old:

```ts
		// The halt landed during the consume's check (2): the pre-spend check reads the
		// pre-read chain (no halt yet), so the code is spent — and the section's own
		// re-check voids it. The void does not refund a spent code (the spend-then-void
		// semantics the mid-approve pin asserts).
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls + 1);
```

New:

```ts
		// The halt landed during the consume's check (2). The section reads the chain again
		// before the code is checked, so the reservation is voided and no code is used.
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls);
```

### 4. 747-748, 753 and 757

Old:

```ts
		// The crash path's one retry: the reserve on an attempted, unconfirmed chain bumps
		// retries to 1; the consume's delete then FAILS (the repo is still there), and the
```

```ts
		// Reserve 1: the one retry (the repo is still there) — the counter bumps to 1.
```

```ts
		expect(chain1.delete.retries).toBe(1);
```

New:

```ts
		// The crash path's one retry: sending the second delete bumps retries to 1, not the
		// reserve; the consume's delete then FAILS (the repo is still there), and the
```

```ts
		// Reserve 1: the one retry (the repo is still there) — nothing is counted yet.
```

```ts
		expect(chain1.delete.retries).toBe(0);
```

### 5. 839-840 and 843

Old:

```ts
		// reserve's crash path took the design's one retry (the repo was still there), so
		// the consume's crash read sees the retry already spent (round-14 item 3).
```

```ts
			/the owner's repo list still shows the old id.*the retry is already spent.*remove the repo at `example-org\/renamed-repo` by hand/
```

New:

```ts
		// reserve doesn't count the retry, only a sent delete does, so the consume's
		// crash read still offers it.
```

```ts
			/the owner's repo list still shows the old id.*reserve again under `example-org\/renamed-repo`/
```

### 6. 907, 912 and 919

Old:

```ts
	it("the one-retry gate: the first retry reserve bumps the counter, a second is refused", async () => {
```

```ts
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.retries).toBe(1); // bumped durably
```

```ts
		).rejects.toThrow(/the delete was already retried once with the repo still there/);
```

New:

```ts
	it("the one-retry gate: a reserve that never sent a delete doesn't use up the retry", async () => {
```

```ts
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.retries ?? 0).toBe(0); // nothing was sent
```

```ts
		).resolves.toBeTruthy();
```

## tests/scrub-batch.test.vitest.mts

### 7. 1767

Old:

```ts
		// chain: the section's scrub-wide PC check voids (the code was already spent).
```

New:

```ts
		// chain: the section's scrub-wide PC check voids (before the code is checked).
```

### 8. 1984-1986

Old:

```ts
		// The code was spent before the section ran (the spend precedes the section), and
		// the void does not refund it — the design's spend-then-void semantics.
		expect((h2.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls2 + 1);
```

New:

```ts
		// The section checks the halt before the code, so no code is used.
		expect((h2.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls2);
```

## tests/scrub-open.test.vitest.mts

### 10. 540 and 549

Old:

```ts
	it("a spend that cannot even be recorded burns the reservation in-process", async () => {
```

```ts
		await expect(h.call(args, h.caller)).rejects.toThrow(/the code was spent, but the spend could not be recorded/);
```

New:

```ts
	it("an approval that cannot be marked as used voids the reservation and checks no code", async () => {
```

```ts
		await expect(h.call(args, h.caller)).rejects.toThrow(/The approval could not be marked as used \(disk full\), so the code was not checked/);
```

The lines after it stay: the reservation is voided, and nothing is opened.

## tests/scrub-unknown-refusals.test.vitest.mts

### 11. 204, 206, 210 and 213

Old:

```ts
		// The checks before the CAS read the identity too: it fails only once the attempted write is down.
```

```ts
			if (h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted !== null) throw new Error("read down");
```

```ts
			/the TOCTOU re-check: the repo's identity could not be read \(read down\)\. Nothing was deleted and the delete stays recorded as attempted\. Reserve the delete again: the one retry covers it\./
```

```ts
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted).not.toBeNull();
```

New:

```ts
		// The checks before the CAS read the identity too: it fails only once the item is drawn.
```

```ts
			if (h.readState().grants![0]!.items[0]!.status === "drawn") throw new Error("read down");
```

```ts
			/the TOCTOU re-check: the repo's identity could not be read \(read down\)\. Nothing was deleted and nothing is recorded as sent\. The batch item is used up; reserve the delete on its own\./
```

```ts
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted).toBeNull();
```

### 12. 315, 321 and 325

Old:

```ts
	it("a spent retry is named: the way on is root's", async () => {
```

```ts
			if (h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted !== null) throw new Error("read down");
```

```ts
			/The one retry is already spent, so the way on is root's: check the repo at example-org\/repo, then `sudo gh-broker scrub retire example-org\/repo`/
```

New:

```ts
	it("a spent retry doesn't matter when no delete was sent: reserve it on its own", async () => {
```

```ts
			if (h.readState().grants![0]!.items[0]!.status === "drawn") throw new Error("read down");
```

```ts
			/nothing is recorded as sent\. The batch item is used up; reserve the delete on its own\./
```
