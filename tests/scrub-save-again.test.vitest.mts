/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-save-again.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A result isn't lost when root writes the state file just before the daemon saves it (#494): the save reads the state
 * again and tries once more, with the same checks. What can't be saved is said, with what GitHub did.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import type { ScrubState } from "../src/scrub/types.ts";

/** One failed read of `read`, and what runs just before the next lock is asked for. */
const fault = vi.hoisted(() => ({ read: null as string | null, code: "EIO", lock: undefined as (() => void) | undefined }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const readFileSync = ((path: any, ...rest: any[]): any => {
		if (fault.read !== null && String(path) === fault.read) {
			fault.read = null;
			throw Object.assign(new Error(`${fault.code}: failed`), { code: fault.code });
		}
		return (real.readFileSync as any)(path, ...rest);
	}) as typeof real.readFileSync;
	return { ...real, readFileSync, default: { ...real, readFileSync } };
});

vi.mock("../src/lock.ts", async (importOriginal) => {
	const real = await importOriginal<typeof import("../src/lock.ts")>();
	const withLock: typeof real.withLock = (path, wait, work) => {
		const first = fault.lock;
		fault.lock = undefined;
		first?.();
		return real.withLock(path, wait, work);
	};
	return { ...real, withLock };
});

const { harness, cleanHarnessDirs, chainFixture, iso, T0 } = await import("./scrub-batch-harness.mjs");
const { ScrubService } = await import("../src/scrub/service.ts");
const { writeScrubFile } = await import("../src/cli/scrub.ts");
const { hashToken } = await import("../src/scrub/reservations.ts");
const { lockedState, saveRefused } = await import("../src/scrub/store.ts");

afterAll(() => cleanHarnessDirs());

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
/** A live process that isn't this one. */
const HOLDER = `${process.ppid}:other`;
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const BUDGETS = { transfersOut: 5, create: 2, dispatches: 5 };
const session = { openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: BUDGETS, remaining: BUDGETS, globalShare: 500 };
const chainWith = (over: Record<string, unknown>) =>
	chainFixture({ sessions: [session], movedOut: {}, ownerType: "Organization", ...over });

type Harness = ReturnType<typeof harness>;
type Call = (args: Record<string, unknown>) => Promise<unknown>;
interface Row {
	/** The GitHub method whose answer the daemon saves. */
	method: string;
	/** Sets the chain up and returns the call. */
	begin: () => { h: Harness; run: () => Promise<unknown> };
	saved: (chain: ScrubState["scrubs"][string]["chains"][number]) => void;
	did: string;
}

const world = (chain: Record<string, unknown>, github: Record<string, unknown> = {}, grants: Array<Record<string, unknown>> = []) => {
	const h = harness({ chains: [chain], grants });
	Object.assign(h.github, github);
	const service = new ScrubService(
		h.store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{
			gate: h.gate,
			github: h.github,
			now: () => h.clock.t,
			sleep: async () => {},
			holdingRepo: "example-org/holding",
			dispatch: [{ repo: "<session>", workflow: "build.yml", phase: "walked", repoInput: null, inputs: {} }]
		}
	);
	const call: Call = (args) => service.handle({ scrubToken: "tok-1", ...args }, { user: "repo", connection: "c1a2b3c4d5e6f7a8" });
	return { h, call };
};

const transfer: Row = {
	method: "transferIssueToHolding",
	begin: () => {
		let looks = 0;
		const { h, call } = world(chainWith({}), {
			allIssues: vi.fn(async () => (looks++ === 0 ? { count: 1, lowest: 4 } : { count: 0, lowest: undefined }))
		});
		return { h, run: () => call({ action: "issue_transfer_out" }) };
	},
	saved: (chain) => expect(Object.keys(chain.movedOut)).toEqual(["n"]),
	did: "issue #4 was transferred to holding"
};

const create: Row = {
	method: "repoCreate",
	begin: () => {
		let looks = 0;
		let description = "";
		const chain = chainWith({ phase: "deleted", delete: { attempted: iso(T0), confirmed: iso(T0) } });
		const { h, call } = world(chain, {
			identity: vi.fn(async () => (looks++ === 0 ? undefined : { id: 42, fullName: REPO, ownerType: "Organization" })),
			repoCreate: vi.fn(async (_owner: string, options: { description: string }) => {
				description = options.description;
				return { id: 42, fullName: REPO };
			}),
			repoFacts: vi.fn(async () => ({ id: 42, fullName: REPO, private: true, createdAt: iso(T0), description })),
			setRepoMeta: vi.fn(async () => {}),
			setActionsPermissions: vi.fn(async () => {}),
			setRepoFeatures: vi.fn(async () => {})
		});
		return { h, run: () => call({ action: "repo_create" }) };
	},
	saved: (chain) => expect(chain).toMatchObject({ phase: "created", newId: 42 }),
	did: `the repo ${REPO} (id 42) was created`
};

