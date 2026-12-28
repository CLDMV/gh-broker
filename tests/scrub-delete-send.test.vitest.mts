/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-delete-send.test.vitest.mts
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
 * Sending a delete (#365): the single delete and the batch draw end in one function. The last
 * reads come first, then one save writes `attempted` (and counts the retry only when it replaces
 * an earlier attempt), and only then does the DELETE go out.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { Octokit } from "@octokit/core";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { ScrubRefusal } from "../src/scrub/service.ts";
import type { ScrubState } from "../src/scrub/types.ts";

afterAll(() => cleanHarnessDirs());

type Mode = "single" | "draw";
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const COOLDOWN = 120_000;
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;

/** The error a real Octokit client throws when its `fetch` rejects, or answers with `status`. */
async function realError(doFetch: () => Promise<Response>): Promise<Error> {
	const octokit = new Octokit({ request: { fetch: doFetch } });
	try {
		await octokit.request("DELETE /repos/{owner}/{repo}", { owner: "example-org", repo: "repo" });
	} catch (err) {
		return err as Error;
	}
	throw new Error("the client did not throw");
}
const answerWith = (status: number) => (): Promise<Response> =>
	Promise.resolve(
		new Response(JSON.stringify({ message: `status ${status}` }), { status, headers: { "content-type": "application/json" } })
	);
const reject = (error: Error) => (): Promise<Response> => Promise.reject(error);

/** A harness for one mode. `started()` is true from the moment the call's last reads can begin. */
function setup(mode: Mode, chainOver: Record<string, unknown> = {}) {
	const h = harness({ chains: [chainFixture(chainOver)], grants: mode === "draw" ? [grantFixture()] : [] });
	let accepted = false;
	if (mode === "single")
		fn(h.gate.authorizeOnce).mockImplementation(() => {
			accepted = true;
			return { otp: "single-use" as const };
		});
	const started = (): boolean => (mode === "single" ? accepted : h.readState().grants![0]!.items[0]!.status === "drawn");
	const reserve = async (): Promise<string> => {
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		return h.readState().reservation!.id;
	};
	const send = async (reservationId?: string) =>
		mode === "single"
			? h.call({ action: "repo_delete", reservationId: reservationId ?? (await reserve()), otp: "123456", ...ARGS })
			: h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
	const chain = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	/** Runs `action` instead of the `nth` read of `name` that happens after `started()`. */
	const onRead = (
		name: "identity" | "allIssues" | "maxIssueNumber",
		nth: number,
		action: (real: (...a: unknown[]) => unknown) => unknown
	): void => {
		const mock = fn(h.github[name]);
		const real = mock.getMockImplementation()!;
		let seen = 0;
		mock.mockImplementation(async (...args: unknown[]) => {
			if (started() && ++seen === nth) return action(() => real(...args));
			return real(...args);
		});
	};
	return { h, send, reserve, chain, onRead, started };
}

describe.each(["single", "draw"] as const)("%s: the last reads", (mode) => {
	const cases: Array<[string, "identity" | "allIssues" | "maxIssueNumber", number, () => unknown]> = [
		[
			"the identity read fails",
			"identity",
			1,
			() => {
				throw new Error("read down");
			}
		],
		["the identity shows another repo", "identity", 1, () => ({ id: 99, fullName: "example-org/repo" })],
		[
			"the issue count fails",
			"allIssues",
			1,
			() => {
				throw new Error("read down");
			}
		],
		["the issue count shows an issue", "allIssues", 1, () => ({ count: 1, lowest: 4 })],
		[
			"the highest number fails",
			"maxIssueNumber",
			1,
			() => {
				throw new Error("read down");
			}
		],
		["the highest number grew", "maxIssueNumber", 1, () => 99],
		[
			"the current-name read fails",
			"identity",
			2,
			() => {
				throw new Error("read down");
			}
		],
		["the repo is gone at the current-name read", "identity", 2, () => undefined]
	];
	it.each(cases)("8: %s: nothing is recorded as sent and the retry is unused", async (_name, read, nth, action) => {
		const { h, send, chain, onRead } = setup(mode);
		onRead(read, nth, () => action());
		await expect(send()).rejects.toThrow();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(chain().delete.attempted).toBeNull();
		expect(chain().delete.retries ?? 0).toBe(0);
	});

	it("9: when the DELETE is sent, attempted is on disk and not older than the last read", async () => {
		const { h, send, chain, onRead } = setup(mode);
		let lastReadAt = 0;
		onRead("identity", 2, (real) => {
			h.clock.t += 5_000;
			lastReadAt = h.clock.t;
			return real();
		});
		let attemptedAtSend: string | null = null;
		const realDelete = fn(h.github.repoDelete).getMockImplementation()!;
		fn(h.github.repoDelete).mockImplementation(async (name: string) => {
			attemptedAtSend = chain().delete.attempted;
			return realDelete(name);
		});
		await send();
		expect(attemptedAtSend).not.toBeNull();
		expect(Date.parse(attemptedAtSend!)).toBeGreaterThanOrEqual(lastReadAt);
	});

	it("10: a halt during the last reads: no DELETE", async () => {
		const { h, send, chain, onRead } = setup(mode);
		onRead("allIssues", 1, (real) => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({ ...c, halt: { at: iso(T0), reason: "a mid-read halt", kind: "foreign" as const } }))
					}
				}
			});
			return real();
		});
		await expect(send()).rejects.toThrow(/halted: a mid-read halt/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(chain().delete.attempted).toBeNull();
	});

	it("10: a pending: record during the last reads: no DELETE", async () => {
		const { h, send, chain, onRead } = setup(mode);
		onRead("allIssues", 1, (real) => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({
							...c,
							movedOut: { ...c.movedOut, "pending:node-9": { originalNumber: 9, resolution: "in-holding" as const } }
						}))
					}
				}
			});
			return real();
		});
		await expect(send()).rejects.toThrow(/transfer record\(s\) are still unresolved/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(chain().delete.attempted).toBeNull();
	});

	it("11: the DELETE times out and the repo is still seen: the text has the time and doesn't say nothing was written", async () => {
		const { h, send, chain } = setup(mode);
		fn(h.github.repoDelete).mockRejectedValue(await realError(reject(new TypeError("timeout"))));
		const err = await send().then(
			() => undefined,
			(e: unknown) => e as Error
		);
		expect(err?.message).toMatch(/the delete failed \(timeout\) — the repo is still there\. No answer came from GitHub\./);
		expect(err?.message).toContain(iso(Date.parse(chain().delete.attempted!) + 600_000));
		expect(err?.message).not.toMatch(/nothing was written/);
		expect(chain().delete.attempted).not.toBeNull();
		expect(chain().delete.retries ?? 0).toBe(0); // a first send doesn't count the retry
	});
});

