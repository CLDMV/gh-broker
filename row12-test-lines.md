# Row 12, part 1: existing test lines on origin/next that change

One line, in one file. It isn't in the branch; the pod runs apply it from `tmp/pod/next-lines.patch`. No test has been run.

`tests/scrub-batch-harness.mts`, line 150:

```diff
-		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
+		identity: vi.fn(async (fullName: string) =>
+			fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo", private: true } : undefined
+		),
```

**Why:** no issue now moves out of a repo that doesn't read as private, and this stand-in says neither. Without the line, the rows that move an issue out on this harness are refused (in `scrub-marker`, `scrub-repo-kind`, `scrub-unknown-refusals`, `scrub-state-parser`, `scrub-save-again`).

The stand-in's GitHub has none of the three new calls. With `private: true` none of the harness's existing rows needs them.

## `tests/scrub-marker.test.vitest.mts`, one new line after line 617 (in `brokerB`)

After `const h = rig([chainOf("b", 11, "snapshotted", { sessions: [session], snapshot: SNAPSHOT_ONE_LABEL })], gh);`, add:

```ts
		vi.mocked(h.github.identity).mockResolvedValue({ id: 11, fullName: "example-org/b", private: true } as never);
```

**Why:** the harness answers only for `example-org/repo`, so the second broker's repo reads as missing and its three "13:" rows that move an issue are refused. No expected value changes. It is in `tmp/pod/next-lines.patch`.

## `tests/scrub-help-arguments.test.vitest.mts`, needed by the base branch, on no other page

Row "are all sent by the cases, so a declared argument cannot go unexercised" (`unread` for `reserve`). In the case `kind "delete"`:

- `optional: { accept: ["release.tags"], pulls: { saved: 0 } }`
+ `optional: { accept: ["release.tags"], pulls: { saved: 0 }, unread: [] }`

(`accept` there comes from an earlier change to the same line; origin/next has no `optional` on this case.) Not in the patch and not run.

## Not changed: refusing a repo GitHub doesn't call public or private (review S8)

A first opening's reserve still goes on where GitHub says neither. Refusing it would change existing lines on origin/next: every stand-in identity without `private` that reaches such a reserve. Found by reading, not run:

- `tests/scrub-batch.test.vitest.mts`: 1370, 1372, 1392
- `tests/scrub-one-action.test.vitest.mts`: 241, 922, 1297, 1468, 1566
- `tests/scrub-refund-words.test.vitest.mts`: 175, 322
- `tests/scrub-save-again.test.vitest.mts`: 120, 161, 304
- `tests/scrub-batch-harness.mts`: 150 (the line above)
