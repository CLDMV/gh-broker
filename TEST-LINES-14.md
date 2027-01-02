# Test lines, group 14: two stand-ins that lack a field real data always has

Both files are on `next`. Two code lines and one comment are added; nothing is changed or removed, and no expected result changes.

## A. `tests/scrub-batch-harness.mts` (#397, second part)

The made-up scrub record of this helper has no `waivedItems`. Every record scrub saves or reads has it, empty by default. #397's second part reads it for the status, so the test "15: after lock-clear a later action doesn't bring the marker back" (scrub-marker) stops with "Cannot read properties of undefined".

```diff
 	placeholders: [],
 	restoreKinds: {},
+	waivedItems: {},
 	stepsAccepted: [],
```

## B. `tests/scrub-refund-words.test.vitest.mts` (#424)

The stand-in for GitHub doesn't say whether the repo is private. #424 asks before each move back, so 8 tests about refunds get "Can't tell whether the repo is private" instead of the refund text they check. The same as in group 13.

```diff
+	// GitHub's answer says whether a repo is private, and a transfer back reads it.
+	mocks.identity.mockImplementation(async (name: string) => ({ ...(await repoIdentity(name)), private: true }));
 	const service = new ScrubService(
```

Seen in a run: without A 1 of 37 tests in scrub-marker fails, without B 8 in scrub-refund-words.
