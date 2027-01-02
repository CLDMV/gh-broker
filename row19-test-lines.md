# Row 19: the changed lines of `tests/scrub-help-arguments.test.vitest.mts`

The file is on origin/next. Only the lines row 19 changes are listed, both halves.

## First half (in 42297bac): the case of `reserve`, kind "open"

```diff
-			optional: { continuation: false }
+			optional: { continuation: false, switches: {} }
```

## Second half: the delete gets the argument, and the new action gets a case

The case of `reserve`, kind "delete". Its old line comes from an earlier branch of ours that isn't on origin/next yet (there the case has no `optional`):

```diff
-			optional: { accept: ["release.tags"], pulls: { saved: 0 } }
+			optional: { accept: ["release.tags"], pulls: { saved: 0 }, switches: {} }
```

A new line before `lock_release`:

```diff
+	switch_done: [{ name: "repo, name, token", chain: "none", args: { repo: "example-org/repo", name: "lfs", scrubToken: TOKEN } }],
```
