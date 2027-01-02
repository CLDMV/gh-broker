# 385 6b: existing test lines

## On origin/next: not changed, need the owner's yes

Until then these rows fail with 6b.

1. `tests/scrub-advance-open.test.vitest.mts:64` (the fixture has 0 deploy keys, and known zero is now left out of `manual.md`)

before:

```ts
		expect(manual).toContain("deploy keys are not restored");
```

after (a line that is always in the table's part of `manual.md`):

```ts
		expect(manual).toContain("Timeline of moved issues");
```

2. `tests/scrub-advance-batch-open.test.vitest.mts:43` (the same)

before:

```ts
		expect(readFileSync(path, "utf8")).toContain("deploy keys are not restored");
```

after:

```ts
		expect(readFileSync(path, "utf8")).toContain("Timeline of moved issues");
```

3. `tests/scrub-e2e.test.vitest.mts:195` (the approval of an open now has the list below its three lines)

before:

```ts
			expect(summary).toHaveLength(3);
```

after:

```ts
			expect(summary.at(-1)).toBe("END OF LIST");
```

4. `tests/scrub-reservations.test.vitest.mts:809` (a single open's third line now asks for the code only after the list). Failed in the stops run.

before:

```ts
		expect(line3).toMatch(/^Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before .+ PST\.$/);
```

after:

```ts
		expect(line3).toMatch(/^Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before .+ PST, and only after reading the list below\.$/);
```

5. `tests/scrub-help-arguments.test.vitest.mts`, "lists exactly the kinds the service applies" (collaborators and teams are written from the settings' table since 2535765a, so the scan for `kind === "…"` no longer sees them). Failed in the stops run. Three lines added, none changed.

before:

```ts
		applied.add("actions");
```

after:

```ts
		applied.add("actions");
		// collaborators and teams are written from the settings' table, inside restoreKind.
		expect(source.slice(start, end)).toContain("if (setting) return this.writeSetting(");
		applied.add("collaborators").add("teams");
```

## How far the list is checked

Seen failing in the stops run: 2, 4 and 5. By reading only, since that run didn't include their files: 1 and 3. No other line on origin/next was found by searching all its test files for "Give ONE code", "PST\.", "not restored", the summary's length and positions, and "END OF".

## Not on origin/next: changed in the test commit

- `scrub-approval-said` 114 and 122: `["delete", ["locks", ...]]` to `["delete", ["list", "locks", "npm", "pulls", "waits"]]`
- `scrub-texts` 71: `summary.slice(3)` to `summary.slice(3, 5)`
- `scrub-root-record` 286: `slice(-2)` to `slice(-3, -1)`
- `scrub-packages-uses` 259: the size in the regex, `41,\d{3}` to `[45]\d,\d{3}`
- `scrub-inventory`: two pinned reason texts in the plural, and the admin-bypass line with the shared reason

## After the 6b review

The deploy keys' reason no longer says "deploy keys are not restored", so lines 1 and 2 above are what keeps those two rows off it. No other line on origin/next looks for the old words.

Also changed, all in files not on origin/next:

- `scrub-list`: row 1 rebuilt for the new text; "For every repo above:" to "For the repos above"; names joined with "; "; the refusal's "labels:feature" to "Label feature"; row 2 keeps only its first loop; row 10 replaced by the three M4 rows; "artifacts" out of row 13's title; row 17 looks for the new reason
- `scrub-inventory`: the sections "onlyPublic" and "onlyPrivate" in place of the marked labels; the packages and deploy-key reasons
- `scrub-list`: batch open budgets are `transfersOut` (the old name was none), rows 17 and N give the session a `snapshot` budget, row 9 answers only its own repo names
- `scrub-inventory`: `settings_snapshot` without `session` and row 8 without the waiting-environments line (from 6a, merged); the opened repo has a release, or "Listing on the Marketplace" has no line under 6b

## After the second look (L1, L2)

No line on origin/next changes. In files not on origin/next:

- `scrub-inventory`: row 8 compares the whole of manual.md again; the waiting-environments line is no longer left out
- `scrub-list`: new rows "M4: with a delete already sent", "L2: after two snapshots and two delete reserves", "L2: a changed number of webhooks" (a retake never adds a webhook, so the number goes down there, not up)

## Numbers that counted something else

No line on origin/next changes. In files not on origin/next: `scrub-inventory` row 7 looks for "Listing on the Marketplace, if any" and has a new row "a number stands only where the name says what it counts"; `scrub-list` row 1 has the new words on six lines.