const remove: Row = {
	method: "repoDelete",
	begin: () => {
		const { h, call } = world(chainWith({}));
		const run = async (): Promise<unknown> => {
			await call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1" });
			const reservationId = h.readState().reservation!.id;
			return call({ action: "repo_delete", reservationId, otp: "123456", owner: "example-org", repo: "repo", session: "sess-1" });
		};
		return { h, run };
	},
	saved: (chain) => expect(chain).toMatchObject({ phase: "deleted" }),
	did: "the delete was sent and the repo is gone"
};

const dispatch: Row = {
	method: "dispatchWorkflow",
	begin: () => {
		const chain = chainWith({
			phase: "walked",
			newId: 42,
			delete: { attempted: iso(T0), confirmed: iso(T0) },
			create: { attempted: iso(T0), confirmed: iso(T0), proofId: "p1", attempts: [{ at: iso(T0), nonce: "n1" }] }
		});
		const { h, call } = world(chain, {
			identity: vi.fn(async () => ({ id: 42, fullName: REPO, ownerType: "Organization" })),
			defaultBranch: vi.fn(async () => "main"),
			dispatchWorkflow: vi.fn(async () => ({ runId: 9 }))
		});
		return { h, run: () => call({ action: "dispatch", entry: "build.yml" }) };
	},
	saved: (chain) => expect(chain.dispatches).toMatchObject([{ workflow: "build.yml", runId: 9 }]),
	did: `the workflow build.yml was dispatched on ${REPO}@main (run 9)`
};

const rows: Array<[string, Row]> = [
	["a transfer", transfer],
	["a create", create],
	["a delete", remove],
	["a dispatch", dispatch]
];

/** What root does to the state file between the daemon's read and its write. */
type Root = (h: Harness, write: () => void) => void;
const rewrite =
	(change: (state: ScrubState) => ScrubState = (state) => state): Root =>
	(h, write) => {
		writeScrubFile(h.statePath, change(h.readState()), OWNER);
		write();
	};
const holdLock: Root = (h, write) => {
	symlinkSync(HOLDER, `${h.statePath}.lock`);
	try {
		write();
	} finally {
		unlinkSync(`${h.statePath}.lock`);
	}
};
const retire = rewrite((state) => {
	const scrub = state.scrubs["scrub-1"]!;
	const chains = scrub.chains.map((c) => ({ ...c, phase: "aborted" as const, abortedAt: iso(T0), sessions: [] }));
	return { ...state, scrubs: { "scrub-1": { ...scrub, chains } } };
});

/** Runs the row's call; `root` gets in the way of `times` writes after GitHub's answer or refusal, after the first `skip`. */
async function ran(row: Row, root: Root, times = 1, skip = 0) {
	const { h, run } = row.begin();
	const mock = fn((h.github as unknown as Record<string, unknown>)[row.method]);
	const real = mock.getMockImplementation() as (...args: unknown[]) => unknown;
	const write = h.store.write.bind(h.store);
	let answered = false;
	let left = times;
	mock.mockImplementation(async (...args: unknown[]) => {
		try {
			return await real(...args);
		} finally {
			answered = true;
		}
	});
	vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
		if (answered && skip > 0) {
			skip--;
			write(state, lines);
		} else if (answered && left > 0) {
			left--;
			root(h, () => write(state, lines));
		} else write(state, lines);
	});
	const said = await run().then(
		() => "ran",
		(err: Error) => err.message
	);
	return { said, h, chain: () => h.readState().scrubs["scrub-1"]!.chains[0]! };
}

/** A batch grant of the scrub that is still live. */
function liveGrant(): Record<string, unknown> {
	return {
		grantId: "grant-1",
		step: "delete",
		scrubId: "scrub-1",
		session: "sess-1",
		connectionId: "c1a2b3c4d5e6f7a8",
		tokenHash: hashToken("tok-1"),
		createdAt: iso(T0),
		expiresAt: iso(T0 + 86_400_000),
		agent: "repo",
		items: []
	};
}

