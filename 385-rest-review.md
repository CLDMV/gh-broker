# The fixes after the rest runs: 385a, 385b, 385c, 517

By reading only, nothing was run. The heads below have no run of their own that I saw: the four `slot16-*-rest.log` files are from before the fixes.

| Branch | Head | Result |
| --- | --- | --- |
| 385a | `3e693dc69702266dc1e495dd2d38fbe116f326b9` | accepted |
| 385b | `0c5e5a13ad5e2bd2526d6dd071a2c631afc775db` | accepted |
| 385c | `b0574af1aa0ff5cc8fe38010a72bfdff9a2a6b00` | accepted |
| 517 | `27ec734ca369bf69240d13d28a6b547936f5efda` | accepted (the merge, `a482b975`, `d073a6a2`, `a7578828`; not its older commits) |

"Accepted" is for the source and the changed rows. Two existing test lines stay red until the owner says yes (below). There is no must-fix.

## Still red: two lines for the owner

### 1. `tests/scrub-help-actions.test.vitest.mts` 114, on all four branches
It was red in all four logs and none of the new commits touches it. `385-test-lines.md` has the line for 385a only. **385c and 517 need a different one,** because an item also takes `pulls` there.

385a and 385b:

```diff
-		expect(Object.keys(item.properties).sort()).toEqual(["budgets", "owner", "packages", "repo"]);
+		expect(Object.keys(item.properties).sort()).toEqual(["accept", "budgets", "owner", "packages", "repo"]);
```

385c and 517, on top of that:

```diff
-		expect(Object.keys(item.properties).sort()).toEqual(["accept", "budgets", "owner", "packages", "repo"]);
+		expect(Object.keys(item.properties).sort()).toEqual(["accept", "budgets", "owner", "packages", "pulls", "repo"]);
```

### 2. `tests/scrub-batch-open-list.test.vitest.mts`, "matches what a delete line shows for the same repo", on 385c and 517
**The refusal is right.** The repo has 3 pull requests and nothing lists their numbers, so after the delete no notice could be put on them and the numbers would be lost. (The log stops one step earlier, at the missing `pullStates` stand-in. With only that added, `pullListRefusal` in `src/scrub/reservations.ts` 728 refuses, for the missing list.)

The smallest honest change gives the delete side what a real one has: a chain whose snapshot lists the three, GitHub's list, and the word that they are saved. No expected value changes, and the open side stays as it is.

```diff
-import { harness, READ_SET, cleanHarnessDirs } from "./scrub-batch-harness.mjs";
+import { chainFixture, harness, READ_SET, cleanHarnessDirs } from "./scrub-batch-harness.mjs";
```
```diff
-	const h = harness({ chains: [] });
+	// A delete needs a chain whose snapshot lists the pull requests.
+	const pulls = { "2": "closed", "3": "closed", "4": "closed" } as const;
+	const listed = chainFixture({ snapshot: { ...(chainFixture().snapshot as object), pulls } });
+	const h = harness({ chains: step === "delete" ? [listed] : [] });
+	h.github.pullStates = vi.fn(async () => pulls);
```
```diff
-		const [del] = await listOf("delete", {});
+		const [del] = await listOf("delete", { pulls: { saved: 3 } });
```

Small, not needed now: with no chain at all the refusal says "take settings_snapshot again", which can't be done before an open.

## The questions

1. **The further session's text: right.** `reserveResult` (`reservations.ts`) again lists the tags and says when the stops couldn't be read, after the lines about where the scrub stands. After the delete, with the new repo at the name, it says neither.
   - **In a batch:** a further session can't be opened there; a repo with an unfinished chain is refused. A first open in a batch lists the accepted tags in its line, and refuses when the stops can't be read. Unchanged.
   - **Lost in the rebase:** nothing else found. I compared every line that 385a (`ee6b48c9`), 385b (`2d54763f`) and 385c (`ea0273ed`) added with the files now. What is no longer there word for word was reshaped by the new base and still does the same: `nextToReturn` (the limit of ten, the "looked up once ten or fewer" text, the rate limit stop), the adoption in `preCheckNumber`, the delete's saved list, and the check for open notices in `finish`. This compares lines, so a line that moved to a wrong place could slip through; I read the places named here.
2. **`queueOnce`: right.** A missing `manual.md` stays silent. Any other error goes to the daemon's log with its reason, once per message, and the line is still queued. No row covers it. One would be good: `manual.md` as a folder, the line is queued and the warning is printed.
3. **The stand-ins hide nothing.**
   - `private: true`: GitHub always gives the field, and a move back needs a private repo (#424). The rows are about labels, and the check for private runs before them.
   - `scrubId`: an open has asked for it since v0.20.0, further sessions included. The rows were wrong, not the code.
4. See above.
5. **517's commits: right.**
   - `d073a6a2`: an issue read as unlocked, with nothing owed, drops the reason kept from an earlier lock. A debt is never dropped by it.
   - `a482b975`: the halted row now reaches the halt check, as `517-review.md` asked. The old one passed with or without it.
   - `a7578828`: three slots, all before the record; `issue_transfer_back` gets its number; `rebuilt` instead of `rebuilt-pending`, which `finish` refuses; a bad file is reported as corrupt and not thrown. All four are how the code behaves, and the `finish` row is stricter than before.
   - Small, not new: once the kept reason is gone, `relink lock` falls back to the snapshot. An issue that was locked at the snapshot and unlocked by a person since is locked again on its rebuilt copy.
   - **`cap-reads-all` (385b):** the limit never says stop, so the first `abort` reads on past ten. "abort looks at ten issues a call" fails.
   - **`second-read-node` (385c):** the node id comes from a second read. "takes over a lost notice with the node id of the check's own read" gives an answer only once, so it fails.
   - Each edit matches exactly one line.
