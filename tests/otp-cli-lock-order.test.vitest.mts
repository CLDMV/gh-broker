/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-cli-lock-order.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What the root commands do while they hold the OTP state lock (#418): only the read, the
 * decision and the write. Anything that can be slow (the journal entry, the output) comes after
 * the lock is released, so a hung journal can't keep the daemon waiting.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { otpCommand } from "../src/cli/otp-cli.ts";
import { agentCommand } from "../src/cli/agent-cli.ts";
import { emptyState, emptyUser, stateStore } from "../src/cli/otp.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "otp-cli-lock-order-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const entry = { ...emptyUser(), failures: 2 };
const withEntries = (users: string[]) => ({
	status: "ok",
	state: { ...emptyState(), users: Object.fromEntries(users.map((u) => [u, entry])) }
});

/** Deps whose lock records when it is taken and released, in the same list as the effects after it. */
function recorded() {
	const events: string[] = [];
	const made = makeDeps({
		readState: () => withEntries(["repo"]),
		writeState: () => events.push("write"),
		exclusive: (_path: string, work: () => unknown) => {
			events.push("lock");
			try {
				return work();
			} finally {
				events.push("unlock");
			}
		}
	});
	made.d.audit = () => events.push("audit");
	const log = made.d.log;
	made.d.log = (m: string) => {
		events.push("log");
		log(m);
	};
	return { ...made, events };
}

describe("root commands under the OTP state lock", () => {
	it("otp unlock writes the audit entry and prints only after the lock is released", async () => {
		const { d, events } = recorded();
		expect(await otpCommand("unlock", ["repo"], config, d)).toBe(0);
		expect(events).toEqual(["lock", "write", "unlock", "audit", "log"]);
	});

	it("otp unlock --all does the same", async () => {
		const { d, events } = recorded();
		expect(await otpCommand("unlock", ["--all"], config, d)).toBe(0);
		expect(events).toEqual(["lock", "write", "unlock", "audit", "log"]);
	});

	it("agent remove prints that the entry was cleared only after the lock is released", async () => {
		const { d, events } = recorded();
		expect(await agentCommand("remove", ["repo"], config, d)).toBe(0);
		const cleared = events.indexOf("write");
		expect(cleared).toBeGreaterThan(events.indexOf("lock"));
		expect(events.indexOf("unlock")).toBeGreaterThan(cleared);
		const lines = events.slice(events.indexOf("unlock") + 1);
		expect(lines).toContain("log");
	});

	it("a busy lock in agent remove says the agent is removed and the entry is cleared later, not that nothing changed", async () => {
		const dir = mkdtempSync(join(ROOT, "case-"));
		const statePath = join(dir, "state.json");
		symlinkSync("1:held", `${statePath}.lock`); // a live holder
		const store = stateStore({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }, { lockWait: 50 } as any);
		const { d, err } = makeDeps({
			readState: (p: string) => store.read(p),
			writeState: (p: string, s: any) => store.write(p, s),
			exclusive: (store as any).exclusive
		});
		const cfg = { ...config, otp: { seed: "cred:otp-seed", statePath } };
		expect(await agentCommand("remove", ["repo"], cfg as any, d)).toBe(0);
		const said = err.join("\n");
		expect(said).toContain(`the broker is writing ${statePath}`);
		expect(said).toContain('"sudo gh-broker otp unlock repo" clears it later');
		expect(said).not.toContain("nothing was changed");
	});
});
