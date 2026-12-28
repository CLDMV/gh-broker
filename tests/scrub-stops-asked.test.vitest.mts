/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-stops-asked.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Who asks what stops a delete or an opening. Every cell is one call with one thing wrong, which appears at the
 * named entry's own moment. The cell says how the whole call ended, so a cell of an entry that doesn't ask shows
 * what happens instead: `-` when the call goes through, or a later look's answer.
 *
 * A cell is `code` or `code/ending`. The ending of a call that uses a code: `v` the reservation is voided, `k` it
 * is kept, `s` the code was used. Of a draw: the item's state, `+h` when the draw halted the chain.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, READ_SET, iso, T0 } from "./scrub-batch-harness.mjs";
import { hashToken } from "../src/scrub/reservations.ts";
import type { ScrubState } from "../src/scrub/types.ts";

afterAll(() => cleanHarnessDirs());

type H = ReturnType<typeof harness>;
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const WHO = { session: "sess-1", scrubToken: "tok-1" };
const REPO = { owner: "example-org", repo: "repo" };
const NAME = "example-org/repo";
const FAR = T0 + 400 * 86_400_000;

// ---- Changing what GitHub answers, and what is saved. ----

/** Changes what a read answers from now on; several changes of one read stack. */
function answer(h: H, read: keyof H["github"], change: (value: any) => unknown): void {
	const mock = fn(h.github[read]);
	const real = mock.getMockImplementation()!;
	mock.mockImplementation(async (...args: unknown[]) => change(await real(...args)));
}
function write(h: H, change: (state: any) => void): void {
	const state = h.readState() as any;
	change(state);
	h.store.write(state as ScrubState);
}
const chainIs = (h: H, change: (chain: any) => void): void =>
	write(h, (s) => {
		const chain = s.scrubs["scrub-1"]?.chains[0];
		if (chain) change(chain);
	});
const identityIs = (h: H, change: (identity: any) => unknown): void => answer(h, "identity", (i) => i && change(i));
const setIs = (h: H, over: Record<string, unknown>): void => answer(h, "destructionSet", (set) => ({ ...set, ...over }));
const stopsAre = (h: H, over: Record<string, unknown>): void =>
	answer(h, "destructionSet", (set) => ({ ...set, stops: { ...set.stops, ...over } }));
const grantWith = (scrubId: string, grantId: string, step: "delete" | "open") =>
	grantFixture({ grantId, scrubId, step, session: "sess-2", tokenHash: hashToken(scrubId === "scrub-1" ? "tok-1" : "tok-2") });
const protect = (h: H): void => {
	const { protectedIds } = (h.service as unknown as { repoIds(): { protectedIds: Set<number> } }).repoIds();
	protectedIds.add(11).add(99);
};
/** What a reserve has to say about the pull requests it saved, where the repo has some. */
const saved = new WeakMap<H, { saved: number }>();
const PAT = { id: 1, type: "npm", name: "pkg", visibility: "public" };

interface Stop {
	/** What has to be true before anything runs, for every entry of this row. */
	prepare?: (h: H) => void;
	fault: (h: H) => void;
}

