/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-help-arguments.test.vitest.mts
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
 * `scrub({ action: "help" })` is the only place an agent learns what each action takes, so
 * every SCRUB_ACTIONS entry has to match what src/scrub/service.ts really reads. For each
 * action (and each variant of one whose requirements depend on a `kind`, `step` or `field`):
 *
 * - the arguments the entry lists as required (its `required` plus the branch of any `allOf`
 *   rule that applies) are exactly the arguments the case below sends;
 * - a call with only those arguments gets past the service's argument checks;
 * - leaving out any one of them is refused, naming it.
 *
 * The cases are keyed by action, and the suite walks SCRUB_ACTIONS, so a new action without a
 * case fails here.
 */

import { describe, it, expect, afterAll } from "vitest";
import { SCRUB_ACTIONS, type ScrubActionDecl } from "../src/core/verbs/scrub/actions.ts";
import { ScrubRefusal } from "../src/scrub/service.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, T0 } from "./scrub-batch-harness.mts";

afterAll(() => cleanHarnessDirs());

/** The scrub token the harness's scrub is registered under. */
const TOKEN = "tok-1";

type Json = Record<string, unknown>;

interface Variant {
	name: string;
	/** Exactly the arguments the entry lists as required for this variant, with working values. */
	args: Json;
	/** Which chains the harness holds: none (an empty scrub), moved-out (the default), or created, with two landed issues. */
	chain?: "none" | "moved-out" | "created";
	/** Required arguments the single-use code gate checks, not the service's argument checks. */
	gated?: string[];
	/** Argument paths inside the sent arguments that the service also requires, left out one at a time. */
	nested?: Array<{ path: Array<string | number>; name: string }>;
	/** Arguments the service refuses outright when they are sent. */
	refuses?: Json;
}

const BATCH_ITEM = { owner: "example-org", repo: "repo" };
const BATCH_PACKAGES_ITEM = { ...BATCH_ITEM, packages: ["pkg"] };
const CONSUME = { reservationId: "r-1", otp: "123456", session: "sess-1", scrubToken: TOKEN };
const ONLY_TOKEN: Variant = { name: "token only", args: { scrubToken: TOKEN }, chain: "none" };

/** One entry per SCRUB_ACTIONS action; the variants are the shapes whose required arguments differ. */
const CASES: Record<string, Variant[]> = {
	reserve: [
		{
			name: 'kind "open"',
			chain: "none",
			args: { kind: "open", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: TOKEN, scrubId: "scrub-9", budgets: {} }
		},
		{
			name: 'kind "delete"',
			chain: "moved-out",
			args: { kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: TOKEN }
		},
		{
			name: 'kind "npm_ack"',
			chain: "moved-out",
			args: { kind: "npm_ack", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: TOKEN, packages: ["pkg"] }
		},
		{
			name: 'kind "batch", step "open"',
			chain: "none",
			args: { kind: "batch", step: "open", session: "sess-1", scrubToken: TOKEN, scrubId: "scrub-9", items: [BATCH_ITEM] },
			nested: [
				{ path: ["items", 0, "owner"], name: "owner" },
				{ path: ["items", 0, "repo"], name: "repo" }
			]
		},
		{
			name: 'kind "batch", step "delete"',
			chain: "none",
			args: { kind: "batch", step: "delete", session: "sess-1", scrubToken: TOKEN, scrubId: "scrub-9", items: [BATCH_ITEM] },
			nested: [
				{ path: ["items", 0, "owner"], name: "owner" },
				{ path: ["items", 0, "repo"], name: "repo" }
			]
		},
		{
			name: 'kind "batch", step "npm_ack"',
			chain: "none",
			args: { kind: "batch", step: "npm_ack", session: "sess-1", scrubToken: TOKEN, scrubId: "scrub-9", items: [BATCH_PACKAGES_ITEM] },
			nested: [
				{ path: ["items", 0, "owner"], name: "owner" },
				{ path: ["items", 0, "repo"], name: "repo" },
				{ path: ["items", 0, "packages"], name: "packages" }
			]
		}
	],
	cancel: [{ name: "reservation and token", chain: "none", args: { reservationId: "r-1", scrubToken: TOKEN } }],
	batch_approve: [{ name: "reservation, code, session, token", chain: "none", args: CONSUME, gated: ["otp"] }],
	batch_draw: [
		{
			name: "grant, repo, session, token",
			chain: "none",
			args: { grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: TOKEN }
		}
	],
	batch_cancel: [{ name: "grant, session, token", chain: "none", args: { grantId: "grant-1", session: "sess-1", scrubToken: TOKEN } }],
	session_open: [{ name: "reservation, code, session, token", chain: "none", args: CONSUME, gated: ["otp"] }],
	repo_delete: [{ name: "reservation, code, session, token", chain: "none", args: CONSUME, gated: ["otp"] }],
	npm_ack: [{ name: "reservation, code, session, token", chain: "none", args: CONSUME, gated: ["otp"] }],
	session_close: [ONLY_TOKEN],
	session_status: [{ name: "no arguments", chain: "none", args: {} }],
	pending: [{ name: "no arguments", chain: "none", args: {} }],
	repo_create: [ONLY_TOKEN],
	settings_snapshot: [ONLY_TOKEN],
	settings_restore: [{ name: "kinds and token", chain: "none", args: { kinds: ["labels"], scrubToken: TOKEN } }],
	settings_diff: [ONLY_TOKEN],
	holding_labels: [ONLY_TOKEN],
	issue_transfer_out: [ONLY_TOKEN],
	issue_transfer_back: [{ name: "original number and token", chain: "none", args: { originalNumber: 1, scrubToken: TOKEN } }],
	issue_rebuild: [
		{ name: "original, title, body, token", chain: "none", args: { original_number: 1, title: "t", body: "b", scrubToken: TOKEN } }
	],
	comment_rebuild: [
		{ name: "issue, comment, body, token", chain: "none", args: { issue_number: 1, comment: 5, body: "b", scrubToken: TOKEN } }
	],
	placeholder_create: [ONLY_TOKEN],
	placeholder_delete: [{ name: "node and token", chain: "none", args: { node: "node-1", scrubToken: TOKEN } }],
	holding_delete: [{ name: "node and token", chain: "none", args: { node: "node-1", scrubToken: TOKEN } }],
	relink: [
		{ name: "sub_issue", chain: "created", args: { original: 1, field: "sub_issue", value: 2, scrubToken: TOKEN } },
		{ name: "issue_type", chain: "created", args: { original: 1, field: "issue_type", value: "Bug", scrubToken: TOKEN } },
		{ name: "labels", chain: "created", args: { original: 1, field: "labels", value: ["bug"], scrubToken: TOKEN } },
		{ name: "milestone", chain: "created", args: { original: 1, field: "milestone", value: "v1", scrubToken: TOKEN } },
		{ name: "state", chain: "created", args: { original: 1, field: "state", scrubToken: TOKEN } },
		{ name: "lock", chain: "created", args: { original: 1, field: "lock", scrubToken: TOKEN }, refuses: { value: true } },
		{ name: "pin", chain: "created", args: { original: 1, field: "pin", scrubToken: TOKEN }, refuses: { value: true } }
	],
	issue_edit: [{ name: "issue, body, token", chain: "none", args: { issue: 1, body: "b", scrubToken: TOKEN } }],
	secret_access: [ONLY_TOKEN],
	dispatch: [{ name: "entry and token", chain: "none", args: { entry: "org-onboarding.yml", scrubToken: TOKEN } }],
	restore_waive: [
		{ name: "kind, item, reason, token", chain: "none", args: { kind: "labels", item: "bug", reason: "r", scrubToken: TOKEN } }
	],
	abort: [ONLY_TOKEN],
	finish: [ONLY_TOKEN],
	lock_release: [ONLY_TOKEN]
};

