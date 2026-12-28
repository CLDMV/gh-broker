/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-packages-uses.test.vitest.mts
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
 * What each use of an approval does about packages (#390): the refusals that name them, the order
 * of the checks at a draw, the last look before the delete, a further session after the delete,
 * and the one limit on an approval's text.
 */

import { afterAll, describe, expect, it, vi, type Mock } from "vitest";
import * as reservations from "../src/scrub/reservations.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CODE = { otp: "123456", ...ARGS };
const DRAW = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS };

const pkg = (id: number, over: Record<string, unknown> = {}) => ({ id, type: "npm", name: `pkg-${id}`, visibility: "private", ...over });
const set = (packages: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) =>
	READ_SET({ packages: packages.length, linked: { packages, looked: [] }, ...over }) as never;
const unreadSet = (over: Record<string, unknown> = {}) =>
	READ_SET({ packages: null, unread: { packages: "got no answer reading the packages" }, ...over }) as never;
const secretGrew = { secrets: { repo: 1, environment: 0, dependabot: 0, codespaces: 0 } };

type Harness = ReturnType<typeof harness>;
const read = (h: Harness): Mock => h.github.destructionSet as Mock;
const lastLook = (h: Harness, answer: unknown): Mock => {
	const mock = vi.fn(async () => answer);
	h.github.linkedNow = mock as never;
	return mock;
};
const listed = (packages: Array<Record<string, unknown>>) => ({ known: true, linked: { packages, looked: [] } });
const reservationId = (h: Harness): string => h.readState().reservation!.id;
const item = (h: Harness) => h.readState().grants![0]!.items[0]!;
const chain = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;
const kept = (h: Harness): string => JSON.stringify([h.readState().grants, h.readState().scrubs]);

type Place = "batch_approve" | "session_open" | "repo_delete" | "npm_ack" | "batch_draw";

/** An approval of `approved`, and the call that uses it. */
async function use(place: Place, approved: never): Promise<{ h: Harness; consume: () => Promise<unknown> }> {
	if (place === "batch_draw") {
		const h = harness({
			grants: [
				grantFixture({
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: approved, issueCount: 0, npmProvenance: false }]
				})
			]
		});
		return { h, consume: () => h.call(DRAW) };
	}
	const h = harness({ chains: place === "session_open" ? [] : [chainFixture()] });
	read(h).mockResolvedValue(approved);
	if (place === "npm_ack") (h.github.npmProvenance as Mock).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
	const repo = { owner: "example-org", repo: "repo" };
	const reserve = {
		batch_approve: { kind: "batch", step: "delete", scrubId: "scrub-1", items: [repo] },
		session_open: { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 10 }, ...repo },
		repo_delete: { kind: "delete", ...repo },
		npm_ack: { kind: "npm_ack", packages: ["@example/pkg"], ...repo }
	}[place];
	await h.call({ action: "reserve", ...reserve, ...ARGS });
	return { h, consume: () => h.call({ action: place, reservationId: reservationId(h), ...CODE }) };
}

describe("a refusal for growth names the package, at each of the five places (#390)", () => {
	it.each<Place>(["batch_approve", "session_open", "repo_delete", "npm_ack", "batch_draw"])("%s", async (place) => {
		const { h, consume } = await use(place, set([pkg(1)]));
		read(h).mockResolvedValue(set([pkg(1), pkg(2, { type: "container", name: "example-old" })]));
		await expect(consume()).rejects.toThrow(/since the reserve: container package example-old isn't in the approval/);
	});

	it("says the versions where there are more", async () => {
		const { h, consume } = await use("repo_delete", set([pkg(1, { name: "example-lib", versions: 3 })]));
		read(h).mockResolvedValue(set([pkg(1, { name: "example-lib", versions: 4 })]));
		await expect(consume()).rejects.toThrow("npm package example-lib has 4 versions, the approval says 3");
	});
});

/** A grant of `step` approved with `approved`, ready to draw. */
async function drawing(step: "open" | "delete", approved: never) {
	if (step === "delete") {
		const { h, consume } = await use("batch_draw", approved);
		lastLook(h, listed([pkg(1)]));
		return { h, draw: consume };
	}
	const h = harness({ chains: [] });
	read(h).mockResolvedValue(approved);
	const items = [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 10 } }];
	await h.call({ action: "reserve", kind: "batch", step, scrubId: "scrub-1", items, ...ARGS });
	const { grantId } = (await h.call({ action: "batch_approve", reservationId: reservationId(h), ...CODE })) as { grantId: string };
	return { h, draw: () => h.call({ ...DRAW, grantId }) };
}

