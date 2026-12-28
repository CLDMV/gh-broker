/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/start-without-scrub.test.vitest.mts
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
 * The daemon starts when the config has no `scrub` block (issue #421): the real
 * `dist/index.mjs` (what the other daemon tests start; run `npm run build` first) as a child process against the harness's fake GitHub (127.0.0.1,
 * in-pod only, so nothing reaches the internet). Scrub is simply absent: not in the
 * tool list, and a call to it is refused by name while the rest of the broker works.
 */

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FakeGitHub } from "./helpers/fake-github.mts";
import { daemonSetup, daemonEnv, spawnDaemon, awaitSockets, SocketClient, type DaemonHandle } from "./helpers/daemon.mts";

describe("the daemon without a scrub block (issue #421)", () => {
	// Held at describe scope so afterEach can clean up when the test times out or throws: a
	// timed-out vitest test never reaches its own finally, and the child would be orphaned.
	let fake: FakeGitHub | undefined;
	let daemon: DaemonHandle | undefined;
	let client: SocketClient | undefined;
	let dir: string | undefined;

	afterEach(async () => {
		if (client) await client.close().catch(() => undefined);
		client = undefined;
		if (daemon) await daemon.kill();
		daemon = undefined;
		if (fake) await fake.close();
		fake = undefined;
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	it("starts, leaves scrub out of the tool list, answers another tool and refuses a scrub call", { timeout: 60_000 }, async () => {
		fake = new FakeGitHub();
		await fake.listen();
		dir = join(process.cwd(), "tmp", "start-without-scrub");
		rmSync(dir, { recursive: true, force: true });
		daemonSetup(dir, { fakeApi: fake.url.api, fakeMcp: fake.url.mcp, scrubToken: "unused" });
		// The same config with the scrub block taken out (the scrub tool rule stays, as a
		// deployed config that never configured scrub carries it).
		const configPath = join(dir, "config.json");
		const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
		delete config.scrub;
		writeFileSync(configPath, JSON.stringify(config, null, "\t"));

		if (!existsSync(join(process.cwd(), "dist", "index.mjs")))
			throw new Error("dist/index.mjs is missing: run `npm run build` before this test");
		daemon = spawnDaemon({ dir, env: daemonEnv(dir), fakeApi: fake.url.api });
		// Resolves when the sockets listen; a daemon that dies first rejects with its output.
		await awaitSockets(daemon);

		client = new SocketClient();
		await client.connect(join(dir, "agents", "repo.sock"));
		const names = (await client.listTools()).map((t) => t.name);
		expect(names).not.toContain("scrub");
		expect(names).toContain("otp_status");

		// Another tool that needs no network answers.
		await expect(client.call("otp_status", {})).resolves.toBeDefined();

		// A scrub call is refused by name, and the daemon is still up to answer afterwards.
		await expect(client.call("scrub", { action: "status" })).rejects.toThrow(/scrub/i);
		await expect(client.call("otp_status", {})).resolves.toBeDefined();
	});
});