/** Whether `args` satisfies an `if` clause of a JSON-schema rule: every named property matches its const or enum. */
function ifMatches(clause: Json, args: Json): boolean {
	const properties = (clause.properties ?? {}) as Record<string, { const?: unknown; enum?: unknown[] }>;
	const present = (clause.required ?? []) as string[];
	if (!present.every((name) => args[name] !== undefined)) return false;
	return Object.entries(properties).every(([name, rule]) => {
		if (rule.const !== undefined) return args[name] === rule.const;
		if (rule.enum !== undefined) return rule.enum.includes(args[name]);
		return true;
	});
}

/** The arguments the entry lists as required for these arguments: its `required` plus the applying branch of each `allOf` rule. */
function listedRequired(decl: ScrubActionDecl, args: Json): string[] {
	const schema = decl.schema as Json;
	const names = new Set<string>((schema.required ?? []) as string[]);
	for (const rule of (schema.allOf ?? []) as Array<{ if: Json; then?: Json; else?: Json }>) {
		const branch = ifMatches(rule.if, args) ? rule.then : rule.else;
		for (const name of ((branch?.required ?? []) as string[]) ?? []) names.add(name);
	}
	return [...names];
}

/** The service's own argument refusals all say a call "needs" something, or refuse a value outright. */
const ARGUMENT_REFUSAL = /\bneeds\b|takes no value/;

const decl = (action: string): ScrubActionDecl => {
	const found = SCRUB_ACTIONS.find((a) => a.action === action);
	if (!found) throw new Error(`no ${action} in SCRUB_ACTIONS`);
	return found;
};

const withoutPath = (value: Json, path: Array<string | number>): Json => {
	const copy = structuredClone(value) as Json;
	let cursor: unknown = copy;
	for (const step of path.slice(0, -1)) cursor = (cursor as Record<string | number, unknown>)[step];
	delete (cursor as Record<string | number, unknown>)[path[path.length - 1]!];
	return copy;
};

