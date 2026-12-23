/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-version.test.vitest.mts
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

/** A node candidate whose name has spaces in it, and what its version check prints. */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: h.spawnSync }));

import { nodeSourceDeps } from "../src/cli/real-deps.ts";

const PADDED = `/home/user/main${" ".repeat(60)}more text/node`;
const failure = async (): Promise<string> => {
	try {
		await nodeSourceDeps(() => {}).version(PADDED);
	} catch (err) {
		return (err as Error).message;
	}
	return "";
};

describe("a candidate's version check that fails", () => {
	it("shows a name with spaces as a name that is not shown (exit status)", async () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "" });
		expect(await failure()).toBe("(name not shown) --version exited 1");
	});
	it("shows a name with spaces as a name that is not shown (system error)", async () => {
		h.spawnSync.mockReturnValue({
			status: null,
			stdout: "",
			stderr: "",
			error: Object.assign(new Error(`spawnSync ${PADDED} ENOENT`), {
				code: "ENOENT",
				errno: -2,
				syscall: `spawnSync ${PADDED}`,
				path: PADDED
			})
		});
		const message = await failure();
		expect(message).toMatch(/^\(name not shown\) --version: ENOENT: no such file or directory/);
		expect(message).not.toContain("more text");
	});
	it("keeps a plain name", async () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "" });
		await expect(nodeSourceDeps(() => {}).version("/x/node")).rejects.toThrow("/x/node --version exited 1");
	});
});