const DELETE_STOPS: Record<string, Stop> = {
	gone: { fault: (h) => answer(h, "identity", () => undefined) },
	renamed: { fault: (h) => identityIs(h, (i) => ({ ...i, fullName: "example-org/moved" })) },
	otherid: { fault: (h) => identityIs(h, (i) => ({ ...i, id: 99 })) },
	protected: { fault: protect },
	nochain: {
		fault: (h) =>
			write(h, (s) => {
				s.scrubs["scrub-1"].chains = [];
			})
	},
	replaced: { fault: (h) => chainIs(h, (c) => (c.nonce = "nonce-2")) },
	snapshotted: { fault: (h) => chainIs(h, (c) => (c.phase = "snapshotted")) },
	halted: { fault: (h) => chainIs(h, (c) => (c.halt = { at: iso(T0), reason: "a halt", kind: "foreign" })) },
	creating: { fault: (h) => chainIs(h, (c) => (c.create = { attempted: iso(T0), confirmed: null })) },
	pcwindow: {
		fault: (h) =>
			chainIs(h, (c) => {
				c.phase = "deleted";
				c.create = { attempted: iso(T0), confirmed: null };
			})
	},
	closed: { fault: (h) => chainIs(h, (c) => (c.sessions[0].closedAt = iso(T0))) },
	expired: { fault: (h) => chainIs(h, (c) => (c.sessions[0].expiresAt = iso(T0 - 1000))) },
	nosnapshot: { fault: (h) => chainIs(h, (c) => (c.snapshot = null)) },
	oldsnapshot: { fault: (h) => chainIs(h, (c) => (c.snapshot.format = 0)) },
	confirmed: { fault: (h) => chainIs(h, (c) => (c.delete = { attempted: iso(T0), confirmed: iso(T0) })) },
	attempted: { fault: (h) => chainIs(h, (c) => (c.delete = { attempted: iso(T0), confirmed: null, retries: 0 })) },
	move: { fault: (h) => chainIs(h, (c) => (c.movedOut["pending:node-9"] = { originalNumber: 9, resolution: "in-holding" })) },
	issues: { fault: (h) => answer(h, "allIssues", () => ({ count: 1, lowest: 4 })) },
	issuesoff: {
		// The real read refuses an empty list while Issues is off; the test's read does the same.
		fault: (h) => {
			identityIs(h, (i) => ({ ...i, hasIssues: false }));
			answer(h, "allIssues", () => {
				throw new Error("the issue list is empty, but Issues is turned off, so old issues may exist. Turn Issues on and try again");
			});
		}
	},
	extra: { fault: (h) => answer(h, "holdingIssues", () => 5) },
	highest: { fault: (h) => answer(h, "maxIssueNumber", () => 99) },
	coverage: { fault: (h) => answer(h, "ownerRepoList", () => []) },
	archived: { fault: (h) => stopsAre(h, { archived: true }) },
	sha256: {
		// A delete judges the format only for a chain whose open didn't look at it.
		prepare: (h) => chainIs(h, (c) => delete c.destructionSet.stops),
		fault: (h) => stopsAre(h, { format: "sha256" })
	},
	immutable: { fault: (h) => stopsAre(h, { immutable: ["v1"] }) },
	unknown: { fault: (h) => setIs(h, { forks: null }) },
	grew: { fault: (h) => setIs(h, { forks: 3 }) },
	package: {
		prepare: (h) => {
			const linked = { packages: [], looked: [] };
			setIs(h, { linked });
			chainIs(h, (c) => (c.destructionSet.linked = linked));
			write(h, (s) => {
				for (const g of s.grants) g.items[0].destructionSet.linked = linked;
			});
			(h.github as any).linkedNow = vi.fn(async () => ({ known: true, linked }));
		},
		fault: (h) => answer(h, "linkedNow" as keyof H["github"], () => ({ known: true, linked: { packages: [PAT], looked: [] } }))
	},
	pulls: {
		prepare: (h) => {
			saved.set(h, { saved: 1 });
			setIs(h, { pullRequests: 1 });
			(h.github as any).pullStates = vi.fn(async () => ({ "3": "open" }));
			chainIs(h, (c) => {
				c.destructionSet.pullRequests = 1;
				c.snapshot.pulls = { "3": "open" };
			});
			write(h, (s) => {
				for (const g of s.grants) g.items[0].destructionSet.pullRequests = 1;
			});
		},
		fault: (h) => answer(h, "pullStates" as keyof H["github"], () => ({}))
	},
	npm: { fault: (h) => answer(h, "npmProvenance", () => ({ provenance: true, packages: ["@example/pkg"] })) },
	rootrecord: {
		fault: (h) => chainIs(h, (c) => (c.lost = [{ number: 5, node: "node-5", at: iso(FAR), reason: "gone", unchecked: [] }]))
	},
	held: {
		fault: (h) =>
			write(h, (s) => {
				s.grants.push(grantWith("scrub-1", "grant-2", "delete"));
			})
	},
	revoked: {
		fault: (h) =>
			write(h, (s) => {
				if (s.grants[0]) s.grants[0].revoked = "connection";
			})
	}
};

