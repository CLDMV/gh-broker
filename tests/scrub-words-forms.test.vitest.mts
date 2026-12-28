/** Which spellings of a listed word are found (#536). */

import { describe, expect, it } from "vitest";
import { shown, wordFaults, wordsIn, type WordList } from "../src/scrub/words.ts";

const list = (...words: string[]): WordList => ({ id: "l", words });
const found = (word: string, text: string): boolean => wordsIn(list(word), [{ kind: "text", text }]).length > 0;

describe("a spelling that is found", () => {
	it.each([
		["capitals", "example-org", "Example-ORG"],
		["capitals inside markdown", "example", "Ex**AM**ple"],
		["a Unicode dash for a hyphen", "ab-cd", "ab\u2011cd"],
		["a longer dash for a hyphen", "ab-cd", "ab\u2013cd"],
		["an address with Unicode dashes", "10.0.0.5", "10\u20110\u20110\u20115"],
		["a sign after it that reads as a number", "10.0.0.5", "10.0.0.5㋀"],
		["a %xx piece", "db1.example.com", "db1%2Eexample%2ecom"],
		["a %xx piece of two bytes", "müller", "m%C3%BCller"],
		["a numeric entity", "example-org", "example&#45;org"],
		["a long hex entity", "example-org", "example&#x0000000002D;org"],
		["a named entity", "example&org", "example&amp;org"],
		["three rounds of encoding", "example", "ex%252541mple"],
		["another Unicode variant", "example", "ｅｘａｍｐｌｅ"],
		["an accent", "example", "éxample"],
		["a zero-width space", "example", "exa\u200bmple"],
		["a soft hyphen as an entity", "example", "exa&shy;mple"],
		["a line break for a space", "example host", "example\nhost"],
		["several spaces", "db host", "db \t  host"],
		["markdown inside the word", "example", "ex**am**ple"],
		["a backslash", "example-org", "example\\-org"],
		["a tag inside the word", "example", "ex<b>am</b>ple"],
		["a comment inside the word", "example", "ex<!-- a > b -->ample"],
		["a line break inside the word", "example", "exam\r\nple"],
		["other signs between its parts", "example-org", "example org"],
		["a tag between its parts", "example-org", "example<br>org"],
		["an address with dashes", "10.0.0.5", "ip-10-0-0-5"],
		["an address with underscores", "10.0.0.5", "10_0_0_5"],
		["a defanged address", "10.0.0.5", "10[.]0[.]0[.]5"],
		["a defanged address in the list, dashes in the text", "10[.]0[.]0[.]5", "ip-10-0-0-5"],
		["inside a longer word", "example", "counterexamples"],
		["a year after the word", "server-ab10", "server ab10 2026"],
		["a digit behind removed markup", "10.0.0.5", "10.0.0.5`0"],
		["a word given in another spelling", "Exämple", "example"],
		["a later place without a digit beside it", "10.0.0.5", "10.0.0.50 and 10.0.0.5"],
		["a % right before it, which decoding would take with its start", "10.0.0.5", "%10.0.0.5"],
		["a % right before it after one round of decoding", "10.0.0.5", "%2510.0.0.5"],
		["a footnote sign after it", "10.0.0.5", "10.0.0.5²"],
		["a footnote sign after it where a part is encoded", "10.0.0.5", "10%2E0.0.5²"],
		["a footnote sign after it in another case", "server-ab10", "Server-AB10¹"],
		["markdown inside it, between a < and a later >", "example", "if a <b then ask ex**am**ple\n> quoted"],
		["a line break inside it, between a < and a later >", "example", "if a <b then ask exam\nple\n> quoted"],
		["markdown inside it in a comment", "example", "<!-- ex**am**ple -->"],
		["a listed address written with brackets", "10[.]0[.]0[.]5", "10.0.0.5"],
		["a listed address written with dashes", "10-0-0-5", "10.0.0.5"],
		["a link around a part of it", "example", "[exam](https://10.0.0.10)ple"],
		["a link inside it", "example", "exa[mple](https://10.0.0.10 'a title')"],
		["brackets inside it", "example", "ex[am]ple"]
	])("%s", (_name, word, text) => {
		expect(found(word, text)).toBe(true);
	});
});

