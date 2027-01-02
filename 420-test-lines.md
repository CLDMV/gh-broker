# Existing test lines that change with #420

Goes with `420.md`. Line numbers are e5274cd plus the branch in `tmp/worktree/382b`; "old" is the text as [#382](https://github.com/CLDMV/gh-broker/issues/382) leaves it. **10 existing lines change** (1 in `scrub-crash`, 5 in `scrub-verbs`, 4 in `scrub-unknown-reads`). None is removed. 5 lines are added to helpers and fixtures, plus the new routes in the GitHub fake. Nothing has been run.

If a step's first run shows another line, it comes back for sign-off and isn't adjusted.

**The review of the design changes nothing here.** `scrubGithub` and the constructor of `ScrubService` keep their form, so the tests that call them directly stay (`scrub-verbs`, `scrub-rest-routes`, `scrub-reader-routes` and others). The rule of one scrub at a time stays, and with it every line that checks it. The steps are the numbers in `420.md`; step 6 is PR 3 and step 9 is PR 6.

## Step 6: environments of personal repos are read

### `tests/scrub-verbs.test.vitest.mts:108`

Old:

```ts
	it("a user-owned repo never walks the environments route: its environment secrets read unknown", async () => {
```

New:

```ts
	it("a user-owned repo walks the environments route: its environment secrets are counted", async () => {
```

### `tests/scrub-verbs.test.vitest.mts:112` (comment; 111 is shown for context)

The comment says that no walk happens.

Old:

```ts
			// The repo GET answers a USER owner; the environments routes are present in the
			// spread — the explicit assertion below is what enforces that no walk happened.
```

New:

```ts
			// The repo GET answers a USER owner; the environments routes are present in the
			// spread — the explicit assertion below is what enforces that the walk happened.
```

### `tests/scrub-verbs.test.vitest.mts:124`

Old:

```ts
		// The environments of a repo no organization owns are not read, so the count is unknown.
```

New:

```ts
		// Personal repos can have environments. The one here, prod, has no secrets.
```

### `tests/scrub-verbs.test.vitest.mts:125`

Back to the line as it was before #382, now because the count was read.

Old:

```ts
		expect(set.secrets.environment).toBeNull();
```

New:

```ts
		expect(set.secrets.environment).toBe(0);
```

### `tests/scrub-verbs.test.vitest.mts:126`

Old:

```ts
		expect(ok.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

New:

```ts
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

**No longer checked:** that nothing is requested for a personal repo. That is reversed on purpose.

### `tests/scrub-unknown-reads.test.vitest.mts:200`

Old:

```ts
	it("a repo no organization owns has its environment secrets unknown, and no environments walk", async () => {
```

New:

```ts
	it("a repo no organization owns has its environment secrets counted, from an environments walk", async () => {
```

### `tests/scrub-unknown-reads.test.vitest.mts:203`

Old:

```ts
		expect(set.secrets.environment).toBeNull();
```

New:

```ts
		expect(set.secrets.environment).toBe(0);
```

### `tests/scrub-unknown-reads.test.vitest.mts:204`

Old:

```ts
		expect(set.unread?.["secrets.environment"]).toBe("did not cover environments: the owner is not an organization");
```

New:

```ts
		expect(set.unread?.["secrets.environment"]).toBeUndefined();
```

### `tests/scrub-unknown-reads.test.vitest.mts:205`

Old:

```ts
		expect(octokit.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

New:

```ts
		expect(octokit.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
```

**No longer checked:** the reason "did not cover environments" for a personal repo. The test below it (208, a missing owner type is unknown) stays and keeps that reason in use.

### `tests/scrub-packages-query.test.vitest.mts`, one new line after 43

The repo in this fixture belongs to a user, so its environments are asked for now.

```ts
	"GET /repos/{owner}/{repo}/environments": { total_count: 0, environments: [] },
```

## Step 9: the refusals go

### `tests/scrub-crash.test.vitest.mts:482`

The test that #382 set aside runs again. Its body doesn't change.

Old:

```ts
	it.skip("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

New:

```ts
	it("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
```

**No longer checked:** nothing. It checks more than today.

### `tests/scrub-crash.test.vitest.mts`, one new line after 74

The account's own holding repo.

```ts
	caseFake.repo("scrub-bot/example-holding", { ownerType: "User" });
```

### `tests/helpers/daemon.mts`, one new line after 54

```ts
			"scrub-bot-scrub-pat": "scrub-bot-pat-token",
```

### `tests/helpers/daemon.mts`, one new line after 96

```ts
			owners: { "scrub-bot": { credential: "cred:scrub-bot-scrub-pat", holding: "scrub-bot/example-holding" } },
```

Tests that use this config without that repo in their fake get one more log line, and scrub is off for `scrub-bot` only. An owner without a running scrub blocks no other tool.

### `tests/helpers/fake-github.mts`, new routes

- `POST /user/repos` next to the organization's create (956): the same answer, with the login as the owner and `ownerType: "User"`.
- `GET /repos/{owner}/{repo}/issue-types`, one line with an empty list.

## Lines of the other designs that go again

They aren't in the code yet, so they aren't counted above.

- `397.md`, new test 1: the personal half goes with step 9. The half about Issues stays.
- `420.md`, new test 19: added in step 6, goes in step 9.