const OPEN_STOPS: Record<string, Stop> = {
	gone: DELETE_STOPS.gone!,
	renamed: DELETE_STOPS.renamed!,
	otherid: DELETE_STOPS.otherid!,
	protected: DELETE_STOPS.protected!,
	personal: { fault: (h) => identityIs(h, (i) => ({ ...i, ownerType: "User" })) },
	issuesoff: { fault: (h) => identityIs(h, (i) => ({ ...i, hasIssues: false })) },
	archived: DELETE_STOPS.archived!,
	sha256: { fault: (h) => stopsAre(h, { format: "sha256" }) },
	immutable: DELETE_STOPS.immutable!,
	unknown: DELETE_STOPS.unknown!,
	grew: DELETE_STOPS.grew!,
	onechain: {
		fault: (h) =>
			write(h, (s) => {
				(s.scrubs["scrub-1"] ??= emptyScrub()).chains.push(chainFixture({ phase: "open", movedOut: {} }));
			})
	},
	halted: {
		fault: (h) =>
			write(h, (s) => {
				(s.scrubs["scrub-1"] ??= emptyScrub()).chains.push(
					chainFixture({ phase: "open", movedOut: {}, halt: { at: iso(T0), reason: "a halt", kind: "foreign" } })
				);
			})
	},
	pcwindow: {
		fault: (h) =>
			write(h, (s) => {
				(s.scrubs["scrub-1"] ??= emptyScrub()).chains.push(
					chainFixture({ phase: "deleted", movedOut: {}, create: { attempted: iso(T0), confirmed: null } })
				);
			})
	},
	held: {
		fault: (h) =>
			write(h, (s) => {
				s.grants.push(grantWith("scrub-2", "grant-2", "open"));
			})
	},
	token: {
		prepare: (h) => write(h, (s) => delete s.scrubs["scrub-1"]),
		fault: (h) =>
			write(h, (s) => {
				s.scrubs["scrub-2"] = { ...emptyScrub(), scrubId: "scrub-2" };
			})
	},
	lock: {
		fault: (h) =>
			write(h, (s) => {
				s.scrubs["scrub-2"] = {
					scrubId: "scrub-2",
					tokenHash: hashToken("tok-2"),
					holdingLock: { scrubId: "scrub-2", acquiredAt: iso(T0) },
					chains: []
				};
			})
	},
	holdingzero: DELETE_STOPS.extra!,
	marker: {
		fault: (h) => answer(h, "holdingMarker", () => ({ sha: "m2", content: { scrubId: "scrub-9", tokenHash: "0".repeat(64) } }))
	}
};

function emptyScrub(): any {
	return { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains: [] };
}

// ---- The entries: what they call, and the moment the thing goes wrong. ----

/** Runs `act` at the start of the first saved-state section after `ready()` turns true. */
function atNextSection(h: H, ready: () => boolean, act: () => void): void {
	const run = h.store.run.bind(h.store);
	let done = false;
	h.store.run = ((body: () => unknown) => {
		if (!done && ready()) {
			done = true;
			act();
		}
		return run(body as never);
	}) as typeof h.store.run;
}
/** True from the first call of `read` on. */
function seen(h: H, read: keyof H["github"]): () => boolean {
	const mock = fn(h.github[read]);
	const real = mock.getMockImplementation()!;
	let called = false;
	mock.mockImplementation(async (...args: unknown[]) => {
		const value = await real(...args);
		called = true;
		return value;
	});
	return () => called;
}

/** `go` runs the entry. `arm` puts the fault at the entry's moment. */
type Entry = {
	mode: "reserve" | "code" | "draw";
	start: (h: H) => Promise<() => Promise<unknown>>;
	arm: (h: H, fault: () => void) => void;
};

const before = (_h: H, fault: () => void): void => fault();

function withPulls(h: H, args: Record<string, unknown>): Record<string, unknown> {
	const pulls = saved.get(h);
	if (!pulls) return args;
	return Array.isArray(args.items) ? { ...args, items: args.items.map((item) => ({ ...(item as object), pulls })) } : { ...args, pulls };
}

const reservationId = (h: H): string => h.readState().reservation!.id;
const reserveThen = async (h: H, args: Record<string, unknown>, action: string): Promise<() => Promise<unknown>> => {
	await h.call({ action: "reserve", ...WHO, ...withPulls(h, args) });
	const id = reservationId(h);
	return () => h.call({ action, reservationId: id, otp: "123456", ...WHO });
};
const reserveOnly =
	(args: Record<string, unknown>) =>
	async (h: H): Promise<() => Promise<unknown>> =>
	() =>
		h.call({ action: "reserve", ...WHO, ...withPulls(h, args) });
const draw =
	async (h: H): Promise<() => Promise<unknown>> =>
	() =>
		h.call({ action: "batch_draw", grantId: "grant-1", ...REPO, ...WHO });
const drawn = (h: H): boolean => h.readState().grants![0]!.items[0]!.status === "drawn";