describe("a spelling that is not found", () => {
	it.each([
		["a fourth round of encoding", "example", "ex%25252541mple"],
		["a misspelling", "example", "exmaple"],
		["an address as one number", "10.20.30.40", "10203040"],
		["a number against an address", "10203040", "10.20.30.40"],
		["a longer number against a listed address with dashes", "10-0-0-5", "10.0.0.50"],
		["a longer number that ends in a footnote sign", "10.0.0.5", "10.0.0.50²"],
		["a longer last part", "10.0.0.5", "10.0.0.50"],
		["a longer first part", "10.0.0.5", "110.0.0.5"],
		["a longer number after a joined word", "server-ab10", "server-ab102"],
		["a short word without its signs", "ab-cd", "ab cd"],
		["mostly digits without their signs", "10-20-30-ab", "10 20 30 ab"],
		["a word in angle brackets against any text", "<abcd>", "nothing of it"]
	])("%s", (_name, word, text) => {
		expect(found(word, text)).toBe(false);
	});

	it("keeps a % that encodes nothing, and one that is no UTF-8", () => {
		expect(found("100% sure", "100% sure")).toBe(true);
		expect(found("example", "%ff%zz% exa%6Dple")).toBe(true);
	});
});

describe("the hits of several places", () => {
	it("names every word once under each kind", () => {
		const places = [
			{ kind: "title", text: "nothing" },
			{ kind: "comment", text: "db1.example.com" },
			{ kind: "comment", text: "example-org and db1.example.com" }
		];
		expect(wordsIn(list("example-org", "db1.example.com", "absent"), places)).toEqual([{ kind: "comment", words: [0, 1] }]);
	});
});

describe("the faults of a list", () => {
	it("names each by position and never the word", () => {
		const faults = wordFaults(["zq1", "x".repeat(101), "Example", "example", "----"]);
		expect(faults).toEqual([
			"word 1 is shorter than 4 letters or digits",
			"word 2 is longer than 100 characters",
			"word 4 is the same as word 3",
			"word 5 is shorter than 4 letters or digits"
		]);
		expect(faults.join(" ")).not.toMatch(/zq1|example|xxx/i);
	});

	it("refuses more than 100 words", () => {
		const words = Array.from({ length: 101 }, (_, i) => `word${i}`);
		expect(wordFaults(words)).toEqual(["there are more than 100 words"]);
		expect(wordFaults(words.slice(1))).toEqual([]);
	});
});

describe("a value put into a text", () => {
	it("is replaced whole where it holds a word", () => {
		expect(shown(list("example-org"), "team Example-Org", "labels entry 3")).toBe("labels entry 3");
		expect(shown(list("example-org"), "bug", "labels entry 3")).toBe("bug");
		expect(shown(undefined, "example-org", "labels entry 3")).toBe("example-org");
	});
});

/** How often one end is searched for while `run` runs. The searches are counted, not timed. */
function searches(end: string, run: () => void): number {
	const real = String.prototype.indexOf;
	let count = 0;
	String.prototype.indexOf = function (this: string, what: string, from?: number): number {
		if (what === end) count++;
		return real.call(this, what, from);
	};
	try {
		run();
	} finally {
		String.prototype.indexOf = real;
	}
	return count;
}

describe("a long text", () => {
	it.each([
		["openings of comments", "-->", "<!--".repeat(16_384)],
		["openings of tags", ">", "<a".repeat(32_768)],
		["angle brackets", ">", "<".repeat(65_536)]
	])("of %s has its end searched for once at most", (_name, end, text) => {
		expect(searches(end, () => expect(found("example", text)).toBe(false))).toBeLessThanOrEqual(1);
	});

	it.each([
		["openings of entities", "&#".repeat(32_768)],
		["the start of the word", "exampl.".repeat(9_363)]
	])("of %s holds no word", (_name, text) => {
		expect(found("example", text)).toBe(false);
	});
});

describe("a text of 20 MiB", () => {
	const size = 20 * 1024 * 1024;

	it("is read to its end, also where nearly all of it is removed", () => {
		expect(found("example", `<!--${"x".repeat(size)}--> exa<b>mple`)).toBe(true);
		expect(found("10.0.0.5", `${"10.0.0.50 ".repeat(size / 10)}10.0.0.5`)).toBe(true);
	}, 120_000);
});
