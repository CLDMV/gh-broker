/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-help-actions.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `scrub({ action: "help" })` is the only place an agent learns the arguments, so it has to
 * list every action the service dispatches, and the batch actions carry the argument names
 * and required-ness the service reads (src/scrub/service.ts: reserveBatch, batchApprove,
 * batchDraw, batchCancel).
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SCRUB_ACTIONS, SCRUB_ACTION_NAMES, SCRUB_BUDGETS } from "../src/core/verbs/scrub/actions.ts";

const decl = (action: string) => {
	const found = SCRUB_ACTIONS.find((a) => a.action === action);
	if (!found) throw new Error(`no ${action} in SCRUB_ACTIONS`);
	return found;
};
const props = (action: string): Record<string, any> => (decl(action).schema.properties ?? {}) as Record<string, any>;
const required = (action: string): string[] => (decl(action).schema.required ?? []) as string[];

describe("SCRUB_ACTIONS and the service's dispatcher", () => {
	// The action names the service's switch handles (everything but the `default` arm).
	const source = readFileSync(join(process.cwd(), "src", "scrub", "service.ts"), "utf8");
	const start = source.indexOf("switch (action) {");
	const end = source.indexOf("default:", start);
	const handled = [...source.slice(start, end).matchAll(/case "([a-z_]+)":/g)].map((m) => m[1]!);

	it("finds the dispatcher's actions (the scan itself works)", () => {
		expect(handled).toEqual(expect.arrayContaining(["help", "reserve", "batch_approve", "finish", "lock_release"]));
		expect(handled.length).toBeGreaterThanOrEqual(30);
	});

	it("lists every action the service handles, and nothing it doesn't (help serves the list, so it isn't in it)", () => {
		const listed = SCRUB_ACTIONS.map((a) => a.action);
		expect([...listed].sort()).toEqual(handled.filter((a) => a !== "help").sort());
		expect(new Set(listed).size).toBe(listed.length);
	});

	it("keeps SCRUB_ACTION_NAMES in step with the list", () => {
		for (const a of SCRUB_ACTIONS) expect(SCRUB_ACTION_NAMES.has(a.action)).toBe(true);
		for (const a of ["batch_approve", "batch_draw", "batch_cancel"]) expect(SCRUB_ACTION_NAMES.has(a)).toBe(true);
	});

	it("adds no budget name: the batch actions spend none of their own", () => {
		expect([...SCRUB_BUDGETS].sort()).toEqual(
			[
				"abortTransfers",
				"create",
				"dispatches",
				"edits",
				"holdingDeletes",
				"holdingMeta",
				"placeholderDeletes",
				"placeholders",
				"rebuildComments",
				"rebuilds",
				"relinks",
				"secretAccess",
				"settings",
				"snapshot",
				"transfersBack",
				"transfersOut"
			].sort()
		);
		expect(decl("batch_approve").budget).toBe("reservation"); // a code is consumed, like session_open
		expect(decl("batch_draw").budget).toBeNull();
		expect(decl("batch_cancel").budget).toBeNull();
	});
});

describe("the batch actions' arguments", () => {
	it("batch_approve takes the reservation, the code, the session and the token", () => {
		expect(Object.keys(props("batch_approve")).sort()).toEqual(["otp", "reservationId", "scrubToken", "session"]);
		expect([...required("batch_approve")].sort()).toEqual(["otp", "reservationId", "scrubToken", "session"]);
	});

	it("batch_draw names the grant and one repo, and takes no code", () => {
		expect(Object.keys(props("batch_draw")).sort()).toEqual(["grantId", "owner", "repo", "scrubToken", "session"]);
		expect([...required("batch_draw")].sort()).toEqual(["grantId", "owner", "repo", "scrubToken", "session"]);
	});

	it("batch_cancel names the grant, with items optional", () => {
		expect(Object.keys(props("batch_cancel")).sort()).toEqual(["grantId", "items", "scrubToken", "session"]);
		expect([...required("batch_cancel")].sort()).toEqual(["grantId", "scrubToken", "session"]);
		expect(props("batch_cancel").items.items).toEqual({ type: "string" });
	});
});

describe('reserve kind "batch"', () => {
	it("offers the batch kind and its step, scrubId and items", () => {
		expect(props("reserve").kind.enum).toEqual(["open", "delete", "npm_ack", "batch"]);
		expect(props("reserve").step.enum).toEqual(["open", "delete", "npm_ack"]);
		expect(props("reserve").scrubId.type).toBe("string");
		expect(props("reserve").items.type).toBe("array");
	});

	it("describes an item as {owner, repo} plus budgets (open) or packages (npm_ack)", () => {
		const item = props("reserve").items.items;
		expect(Object.keys(item.properties).sort()).toEqual(["accept", "budgets", "owner", "packages", "pulls", "repo"]);
		expect(item.required).toEqual(["owner", "repo"]);
	});

	it("does not require owner and repo of a batch, only of the kinds that read them", () => {
		expect(required("reserve")).toEqual(["kind", "session", "scrubToken"]);
		const [rule] = (decl("reserve").schema.allOf ?? []) as Array<{
			if: unknown;
			then: { required: string[] };
			else: { required: string[] };
		}>;
		expect(rule!.if).toEqual({ properties: { kind: { const: "batch" } }, required: ["kind"] });
		expect([...rule!.then.required].sort()).toEqual(["items", "scrubId", "step"]);
		expect([...rule!.else.required].sort()).toEqual(["owner", "repo"]);
		expect(props("reserve").owner.description).toMatch(/unused for "batch"/);
		expect(props("reserve").repo.description).toMatch(/unused for "batch"/);
	});
});
