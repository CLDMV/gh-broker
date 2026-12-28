/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/fake-github-idle.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The fake GitHub doesn't close a connection a client still holds (#550). A client that is
 * busy when the server closes an idle connection sends its next request into it.
 */

import { once } from "node:events";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { FakeGitHub } from "./helpers/fake-github.mts";

/**
 * A client of its own thread: one request, then it is held, running nothing, until this thread
 * lets it go, and sends a second one. It answers "ok", or why the second request failed.
 *
 * It is held inside an I/O callback and sends from there, as a daemon does that is busy while it
 * handles a call. On Node 24.24.0 the end of the connection is then not read before the request is
 * written, and a server that closes idle connections fails this row with "other side closed".
 * Node 26.15.1 passes it with such a server too.
 */
const CLIENT = `
const { stat } = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
const held = new Int32Array(workerData.shared);
const post = async () => {
	const res = await fetch(workerData.url, { method: "POST", body: "{}" });
	await res.arrayBuffer();
};
(async () => {
	await post();
	await new Promise(setImmediate);
	stat(process.execPath, async () => {
		parentPort.postMessage("idle");
		Atomics.wait(held, 0, 0);
		try {
			await post();
			parentPort.postMessage("ok");
		} catch (err) {
			parentPort.postMessage(String(err.cause?.message ?? err.message));
		}
	});
})();
`;

describe("the fake GitHub's idle connections (#550)", () => {
	it("takes the next request of a client that was busy while the connection was idle", { timeout: 60_000 }, async () => {
		const gh = new FakeGitHub();
		await gh.listen();
		const server = (gh as unknown as { server: Server }).server;
		const sockets: Socket[] = [];
		server.on("connection", (socket) => sockets.push(socket));
		const shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
		const client = new Worker(CLIENT, { eval: true, workerData: { shared, url: `${gh.url.api}/nothing` } });
		try {
			expect((await once(client, "message"))[0]).toBe("idle");
			// Let go only once the server has closed the idle connection; at once where it never closes one.
			const first = sockets[0];
			if (server.keepAliveTimeout > 0 && first && !first.destroyed) await once(first, "close");
			const answer = once(client, "message");
			const held = new Int32Array(shared);
			Atomics.store(held, 0, 1);
			Atomics.notify(held, 0);
			expect((await answer)[0]).toBe("ok");
		} finally {
			await client.terminate();
			await gh.close();
		}
	});
});
