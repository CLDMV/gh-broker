# Test lines on origin/next for #479, #562 to #564 (built f0141922). To be sent with the run.

Both hook the first `maxIssueNumber` read, which used to be the one just before the DELETE. There is an earlier one now: before the code, and before a draw marks the item.

1. `tests/scrub-continuation-texts.test.vitest.mts` line 33: `done: "the attempted write refuses"` -> `done: "nothing was spent"`. The session now ends before the code counts, so nothing was used up. The old case is covered by a new row at the second read.
2. `tests/scrub-drawn-item-back.test.vitest.mts` lines 56-59 (`deleteDraw`), old:
```ts
	(h.github.maxIssueNumber as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
		await during(h);
		return 7;
	});
```
new:
```ts
	(h.github.maxIssueNumber as ReturnType<typeof vi.fn>)
		.mockImplementationOnce(async () => 7)
		.mockImplementationOnce(async () => {
			await during(h);
			return 7;
		});
```
Red until the yes: 1 row in the first file, 3 in the second.