/** The first read of the last looks before the DELETE, once the code is used or the item is drawn. */
function sending(mode: "code" | "draw") {
	return (h: H, fault: () => void): void => {
		const started = (): boolean => (mode === "code" ? fn(h.gate.authorizeOnce).mock.calls.length > 0 : drawn(h));
		const mock = fn(h.github.identity);
		const real = mock.getMockImplementation()!;
		let done = false;
		mock.mockImplementation(async (...args: unknown[]) => {
			if (done || !started()) return real(...args);
			done = true;
			fault();
			return mock.getMockImplementation()!(...args);
		});
	};
}
/** The save that writes `attempted`, after the last read of the name. */
function saving(mode: "code" | "draw") {
	return (h: H, fault: () => void): void => {
		const started = (): boolean => (mode === "code" ? fn(h.gate.authorizeOnce).mock.calls.length > 0 : drawn(h));
		const mock = fn(h.github.identity);
		const real = mock.getMockImplementation()!;
		let reads = 0;
		mock.mockImplementation(async (...args: unknown[]) => {
			if (started()) reads++;
			return real(...args);
		});
		atNextSection(h, () => reads >= 2, fault);
	};
}
const lockAfter =
	(read: keyof H["github"]) =>
	(h: H, fault: () => void): void =>
		atNextSection(h, seen(h, read), fault);

const DELETE_ARGS = { kind: "delete", ...REPO };
const BATCH_DELETE = { kind: "batch", step: "delete", scrubId: "scrub-1", items: [REPO] };
const single = (arm: Entry["arm"]): Entry => ({ mode: "code", start: (h) => reserveThen(h, DELETE_ARGS, "repo_delete"), arm });

const DELETE_ENTRIES: Record<string, Entry> = {
	R: { mode: "reserve", start: reserveOnly(DELETE_ARGS), arm: before },
	BR: { mode: "reserve", start: reserveOnly(BATCH_DELETE), arm: before },
	A: { mode: "code", start: (h) => reserveThen(h, BATCH_DELETE, "batch_approve"), arm: before },
	D: single(before),
	L: single(lockAfter("npmProvenance")),
	W: { mode: "draw", start: draw, arm: before },
	M: { mode: "draw", start: draw, arm: lockAfter("destructionSet") },
	S: single(sending("code")),
	V: single(saving("code")),
	Sd: { mode: "draw", start: draw, arm: sending("draw") },
	Vd: { mode: "draw", start: draw, arm: saving("draw") }
};

const OPEN_ARGS = { kind: "open", ...REPO, scrubId: "scrub-1", budgets: { transfersOut: 1 } };
const BATCH_OPEN = { kind: "batch", step: "open", scrubId: "scrub-1", items: [{ ...REPO, budgets: { transfersOut: 1 } }] };
const session = (arm: Entry["arm"]): Entry => ({ mode: "code", start: (h) => reserveThen(h, OPEN_ARGS, "session_open"), arm });

const OPEN_ENTRIES: Record<string, Entry> = {
	O: { mode: "reserve", start: reserveOnly(OPEN_ARGS), arm: before },
	BO: { mode: "reserve", start: reserveOnly(BATCH_OPEN), arm: before },
	A: { mode: "code", start: (h) => reserveThen(h, BATCH_OPEN, "batch_approve"), arm: before },
	P: session(before),
	Q: session(lockAfter("maxIssueNumber")),
	W: { mode: "draw", start: draw, arm: before },
	M: { mode: "draw", start: draw, arm: lockAfter("maxIssueNumber") },
	N: { mode: "draw", start: draw, arm: (h, fault) => atNextSection(h, () => drawn(h), fault) }
};

// ---- What a call answered. ----

