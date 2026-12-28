/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/package-names.ts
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
 * The package names a repo's files give (#390). Pure functions: no GitHub. Each kind of file has a few patterns; what
 * doesn't match one of them exactly is a gap with its file and line, never a guess.
 */

import { sentName, type PackageType } from "../core/verbs/scrub/destruction.ts";
import { validPackageName } from "./packages.ts";

export type FileKind = "workflow" | "action" | "images" | "npm" | "maven" | "gradle" | "nuget" | "rubygems";
export type FoundName = { type: PackageType; name: string; file: string; line: number };
export type FileGap = { file: string; line: number; why: string };
export type FileNames = { names: FoundName[]; gaps: FileGap[] };

const UNKNOWN_IMAGE = "an image name that couldn't be worked out";
const UNKNOWN_NPM = "the package name couldn't be read";
const UNKNOWN_MAVEN = "the Maven name couldn't be worked out";
const UNKNOWN_NUGET = "the NuGet name couldn't be worked out";
const UNKNOWN_GEM = "the gem name couldn't be worked out";
const BAD_NAME = "names a package that can't be looked up";
const TOO_LONG = "a line is too long to be read";

/** The longest line of a file that is read by line. It bounds what any pattern can do on one. The text is foreign and is
 * read without a pause, so every pattern here also has to take time in line with its text. */
const LONGEST_LINE = 10_000;
/** The most a file may hold once its `env` values are filled in. */
const LONGEST_FILLED = 4_000_000;
/** A plain word. */
const WORD = "[A-Za-z0-9_][A-Za-z0-9_.-]*";

/** Which kind of file a path is, or undefined for one that isn't read. */
export function kindOf(path: string): FileKind | undefined {
	const folders = path.split("/");
	const file = (folders.pop() ?? "").toLowerCase();
	if (folders.includes("node_modules") || folders.includes("vendor")) return undefined;
	const at = folders.join("/");
	const yaml = /\.ya?ml$/.test(file);
	if (at === ".github/workflows" && yaml) return "workflow";
	if (/^action\.ya?ml$/.test(file) && (at === "" || `${at}/`.startsWith(".github/actions/"))) return "action";
	if ((yaml && /^(?:docker-)?compose/.test(file)) || file === "makefile" || /\.(?:mk|sh)$/.test(file)) return "images";
	if (file === "package.json") return "npm";
	if (file === "pom.xml") return "maven";
	if (/^(?:(?:build|settings)\.gradle(?:\.kts)?|gradle\.properties)$/.test(file)) return "gradle";
	if (/\.(?:csproj|fsproj|vbproj|nuspec)$/.test(file)) return "nuget";
	if (file.endsWith(".gemspec")) return "rubygems";
	return undefined;
}

/** The names and gaps of one reading, each name and each gap of a line once. */
class Finds {
	private readonly names = new Map<string, FoundName>();
	private readonly gaps = new Map<string, FileGap>();

	/** A name that can't go into an address is a gap, and isn't shown. */
	name(type: PackageType, name: string, file: string, line: number): void {
		if (!validPackageName(type, name)) {
			this.gap(file, line, BAD_NAME);
			return;
		}
		const key = `${type} ${name}`;
		if (!this.names.has(key)) this.names.set(key, { type, name, file, line });
	}

	gap(file: string, line: number, why: string): void {
		this.gaps.set(`${file}\n${line}\n${why}`, { file, line, why });
	}

	get empty(): boolean {
		return this.names.size === 0 && this.gaps.size === 0;
	}

	result(): FileNames {
		return { names: [...this.names.values()], gaps: [...this.gaps.values()] };
	}
}

const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** The gap of the first line that is too long, or undefined. A file with one isn't read at all: what such a line sets
 * could change what the others mean. */
function tooLong(path: string, lines: readonly string[]): FileGap | undefined {
	const at = lines.findIndex((line) => line.length > LONGEST_LINE);
	return at < 0 ? undefined : { file: path, line: at + 1, why: TOO_LONG };
}

