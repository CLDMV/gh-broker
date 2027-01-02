# Review of #445, #443 and #442

Read only; no test has run. "Green" and "red" below come from following the code and every stub by hand.

| Issue | Commit | Verdict |
| --- | --- | --- |
| [#445](https://github.com/CLDMV/gh-broker/issues/445) | `6bfb7761c1aa1b8a59d1a12a5326f9b9eaecd9b6` | Right fix. One small change first (`lstatSync`, below), then accept |
| [#443](https://github.com/CLDMV/gh-broker/issues/443) | `c5d27f08bcb6b20c6a12e41268b9cb92b709fe90` | Accept. Add one test row |
| [#442](https://github.com/CLDMV/gh-broker/issues/442) | `97720a70c86cf572f5af8ab99ac6ad29194ab584` | Accept. Add one test row |

The added rows are in the new test files, so they need no sign-off.

## Existing test lines that need a yes

All in `tests/system.test.vitest.mts`. Line numbers are the same on origin/next and 508e522. Three lines change and three are added.

**1. #445, after line 43: three new lines**

```ts
// The atomic writer has its own tests; here it is what writeCredsDropin hands its text to.
const wa = vi.hoisted(() => ({ fsyncPath: vi.fn(), resolveWriteTarget: (p: string) => p, writeFileFollowingLink: vi.fn() }));
vi.mock("../src/write-all.ts", () => wa);
```

**2. #445, line 272**

```ts
// old
		const [path, body, opts] = f.writeFileSync.mock.calls[0];
// new
		const [path, body, opts] = wa.writeFileFollowingLink.mock.calls[0]!;
```

**3. #445, line 280**

```ts
// old
		expect(f.writeFileSync.mock.calls[1][0]).toBe("/etc/systemd/system/other.service.d/creds.conf");
// new
		expect(wa.writeFileFollowingLink.mock.calls[1]![0]).toBe("/etc/systemd/system/other.service.d/creds.conf");
```

**4. #443, line 120**

```ts
// old
		route({ id: ok(), getent: fail(2) });
// new
		route({ "getent passwd": ok(), "getent group": fail(2) });
```

**5. #443, line 165**

```ts
// old
		route({ getent: ok(), id: fail(1) });
// new
		route({ "getent group": ok(), "getent passwd": fail(2) });
```

Why each is needed, and whether it still checks as much:

- **272 and 280:** the text no longer goes through `writeFileSync`, so the old lines can't pass. The new ones check the same path. Lines 273, 274 to 276 and 277 stay as they are and still check path, text and mode 0644. The real write is checked on real files in `creds-dropin.test`.
- **The added lines:** the file replaces all of `node:fs`, and its `realpathSync` has no `native`, so the real writer can't run there. Nothing else in this file uses `write-all.ts`.
- **120 and 165:** `userExists` asks `getent passwd`, as the issue wants. The old stubs answer all of `getent` the same way, so 120 would get "no such user" and 165 would find the user and create nothing. The assertions don't change.
- **Not needed: the addition after line 28** (`statSync: vi.fn()`). See the `lstatSync` change below.
- Line 174 (`getent: ok(), id: ok()`) still passes. The other `id` stubs feed `uidOf`, which hasn't changed.
- Trying `id` first and `getent` after a failure doesn't save a line: 165 would still be red.

## #445: the drop-in

**Change first:** in `writeCredsDropin`, use `lstatSync(place, { throwIfNoEntry: false })` instead of `statSync`, and drop the `statSync` import. `resolveWriteTarget` returns a path with no link left in it, so both give the same answer. `lstatSync` is already imported and already in the old test's stubs, which saves the line after 28.

Behaviour:

- **Mode and owner:** always 0644, whatever the umask or the old mode. The file belongs to the user who runs it, which is root.
- **Missing folder:** `mkdirp` still creates it first. A first write works.
- **Link to a file:** followed, and the link stays.
- **Link to `/dev/null`:** refused before anything is written there. Before, the text went into `/dev/null` and the install went on, with a service that had no credentials. An install on such a machine now stops with a clear line, which is right.
- **Link to nowhere:** refused. Before, the target was created. Same rule as for the config.
- **`daemon-reload`:** runs after a good write only.
- **Temp file:** its name ends in `.tmp`, and systemd only reads `*.conf` there.
- An ordinary install or upgrade prints nothing new.

Low, no change needed: two messages of the shared writer advise changing `secrets.path`, which doesn't fit a drop-in. They need a link in a folder others can write to, or a mounted file.

Tests:

- New file: all six rows green. On the old source five are red for the right reason (cut-off file, no stop before the rename, mode 0600 kept, mode under umask, other error). "Writes through a link to a file" passes on both, as a guard.
- Existing file: the row at 268 is red until the lines above are in.
- **Surviving mutant:** `!there.isFile()` changed to `there.isDirectory()`. The last row uses a folder, not a device. Pointing its link at `/dev/null` kills it and tests the case the comment names.
- Dropping `{ place }` also survives. It only matters if the link changes within the call.

## #443: failed lookups

**`getent passwd` against `id`:** both ask the same system sources, so users from LDAP or SSSD are found the same way. The installer already requires `getent`. All-digit names could differ, but `assertAgentName` refuses them.

Exit codes: 0 is there, 2 is not found, anything else stops. A signal is reported as such, and a missing `getent` is thrown by `run`.

**A limit:** `getent` also ends with 2 when a source such as LDAP doesn't answer and the lookup just comes back empty. So 2 isn't always proof. `id` is no better, and the issue asks for this rule. This is from knowledge of glibc, not tested here.

Behaviour:

- **`agent remove`** goes on to the end: the line is printed, then the saved folders and the lock state are cleared, exit 0.
- **`agent list`** shows the failure for that agent and lists the others.
- **`agent sync`** goes on and ends with 1. **`agent reconnect`** goes on and counts the user as missing.
- **`agent add`** stops before anything if the first lookup fails. If only the second fails, it still restarts and tests.
- **Install:** stops only on a real lookup failure. In the last step a failure prints a line and the install goes on.
- An ordinary run prints nothing new: a missing home is silent, and so is a process that ended (ENOENT, ESRCH). A home that can't be listed now prints one line per command, as the issue wants.

Tests:

- New file: all rows green. On the old source they are red for the right reason, apart from "agent add stops before anything", which passes on both as a guard.
- Existing file: the rows at 119 and 164 are red until lines 120 and 165 change.
- **Surviving mutant, add a row:** removing `code !== "ESRCH"`. That is what reading a process that just ended gives, so without it an ordinary `agent sync` could print a false warning. `fs` can be passed in, so the row is short:

```ts
	it("passes over a process that ends while it is read", () => {
		const warn = vi.fn();
		const gone = (): never => {
			throw Object.assign(new Error("ESRCH: no such process"), { code: "ESRCH" });
		};
		expect(sessionConfigFolders(uid, { warn, fs: { readdirSync: () => ["1"], statSync: () => ({ uid }), readHead: gone } })).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
	});
```

- `??=` changed to `=` survives too (first or last failure is named). Not worth a row.

## #442: one place for the config

- `agent add`, `remove` and `sync` work the place out once before the read and pass it to the read and the write. The write compares it again just before the rename.
- No other `agent` command writes the config. `list` and `reconnect` don't work the place out.
- **A place the link rules refuse** stops only the write. The read then uses the path, as before, and `remove` and a plain `sync` still finish.
- **First `agent add`:** the config is only written with `--claude-config`. If the path has changed, it stops before the agent is registered.
- **Missing config:** same message as before, "cannot read the broker config".
- **Lock:** the agent commands never held one for the config, and still don't. Two at once can still overwrite each other's change. That is older and not part of the issue.
- An ordinary command prints nothing new.

Tests:

- All rows green. On the old source the four rows for a changed path are red. Three fail because the other file is overwritten and nothing is said; the fourth fails because `configPlace` doesn't exist. The three rows for a path that stays pass on both, as guards.
- **Surviving mutant, add a row:** `d.readConfig(place)` changed to `d.readConfig()` in `cli.ts`. The read is half of the issue, and only `realDeps` is tested for it, not the command:

```ts
	it.each(["add", "remove", "sync"])("agent %s reads the config from its place", async (command) => {
		const readConfig = vi.fn(() => config);
		const { d } = deps({ readConfig });
		await runCli(["agent", command, "repo"], d);
		expect(readConfig).toHaveBeenCalledWith(first);
	});
```

`first` equals the place as long as the checkout itself isn't reached through a link. `realpathSync.native(first)` is safe either way.

## Merging

- `git merge-tree` finds no conflict for any pair of the three, `fix/secrets-path` (8464d51) and `fix/credential-store-rule` (877d128).
- The three share only `real-deps.ts` (#443 and #442) and `system.ts` (#445 and #443), in different places. All three together were not merged as one, because this git version takes only commits.
- The uncommitted work in worktree 428 touches none of their files.
- By content they fit too: #428 calls `writeCredsDropin` with the same arguments, and nothing there depends on `id`.
- `git merge-tree --write-tree` leaves a few unreferenced tree objects in the repo's object store. No branch, index or worktree changed.

## Texts

- Subjects are conventional (`test:` then `fix:`), each fix has its `Resolves`, and all six commits are signed.
- Comments and messages are true and plain. Nothing names a specific host.

---

# Second pass: rebased onto 992cf8e

Read only again; nothing was run. This replaces the "Merging" section above.

| Issue | Commit | Verdict |
| --- | --- | --- |
| #445 | `f7af36b3741bdc13b06de77b97fde77dbd095fdd` | Accepted |
| #443 | `678021eb518843ec8f90dfae7b3dcd0403d5a484` | Accepted, if the yes covers `only-missing` line 234 (below) |
| #442 | `a6b7ebea229708e3899287beeef07eb3377391d3` | Correct on 992cf8e, but it shouldn't merge on its own beside #428 (below) |

## Same change as before?

Yes. In all three, `git range-diff` shows the first two commits as identical. What came on top:

- **#445:** `lstatSync` instead of `statSync`, the `/dev/null` row, and the approved lines in `system.test`. The row refuses any write to `/dev` itself, so a broken version can't harm the machine.
- **#443:** the ESRCH row, lines 120 and 165, the count in `only-missing`, and the two folder reads through `listIfThere`.
- **#442:** the row for the place the read gets, for all three commands.

**What #444 and #447 changed around them:** nothing new. The old base 508e522 already had their content; none of the files the fixes touch, nor `exists.ts`, `places.ts` and `write-all.ts`, differs between 508e522 and 992cf8e.

**`listIfThere` in #443:** same behaviour. A missing folder is empty and silent, any other error is reported. Its new second argument is optional, so the other callers are unaffected.

## Existing test lines

- **#445:** three lines after 43, and 272 and 280. As listed above.
- **#443:** `system.test` 120 and 165, as listed above, and **`tests/only-missing.test.vitest.mts` line 234**:

```ts
// old
			"cli/mcp-config.ts": 4,
// new
			"cli/mcp-config.ts": 1,
```

- **#442:** none.

Line 234 was missing from my first list. That was my mistake: the test counts `catch` lines that drop the error, and #443 removes three of four. The new number is right and stricter. `report-rebase.md` shows the diff but no approval, so check that the owner's yes names this line.

## Red rows

None expected on any of the three heads. The other counts in `only-missing` still match (`system.ts` stays at 4 dropped errors and 5 `existsSync`).

## One function per rule

- **#445:** no duplicate. Nothing on next decides whether the place is a file, and the write goes through the shared writer. The path of `creds.conf` is written out in both `writeCredsDropin` and `removeCredsDropin`; that is older.
- **#443:** no duplicate. `passwdEntry` is now the only `getent passwd`, for both `userExists` and `userInfo`, and `listIfThere` decides what a missing folder is.
- **#442:** no duplicate on next: both it and the installer use `resolveWriteTarget`. **Beside #428 it is one**, see below.

## The three together, and with #428 PR 1 (783b04e)

The three merge with each other without conflict, pair by pair.

| With 783b04e | Conflict | What to do |
| --- | --- | --- |
| #443 | none | Nothing. The merged `exists.ts` and the counts in `only-missing` fit |
| #445 | `system.ts`, `writeCredsDropin` | Keep #445's block, with `credFile(credsDir, n)` from #428 in the `lines` line. Drop the `writeFileSync` line and import |
| #442 | `real-deps.ts`, `readConfig` and `writeConfig` | Don't keep both |

**#442 and #428 answer the same question twice.** `guardedConfig` in #428 remembers the text a command read and, under the lock, refuses to write if the path now gives other text. A link changed in between is caught by that, for every command that writes the config. A changed link to a file with the same text does no harm. #442 answers it a second time in `cli.ts`, with its own `configPlace`, its own list of commands and another message.

**Recommendation:** close #442 through #428 PR 1 and don't merge this branch:

- take #428's side in `real-deps.ts`, and leave out `configPlace`, the `place` arguments and the wrapper in `cli.ts`;
- move the rows of `agent-config-place.test` over: `add`, `sync` and `remove` with a link changed in between, the link that stays a link, and the refused place that stops only the write;
- expect #428's message ("was changed meanwhile") there. The rows for `configPlace` and for the place handed to the read go.

If #442 merges first, #428 has to change those rows as existing lines, each with a yes.

**For #445 in #428, optional:** #428 checks before the first change, but not the drop-in. A masked drop-in still stops the run only in the store step. If that check is wanted earlier, it should be one function that both the check and `writeCredsDropin` call.

## Texts

Conventional subjects, one `Resolves` per branch, all commits signed, no specific host.