/** Run one scrub call on a harness holding the variant's chain; the refusal, or undefined when it ran. */
async function attempt(action: string, variant: Variant, args: Json): Promise<Error | undefined> {
	const chains =
		variant.chain === "none"
			? []
			: variant.chain === "created"
				? [
						chainFixture({
							phase: "created",
							newId: 11,
							create: { attempted: iso(T0), confirmed: iso(T0) },
							sessions: [
								{
									openedAt: iso(T0),
									expiresAt: iso(T0 + 4_965_000),
									declared: { relinks: 5 },
									remaining: { relinks: 5 },
									globalShare: 500
								}
							],
							movedOut: {
								"node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 },
								"node-2": { originalNumber: 2, resolution: "transferred-back", landedNumber: 2 }
							}
						})
					]
				: undefined;
	const h = harness(chains ? { chains } : {});
	try {
		await h.call({ action, ...args });
		return undefined;
	} catch (err) {
		return err as Error;
	}
}

describe("every SCRUB_ACTIONS entry has a case, and every case an entry", () => {
	it("walks the whole list", () => {
		for (const { action } of SCRUB_ACTIONS) expect(CASES[action], `no case for the ${action} action`).toBeDefined();
		const listed = new Set(SCRUB_ACTIONS.map((a) => a.action));
		for (const name of Object.keys(CASES)) expect(listed.has(name), `a case for ${name}, which is not in SCRUB_ACTIONS`).toBe(true);
	});
});

describe.each(SCRUB_ACTIONS.map((a) => a.action))("the %s entry", (action) => {
	const variants = CASES[action] ?? [];

	it("has a case", () => {
		expect(variants.length, `no case for the ${action} action`).toBeGreaterThan(0);
	});

	it("only lists required arguments it also declares", () => {
		const schema = decl(action).schema as Json;
		const declared = new Set(Object.keys((schema.properties ?? {}) as Json));
		for (const variant of variants) {
			for (const name of listedRequired(decl(action), variant.args))
				expect(declared.has(name), `${name} is required but not declared`).toBe(true);
			for (const name of Object.keys(variant.args)) expect(declared.has(name), `${name} is sent but not declared`).toBe(true);
		}
	});

	for (const variant of variants) {
		describe(variant.name, () => {
			it("lists exactly the arguments the service needs as required", () => {
				expect(listedRequired(decl(action), variant.args).sort()).toEqual(Object.keys(variant.args).sort());
			});

			it("gets past argument checking with only those arguments", async () => {
				const err = await attempt(action, variant, variant.args);
				if (err) {
					expect(err.message).not.toMatch(ARGUMENT_REFUSAL);
					expect(err).toBeInstanceOf(ScrubRefusal);
				}
			});

			for (const name of Object.keys(variant.args)) {
				if (variant.gated?.includes(name)) continue;
				it(`refuses a call without ${name}, naming it`, async () => {
					const { [name]: _left, ...rest } = variant.args;
					const err = await attempt(action, variant, rest);
					expect(err, `the call without ${name} ran`).toBeDefined();
					expect(err).toBeInstanceOf(ScrubRefusal);
					expect(err!.message).toMatch(ARGUMENT_REFUSAL);
					expect(err!.message).toContain(name);
				});
			}

			for (const { path, name } of variant.nested ?? []) {
				it(`refuses a call whose ${path.join(".")} is left out, naming ${name}`, async () => {
					const err = await attempt(action, variant, withoutPath(variant.args, path));
					expect(err, `the call without ${path.join(".")} ran`).toBeDefined();
					expect(err!.message).toMatch(ARGUMENT_REFUSAL);
					expect(err!.message).toContain(name);
				});
			}

			if (variant.refuses) {
				it(`refuses ${Object.keys(variant.refuses).join(", ")} when sent`, async () => {
					const err = await attempt(action, variant, { ...variant.args, ...variant.refuses });
					expect(err, "the call with the extra argument ran").toBeDefined();
					expect(err!.message).toMatch(ARGUMENT_REFUSAL);
				});
			}
		});
	}
});

describe("what the entries say about the arguments the issue names", () => {
	const description = (action: string): string => decl(action).description;
	const props = (action: string): Record<string, { description?: string; type?: string }> =>
		((decl(action).schema as Json).properties ?? {}) as Record<string, { description?: string; type?: string }>;

	it("reserve says an open always needs its scrubId and budgets", () => {
		expect(props("reserve").scrubId!.description).not.toMatch(/when the scrub already exists/);
		expect(props("reserve").scrubId!.description).toMatch(/required/);
		expect(props("reserve").budgets!.description).toMatch(/required/);
	});

	it('dispatch takes inputs, and says only dry_run "false" counts as the onboarding run', () => {
		expect(props("dispatch").inputs).toBeDefined();
		expect(props("dispatch").inputs!.type).toBe("object");
		expect(description("dispatch") + (props("dispatch").inputs!.description ?? "")).toMatch(/dry_run/);
	});

	it("batch_draw says a different session name or connection ends the whole grant", () => {
		expect(description("batch_draw")).toMatch(/connection/);
		expect(description("batch_draw")).toMatch(/session name/);
		expect(description("batch_draw")).toMatch(/ends the whole grant/);
	});

	it("placeholder_create offers no title: the broker writes it", () => {
		expect(props("placeholder_create").title).toBeUndefined();
	});
});