/** The line a position of a text is on, counted from 1, for positions asked in rising order. */
function lineCounter(text: string): (index: number) => number {
	let line = 1;
	let next = text.indexOf("\n");
	return (index) => {
		while (next >= 0 && next < index) {
			line++;
			next = text.indexOf("\n", next + 1);
		}
		return line;
	};
}

// Images.

const HOSTS = "(?:ghcr\\.io|docker\\.pkg\\.github\\.com)";
/** A host followed by a slash, where an image is named. */
const NAMED_HOST = new RegExp(`${HOSTS}/`, "gi");
/** A host that stands without a slash. */
const BARE_HOST = new RegExp(`${HOSTS}(?![/A-Za-z0-9-])`, "gi");
/** What may follow an image's name. A name is 255 characters at most, so no more are looked at. */
const NAME_END = "(?=$|[ \\t\"',;:@)\\]}`])";
const IMAGE_TEXT = new RegExp(`^([A-Za-z0-9._/-]{1,256})${NAME_END}`);
const OLD_IMAGE_TEXT = new RegExp(`^([A-Za-z0-9._-]{1,256})/([A-Za-z0-9._/-]{1,256})${NAME_END}`);
/** What stands right before a position, looked at from there backwards. */
const DEFAULT_BEFORE = /(?<=\$\{[A-Za-z_][A-Za-z0-9_]*:?=)/y;
const SET_BEFORE = /(?<=(?:=|:-)[ \t]*["']?)/y;
const before = (pattern: RegExp, line: string, at: number): boolean => {
	pattern.lastIndex = at;
	return pattern.test(line);
};

const isComment = (line: string): boolean => line.trimStart().startsWith("#");
const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The two values GitHub gives that are filled in. */
function fillGithub(text: string, repo: { owner: string; name: string }): string {
	return text
		.replace(/\$\{\{\s*github\.repository\s*\}\}/g, () => `${repo.owner}/${repo.name}`)
		.replace(/\$\{\{\s*github\.repository_owner\s*\}\}/g, () => repo.owner);
}

/** The values written out under an `env:` block, by the number of the line each stands on. */
function envValues(lines: readonly string[], repo: { owner: string; name: string }): Map<number, { name: string; value: string }> {
	const values = new Map<number, { name: string; value: string }>();
	for (let start = 0; start < lines.length; start++) {
		const header = /^([ \t]*)env:[ \t]*(?:#.*)?$/.exec(lines[start] ?? "");
		if (!header) continue;
		const outer = (header[1] ?? "").length;
		let depth: number | undefined;
		for (let at = start + 1; at < lines.length; at++) {
			const line = lines[at] ?? "";
			if (line.trim() === "" || isComment(line)) continue;
			if (indentOf(line) <= outer) break;
			depth ??= indentOf(line);
			if (indentOf(line) !== depth) continue;
			// Spaces inside `${{ … }}` don't make a value one with spaces.
			const plain = line.trim().replace(/\$\{\{([^{}]*)\}\}/g, (_use, inner: string) => `\${{${inner.trim()}}}`);
			const read = /^([A-Za-z_][A-Za-z0-9_]*):[ \t]+(?:"([^"\\]*)"|'([^']*)'|([^ \t|>&*!{["'][^ \t]*))(?:[ \t]+#.*)?$/.exec(plain);
			if (!read) continue;
			const [, name = "", double, single, bare] = read;
			values.set(at, { name, value: fillGithub(double ?? single ?? bare ?? "", repo) });
		}
	}
	return values;
}

/** The variables a line sets, in any way: the name, maybe a quote, spaces, then `:`, `=`, `+=` or `<<`. */
const SETS = /(?<![A-Za-z0-9_])([A-Za-z0-9_]+)["']?[ \t]*(?::|\+?=|<<)/g;
const setNames = (line: string): string[] => [...line.matchAll(SETS)].map((match) => match[1] ?? "");

/** What every variable of the file is set to; undefined for a line that sets it in another way. */
function settings(
	lines: readonly string[],
	values: ReadonlyMap<number, { name: string; value: string }>
): Map<string, Set<string | undefined>> {
	const set = new Map<string, Set<string | undefined>>();
	lines.forEach((line, at) => {
		if (isComment(line)) return;
		for (const name of setNames(line)) {
			const value = values.get(at);
			const found = set.get(name) ?? new Set<string | undefined>();
			set.set(name, found.add(value?.name === name ? value.value : undefined));
		}
	});
	return set;
}

const ENV_USE = /\$\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
/** A variable a script reads: `$X` or `${X…}`. */
const SHELL_USE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g;

/** One image named after a host and its slash. Another owner's is neither a name nor a gap. */
function imageAt(finds: Finds, host: string, rest: string, owner: string, file: string, line: number): void {
	const first = /^([A-Za-z0-9-]+)\//.exec(rest);
	if (!first) return finds.gap(file, line, UNKNOWN_IMAGE);
	if ((first[1] ?? "").toLowerCase() !== owner.toLowerCase()) return;
	const after = rest.slice(first[0].length);
	if (host.toLowerCase().startsWith("ghcr")) {
		const image = IMAGE_TEXT.exec(after);
		if (!image) return finds.gap(file, line, UNKNOWN_IMAGE);
		return finds.name("container", sentName("container", image[1] ?? ""), file, line);
	}
	// The old registry: its images were moved to ghcr.io under the repo's name.
	const old = OLD_IMAGE_TEXT.exec(after);
	if (!old) return finds.gap(file, line, UNKNOWN_IMAGE);
	const [, repo = "", name = ""] = old;
	finds.name("docker", sentName("docker", name), file, line);
	finds.name("container", sentName("container", `${repo}/${name}`), file, line);
}

function imageNames(path: string, text: string, repo: { owner: string; name: string }, kind: FileKind): FileNames {
	const finds = new Finds();
	const written = linesOf(text);
	const long = tooLong(path, written);
	if (long) return { names: [], gaps: [long] };
	const fills = kind === "workflow" || kind === "action";
	const values = fills ? envValues(written, repo) : new Map<number, { name: string; value: string }>();
	const set = settings(written, values);
	// The value of `X` when every line that sets it is a written-out value of an `env:` block, and all are equal.
	const valueOf = (name: string): string | undefined => {
		const found = set.get(name);
		return found?.size === 1 ? [...found][0] : undefined;
	};
	// Each line's length is worked out before it is filled in: a long value used many times multiplies.
	const lines: string[] = [];
	let filled = 0;
	for (const [at, line] of written.entries()) {
		let text = isComment(line) ? "" : line;
		if (fills && text !== "") {
			text = fillGithub(text, repo);
			let size = text.length;
			for (const [use, name = ""] of text.matchAll(ENV_USE)) size += (valueOf(name) ?? use).length - use.length;
			filled += size;
			if (size > LONGEST_LINE || filled > LONGEST_FILLED) return { names: [], gaps: [{ file: path, line: at + 1, why: TOO_LONG }] };
			text = text.replace(ENV_USE, (use, name: string) => valueOf(name) ?? use);
		}
		lines.push(text);
	}

	lines.forEach((line, at) => {
		for (const match of line.matchAll(NAMED_HOST)) {
			if (/[A-Za-z0-9.-]/.test(line.charAt(match.index - 1)) || before(DEFAULT_BEFORE, line, match.index))
				finds.gap(path, at + 1, UNKNOWN_IMAGE);
			else imageAt(finds, match[0], line.slice(match.index + match[0].length), repo.owner, path, at + 1);
		}
	});

	// A host without a slash. Some are a gap whatever else the file names; the others only when it names nothing.
	const used = new Set([...text.matchAll(ENV_USE)].map((m) => m[1] ?? ""));
	const read = new Set(lines.flatMap((line) => [...line.matchAll(SHELL_USE)].map((m) => m[1] ?? "")));
	const quiet = finds.empty;
	let first: { line: number; host: string } | undefined;
	lines.forEach((line, at) => {
		const hosts = [...line.matchAll(BARE_HOST)];
		if (hosts.length === 0) return;
		const alone = line.trim();
		// A variable set on this line that the file then fills from somewhere the broker doesn't follow.
		const passedOn = setNames(line).some((name) => read.has(name) || (used.has(name) && valueOf(name) === undefined));
		for (const match of hosts) {
			const last = line.charAt(match.index - 1);
			if (/[A-Za-z0-9.]/.test(last) || (last === "-" && line.charAt(match.index - 2) !== ":")) continue;
			if (passedOn || alone === match[0] || before(SET_BEFORE, line, match.index)) finds.gap(path, at + 1, UNKNOWN_IMAGE);
			else first ??= { line: at + 1, host: match[0].toLowerCase() };
		}
	});
	if (quiet && first) finds.gap(path, first.line, `uses ${first.host} without naming an image`);

	if (kind === "workflow") workflowGaps(finds, path, lines);
	return finds.result();
}

/** What a workflow that names no image may still publish. */
function workflowGaps(finds: Finds, path: string, lines: readonly string[]): void {
	const writes = lines.findIndex((line) => /packages:write|permissions:write-all/.test(line.replace(/["' \t]/g, "")));
	if (writes >= 0 && finds.empty) finds.gap(path, writes + 1, "may write packages, but names none");
	// A called workflow gets the caller's rights: only rights set for the whole file, without packages, rule it out.
	const limited = writes < 0 && lines.some((line) => line.startsWith("permissions:"));
	if (limited) return;
	lines.forEach((line, at) => {
		if (/^[ \t]*uses:[ \t]*["']?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@/.test(line))
			finds.gap(path, at + 1, "calls a workflow of another repo that may write packages");
	});
}

// The other kinds.

function npmNames(path: string, text: string): FileNames {
	const finds = new Finds();
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		data = undefined;
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) finds.gap(path, 1, UNKNOWN_NPM);
	else if ("name" in data) {
		if (typeof data.name !== "string") finds.gap(path, 1, UNKNOWN_NPM);
		else finds.name("npm", data.name.replace(/^@[^/]*\//, ""), path, 1);
	}
	return finds.result();
}

const PLAIN_WORD = new RegExp(`^${WORD}$`);

type Element = { value: string; line: number };

/** The text with each comment replaced by its line breaks. An open one stays. */
function withoutComments(source: string): string {
	let text = "";
	let from = 0;
	for (let at = source.indexOf("<!--"); at >= 0; at = source.indexOf("<!--", from)) {
		const end = source.indexOf("-->", at + 4);
		if (end < 0) break;
		text += source.slice(from, at) + source.slice(at, end).replace(/[^\n]/g, "");
		from = end + 3;
	}
	return text + source.slice(from);
}

function mavenNames(path: string, source: string): FileNames {
	const finds = new Finds();
	const gap = (line: number): FileNames => {
		finds.gap(path, line, UNKNOWN_MAVEN);
		return finds.result();
	};
	const text = withoutComments(source);
	const lineAt = lineCounter(text);
	const unread = /<!DOCTYPE|<!ENTITY|<!\[CDATA\[|<!--/.exec(text);
	if (unread) return gap(lineAt(unread.index));

	const open: string[] = [];
	const found: Record<"groupId" | "artifactId", Element[]> = { groupId: [], artifactId: [] };
	let project = 1;
	let from = 0;
	// After a tag's name only a space, "/" or ">" can follow.
	for (const tag of text.matchAll(/<(\/?)([A-Za-z_][A-Za-z0-9_.:-]*)((?:[\s/][^<>]*)?)>/g)) {
		const [whole, closing, name = "", rest = ""] = tag;
		if (closing) {
			if (open.at(-1) !== name) return gap(lineAt(tag.index));
			if (open.length === 2 && open[0] === "project" && (name === "groupId" || name === "artifactId"))
				found[name].push({ value: text.slice(from, tag.index).trim(), line: lineAt(from) });
			open.pop();
		} else if (!rest.endsWith("/")) {
			if (open.length === 0 && name === "project") project = lineAt(tag.index);
			open.push(name);
			from = tag.index + whole.length;
		}
	}

	const words: string[] = [];
	let last = project;
	for (const elements of [found.groupId, found.artifactId]) {
		const [only, second] = elements;
		if (!only) return gap(project);
		if (second) return gap(second.line);
		if (!PLAIN_WORD.test(only.value)) return gap(only.line);
		words.push(only.value);
		last = only.line;
	}
	finds.name("maven", words.join("."), path, last);
	return finds.result();
}

const QUOTED = `(?:"(${WORD})"|'(${WORD})')`;
const GROUP = new RegExp(`^group(?:[ \\t]*=[ \\t]*|[ \\t]+)${QUOTED}[ \\t]*$`);
const GROUP_PROPERTY = new RegExp(`^group[ \\t]*=[ \\t]*(${WORD})[ \\t]*$`);
/** A line that sets the project's group, in whatever form. */
const SETS_GROUP = /^group[ \t="']/;
const PUBLICATION = new RegExp(`^[ \\t]*(groupId|artifactId)(?:[ \\t]*=[ \\t]*|[ \\t]+)${QUOTED}[ \\t]*$`);
const PROJECT = new RegExp(`^rootProject\\.name[ \\t]*=[ \\t]*${QUOTED}[ \\t]*$`);

type Written = { value: string; file: string; line: number };

/** What the Gradle files of one folder publish. */
export function gradleNames(files: ReadonlyArray<{ path: string; text: string }>): FileNames {
	const finds = new Finds();
	const groups: Written[] = [];
	const groupIds: Written[] = [];
	const artifacts: Written[] = [];
	const projects: Written[] = [];
	const other: Array<{ word: "groupId" | "artifactId"; file: string; line: number }> = [];
	let publishes: { file: string; line: number } | undefined;
	let unreadGroup: { file: string; line: number } | undefined;
	const long = files.flatMap(({ path, text }) => tooLong(path, linesOf(text)) ?? []);
	if (long.length > 0) return { names: [], gaps: long };
	for (const { path, text } of files) {
		const name = (path.split("/").pop() ?? "").toLowerCase();
		const build = name.startsWith("build.");
		linesOf(text).forEach((row, at) => {
			const line = at + 1;
			if (row.trimStart().startsWith("//")) return;
			if (build && /maven-publish|\bpublishing\b/.test(row)) publishes ??= { file: path, line };
			const put = (list: Written[], value: string): void => void list.push({ value, file: path, line });
			const publication = PUBLICATION.exec(row);
			if (publication) put(publication[1] === "groupId" ? groupIds : artifacts, publication[2] ?? publication[3] ?? "");
			else
				for (const word of ["groupId", "artifactId"] as const)
					if (new RegExp(`\\b${word}\\b`).test(row)) other.push({ word, file: path, line });
			const group = build ? GROUP.exec(row) : null;
			if (group) put(groups, group[1] ?? group[2] ?? "");
			const property = name === "gradle.properties" ? GROUP_PROPERTY.exec(row) : null;
			if (property) put(groups, property[1] ?? "");
			if ((build || name === "gradle.properties") && SETS_GROUP.test(row) && !group && !property) unreadGroup ??= { file: path, line };
			const project = name.startsWith("settings.") ? PROJECT.exec(row) : null;
			if (project) put(projects, project[1] ?? project[2] ?? "");
		});
	}
	if (!publishes) return finds.result();
	for (const { file, line } of other) finds.gap(file, line, UNKNOWN_MAVEN);
	if (unreadGroup) finds.gap(unreadGroup.file, unreadGroup.line, UNKNOWN_MAVEN);
	// Without a publication's own group, the one that couldn't be read may be the folder's: no other is taken instead.
	if (other.some((o) => o.word === "groupId") || (unreadGroup && groupIds.length === 0)) return finds.result();

	const from = groupIds.length > 0 ? groupIds : groups;
	const [group] = from;
	const guessed = other.some((o) => o.word === "artifactId");
	const own = artifacts.length > 0 || guessed;
	const names = own ? artifacts : projects.slice(0, 1);
	const differs = (list: Written[]): Written | undefined => list.find((w) => w.value !== list[0]?.value);
	const second = differs(from) ?? (own ? undefined : differs(projects));
	if (second) finds.gap(second.file, second.line, UNKNOWN_MAVEN);
	else if (!group) finds.gap(publishes.file, publishes.line, UNKNOWN_MAVEN);
	else if (names.length === 0) {
		if (!guessed) finds.gap(publishes.file, publishes.line, UNKNOWN_MAVEN);
	} else for (const name of names) finds.name("maven", `${group.value}.${name.value}`, name.file, name.line);
	return finds.result();
}

/** The one line that writes a name out whole, when the file writes it once; else a gap. */
function writtenOnce(path: string, text: string, started: RegExp, whole: RegExp, type: PackageType, why: string): FileNames {
	const finds = new Finds();
	const starts: Array<{ line: number; name: string | undefined }> = [];
	const lines = linesOf(text);
	const long = tooLong(path, lines);
	if (long) return { names: [], gaps: [long] };
	lines.forEach((row, at) => {
		if (isComment(row)) return;
		const match = whole.exec(row);
		for (const _ of row.matchAll(started)) starts.push({ line: at + 1, name: match?.[1] ?? match?.[2] });
	});
	const [only, second] = starts;
	if (only?.name !== undefined && !second) finds.name(type, only.name, path, only.line);
	else finds.gap(path, only?.line ?? 1, why);
	return finds.result();
}

function nugetNames(path: string, text: string): FileNames {
	const element = (tag: string): RegExp => new RegExp(`^[ \\t]*<${tag}>(${WORD})</${tag}>[ \\t]*$`);
	if (path.toLowerCase().endsWith(".nuspec")) return writtenOnce(path, text, /<id>/g, element("id"), "nuget", UNKNOWN_NUGET);
	if (text.includes("<PackageId")) return writtenOnce(path, text, /<PackageId/g, element("PackageId"), "nuget", UNKNOWN_NUGET);
	const finds = new Finds();
	const assembly = text.indexOf("<AssemblyName");
	// Without either, NuGet names the package after the project's file.
	if (assembly >= 0) finds.gap(path, lineCounter(text)(assembly), UNKNOWN_NUGET);
	else finds.name("nuget", (path.split("/").pop() ?? "").replace(/\.[^.]*$/, ""), path, 1);
	return finds.result();
}

const GEM_NAME = new RegExp(`^[ \\t]*[A-Za-z_][A-Za-z0-9_]*\\.name[ \\t]*=[ \\t]*${QUOTED}(?:\\.freeze)?[ \\t]*$`);

/** The names one file gives. The Gradle files of a folder are read together, by {@link gradleNames}. */
export function namesIn(path: string, text: string, repo: { owner: string; name: string }): FileNames {
	const kind = kindOf(path);
	if (kind === "workflow" || kind === "action" || kind === "images") return imageNames(path, text, repo, kind);
	if (kind === "npm") return npmNames(path, text);
	if (kind === "maven") return mavenNames(path, text);
	if (kind === "nuget") return nugetNames(path, text);
	if (kind === "rubygems") return writtenOnce(path, text, /\b[A-Za-z0-9_]+\.name[ \t]*=(?!=)/g, GEM_NAME, "rubygems", UNKNOWN_GEM);
	return { names: [], gaps: [] };
}
