/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-call-check.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** A scrub call is held against the action list before anything runs (#387), and no refusal repeats what it was sent. */

import { afterAll, describe, expect, it, vi } from "vitest";
import { SCRUB_ACTIONS, SCRUB_LIST, SCRUB_SCHEMA } from "../src/core/verbs/scrub/actions.ts";
import { packageList } from "../src/scrub/reservations.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, T0 } from "./scrub-batch-harness.mjs";

// A path held in a variable: on a source without the module the rows fail on their own assertions.
const MODULE = "../src/core/verbs/scrub/check.ts";
const check: any = await import(/* @vite-ignore */ MODULE).catch(() => undefined);
const checked = (args: Record<string, unknown>): any => check?.checkCall(args) ?? { ok: undefined };

afterAll(cleanHarnessDirs);

/** A value no refusal may hold. */
const MARK = "zz-marker-91";
const TOKEN = "f".repeat(64);
const T = { scrubToken: TOKEN };
const CONSUME = { reservationId: "r-1", session: "sess-1", ...T, otp: "123456" };
const RESERVE = { action: "reserve", session: "sess-1", ...T };
const REPO = { owner: "example-org", repo: "repo" };
const ITEM = { owner: "example-org", repo: "repo" };
const BATCH = { ...RESERVE, kind: "batch", scrubId: "scrub-1", step: "open", items: [ITEM] };

/** One accepted call of every action, and of every kind, step and field. */
const VALID: Array<Record<string, unknown>> = [
	{ ...RESERVE, ...REPO, kind: "open", scrubId: "scrub-1", budgets: {}, continuation: false, accept: ["release.tags"] },
	{ ...RESERVE, ...REPO, kind: "delete", accept: ["release.tags"], pulls: { saved: 0 } },
	{ ...RESERVE, ...REPO, kind: "npm_ack", packages: ["@example/pkg"] },
	{ ...BATCH, items: [{ ...ITEM, budgets: { transfersOut: 1 }, accept: ["release.tags"] }] },
	{ ...BATCH, step: "delete", items: [{ ...ITEM, pulls: { saved: 1 } }] },
	{ ...BATCH, step: "npm_ack", items: [{ ...ITEM, packages: ["pkg"] }] },
	{ action: "cancel", reservationId: "r-1", ...T },
	...["batch_approve", "session_open", "repo_delete", "npm_ack"].map((action) => ({ action, ...CONSUME })),
	{ action: "session_open", ...CONSUME, otp: 42 },
	{ action: "batch_draw", grantId: "grant-1", ...REPO, session: "sess-1", ...T },
	{ action: "batch_cancel", grantId: "grant-1", session: "sess-1", items: ["example-org/repo"], ...T },
	{ action: "session_close", repo: "repo", ...T },
	{ action: "session_status" },
	{ action: "pending" },
	{ action: "settings_restore", kinds: ["labels", "actions"], ...T },
	{ action: "issue_transfer_back", originalNumber: 1, ...T },
	{ action: "issue_rebuild", original_number: 1, title: "t", body: "", ...T },
	{ action: "comment_rebuild", issue_number: 1, comment: 5, body: "b", ...T },
	{ action: "placeholder_create", kind: "pull", ...T },
	{ action: "placeholder_delete", node: "n", ...T },
	{ action: "holding_delete", node: "n", ...T },
	{ action: "relink", original: 1, field: "sub_issue", value: 2, ...T },
	{ action: "relink", original: 1, field: "issue_type", value: "Bug", ...T },
	{ action: "relink", original: 1, field: "labels", value: ["bug"], ...T },
	{ action: "relink", original: 1, field: "milestone", value: "v1", ...T },
	...["state", "lock", "pin"].map((field) => ({ action: "relink", original: 1, field, ...T })),
	{ action: "issue_edit", issue: 1, comment: 2, body: "b", ...T },
	{ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" }, ...T },
	{ action: "restore_waive", kind: "secret_access", item: "i", reason: "r", ...T },
	{ action: "issue_search", words: ["made-up-word"], reason: "r", ...T },
	{ action: "search_words", repo: "example-org/repo", ...T },
	{ action: "search_report", repo: "example-org/repo", report: {}, ...T },
	...[
		"repo_create",
		"settings_snapshot",
		"settings_diff",
		"holding_labels",
		"issue_transfer_out",
		"secret_access",
		"abort",
		"finish",
		"lock_release"
	].map((action) => ({ action, ...T }))
];

const nameOf = (call: Record<string, unknown>): string => [call.action, call.kind, call.step, call.field].filter(Boolean).join(" ");

/** The answer to a call that must be refused: it names the action and holds nothing that was sent. */
function refused(args: Record<string, unknown>): string {
	const answer = checked(args);
	expect(answer).toMatchObject({ ok: false, action: args.action });
	expect(answer.text).not.toContain(MARK);
	expect(answer.text).not.toContain(TOKEN);
	expect(answer.text.length).toBeLessThanOrEqual(1000);
	return answer.text;
}

/** Values of no form any argument takes. */
const wrongFor = (name: string): unknown[] => [null, name === "continuation" ? MARK : true];

describe("every accepted call passes", () => {
	it.each(VALID.map((call) => [nameOf(call), call] as const))("%s", (_name, call) => {
		expect(checked(call)).toMatchObject({ ok: true, call: { action: call.action, args: call } });
	});

	it("has a call for every action", () => {
		expect([...new Set(VALID.map((call) => call.action))].sort()).toEqual(SCRUB_LIST.map((e) => e.action).sort());
	});

	it("help answers whatever else is in the call", () => {
		expect(checked({ action: "help", [MARK]: null })).toMatchObject({ ok: true });
	});
});

describe("a call with something wrong is refused", () => {
	const wrong = VALID.flatMap((call) =>
		Object.keys(call)
			.filter((name) => name !== "action")
			.flatMap((name) => wrongFor(name).map((value) => [`${nameOf(call)}: ${name} ${JSON.stringify(value)}`, call, name, value] as const))
	);

	it.each(wrong)("%s", (_row, call, name, value) => {
		expect(refused({ ...call, [name]: value })).toContain(`"${name}"`);
	});

	it.each(VALID.map((call) => [nameOf(call), call] as const))("%s with an argument it doesn't have", (_name, call) => {
		refused({ ...call, [MARK]: MARK });
	});

	const rows: Array<[string, Record<string, unknown>]> = [
		["a comment id as text", { action: "issue_edit", issue: 1, comment: "555", body: "b", ...T }],
		["a label that isn't text", { action: "relink", original: 1, field: "labels", value: ["bug", 7], ...T }],
		["a value for state", { action: "relink", original: 1, field: "state", value: "closed", ...T }],
		["an unknown kind", { action: "settings_restore", kinds: ["labels", MARK], ...T }],
		["a kind twice", { action: "settings_restore", kinds: ["labels", "labels"], ...T }],
		["inputs as text", { action: "dispatch", entry: "e", inputs: MARK, ...T }],
		["a boolean input", { action: "dispatch", entry: "e", inputs: { dry_run: false }, ...T }],
		["items not text", { action: "batch_cancel", grantId: "g", session: "sess-1", items: [42], ...T }],
		["no items", { action: "batch_cancel", grantId: "g", session: "sess-1", items: [], ...T }],
		["a session with a space", { action: "batch_draw", grantId: "g", ...REPO, session: "a b", ...T }],
		["a bad package", { ...RESERVE, ...REPO, kind: "npm_ack", packages: ["Bad_Package!"] }],
		["an owner with a slash", { ...RESERVE, ...REPO, kind: "delete", owner: "a/b" }],
		["a repo of two dots", { ...RESERVE, ...REPO, kind: "delete", repo: ".." }],
		["budgets on a delete", { ...RESERVE, ...REPO, kind: "delete", budgets: {} }],
		["a batch continuation", { ...BATCH, continuation: true }],
		["a batch accept", { ...BATCH, accept: ["release.tags"] }],
		["a second item without packages", { ...BATCH, step: "npm_ack", items: [{ ...ITEM, packages: ["p"] }, ITEM] }],
		["packages on a delete item", { ...BATCH, step: "delete", items: [{ ...ITEM, packages: ["p"] }] }],
		["an unknown item field", { ...BATCH, items: [{ ...ITEM, [MARK]: 1 }] }],
		["an item that isn't one", { ...BATCH, items: [MARK] }],
		["an unknown budget", { ...RESERVE, ...REPO, kind: "open", scrubId: "s", budgets: { [MARK]: 1 } }],
		["no kind", { ...RESERVE }],
		["no step", { ...BATCH, step: MARK }],
		["several missing", { action: "session_open" }],
		["a code of letters", { action: "session_open", ...CONSUME, otp: "abc" }],
		["a code in a list", { action: "session_open", ...CONSUME, otp: [1] }],
		["a name of Object's", { action: "abort", constructor: 1, ...T }],
		["a proto name", JSON.parse(`{"action":"abort","scrubToken":"${TOKEN}","__proto__":1}`)]
	];
	it.each(rows)("%s", (_what, args) => {
		refused(args);
	});

	it.each(["5", true, [5], "0x10", 1.5, 0, -1, 2 ** 53])("a number sent as %j", (originalNumber) => {
		expect(refused({ action: "issue_transfer_back", originalNumber, ...T })).toContain(`"originalNumber"`);
	});

	it("an unknown action names no action", () => {
		const answer = checked({ action: MARK });
		expect(answer.ok).toBe(false);
		expect(answer.action).toBeUndefined();
		expect(answer.text).not.toContain(MARK);
	});
});

describe("words the list gives a refusal", () => {
	it.each([
		["an action without arguments", { action: "session_status", extra: 1 }, "it takes no arguments"],
		["no step", { ...BATCH, step: undefined }, `needs a "step": "open", "delete" or "npm_ack"`],
		["an unknown step", { ...BATCH, step: MARK }, `needs a "step": "open", "delete" or "npm_ack"`],
		["a placeholder kind", { action: "placeholder_create", kind: MARK, ...T }, `"kind" is "pull" or left out`]
	] as Array<[string, Record<string, unknown>, string]>)("%s", (_what, args, said) => {
		expect(refused(args)).toContain(said);
	});
});

describe("a stored package name with a line break", () => {
	it("is shown quoted and escaped", () => {
		expect(packageList(["ok", "Bad\nName"])).toBe('ok, "Bad\\nName"');
	});
});

describe("an input's type refusal", () => {
	const send = (inputs: Record<string, unknown>) => refused({ action: "dispatch", entry: "e", inputs, ...T });

	it("names dry_run, which the broker knows", () => {
		expect(send({ dry_run: false })).toContain(`"dry_run"`);
	});

	it("names no other input", () => {
		expect(send({ [MARK]: false })).toContain(`"inputs"`);
	});
});

describe("the call's own token and code in a second place", () => {
	const nested = (depth: number, value: unknown): unknown => Array.from({ length: depth }).reduce<unknown>((v) => [v], value);
	const rows: Array<[string, Record<string, unknown>, string]> = [
		["as the session", { ...RESERVE, ...REPO, kind: "delete", session: TOKEN }, `"session"`],
		["inside a text", { action: "issue_edit", issue: 1, body: `x${TOKEN}y`, ...T }, `"body"`],
		["in an item", { ...BATCH, items: [ITEM, { ...ITEM, repo: TOKEN }] }, `"repo"`],
		["as a name", { action: "abort", [TOKEN]: 1, ...T }, "the name of an argument"],
		["deep down", { action: "abort", x: nested(100_000, TOKEN), ...T }, "scrubToken"],
		["the code with separators", { action: "session_open", ...CONSUME, reservationId: "123 456" }, `"otp"`]
	];
	it.each(rows)("%s", (_what, args, said) => {
		const text = refused(args);
		expect(text).toContain(said);
		expect(text).not.toContain("123 456");
	});

	it.each([
		["a short token inside a text", { action: "issue_edit", issue: 1, body: "at tok-1234", scrubToken: "tok-1" }],
		["a number inside a text", { action: "session_open", ...CONSUME, reservationId: "r 123456 x" }]
	])("%s is no second place", (_what, args) => {
		expect(checked(args)).toMatchObject({ ok: true });
	});

	it("leaves an empty token to be reported as missing", () => {
		expect(checked({ ...RESERVE, ...REPO, kind: "delete", session: "", scrubToken: "" }).text).toContain(
			`needs "session" and "scrubToken"`
		);
	});
});

/** A service that shows whether a call got past the check: it reads the state, GitHub or the gate. */
async function refusedEarly(args: Record<string, unknown>): Promise<Error & { scrub?: { action: string } }> {
	const h = harness({ grants: [grantFixture()] });
	const read = vi.spyOn(h.store, "read");
	const prune = vi.spyOn(h.store, "prune");
	const before = JSON.stringify(h.readState());
	const error = await h.call(args).then(
		() => new Error("the call ran"),
		(err) => err
	);
	expect(read).not.toHaveBeenCalled();
	expect(prune).not.toHaveBeenCalled();
	for (const fn of Object.values(h.github)) expect(fn).not.toHaveBeenCalled();
	expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	expect(JSON.stringify(h.readState())).toBe(before);
	return error;
}

describe("a refused call reads nothing, spends nothing and reaches no gate", () => {
	it.each([
		["a wrong form", { action: "session_status", scrubToken: MARK }],
		["a code of letters", { action: "session_open", ...CONSUME, otp: "abc", scrubToken: "tok-1" }],
		["a bad package", { ...RESERVE, ...REPO, kind: "npm_ack", packages: ["Bad_Package!"] }],
		["a session with a space", { action: "batch_draw", grantId: "grant-1", ...REPO, session: "a b", scrubToken: "tok-1" }],
		["an unknown action", { action: MARK }]
	] as Array<[string, Record<string, unknown>]>)("%s", async (_what, args) => {
		const error = await refusedEarly(args);
		expect(error.message).not.toContain(MARK);
		expect(error.scrub?.action).toBe(args.action === MARK ? undefined : args.action);
	});
});

describe("session_close names the live session, also the only one", () => {
	const close = (repo: string) => ({ action: "session_close", repo, scrubToken: "tok-1" });

	it("refuses another repo and leaves the session open", async () => {
		const h = harness();
		await expect(h.call(close("example-org/other"))).rejects.toThrow('no live session of yours in a chain at the "repo" given');
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.sessions[0]!.closedAt).toBeUndefined();
	});

	it.each(["example-org/repo", "repo", "Example-Org/Repo"])("closes by %s", async (repo) => {
		const h = harness();
		await expect(h.call(close(repo))).resolves.toMatchObject({ closed: "example-org/repo" });
	});
});

describe("an empty list of losses", () => {
	it.each([
		["a reserve", { ...RESERVE, ...REPO, kind: "delete", accept: [] }],
		["an item of a batch", { ...BATCH, items: [{ ...ITEM, accept: [] }] }]
	] as Array<[string, Record<string, unknown>]>)("means none on %s", (_what, args) => {
		expect(checked(args)).toMatchObject({ ok: true });
	});
});

describe("a scrubId that matched nothing isn't repeated", () => {
	const open = { action: "reserve", kind: "open", session: "sess-1", scrubToken: "tok-1", scrubId: MARK, budgets: {}, continuation: true };
	const batch = {
		action: "reserve",
		kind: "batch",
		step: "delete",
		session: "sess-1",
		scrubToken: "tok-9",
		scrubId: MARK,
		items: [{ owner: "example-org", repo: "repo" }]
	};
	it.each([
		["a continuation without a chain", { ...open, owner: "example-org", repo: "missing" }, "no unfinished chain of this scrub", undefined],
		["a continuation of another scrub's chain", { ...open, ...REPO }, `not to the one in "scrubId"`, "example-org/repo"],
		["a batch item of another scrub's chain", batch, `not the one in "scrubId"`, undefined]
	] as Array<[string, Record<string, unknown>, string, string | undefined]>)("%s", async (_what, args, said, target) => {
		const h = harness();
		const error = await h.call(args).then(
			() => new Error("the call ran"),
			(err) => err
		);
		expect(error.message).toContain(said);
		expect(error.message).not.toContain(MARK);
		expect(error.scrub?.target).toBe(target);
		expect(JSON.stringify(error.scrub ?? {})).not.toContain(MARK);
	});
});

describe("what matched nothing isn't repeated by the handlers", () => {
	const confirmed = { attempted: iso(T0), confirmed: iso(T0) };
	const created = { phase: "created", newId: 11, delete: confirmed, create: confirmed };
	const ARGS = { session: "sess-1", scrubToken: "tok-1" };
	const open = { action: "reserve", kind: "open", ...ARGS, scrubId: "scrub-9", budgets: {} };
	const rows: Array<[string, Record<string, unknown>, string, Record<string, unknown>?]> = [
		["a grant", { action: "batch_cancel", grantId: MARK, ...ARGS }, "no batch grant with this id"],
		["a draw's grant", { action: "batch_draw", grantId: MARK, ...REPO, ...ARGS }, "no batch grant with this id"],
		[
			"a repo outside the grant",
			{ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: MARK, ...ARGS },
			"is not listed in grant grant-1"
		],
		["a repo to open", { ...open, owner: "example-org", repo: MARK }, `no repo at the "owner" and "repo" given`],
		[
			"a repo of a batch",
			{ ...BATCH, ...ARGS, items: [{ owner: "example-org", repo: MARK }] },
			`item 1: no repo at the "owner" and "repo" given`
		],
		["an issue", { action: "issue_transfer_back", originalNumber: 9191, scrubToken: "tok-1" }, `has this "originalNumber"`, created],
		["a node", { action: "placeholder_delete", node: MARK, scrubToken: "tok-1" }, `the "node" given is not a placeholder`, created]
	];
	it.each(rows)("%s", async (_what, args, said, chain) => {
		const h = harness({ grants: [grantFixture()], ...(chain ? { chains: [chainFixture(chain)] } : {}) });
		const error = await h.call(args).then(
			() => new Error("the call ran"),
			(err) => err
		);
		expect(error.message).toContain(said);
		expect(error.message).not.toContain(MARK);
		expect(error.message).not.toContain("9191");
		expect(JSON.stringify(error.scrub ?? {})).not.toContain(MARK);
	});

	it("shows a repo the store holds, as it holds it", async () => {
		const name = `example-org/${"r".repeat(45)}`;
		const h = harness({ chains: [chainFixture({ oldName: name })] });
		await expect(h.call({ ...open, owner: "Example-Org", repo: "r".repeat(45) })).rejects.toThrow(`no repo at ${name}`);
	});

	it("a drawn item is named as the grant holds it", async () => {
		const grant = grantFixture();
		const items = (grant.items as Array<Record<string, unknown>>).map((item) => ({ ...item, status: "drawn" }));
		const h = harness({ grants: [{ ...grant, items }] });
		const draw = h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "Example-Org",
			repo: "REPO",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		await expect(draw).rejects.toThrow("the item example-org/repo is drawn");
	});

	it("limits are named, never the sum or the count", async () => {
		const h = harness();
		const sum = h.call({ ...open, ...REPO, budgets: { transfersOut: 90_011 } });
		await expect(sum).rejects.toThrow("sum is over scrub.maxOps");
		await expect(sum).rejects.not.toThrow("90011");
	});

	it("a dispatch is judged by its entry before any read", async () => {
		const h = harness({ chains: [chainFixture({ phase: "restored", newId: 11, create: { attempted: iso(T0), confirmed: iso(T0) } })] });
		const entry = { workflow: "onboard.yml", repo: "example-org/tools", inputs: { dry_run: ["false"] }, repoInput: "repo" };
		const ids = { holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" };
		const service = new ScrubService(
			h.store,
			() => ids,
			() => undefined,
			{ gate: h.gate, github: h.github, now: () => h.clock.t, dispatch: [entry] as never }
		);
		const send = (over: Record<string, unknown>) =>
			service.handle(
				{ action: "dispatch", entry: "onboard.yml", scrubToken: "tok-1", ...over },
				{ user: "repo", connection: "c1a2b3c4d5e6f7a8" }
			);
		const rows: Array<[Record<string, unknown>, string]> = [
			[{ entry: MARK }, `"entry" isn't in the config's dispatch list`],
			[{ inputs: { [MARK]: "1" } }, `one of the "inputs" given is not allowlisted`],
			[{ inputs: { constructor: "1" } }, `one of the "inputs" given is not allowlisted`],
			[{ inputs: { dry_run: MARK } }, `input "dry_run" has a value that is not one of`],
			[{ inputs: { repo: MARK } }, "must match it exactly (example-org/repo)"]
		];
		for (const [over, said] of rows) {
			const error = await send(over).then(
				() => new Error("the call ran"),
				(err) => err
			);
			expect(error.message).toContain(said);
			expect(error.message).not.toContain(MARK);
		}
		for (const fn of Object.values(h.github)) expect(fn).not.toHaveBeenCalled();
	});

	it("gives the place of a hex text that is no commit, not the text", async () => {
		const movedOut = { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1, landedNode: "l-1" } };
		const h = harness({
			chains: [chainFixture({ phase: "walked", newId: 11, nextNumber: 2, movedOut, create: { attempted: iso(T0), confirmed: iso(T0) } })]
		});
		Object.assign(h.github, {
			defaultBranch: vi.fn(async () => "main"),
			issueBody: vi.fn(async () => "first\nat aaaaaaa1 now"),
			commitResolves: vi.fn(async () => false)
		});
		const edit = h.call({ action: "issue_edit", issue: 1, body: "first\nat bbbbbbb2 now", scrubToken: "tok-1" });
		await expect(edit).rejects.toThrow(`the new hex token at line 2, character 4 of "body" is not a commit`);
		await expect(edit).rejects.not.toThrow("bbbbbbb2");
	});
});

/** Whether a value is one the advertised property takes. */
function takes(schema: any, value: unknown): boolean {
	if (schema.anyOf) return schema.anyOf.some((form: unknown) => takes(form, value));
	if (schema.enum) return schema.enum.includes(value);
	if (schema.type === "array") return Array.isArray(value) && value.every((entry) => takes(schema.items, entry));
	if (schema.type === "integer") return Number.isInteger(value);
	if (schema.type === "object")
		return (
			typeof value === "object" &&
			!Array.isArray(value) &&
			(schema.additionalProperties !== false ||
				Object.entries(value!).every(([k, v]) => k in schema.properties && takes(schema.properties[k], v)))
		);
	return schema.type === undefined || typeof value === schema.type;
}

describe("the advertised schema", () => {
	const properties = SCRUB_SCHEMA.properties as Record<string, any>;

	it("lists every action and help, and joins nothing at its top", () => {
		expect(properties.action.enum).toEqual([...SCRUB_ACTIONS.map((a) => a.action), "help"]);
		expect(SCRUB_SCHEMA).toMatchObject({ additionalProperties: false, required: ["action"] });
		expect(Object.keys(SCRUB_SCHEMA).filter((key) => ["oneOf", "anyOf", "allOf"].includes(key))).toEqual([]);
	});

	// A code is advertised as text only.
	it.each(VALID.filter((call) => typeof call.otp !== "number").map((call) => [nameOf(call), call] as const))("takes %s", (_name, call) => {
		for (const [name, value] of Object.entries(call)) expect(takes(properties[name] ?? { enum: [] }, value), name).toBe(true);
	});
});
