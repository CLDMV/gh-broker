# Existing test lines changed by 536 piece 4a

Commit `7fbfc8cf` on `fix/scrub-issue-search`, its own and last. Every change adds the new action to a table that must list every action; no expected value changes. Not run yet.

## tests/helpers/scrub-phase-matrix.mts

In `PHASES`, `BUDGET` and `WORDS` (the last line of each table gets a comma, then one line).

Before:

```ts
	session_close: ANY,
	lock_release: ANY
};
```

After:

```ts
	session_close: ANY,
	lock_release: ANY,
	issue_search: ["snapshotted", "moved-out", "created", "walked", "restored", "actions-on"]
};
```

Before:

```ts
	session_close: null,
	lock_release: null
};
```

After:

```ts
	session_close: null,
	lock_release: null,
	issue_search: null
};
```

Before:

```ts
	finish: (p) => `finish runs in the actions-on phase (the chain is ${p})`
};
```

After:

```ts
	finish: (p) => `finish runs in the actions-on phase (the chain is ${p})`,
	issue_search: (p) => `issue_search runs in the snapshotted or moved-out phase, and from the created phase on (the chain is ${p})`
};
```

## tests/scrub-one-action.test.vitest.mts

In `TABLE`, one added line.

```ts
	restore_waive: { calls: [{ kind: "labels", item: "bug", reason: "r" }] },
	issue_search: { calls: [{}] },          // added
	session_status: { calls: [{}], free: "reads only" },
```

## tests/scrub-help-arguments.test.vitest.mts

In `CASES`, one added line.

```ts
	abort: [ONLY_TOKEN],
	finish: [ONLY_TOKEN],
	issue_search: [{ ...ONLY_TOKEN, optional: { words: ["made-up-word"], reason: "r" } }],          // added
	lock_release: [ONLY_TOKEN]
```

## Not on origin/next

`tests/scrub-call-check.test.vitest.mts` got one line in `VALID` in the same commit; the file is new in v0.21.2, so no sign-off is needed for it.
