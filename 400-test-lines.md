# #400, #401, #396, #418: existing test lines that change

Goes with `400.md`. Line numbers and old text are from 1c89de5. All of it belongs to build step 1 (#400). Steps 2 to 9 change no existing line. Nothing has been run.

## What stops being checked

| # | Place | Stops being checked |
| --- | --- | --- |
| 1 | secret-store 43-65 | That the secrets file is written in place with `writeFileSync`. That is the bug. Content, mode and owner are checked on a real file in the new tests |
| 2 | secret-store 81-86 | That a broken secrets file reads as empty. That is the bug. Now it must throw |
| 3 | secret-store 28 and 30 | Nothing. Imports that 1 leaves unused |
| 4 | system 1026-1031 | That the config is written in place with `writeFileSync`. Checked on a real file in the new tests |

34 old lines in 4 places: 30 are removed (23 + 1 + 6) and 4 get new text (28, 81, 83, 85).

## tests/secret-store.test.vitest.mts

### 1. Lines 43-65, removed

These tests replace `node:fs` by a mock without `openSync`, `fsyncSync` and `renameSync`, so they can't follow a write through a temp file. Tests 1 and 2 of the design take their place in a new file.

```ts
describe("writeSecretsFile", () => {
	beforeEach(() => {
		vi.mocked(writeFileSync).mockReset();
		vi.mocked(chmodSync).mockReset();
		vi.mocked(chownSync).mockReset();
	});

	it("writes tab-indented JSON at 0640 and chowns to root:<gid> when a gid is given", () => {
		writeSecretsFile("/etc/s.json", { a: "tok" }, { gid: 42 });
		expect(writeFileSync).toHaveBeenCalledWith("/etc/s.json", '{\n\t"a": "tok"\n}\n', { mode: 0o640 });
		expect(chmodSync).toHaveBeenCalledWith("/etc/s.json", 0o640);
		expect(chownSync).toHaveBeenCalledWith("/etc/s.json", 0, 42);
	});

	it("honours a custom uid/mode, and skips chown without a gid (including no options at all)", () => {
		writeSecretsFile("/etc/s.json", {}, { uid: 7, gid: 9, mode: 0o600 });
		expect(chmodSync).toHaveBeenCalledWith("/etc/s.json", 0o600);
		expect(chownSync).toHaveBeenCalledWith("/etc/s.json", 7, 9);
		vi.mocked(chownSync).mockClear();
		writeSecretsFile("/etc/s.json", {});
		expect(chownSync).not.toHaveBeenCalled();
	});
});
```

### 2. Lines 81-86

```ts
	it("returns {} for a non-object or unparseable file", () => {
		mockRead.mockReturnValue("[1,2,3]" as any);
		expect(readSecretsFile("/x")).toEqual({});
		mockRead.mockReturnValue("not json" as any);
		expect(readSecretsFile("/x")).toEqual({});
	});
```

becomes

```ts
	it("throws for a non-object or unparseable file", () => {
		mockRead.mockReturnValue("[1,2,3]" as any);
		expect(() => readSecretsFile("/x")).toThrow(/\/x exists but can't be used/);
		mockRead.mockReturnValue("not json" as any);
		expect(() => readSecretsFile("/x")).toThrow(/\/x exists but can't be used/);
	});
```

### 3. Lines 28 and 30

```ts
import { readFileSync, existsSync, writeFileSync, rmSync, chmodSync, chownSync } from "node:fs";
```

becomes

```ts
import { readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
```

and this line is removed:

```ts
	writeSecretsFile,
```

## tests/system.test.vitest.mts

### 4. Lines 1026-1031, removed

```ts
	it("writeConfigFile writes tab-indented JSON as 0640 root:group", () => {
		sys.writeConfigFile("/etc/gh-broker/config.json", { a: 1 }, "g");
		expect(f.writeFileSync).toHaveBeenCalledWith("/etc/gh-broker/config.json", '{\n\t"a": 1\n}\n', { mode: 0o640 });
		expect(f.chmodSync).toHaveBeenCalledWith("/etc/gh-broker/config.json", 0o640);
		expect(f.chownSync).toHaveBeenCalledWith("/etc/gh-broker/config.json", 0, 42);
	});
```

## Checked and unchanged

- secret-store: "keeps only non-empty string values", "returns {} when the file is absent" and the `removeSecretsFile` tests.
- atomic-short-writes and holding-delete-archive-failure (from #388): same outcomes through the one function.
- otp-cli, agent-cli and otp-gate: `exclusive` is optional, so their stand-ins for reading and writing the state work without it. `otp rotate` writes no state while the last spent step is normal, and "service restarted" stays the last line.
- otp-state and otp-state-store-pin: a failed write still serves the attempted state, and the write still succeeds when the folder can't be synced. The lock is gone after each write, so the lists of files in the folder are the same.
- scrub-store: the failed write, the comparison, the recorded time, the `.bak`, the race between `reset` and the broker, and the text with `scrub reset` for a corrupt file.
- scrub-config: the refused revocation at start, the ids that can't be resolved, and the folder that can't be created.
- scrub-cli, scrub-cli-dispatch and scrub-cli-flags: `reset` and `import` over an unfinished chain still return 0, and `--force` stays an unknown flag.