describe("unread packages keep a single approval, as unread stops do (#390)", () => {
	it.each<Place>(["repo_delete", "session_open", "npm_ack", "batch_approve"])("%s, and the same code then passes", async (place) => {
		const { h, consume } = await use(place, set([pkg(1)]));
		lastLook(h, listed([pkg(1)]));
		const id = reservationId(h);
		read(h).mockResolvedValueOnce(unreadSet());
		await expect(consume()).rejects.toThrow(
			"packages is unknown, so the set cannot be compared. The reservation is still pending and nothing was spent; give the code again."
		);
		expect(reservationId(h)).toBe(id);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		await consume();
		expect(h.readState().reservation).toBeNull();
	});
});

describe.each(["open", "delete"] as const)("a draw of %s: the order of the checks (#390)", (step) => {
	it("48: unread packages leave the item ready and halt nothing, and the same draw then passes", async () => {
		const { h, draw } = await drawing(step, set([pkg(1)]));
		const before = kept(h);
		read(h).mockResolvedValueOnce(unreadSet());
		await expect(draw()).rejects.toThrow(
			"got no answer reading the packages — packages is unknown, so the set cannot be compared. Nothing was drawn; the item stays ready, so draw it again."
		);
		expect(kept(h)).toBe(before);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		read(h).mockResolvedValue(set([pkg(1)]));
		await draw();
		expect(item(h).status).not.toBe("ready");
	});

	it("48: unread stops beside unread packages aren't growth", async () => {
		const { h, draw } = await drawing(step, set([pkg(1)]));
		read(h).mockResolvedValue(unreadSet({ stops: undefined }));
		await expect(draw()).rejects.toThrow("the item stays ready, so draw it again");
		expect(item(h).status).toBe("ready");
	});

	it.each([
		["a new package and a new secret", set([pkg(1), pkg(2)], secretGrew)],
		["unread packages and a new secret", unreadSet(secretGrew)]
	])("49: %s halt the chain", async (_what, after) => {
		const { h, draw } = await drawing(step, set([pkg(1)]));
		read(h).mockResolvedValue(after);
		await expect(draw()).rejects.toThrow(/has grown since the reserve/);
		expect(item(h).status).toBe("dropped");
		expect(item(h).reason).toBe("halted");
		if (step === "delete") expect(chain(h).halt).not.toBeNull();
	});

	it("49: a new package alone drops the item without a halt", async () => {
		const { h, draw } = await drawing(step, set([pkg(1)]));
		read(h).mockResolvedValue(set([pkg(1), pkg(2)]));
		await expect(draw()).rejects.toThrow(/npm package pkg-2 isn't in the approval\. The item is dropped; the rest/);
		expect(item(h).status).toBe("dropped");
		expect(item(h).reason).toBe("a package isn't in the approval");
		if (step === "delete") expect(chain(h).halt).toBeNull();
	});

	it("49: a new package beside another field that couldn't be read drops the item without a halt", async () => {
		const { h, draw } = await drawing(step, set([pkg(1)]));
		const unread = { releases: "got no answer reading the releases" };
		read(h).mockResolvedValue(set([pkg(1), pkg(2)], { releases: null, unread }));
		await expect(draw()).rejects.toThrow(/npm package pkg-2 isn't in the approval\. The item is dropped; the rest/);
		expect(item(h).status).toBe("dropped");
		expect(item(h).reason).toBe("a package isn't in the approval");
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		if (step === "delete") expect(chain(h).halt).toBeNull();
	});
});

describe.each(["single", "draw"] as const)("%s: the last look at the packages, before the delete (#390)", (mode) => {
	const ready = async () => {
		const { h, consume } = await use(mode === "single" ? "repo_delete" : "batch_draw", set([pkg(1)]));
		read(h).mockResolvedValue(set([pkg(1)]));
		return { h, send: consume };
	};
	const tail =
		mode === "single" ? "The code was used; reserve the delete again." : "The batch item is used up; reserve the delete on its own.";
	const unsent = (h: Harness): void => {
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(chain(h).delete.attempted).toBeNull();
	};

	it("42: a package that appeared is refused and named", async () => {
		const { h, send } = await ready();
		lastLook(h, listed([pkg(1), pkg(2, { type: "container", name: "example-new" })]));
		await expect(send()).rejects.toThrow(
			`container package example-new isn't in the approval — the last check refuses the delete. Nothing was deleted and nothing is recorded as sent. ${tail}`
		);
		unsent(h);
	});

	it("42: a list that fails refuses", async () => {
		const { h, send } = await ready();
		lastLook(h, { known: false, why: "got status 500 reading the packages" });
		await expect(send()).rejects.toThrow(/the packages could not be read \(got status 500 reading the packages\)/);
		unsent(h);
	});

	it("42: lists that hold nothing new let the delete go", async () => {
		const { h, send } = await ready();
		const look = lastLook(h, listed([pkg(1)]));
		await send();
		expect(look.mock.calls).toEqual([["example-org/repo", 11]]);
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});
});

describe("a further session after the confirmed delete isn't held up by packages (#390)", () => {
	const opened = async (atReserve: never, atOpen: never) => {
		const h = harness({
			chains: [
				chainFixture({
					phase: "created",
					newId: 99,
					delete: { attempted: iso(T0), confirmed: iso(T0) },
					create: { attempted: iso(T0), confirmed: iso(T0) },
					sessions: []
				})
			]
		});
		(h.github.identity as Mock).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		read(h).mockResolvedValue(atReserve);
		const repo = { owner: "example-org", repo: "repo", scrubId: "scrub-1" };
		await h.call({ action: "reserve", kind: "open", continuation: true, budgets: { transfersOut: 10 }, ...repo, ...ARGS });
		read(h).mockResolvedValue(atOpen);
		await h.call({ action: "session_open", reservationId: reservationId(h), ...CODE });
		return chain(h).sessions.length;
	};

	it("unread at the reserve, listed at the open", async () => {
		await expect(opened(unreadSet(), set([pkg(1)]))).resolves.toBe(1);
	});

	it("listed at the reserve, unread at the open", async () => {
		await expect(opened(set([pkg(1)]), unreadSet())).resolves.toBe(1);
	});
});

describe("the one limit on an approval's text counts the packages (#390)", () => {
	const long = set([pkg(1, { name: "A".repeat(41_000) })]);
	const repo = { owner: "example-org", repo: "repo" };

	it.each([
		["a first open", { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 10 }, ...repo }, []],
		["a delete", { kind: "delete", ...repo }, [chainFixture()]]
	])("%s too long to read is refused before anything is reserved", async (_what, args, chains) => {
		const h = harness({ chains });
		read(h).mockResolvedValue(long);
		await expect(h.call({ action: "reserve", ...args, ...ARGS })).rejects.toThrow(
			/The approval would need [45]\d,\d{3} characters, and 40,000 is the most that stays readable\. Nothing was reserved\./
		);
		expect(h.readState().reservation).toBeNull();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});
});

describe("an agent's name for an image listed under both types (#390)", () => {
	it("is marked on the package found, and isn't called not found", () => {
		const text = reservations.destructionSummary(
			READ_SET({
				packages: 1,
				linked: {
					packages: [pkg(9, { type: "container", name: "example-image" })],
					looked: [{ type: "docker", name: "example-image", from: { by: "agent", source: "history" }, link: "here" }]
				}
			}) as never
		);
		expect(text).toContain("container example-image (private, named by the agent)");
		expect(text).not.toContain("not found");
		expect(text).not.toContain("by name for example-image");
	});
});