describe("a state file root wrote between GitHub's answer and the save", () => {
	it.each(rows)("%s is recorded all the same", async (_name, row) => {
		const { said, chain } = await ran(row, rewrite());
		expect(said).toBe("ran");
		row.saved(chain());
	});

	it.each(rows)("%s is not forced into a chain retired meanwhile, and the message says what GitHub did", async (_name, row) => {
		const { said, chain } = await ran(row, retire);
		expect(said).toContain(row.did);
		expect(said).toMatch(/not(hing was)? recorded/);
		expect(chain().phase).toBe("aborted");
		expect(chain().movedOut).not.toHaveProperty("n");
		expect(chain().dispatches ?? []).toEqual([]);
	});

	it("is recorded when the lock was busy once", async () => {
		const { said, chain } = await ran(transfer, holdLock);
		expect(said).toBe("ran");
		transfer.saved(chain());
	});

	it("is tried once more only, and then says what GitHub did", async () => {
		const { said } = await ran(dispatch, rewrite(), 2);
		expect(said).toContain(`${dispatch.did} — this is not recorded: `);
		expect(said).toContain("changed since it was last read");
	});

	it("refunds a refused request all the same", async () => {
		const refused: Row = {
			...dispatch,
			begin: () => {
				const set = dispatch.begin();
				fn((set.h.github as unknown as Record<string, unknown>).dispatchWorkflow).mockImplementation(async () => {
					throw Object.assign(new Error("rate limit"), { status: 429 });
				});
				return set;
			}
		};
		const { said, chain } = await ran(refused, rewrite());
		expect(said).toMatch(/rate limit.*the op is refunded$/);
		expect(chain().sessions[0]!.remaining).toEqual(BUDGETS);
	});

	it("ends the grants in the write that records a halt", async () => {
		const grant = liveGrant();
		const halted: Row = {
			...create,
			method: "commitCount",
			begin: () => {
				const chain = chainWith({
					phase: "deleted",
					newId: 42,
					delete: { attempted: iso(T0), confirmed: iso(T0) },
					create: { attempted: iso(T0), confirmed: iso(T0), proofId: "p1", attempts: [{ at: iso(T0), nonce: "n1" }] }
				});
				const github = {
					identity: vi.fn(async () => ({ id: 42, fullName: REPO, ownerType: "Organization" })),
					commitCount: vi.fn(async () => 1)
				};
				const { h, call } = world(chain, github, [grant]);
				return { h, run: () => call({ action: "repo_create" }) };
			}
		};
		const { said, h, chain } = await ran(halted, rewrite(), 1, 1);
		expect(said).toContain("--after-squat");
		expect(said).not.toContain("not recorded");
		expect(chain().halt).toBeTruthy();
		expect(h.readState().grants[0]!.revoked).toBe("halt");
	});

	it("waits out a state file that reset or import has moved away for a moment", async () => {
		const set = dispatch.begin();
		const read = set.h.store.read.bind(set.h.store);
		const mock = fn((set.h.github as unknown as Record<string, unknown>).dispatchWorkflow);
		let away = false;
		mock.mockImplementation(async () => {
			away = true;
			return { runId: 9 };
		});
		vi.spyOn(set.h.store, "read").mockImplementation(() => {
			if (!away) return read();
			away = false;
			renameSync(set.h.statePath, `${set.h.statePath}.moved.bak`);
			try {
				return read();
			} finally {
				renameSync(`${set.h.statePath}.moved.bak`, set.h.statePath);
			}
		});
		await expect(set.run()).resolves.toBeDefined();
		dispatch.saved(set.h.readState().scrubs["scrub-1"]!.chains[0]!);
	});

	it.each<[string, Root, number]>([
		["root wrote twice", rewrite(), 2],
		["the chain was retired", retire, 1]
	])("after a dispatch says not to send it again when %s", async (_name, root, times) => {
		const { said } = await ran(dispatch, root, times);
		expect(said).toMatch(/The workflow was started \(run 9\): don't send it again just for the record\.$/);
		expect(said).not.toContain("retry");
	});

	/** A dispatch whose answer is followed by `then`, before the daemon saves it. */
	const dispatched = (then: (h: Harness) => void) => {
		const set = dispatch.begin();
		fn((set.h.github as unknown as Record<string, unknown>).dispatchWorkflow).mockImplementation(async () => {
			then(set.h);
			return { runId: 9 };
		});
		return set;
	};
	/** The file changes, so it is read again, and that read fails once. */
	const readFails = (code: string) => (h: Harness) => {
		writeFileSync(h.statePath, `${readFileSync(h.statePath, "utf8")}\n`);
		Object.assign(fault, { read: h.statePath, code });
	};

	it("names the run of a dispatch that a disk error left unrecorded, and tries once only", async () => {
		const { h, run } = dispatched(readFails("EIO"));
		const said = await run().then(
			() => "ran",
			(err: Error) => err.message
		);
		expect(said).toContain("This call's result was not saved.");
		expect(said).not.toContain("is not recorded");
		expect(said).toMatch(/The workflow was started \(run 9\): don't send it again just for the record\.$/);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.dispatches ?? []).toEqual([]);
	});

	it("reads again when the file was gone between the look and the read", async () => {
		const { h, run } = dispatched(readFails("ENOENT"));
		await expect(run()).resolves.toBeDefined();
		dispatch.saved(h.readState().scrubs["scrub-1"]!.chains[0]!);
	});

	it("reads the second time under the lock, after the writer that has it", async () => {
		const away = (path: string): string => `${path}.moved.bak`;
		const { h, run } = dispatched((h) => {
			renameSync(h.statePath, away(h.statePath));
			// The other writer holds the lock until it is done: the file is back when the lock is asked for.
			fault.lock = () => renameSync(away(h.statePath), h.statePath);
		});
		await expect(run()).resolves.toBeDefined();
		dispatch.saved(h.readState().scrubs["scrub-1"]!.chains[0]!);
	});
});

describe("a refusal of the state lock", () => {
	const refusal = (path: string): unknown => {
		try {
			return lockedState(path, 0, () => "ran");
		} catch (err) {
			return err;
		}
	};

	it("is worth another try when the lock is held, not when none can be made", () => {
		const { statePath } = harness({ chains: [] });
		symlinkSync(HOLDER, `${statePath}.lock`);
		expect(saveRefused(refusal(statePath))).toBe(true);
		unlinkSync(`${statePath}.lock`);
		const unmade = refusal(`${statePath}.none/state.json`);
		expect((unmade as Error).message).toContain("can't be made");
		expect(saveRefused(unmade)).toBe(false);
	});
});

describe("a retaken snapshot whose first save is refused", () => {
	const atOpen = {
		takenAt: iso(T0),
		format: 1,
		kinds: { collaborators: [], teams: [], webhooks: [] },
		issueState: {},
		orgSecretAccess: { actions: ["KEPT"], dependabot: [], variables: [] }
	};
	const now = {
		kinds: { collaborators: [{ login: "mallory", role_name: "read" }], teams: [], webhooks: [] },
		issueState: {},
		orgSecretAccess: { actions: ["KEPT", "ADDED"], dependabot: [], variables: [] }
	};

	/** `once` gets in the way of the save, after the settings are read. */
	async function retaken(once: (h: Harness) => void) {
		const h = harness({
			chains: [
				chainFixture({
					phase: "snapshotted",
					snapshot: atOpen,
					sessions: [{ ...session, declared: { snapshot: 2 }, remaining: { snapshot: 2 } }]
				})
			]
		});
		fn(h.github.readSnapshot).mockImplementation(async () => {
			once(h);
			return structuredClone(now);
		});
		const result = (await h.call({ action: "settings_snapshot", scrubToken: "tok-1" })) as Record<string, unknown>;
		return { result, chain: h.readState().scrubs["scrub-1"]!.chains[0]! };
	}

	const leftOut = { collaborators: ["mallory (new)"], secrets: ["ADDED (new, actions)"] };

	it("names what it leaves out once, and all of it", async () => {
		const { result, chain } = await retaken((h) => {
			const write = h.store.write.bind(h.store);
			vi.spyOn(h.store, "write").mockImplementationOnce((state, lines) => {
				writeScrubFile(h.statePath, h.readState(), OWNER);
				write(state, lines);
			});
		});
		expect(result.skipped).toEqual(leftOut);
		expect(chain.snapshot!.orgSecretAccess.actions).toEqual(["KEPT"]);
		expect(chain.sessions[0]!.remaining.snapshot).toBe(1);
	});

	it("is saved when the file was gone between the look and the read", async () => {
		const { result, chain } = await retaken((h) => {
			vi.spyOn(h.store, "read").mockReturnValueOnce({ ok: false, since: iso(T0), busy: "ENOENT" });
		});
		expect(result.skipped).toEqual(leftOut);
		expect(chain.sessions[0]!.remaining.snapshot).toBe(1);
	});
});
