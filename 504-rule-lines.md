# #504, answer a) "no lock, no change": the three existing tests (draft, not run)

Names in the new text (`error`) may still change slightly while building; the final text comes with the run.

## 1. tests/otp-gate-nolock.test.vitest.mts (its only test)

Header comment, old:

    The OTP gate when the lock file can't be created (disk full, no permission): it works as it
    did before the lock, so a lock is never a new reason for the broker to refuse. The lock
    file's creation is made to fail here; the state file itself is written normally.

new:

    The OTP gate when the lock file can't be created (disk full, no permission): a call that would
    change the OTP state is refused, and its code is neither used nor counted. The lock file's
    creation is made to fail here; the state file itself could be written normally.

Test, old:

    it("a right code opens a window and a wrong one is counted", () => {
        fsState.failLock = true;
        ...
        expect(gate.authorize(TOOL, totpAt(KEY, T0), "repo")).toMatchObject({ otp: "opened" });
        let thrown: unknown;
        try {
            gate.authorize(TOOL, "000000", "bob");
        } catch (err) {
            thrown = err;
        }
        expect(thrown).toBeInstanceOf(OtpRefusal);
        expect((thrown as Error).message).toContain("(1 of 5 bad codes");
        expect(JSON.parse(readFileSync(statePath, "utf8")).users.bob.failures).toBe(1);
    });

new:

    it("a right and a wrong code are refused alike, neither is used or counted, and the right one works once a lock can be made", () => {
        fsState.failLock = true;
        ...
        const said = [totpAt(KEY, T0), "000000"].map((code) => {
            try {
                gate.authorize(TOOL, code, "repo");
            } catch (err) {
                expect(err).toBeInstanceOf(OtpRefusal);
                return (err as Error).message;
            }
        });
        expect(said[0]).toContain(`${statePath}.lock can't be made (EACCES`);
        expect(said[1]).toBe(said[0]);
        expect(existsSync(statePath)).toBe(false);
        fsState.failLock = false;
        expect(gate.authorize(TOOL, totpAt(KEY, T0), "repo")).toMatchObject({ otp: "opened" });
    });

## 2. tests/lock.test.vitest.mts:144

old:

    it("runs the work without a lock when none can be made, and says it isn't held", () => {
        const r = withLock(join(dir, "no-such-folder", "state.json"), 0, (l) => ({ held: l.held, still: l.still() }));
        expect(r).toEqual({ busy: false, value: { held: false, still: true } });
    });

new:

    it("doesn't run the work when no lock can be made, and says why", () => {
        const work = vi.fn();
        const r = withLock(join(dir, "no-such-folder", "state.json"), 0, work);
        expect(r).toMatchObject({ busy: true, error: expect.stringContaining("ENOENT") });
        expect(work).not.toHaveBeenCalled();
    });

## 3. tests/lock.test.vitest.mts:149

old title: `runs the work without a lock when a stale one can't be removed, and says so once`
new title: `doesn't run the work when a stale lock can't be moved, and says why`

old:

    expect(withLock(p, 0, (l) => l.held)).toEqual({ busy: false, value: false });
    expect(withLock(p, 0, (l) => l.held)).toEqual({ busy: false, value: false });
    const said = vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("can't be removed"));
    expect(said).toHaveLength(1);
    expect(String(said[0]![0])).toContain(`${p}.lock`);

new:

    const work = vi.fn();
    expect(withLock(p, 0, work)).toMatchObject({ busy: true, lockFile: `${p}.lock`, error: expect.stringContaining("EACCES") });
    expect(work).not.toHaveBeenCalled();

The setup lines around it (folder, planted lock, rights) stay.