/** The first pattern that fits names the refusal. */
const CODES: Array<[string, RegExp]> = [
	["package", /the last check refuses/],
	["changed", /changed while this call ran|vanished while the reserve ran/],
	["earlier", /that an earlier scrub of it sent/],
	["unsaid", /approval didn't say/],
	["grant", /no longer live|is not live/],
	["held", /ready item in/],
	["notread", /could not be read as \S+ for the delete/],
	["reread", /could not be re-read (as \S+ )?at open/],
	["gone", /no repo at |is gone \(404\)|was gone before this call|gone before the delete/],
	["renamed", /redirects to|is now called|now belongs to/],
	["protected", /holding repo or a protected repo/],
	["otherid", /not the (recorded|reserved|chain's old) id|not the recorded \d|not the reserved \d|neither the chain's old id/],
	["nochain", /no chain of (this )?scrub/],
	["halted", /is halted:/],
	["onechain", /already has an unfinished scrub chain/],
	["pc", /attempted create|PC window|create is attempted|PC halt|\(PC\)|PC-halted/],
	["session", /no live session|was closed|closed or ran out/],
	["nosnapshot", /has no snapshot/],
	["oldsnapshot", /taken by an older version/],
	["confirmed", /already deleted \(confirmed\)|delete is already confirmed/],
	["attempted", /already attempted|has an attempted delete/],
	["move", /still unresolved|is being moved/],
	["holdingzero", /needs a zero-issue holding/],
	["issues", /issue\(s\)/],
	["extra", /holding repo has \d+ issues, but/],
	["highest", /highest number grew/],
	["coverage", /complete owner list|prove coverage/],
	["personal", /belongs to a personal account/],
	["issuesoff", /Issues is turned off/],
	["archived", /is archived/],
	["sha256", /uses SHA-256/],
	["immutable", /has immutable releases/],
	["grew", /set (has )?(grew|grown)/],
	["unknown", /is unknown|cannot be compared/],
	["pulls", /list of pull requests gave/],
	["npm", /npm provenance and no recorded npm_ack/],
	["root", /root recorded/],
	["marker", /\(scrub scrub-9\)|another scrub \(scrub-9\)/],
	["lock", /holds the holding lock/],
	["token", /already belongs to scrub/],
	["phase", /moved-out|in phase /]
];

const texts: Array<[string, string]> = [];
/** A refusal without the ids that are new in every run. */
const steady = (text: string): string => text.replace(/\b[0-9a-f]{12,64}\b/g, "<id>");

async function cell(open: boolean, entry: Entry, names: string[]): Promise<string> {
	const stops = open ? OPEN_STOPS : DELETE_STOPS;
	const h = open
		? harness({ chains: [], grants: entry.mode === "draw" ? [openGrant()] : [] })
		: harness({ grants: entry.mode === "draw" ? [grantFixture()] : [] });
	(h.service as unknown as { holdingRepoName: string }).holdingRepoName = "example-org/holding";
	if (open)
		write(h, (s) => {
			s.scrubs["scrub-1"].holdingLock = null;
		});
	for (const name of names) stops[name]!.prepare?.(h);
	const go = await entry.start(h);
	const spentBefore = fn(h.gate.authorizeOnce).mock.calls.length;
	// Chain removal last, so the other changes of a row still find the chain.
	const ordered = [...names].sort((a, b) => Number(a === "nochain") - Number(b === "nochain"));
	entry.arm(h, () => {
		for (const name of ordered) stops[name]!.fault(h);
	});
	const message = await go().then(
		() => "",
		(err: Error) => err.message
	);
	texts.push([`${open ? "open" : "delete"} ${names.join("+")}`, steady(message)]);
	if (message === "") return "-";
	const code = CODES.find(([, pattern]) => pattern.test(message))?.[0] ?? `?${message.slice(0, 90)}`;
	const state = h.readState();
	if (entry.mode === "draw") {
		const item = state.grants![0]!.items[0]!;
		const halts = Object.values(state.scrubs)
			.flatMap((s) => s.chains)
			.flatMap((c) => [c.halt, ...(c.haltMore ?? [])]);
		return `${code}/${item.status}${halts.some((halt) => halt?.kind.startsWith("batch-")) ? "+h" : ""}`;
	}
	if (entry.mode === "code")
		return `${code}/${state.reservation ? "k" : "v"}${fn(h.gate.authorizeOnce).mock.calls.length > spentBefore ? "s" : ""}`;
	return code;
}

function openGrant(): Record<string, unknown> {
	return grantFixture({
		step: "open",
		items: [{ id: 11, name: NAME, status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } }]
	});
}

/** A table: a header of entries, then one row per stop. */
function table(source: string): { columns: string[]; rows: Array<[string, string[]]> } {
	const [head, ...body] = source
		.trim()
		.split("\n")
		.map((line) => line.trim().split(/\s+/));
	return { columns: head!.slice(1), rows: body.map(([row, ...cells]) => [row!, cells]) };
}

const DELETES = table(`
stop        R           BR          A          D          L          W              M             S            V            Sd             Vd
gone gone gone gone/v notread/v gone/vs gone/dropped+h gone/drawn gone/vs - gone/drawn -
renamed renamed renamed renamed/v notread/v renamed/vs renamed/dropped+h renamed/drawn renamed/vs - renamed/drawn -
otherid otherid otherid otherid/v otherid/v otherid/vs otherid/dropped+h otherid/drawn otherid/vs - otherid/drawn -
protected   protected   protected   protected/v protected/v -        -              -             -            -            -              -
nochain     nochain     -           -          nochain/v  phase/k    nochain/dropped phase/ready  phase/vs     phase/vs     phase/drawn    phase/drawn
replaced    -           -           -          -          phase/k    -              changed/ready phase/vs     phase/vs     phase/drawn    phase/drawn
snapshotted phase       -           -          phase/v    phase/k    phase/dropped+h phase/ready  phase/vs     phase/vs     phase/drawn    phase/drawn
halted      halted      halted      halted/v   halted/v   halted/v   halted/dropped+h halted/ready halted/vs   halted/vs    halted/drawn   halted/drawn
creating    -           pc          -          -          -          pc/dropped     changed/ready -            -            -              -
pcwindow    phase       pc          pc/v       phase/v    phase/k    pc/dropped     pc/ready      phase/vs     phase/vs     phase/drawn    phase/drawn
closed      session     -           -          session/k  session/v  session/dropped+h session/ready session/vs session/vs   session/ready  session/ready
expired     -           -           -          -          -          session/dropped+h session/ready -          -            session/ready  session/ready
nosnapshot  -           -           -          nosnapshot/v -        nosnapshot/dropped+h changed/ready -       -            -              -
oldsnapshot oldsnapshot oldsnapshot -          -          -          -              changed/ready -            -            -              -
confirmed   confirmed   attempted   -          confirmed/v attempted/v attempted/dropped+h changed/ready attempted/vs attempted/vs attempted/drawn attempted/drawn
attempted   -           attempted   -          -          attempted/v attempted/dropped+h changed/ready attempted/vs attempted/vs attempted/drawn attempted/drawn
move        move        -           -          move/v     move/vs    move/ready     changed/ready move/vs      move/vs      move/drawn     move/drawn
issues      issues      -           -          issues/v   issues/vs  issues/dropped+h issues/drawn issues/vs   -            issues/drawn   -
issuesoff issuesoff - - issuesoff/k issuesoff/vs issuesoff/ready issuesoff/drawn issuesoff/vs - issuesoff/drawn -
extra extra - - extra/v extra/vs extra/ready extra/drawn extra/vs - extra/drawn -
highest highest highest - highest/v highest/vs highest/dropped highest/drawn highest/vs - highest/drawn -
coverage    coverage    coverage    -          -          -          coverage/dropped+h -         -            -            -              -
archived    -           -           -          -          -          -              -             -            -            -              -
sha256      sha256      sha256      -          -          -          -              -             -            -            -              -
immutable   immutable   immutable   grew/v     grew/v     -          grew/dropped+h -             -            -            -              -
unknown     unknown     unknown     unknown/k  unknown/k  -          unknown/ready  -             -            -            -              -
grew        -           -           grew/v     grew/v     -          grew/dropped+h -             -            -            -              -
package     -           -           -          package/vs package/vs package/drawn  package/drawn package/vs   -            package/drawn  -
pulls       pulls       pulls       -          pulls/v    -          pulls/dropped+h -            -            -            -              -
npm - - unsaid/v npm/v npm/vs npm/dropped+h npm/drawn npm/vs - npm/drawn -
rootrecord - - - root/v root/v root/dropped root/dropped root/vs root/vs root/drawn root/drawn
held        held        held        -          -          -          -              -             -            -            -              -
revoked     -           -           -          -          -          grant/ready    grant/ready   -            -            grant/drawn    grant/drawn
`);

const OPENINGS = table(`
stop        O           BO          A           P           Q           W                M              N
gone        gone        gone        gone/v      reread/v    -           gone/dropped     -              -
renamed     renamed     renamed     renamed/v   reread/v    -           renamed/dropped  -              -
otherid     -           -           otherid/v   otherid/v   -           otherid/dropped  -              -
protected   protected   protected   protected/v -           -           -                -              -
personal    personal    personal    -           -           -           -                -              -
issuesoff   issuesoff   issuesoff   -           -           -           -                -              -
archived    archived    archived    -           -           -           -                -              -
sha256      sha256      sha256      -           -           -           -                -              -
immutable   immutable   immutable   grew/v      grew/v      -           grew/dropped     -              -
unknown     unknown     unknown     unknown/k   unknown/k   -           unknown/ready    -              -
grew        -           -           grew/v      grew/v      -           grew/dropped     -              -
onechain onechain onechain onechain/v onechain/v onechain/v onechain/dropped+h changed/ready onechain/drawn
halted      halted      onechain    halted/v    halted/v    halted/v    halted/dropped+h halted/ready   onechain/drawn
pcwindow    onechain    onechain    pc/v        onechain/v  onechain/v  pc/dropped       pc/ready       onechain/drawn
held        held        held        held/v      -           -           held/dropped     -              -
token token token token/v token/v token/v - - -
lock - - lock/v lock/v lock/v lock/dropped lock/drawn lock/drawn
holdingzero - - holdingzero/v holdingzero/v - holdingzero/dropped - -
marker - - marker/v marker/v - marker/dropped - -
`);

/** What one entry answers to each row, against the table's column. */
function column(open: boolean, source: ReturnType<typeof table>, name: string): () => Promise<void> {
	const at = source.columns.indexOf(name);
	const entry = (open ? OPEN_ENTRIES : DELETE_ENTRIES)[name]!;
	return async () => {
		const got: Record<string, string> = {};
		for (const [row] of source.rows) got[row] = await cell(open, entry, [row]);
		const want = Object.fromEntries(source.rows.map(([row, cells]) => [row, cells[at]!]));
		if (JSON.stringify(got) !== JSON.stringify(want)) console.log(`column ${open ? "open" : "delete"} ${name} ${JSON.stringify(got)}`);
		expect(got).toEqual(want);
	};
}

describe("what stops a delete, by entry", () => {
	it("has a column for every entry and a row for every stop", () => {
		expect(DELETES.columns).toEqual(Object.keys(DELETE_ENTRIES));
		expect(DELETES.rows.map(([row]) => row)).toEqual(Object.keys(DELETE_STOPS));
		for (const [row, cells] of DELETES.rows) expect([row, cells.length]).toEqual([row, DELETES.columns.length]);
	});
	it.each(DELETES.columns)("%s", async (name) => column(false, DELETES, name)(), 120_000);
});

describe("what stops an opening, by entry", () => {
	it("has a column for every entry and a row for every stop", () => {
		expect(OPENINGS.columns).toEqual(Object.keys(OPEN_ENTRIES));
		expect(OPENINGS.rows.map(([row]) => row)).toEqual(Object.keys(OPEN_STOPS));
		for (const [row, cells] of OPENINGS.rows) expect([row, cells.length]).toEqual([row, OPENINGS.columns.length]);
	});
	it.each(OPENINGS.columns)("%s", async (name) => column(true, OPENINGS, name)(), 120_000);
});

// ---- Which wins: everything an entry answers to, at once, the winner taken away in turn. ----

/** The rows that change the world the healthy call runs in, or that hide another row. */
const APART = new Set(["sha256", "package", "pulls", "token", "replaced", "pcwindow", "nochain", "otherid"]);

async function peel(open: boolean, name: string): Promise<string[]> {
	const source = open ? OPENINGS : DELETES;
	const at = source.columns.indexOf(name);
	const entry = (open ? OPEN_ENTRIES : DELETE_ENTRIES)[name]!;
	let left = source.rows.filter(([row, cells]) => cells[at] !== "-" && !APART.has(row)).map(([row]) => row);
	const order: string[] = [];
	while (left.length > 0) {
		const got = await cell(open, entry, left);
		if (got === "-") break;
		const code = got.split("/")[0]!;
		order.push(code);
		// Every row with this answer goes: two rows may answer alike (gone and renamed at repo_delete, say).
		const rest = left.filter((row) => row !== code && source.rows.find(([name]) => name === row)![1][at]!.split("/")[0] !== code);
		if (rest.length === left.length) break;
		left = rest;
	}
	return order;
}

const DELETE_ORDER: Record<string, string> = {
	R: "halted gone renamed protected confirmed coverage phase session move oldsnapshot issuesoff issues extra highest unknown immutable held",
	BR: "gone renamed protected held halted pc attempted oldsnapshot coverage unknown immutable highest",
	A: "gone protected grew unknown halted renamed unsaid",
	D: "notread protected session phase confirmed nosnapshot halted move issuesoff issues grew unknown npm highest extra root",
	W: "grant gone renamed pc halted phase attempted session nosnapshot move issuesoff issues extra highest npm coverage grew unknown root"
};
const OPEN_ORDER: Record<string, string> = {
	O: "gone renamed protected personal issuesoff unknown held onechain halted archived immutable",
	BO: "gone renamed protected personal issuesoff held onechain unknown archived immutable",
	// The halted row adds a second chain of the repo here, and the item's own look finds the first one.
	A: "gone protected grew unknown held renamed onechain halted lock holdingzero marker",
	P: "reread grew onechain halted lock holdingzero marker unknown",
	W: "gone renamed onechain halted held lock grew unknown holdingzero marker"
};

describe("which of two stops answers", () => {
	it.each(Object.keys(DELETE_ORDER))(
		"a delete at %s",
		async (name) => expect((await peel(false, name)).join(" ")).toBe(DELETE_ORDER[name]),
		120_000
	);
	it.each(Object.keys(OPEN_ORDER))(
		"an opening at %s",
		async (name) => expect((await peel(true, name)).join(" ")).toBe(OPEN_ORDER[name]),
		120_000
	);
});

/** What two rows that hide each other answer together. */
const PAIRS: Array<[string, string, Record<string, string>]> = [
	["otherid", "protected", { R: "protected", BR: "protected", A: "otherid", D: "otherid", W: "otherid" }],
	["nochain", "gone", { R: "gone", BR: "gone", A: "gone", D: "notread", W: "gone" }],
	// Without a chain the batch reserve has no id to compare, and its owner list doesn't show the other one.
	["nochain", "otherid", { R: "nochain", BR: "coverage", A: "otherid", D: "otherid", W: "otherid" }]
];

describe("rows that hide each other", () => {
	it.each(PAIRS)(
		"%s with %s",
		async (first, second, want) => {
			const got: Record<string, string> = {};
			for (const name of Object.keys(want)) got[name] = (await cell(false, DELETE_ENTRIES[name]!, [first, second])).split("/")[0]!;
			expect(got).toEqual(want);
		},
		120_000
	);
});

/** A PC-labelled halt on a chain of the scrub that no item of the call names. */
const elsewhere: Stop = {
	fault: (h) =>
		write(h, (s) => {
			const halt = { at: iso(T0), reason: "a halt", kind: "foreign", label: "create-unproven" };
			s.scrubs["scrub-1"].chains.push(chainFixture({ oldId: 12, oldName: "example-org/other", nonce: "nonce-12", movedOut: {}, halt }));
		})
};
/** A delete that an earlier scrub of the repo sent, with no answer. */
const sentEarlier: Stop = { fault: (h) => chainIs(h, (c) => (c.deleteSent = [iso(T0 - 2 * 86_400_000)])) };

describe("stops that only one state shows", () => {
	/** One entry's cell, with `extra` as rows of its own. */
	const shown = async (entry: Entry, extra: Record<string, Stop>, names: string[]): Promise<string> => {
		Object.assign(DELETE_STOPS, extra);
		try {
			return await cell(false, entry, names);
		} finally {
			for (const name of Object.keys(extra)) delete DELETE_STOPS[name];
		}
	};

	it.each([
		["BR", "pc"],
		["A", "pc/v"]
	] as const)("a PC halt on another chain of the scrub, at %s", async (column, want) => {
		expect(await shown(DELETE_ENTRIES[column]!, { elsewhere }, ["elsewhere"])).toBe(want);
	});

	it("a chain halted and renamed names the halt first, at A", async () => {
		expect(await cell(true, OPEN_ENTRIES["A"]!, ["halted", "renamed"])).toBe("halted/v");
	});

	it("a repo gone after an earlier scrub's delete, at R", async () => {
		expect(await shown(DELETE_ENTRIES["R"]!, { sentEarlier }, ["gone", "sentEarlier"])).toBe("earlier");
	});

	it("a chain that took the place of the one the reserve started on, while it reads", async () => {
		const reading: Entry = { ...DELETE_ENTRIES["R"]!, arm: lockAfter("destructionSet") };
		expect(await shown(reading, {}, ["replaced"])).toBe("changed");
	});
});

describe("the refusals' texts", () => {
	// With STOPS_TEXTS set to a file, the first run writes it and the next compares with it, byte for byte.
	it.skipIf(!process.env.STOPS_TEXTS)("are the ones the earlier run gave", () => {
		const file = process.env.STOPS_TEXTS!;
		const now = texts.map(([what, text]) => `${what}: ${text}`).join("\n");
		if (!existsSync(file)) writeFileSync(file, now);
		else expect(now).toBe(readFileSync(file, "utf8"));
	});
});
