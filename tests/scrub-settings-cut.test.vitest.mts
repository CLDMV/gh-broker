/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-cut.test.vitest.mts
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

/** An answer that was cut off, a list that is too long, and what an approval keeps of an unread setting. */

import { describe, expect, it } from "vitest";
import { refsAnswer, settingReads } from "../src/core/verbs/scrub/settings.ts";
import { gapOf, gapsBeside, namedUnreadOf, savedSettingNames, type SavedSettings } from "../src/scrub/saved-settings.ts";
import { AT, R, read } from "./helpers/scrub-settings.mts";

const reply = (data: unknown) => ({ data });
const CUT = '{"runner_ty';
const configuration = `${R}/code-security-configuration`;

describe("an answer that was cut off", () => {
	it.each([
		["a field", { [`${R}/dependabot/runner-settings`]: reply(CUT) }, "security.dependabot-runner"],
		["a list", { [`${R}/keys`]: reply(CUT) }, "people.deploy-keys"],
		["a GraphQL read", { pins: reply(CUT) }, "rules.environment-pins"]
	])("of %s is no answer", async (_what, over, id) => {
		await expect(read(over)).rejects.toThrow(`${id} was not read`);
	});
});

describe("what an unread setting says", () => {
	it("says that a list is too long, not that its form is unknown", async () => {
		const rows = Array.from({ length: 100 }, (_row, i) => ({ id: i, title: "ci", key: "k", read_only: true }));
		// A full page every time it is asked, so the reads reach their cap.
		const endless = () => ({ data: rows });
		const { got } = await read({ [`${R}/keys`]: endless });
		expect(gapOf("people.deploy-keys", got["people.deploy-keys"]!)?.said).toBe("the list is too long to read");
	});

	it("keeps which field had another form", async () => {
		const { got } = await read({ [`${R}/dependabot/runner-settings`]: reply({ runner_type: 1 }) });
		expect(got["security.dependabot-runner"]).toHaveProperty("unread.text", expect.stringContaining("runner_type"));
	});

	it("takes a ref without its id as unread", async () => {
		const request = async () => ({ status: 200, data: [{ ref: "refs/heads/main", object: {} }], headers: {} });
		await expect(refsAnswer(AT, settingReads({ request } as never, AT))).resolves.toHaveProperty("unread.why", "form");
	});
});

describe("a configuration that is off the repo", () => {
	it("needs no name, while an attached one does", async () => {
		const off = await read({ [configuration]: reply({ status: "removed", configuration: null }) });
		expect(off.got["security.org-configuration"]).toEqual({ value: { name: null, attached: false } });
		expect(savedSettingNames(off.got).names["security.org-configuration"]).toEqual([]);
		const on = await read({ [configuration]: reply({ status: "attached", configuration: {} }) });
		expect(gapOf("security.org-configuration", on.got["security.org-configuration"]!)?.said).toBe("GitHub didn't say");
	});
});

describe("a setting named before GitHub showed that there is one", () => {
	const ID = "rules.rulesets";
	const answer = (found?: true): SavedSettings => ({ [ID]: { unread: { why: "unsure", text: "x", ...(found ? { found } : {}) } } });

	it("isn't covered once it does, and is where the approval said so", () => {
		expect(gapsBeside(answer(true), namedUnreadOf([ID], answer()))).toHaveLength(1);
		expect(gapsBeside(answer(true), namedUnreadOf([ID], answer(true)))).toEqual([]);
		expect(gapsBeside(answer(), namedUnreadOf([ID], answer(true)))).toEqual([]);
	});
});