describe("12: the retry", () => {
	it("a reserve and a cancel, three times on an attempted delete, leave the retry; a second delete that is sent uses it", async () => {
		const { h, send, chain } = setup("single", { delete: { attempted: iso(T0), confirmed: null, retries: 0 } });
		for (let i = 0; i < 3; i++) {
			await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).resolves.toBeTruthy();
			const id = h.readState().reservation!.id;
			await h.call({ action: "cancel", reservationId: id, ...{ scrubToken: "tok-1" } });
			h.clock.t = Date.parse(iso(h.clock.t)) + 900_000 + COOLDOWN + 30_001;
		}
		expect(chain().delete.retries ?? 0).toBe(0);
		fn(h.github.repoDelete).mockRejectedValue(new Error("500 boom"));
		await expect(send()).rejects.toThrow(/the delete failed \(500 boom\) — the repo is still there/);
		expect(chain().delete.retries).toBe(1);
		const id = h.readState().reservation?.id;
		if (id) await h.call({ action: "cancel", reservationId: id, scrubToken: "tok-1" });
		h.clock.t += 900_000 + COOLDOWN + 30_001;
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/already retried once/
		);
	});
});

describe("13 and 14: a cancel while the delete is going out", () => {
	it("13: a cancel during the last reads: no DELETE", async () => {
		const { h, send, chain, onRead, reserve } = setup("single");
		const id = await reserve();
		onRead("allIssues", 1, async (real) => {
			await h.call({ action: "cancel", reservationId: id, scrubToken: "tok-1" });
			return real();
		});
		await expect(send(id)).rejects.toThrow(/the reservation cleared after its code was used/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(chain().delete.attempted).toBeNull();
	});

	it("14: a cancel during the DELETE and a new reservation by someone else: it survives the confirmed save", async () => {
		const { h, send, chain, reserve } = setup("single");
		const id = await reserve();
		const realDelete = fn(h.github.repoDelete).getMockImplementation()!;
		fn(h.github.repoDelete).mockImplementation(async (name: string) => {
			await h.call({ action: "cancel", reservationId: id, scrubToken: "tok-1" });
			const state = h.readState();
			h.store.write({
				...state,
				reservation: {
					id: "their-reservation",
					kind: "delete",
					owner: "example-org",
					repo: "other",
					repoId: 55,
					agent: "other",
					connectionId: "ffffffffffffffff",
					session: "sess-9",
					tokenHash: "x",
					createdAt: iso(h.clock.t),
					expiresAt: iso(h.clock.t + 900_000),
					issueCount: 0,
					npmProvenance: false,
					destructionSet: state.scrubs["scrub-1"]!.chains[0]!.destructionSet
				} as never
			} as ScrubState);
			return realDelete(name);
		});
		await send(id);
		expect(chain().phase).toBe("deleted");
		expect(h.readState().reservation?.id).toBe("their-reservation");
	});
});

describe("the message for a DELETE that did not clearly succeed", () => {
	const NONE = "No answer came from GitHub.";
	const answers: Array<[string, () => Promise<Error>, string]> = [
		[
			"a network error",
			() => realError(reject(Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNRESET") }))),
			NONE
		],
		[
			"a timeout",
			() => realError(reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))),
			NONE
		],
		["an abort", () => realError(reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }))), NONE],
		["500", () => realError(answerWith(500)), "GitHub answered 500."],
		["404", () => realError(answerWith(404)), "GitHub answered 404."],
		["422", () => realError(answerWith(422)), "GitHub answered 422."],
		["429", () => realError(answerWith(429)), "GitHub answered 429."],
		["403", () => realError(answerWith(403)), "GitHub answered 403."]
	];
	const reads = ["still there", "unreadable"] as const;
	const retries = [0, 1] as const;
	const rows = (["single", "draw"] as const).flatMap((mode) =>
		answers.flatMap(([name, make, answer]) =>
			reads.flatMap((read) => retries.map((used) => [mode, name, make, answer, read, used] as const))
		)
	);
	it.each(rows)("%s, answer %s, repo %s, retries %s: the exact text", async (mode, _name, make, answer, read, used) => {
		const error = await make();
		const { h, send, chain, onRead } = setup(mode, { delete: { attempted: null, confirmed: null, retries: used } });
		fn(h.github.repoDelete).mockRejectedValue(error);
		// The reads after the DELETE: the third identity read is the one right after it.
		if (read === "unreadable")
			onRead("identity", 3, () => {
				throw new Error("read down");
			});
		const err = await send().then(
			() => undefined,
			(e: unknown) => e as Error
		);
		const time = iso(Date.parse(chain().delete.attempted!) + 600_000);
		const seen =
			read === "still there"
				? "the repo is still there"
				: "the repo could not be read afterwards: the delete's follow-up read failed (read down) — the record stays attempted";
		const next = used
			? `The one retry is used. After ${time}, reserve the delete: if the repo is gone, that confirms it; if it is still there, delete it on GitHub, then reserve the delete again.`
			: `After ${time}, reserve the delete again: if the repo is gone, that confirms it.`;
		const text = `the delete failed (${error.message}) — ${seen}. ${answer} Until ${time} do nothing: no abort, and no deleting, renaming or transferring the repo by hand. ${next} Before repo_create, look at the repo.`;
		expect(err?.message).toBe(mode === "single" ? `${text} The reservation is voided.` : text);
		expect(err?.message).not.toMatch(/may still finish|on its way|refused this delete/);
	});

	it("an earlier attempt: the save counts the retry, so the retry-used text follows", async () => {
		const { h, send, chain } = setup("single", { delete: { attempted: iso(T0), confirmed: null, retries: 0 } });
		fn(h.github.repoDelete).mockRejectedValue(await realError(reject(new TypeError("timeout"))));
		const err = await send().then(
			() => undefined,
			(e: unknown) => e as Error
		);
		expect(chain().delete.retries).toBe(1);
		expect(err?.message).toContain("The one retry is used.");
		expect(err?.message).not.toMatch(/may still|on its way/);
	});
});

