# #504: existing test lines that change

## Setup of the failing save

Five existing tests use a state path in a folder that doesn't exist to stand for a full disk. Under the rule a missing folder also means no lock, so the call is refused before anything is spent or counted. They now use a real full disk: the lock can be made, the temp file can't. No assertion changes. The owner said yes and they are committed.

New file `tests/helpers/full-disk.mts`: `fullDisk` (node:fs with a failing temp file), `fullDiskAt(statePath)` (makes the folder, returns the path), `freeDisk(statePath)`.

### Added in each of the three files, after the imports

Reason: the mock has to be declared in the test file. `freeDisk` is not imported in `otp-machine-pin`.

    import { freeDisk, fullDiskAt } from "./helpers/full-disk.mts";

    vi.mock("node:fs", async (original) => (await import("./helpers/full-disk.mts")).fullDisk(await original()));

### 1. tests/otp-gate.test.vitest.mts, "refuses to open a window when the state can't be saved"

Reason: the folder must exist for the lock to be made.

    old: const h = harness({ statePath: join(ROOT, "no-such-dir", "state.json") });
    new: const h = harness({ statePath: fullDiskAt(join(ROOT, "no-such-dir", "state.json")) });

### 2. tests/otp-gate.test.vitest.mts, "after a failure that can't be saved, refuses that user until the counters are on disk"

Reason: the same, and ending the failure is now making room.

    old: const h = harness({ statePath: join(missing, "state.json"), maxFailures: 2 });
    new: const h = harness({ statePath: fullDiskAt(join(missing, "state.json")), maxFailures: 2 });
    old: mkdirSync(missing);
    new: freeDisk(join(missing, "state.json"));

### 3. tests/scrub-gate.test.vitest.mts, "refuses the call when the step cannot be persisted, and the code is then spent"

Reason: the same.

    old: // A state file in a directory that doesn't exist: the write fails the way a full disk does.
    new: // A full disk: the lock can be made, the temp file can't.
    old: const h = harness({ statePath: join(ROOT, "no-such-scrub-dir", "state.json") });
    new: const h = harness({ statePath: fullDiskAt(join(ROOT, "no-such-scrub-dir", "state.json")) });
    old: mkdirSync(join(ROOT, "no-such-scrub-dir"), { recursive: true });
    new: freeDisk(join(ROOT, "no-such-scrub-dir", "state.json"));

### 4. tests/scrub-gate.test.vitest.mts, "a scrub counter that cannot be saved blocks the normal gate too, until the flush lands"

Reason: the same, and the comments named the missing folder.

    old: // A bad scrub code cannot be counted: the state file sits in a directory that doesn't
    old: // exist, so the counter lives in memory only and the user is marked unsaved.
    new: // A bad scrub code cannot be counted: there is no room to save the state file, so the counter lives in memory only and the user is marked unsaved.
    old: const h = harness({ statePath: join(ROOT, "no-such-shared-dir", "state.json") });
    new: const h = harness({ statePath: fullDiskAt(join(ROOT, "no-such-shared-dir", "state.json")) });
    old: // the same way while the directory is still missing.
    new: // the same way while the disk is still full.
    old: // Once the directory exists, the flush lands on the next attempt (the scrub counter
    new: // Once there is room, the flush lands on the next attempt (the scrub counter
    old: mkdirSync(join(ROOT, "no-such-shared-dir"), { recursive: true });
    new: freeDisk(join(ROOT, "no-such-shared-dir", "state.json"));

### 5. tests/otp-machine-pin.test.vitest.mts, "a failed accept write still advances the global, so another user's code at that step is spent"

Reason: the same; this folder was never made.

    old: const h = harness({ statePath: join(ROOT, `threading-${n++}`, "state.json") });
    new: const h = harness({ statePath: fullDiskAt(join(ROOT, `threading-${n++}`, "state.json")) });

### Searched and not affected

All test files, read and searched, not run: every file that builds the real gate or a real state store, every `node:fs` mock, every `chmodSync`. The CLI tests (`agent-cli`, `otp-cli`) use stores without the lock or with existing folders. `scrub-reservations`, `scrub-delete`, `scrub-open`, `scrub-otp-busy` and the scrub store tests either don't take this lock or use existing folders. `otp-state` and `otp-state-store-pin` call `write` directly. `real-deps` mocks all of `node:fs` and takes no lock.

## The eight open lines

### 1. tests/lock.test.vitest.mts:73

Reason: telling whether the owner still runs takes its start time, so the lock names it.

    old: expect(during).toMatch(new RegExp(`^${process.pid}:[0-9a-f]+$`));
    new: expect(during).toMatch(new RegExp(`^${process.pid}:\\d*:[0-9a-f]+$`));

### 2. tests/lock.test.vitest.mts, row removed (was line 116)

Reason: a lock of a running owner is not taken, however old it is.

    old: ["a lock an hour old", () => `${LIVE}:x`, -HOUR],
    new: (removed)

### 3. tests/lock.test.vitest.mts, row removed (was line 117)

Reason: a date says nothing about whether the owner still runs.

    old: ["a lock dated an hour ahead", () => `${LIVE}:x`, HOUR],
    new: (removed)

### 4. tests/otp-cli-lock-order.test.vitest.mts:99

Reason: a lock may now stay as long as its owner runs, so the text says who holds it, not that a write is going on.

    old: expect(said).toContain(`the broker is writing ${statePath}`);
    new: expect(said).toContain(`holds the lock on ${statePath}`);

### 5. tests/otp-gate-lock.test.vitest.mts:36

Reason: a running owner's lock never runs out, so the refusal says what root does about one that stays.

    old: /^OTP could not be checked: another gh-broker process \(1\) is writing the OTP state\. The code was not used; send it again\. Nothing was run\.$/;
    new: /^OTP could not be checked: another gh-broker process \(1\) holds the lock on the OTP state\. If this goes on, root .+ still starts with "1:"\. The code was not used; send it again\. Nothing was run\.$/;

### 6. tests/otp-state-overlap.test.vitest.mts:145

Reason: the same as line 4, and the sentence now starts after the holder's text.

    old: /the broker is writing .*nothing was changed, run the command again/
    new: /holds the lock on .*Nothing was changed, run the command again/

### 7. tests/otp-state-overlap.test.vitest.mts:185

Reason: the same as line 5.

    old: expect(result.message).toMatch(/another gh-broker process .* is writing the OTP state\. The code was not used; send it again\./);
    new: expect(result.message).toMatch(
    new: 	/another gh-broker process .* holds the lock on the OTP state\..* The code was not used; send it again\./
    new: );

### 8. tests/only-missing.test.vitest.mts:246

Reason: the lock no longer guesses past failed file calls, so only the /proc read still drops its error.

    old: "lock.ts": 7,
    new: "lock.ts": 1,

Line 8 is not in the branch yet; the others are.

## Import line in tests/otp-gate-nolock.test.vitest.mts

Reason: the approved test asks that no state file was written and no longer reads one.

    old: import { mkdirSync, readFileSync, rmSync } from "node:fs";
    new: import { existsSync, mkdirSync, rmSync } from "node:fs";
