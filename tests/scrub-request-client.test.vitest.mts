/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-request-client.test.vitest.mts
 *	@Date: 2026-12-25T15:32:41-08:00 (1798241561)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:32:41-08:00 (1798241561)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The limited client sends through `request(route, params)` and hands out nothing else (#395). */

import { describe, expect, it } from "vitest";
import { limitedClient } from "../src/scrub/request-limit.ts";

describe("the limited client", () => {
	const request = Object.assign(async () => ({}), { defaults: () => {}, endpoint: {} });
	const client = limitedClient(() => ({ request, graphql: () => {}, rest: {} }) as never, 20)();

	it("hands out nothing but request", () => {
		expect(() => Reflect.get(client, "graphql")).toThrow(/client\.graphql has no time limit/);
		expect(() => Reflect.get(client, "rest")).toThrow(/client\.rest has no time limit/);
	});

	it("hands out nothing of request, which is only called", () => {
		expect(() => Reflect.get(client.request, "defaults")).toThrow(/request\.defaults has no time limit/);
		expect(() => Reflect.get(client.request, "endpoint")).toThrow(/request\.endpoint has no time limit/);
	});

	it("can still be awaited", async () => {
		await expect(Promise.resolve(client)).resolves.toBe(client);
		await expect(Promise.resolve(client.request)).resolves.toBe(client.request);
	});
});