describe("an attempted record that lands during the last reads", () => {
	it.each(["single", "draw"] as const)("%s: the save refuses and no DELETE goes out", async (mode) => {
		const { h, send, onRead } = setup(mode);
		onRead("allIssues", 1, (real) => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({
							...c,
							delete: { attempted: iso(T0 + 5_000), confirmed: c.delete.confirmed, retries: c.delete.retries }
						}))
					}
				}
			});
			return real();
		});
		await expect(send()).rejects.toThrow(/already attempted — the attempted write refuses a second record/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("a repo that was gone before the delete", () => {
	it.each(["single", "draw"] as const)("%s: gone at the first last read: the same text", async (mode) => {
		const { send, onRead, chain } = setup(mode);
		onRead("identity", 1, () => undefined);
		await expect(send()).rejects.toThrow(/was gone before this call sent a delete, so this call did not delete it/);
		expect(chain().delete.attempted).toBeNull();
	});

	it.each(["single", "draw"] as const)("%s: a first attempt says this call didn't delete it, and nothing is recorded", async (mode) => {
		const { h, send, chain, onRead } = setup(mode);
		onRead("identity", 2, () => undefined);
		const err = await send().then(
			() => undefined,
			(e: unknown) => e as Error
		);
		expect(err?.message).toMatch(/was gone before this call sent a delete, so this call did not delete it/);
		expect(err?.message).toMatch(/sudo gh-broker scrub retire example-org\/repo/);
		expect(err?.message).not.toMatch(/crash recovery confirms/);
		expect(chain().delete.attempted).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a retry keeps the crash-recovery text", async () => {
		const { send, onRead } = setup("single", { delete: { attempted: iso(T0), confirmed: null, retries: 0 } });
		onRead("identity", 2, () => undefined);
		await expect(send()).rejects.toThrow(/the crash recovery confirms it; the next step is repo_create/);
	});
});

describe("a failure after the code carries its result", () => {
	const refusal = async (promise: Promise<unknown>) => {
		const err = await promise.then(
			() => undefined,
			(e: unknown) => e
		);
		expect(err).toBeInstanceOf(ScrubRefusal);
		return err as ScrubRefusal;
	};
	it("the save of attempted fails: it says nothing was sent", async () => {
		const { h, send, reserve } = setup("single");
		const id = await reserve(); // its own save comes before the count
		const realWrite = h.store.write.bind(h.store);
		let writes = 0;
		h.store.write = ((state: ScrubState) => {
			if (++writes === 2) throw new Error("disk full"); // the first is the used mark
			return realWrite(state);
		}) as typeof h.store.write;
		const err = await refusal(send(id));
		h.store.write = realWrite;
		expect(err.otp).toEqual({ otp: "single-use" });
		expect(err.message).toMatch(/the attempted record could not be saved \(disk full\)\. Nothing was sent/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("the confirmed save fails", async () => {
		const { h, send, reserve } = setup("single");
		const id = await reserve(); // its own save comes before the count
		const realWrite = h.store.write.bind(h.store);
		let writes = 0;
		h.store.write = ((state: ScrubState) => {
			if (++writes === 3) throw new Error("disk full"); // used mark, attempted, then confirmed
			return realWrite(state);
		}) as typeof h.store.write;
		const err = await refusal(send(id));
		h.store.write = realWrite;
		expect(err.otp).toEqual({ otp: "single-use" });
		expect(err.message).toMatch(/confirmed record could not be saved \(disk full\)/);
	});

	it("a running entry is not left behind after a refusal", async () => {
		const { h, send, onRead } = setup("single");
		onRead("allIssues", 1, () => ({ count: 1, lowest: 4 }));
		await expect(send()).rejects.toThrow();
		expect((h.service as unknown as { running: Map<string, unknown> }).running.size).toBe(0);
	});
});

describe("abort while a delete keeps its reservation past the expiry", () => {
	it("is refused: the delete is still in flight", async () => {
		const { h, send, reserve, onRead } = setup("single");
		const id = await reserve();
		const expiry = Date.parse(h.readState().reservation!.expiresAt);
		let aborted: unknown;
		onRead("allIssues", 1, async (real) => {
			h.clock.t = expiry + 1;
			aborted = await h.call({ action: "abort", scrubToken: "tok-1" }).catch((e: unknown) => e);
			return real();
		});
		await send(id);
		expect((aborted as Error).message).toMatch(/a repo_delete is already in flight/);
	});
});
