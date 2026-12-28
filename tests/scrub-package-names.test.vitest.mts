/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-package-names.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The package names a repo's files give, and where they can't be worked out (#390). */

import { describe, expect, it } from "vitest";

// A path held in a variable: on a source without the module the rows fail on their own assertions.
const MODULE = "../src/scrub/package-names.ts";
const reader: any = await import(/* @vite-ignore */ MODULE).catch(() => undefined);

const REPO = { owner: "Example-Org", name: "Example-Repo" };
const UNKNOWN = "an image name that couldn't be worked out";

/** What one file gives: its names as `type name`, and its gaps as `line: why`. */
function read(path: string, text: string): { names: string[]; gaps: string[] } | undefined {
	const found = reader?.namesIn(path, text, REPO);
	return found && { names: found.names.map((n: any) => `${n.type} ${n.name}`), gaps: found.gaps.map((g: any) => `${g.line}: ${g.why}`) };
}
const gives = (...names: string[]) => ({ names, gaps: [] });
const gapAt = (line: number, why: string = UNKNOWN) => ({ names: [], gaps: [`${line}: ${why}`] });
const NOTHING = { names: [], gaps: [] };
const workflow = (text: string) => read(".github/workflows/release.yml", text);
const lines = (...rows: string[]): string => rows.join("\n");

const EXAMPLE = [
	"env:",
	"  REGISTRY: ghcr.io",
	"  IMAGE_NAME: ${{ github.repository }}",
	"jobs:",
	"  build:",
	"    steps:",
	"      - uses: docker/login-action@v3",
	"        with:",
	"          registry: ${{ env.REGISTRY }}",
	"      - uses: docker/metadata-action@v5",
	"        with:",
	"          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}"
];

describe("which files are read", () => {
	it.each([
		[".github/workflows/a.yml", "workflow"],
		[".github/workflows/a.YAML", "workflow"],
		[".github/workflows/sub/a.yml", undefined],
		["action.yml", "action"],
		[".github/actions/x/action.yaml", "action"],
		["tools/action.yml", undefined],
		["docker-compose.prod.yaml", "images"],
		["deploy/compose.yml", "images"],
		["Makefile", "images"],
		["build/x.mk", "images"],
		["scripts/push.sh", "images"],
		["packages/a/package.json", "npm"],
		["pom.xml", "maven"],
		["app/build.gradle.kts", "gradle"],
		["gradle.properties", "gradle"],
		["src/Example.Lib.csproj", "nuget"],
		["example.nuspec", "nuget"],
		["example.gemspec", "rubygems"],
		["node_modules/x/package.json", undefined],
		["a/vendor/x/pom.xml", undefined],
		["Dockerfile", undefined],
		["README.md", undefined]
	])("%s", (path, kind) => {
		expect(reader ? (reader.kindOf(path) ?? "none") : "no module").toBe(kind ?? "none");
	});
});

describe("images", () => {
	it("GitHub's own example workflow", () => {
		expect(workflow(lines(...EXAMPLE))).toEqual(gives("container example-repo"));
	});

	it("the same with a written-out IMAGE_NAME", () => {
		const text = lines(...EXAMPLE).replace("${{ github.repository }}", "example-org/worker");
		expect(workflow(text)).toEqual(gives("container worker"));
	});

	it.each([
		["tags: ghcr.io/example-org/tools/worker:latest", gives("container tools/worker")],
		['run: docker push "ghcr.io/Example-Org/Worker@sha256:0123"', gives("container worker")],
		["image: ghcr.io/other-org/base:1", NOTHING],
		["images: ghcr.io/example-org/${{ matrix.app }}", gapAt(1)],
		["images: ghcr.io/example-org/worker-${{ matrix.app }}", gapAt(1)],
		["docker push ghcr.io/$OWNER/worker", gapAt(1)],
		["docker push docker.pkg.github.com/example-org/example-repo/worker:1", gives("docker worker", "container example-repo/worker")],
		["image: ${IMAGE:-ghcr.io/example-org/worker}", gapAt(1)],
		["image: ${IMAGE:=ghcr.io/example-org/worker}", gapAt(1)],
		["images: ghcr.io/${{ github.repository }}", gives("container example-repo")],
		["# docker push ghcr.io/example-org/old", NOTHING],
		["docker login ghcr.io", gapAt(1, "uses ghcr.io without naming an image")]
	])("%s", (text, expected) => {
		expect(workflow(text)).toEqual(expected);
	});

	it("registry: ghcr.io and tags from a step, nothing else", () => {
		expect(workflow(lines("registry: ghcr.io", "tags: ${{ steps.meta.outputs.tags }}"))).toEqual(
			gapAt(1, "uses ghcr.io without naming an image")
		);
	});

	it("REGISTRY=ghcr.io beside a written-out image", () => {
		const text = lines("REGISTRY=ghcr.io", "docker push $REGISTRY/example-org/worker", "docker push ghcr.io/example-org/other");
		expect(read("push.sh", text)).toEqual({ names: ["container other"], gaps: [`1: ${UNKNOWN}`] });
	});

	it("REGISTRY set twice with other values", () => {
		const text = lines(...EXAMPLE, "      - env:", "          REGISTRY: example.com", "        image: ghcr.io/example-org/other");
		expect(workflow(text)).toEqual({ names: ["container other"], gaps: [`2: ${UNKNOWN}`] });
	});

	const set = (...more: string[]) =>
		lines("env:", "  IMAGE_NAME: a", "images: ghcr.io/example-org/${{ env.IMAGE_NAME }}", "steps:", ...more);
	it.each([
		["a step's - env: below", ["  - env:", "      IMAGE_NAME: b"]],
		["env: { IMAGE_NAME: b } in a step", ["  - env: { IMAGE_NAME: b }"]],
		["IMAGE_NAME: >- on two lines", ["  - env:", "      IMAGE_NAME: >-", "        b"]],
		["echo into GITHUB_ENV", ['  - run: echo "IMAGE_NAME=b" >> "$GITHUB_ENV"']]
	])("IMAGE_NAME also set by %s", (_how, more) => {
		expect(workflow(set(...more))).toEqual(gapAt(3));
	});

	it("IMAGE_NAME is a in one job and b in another", () => {
		const text = lines(
			"jobs:",
			"  one:",
			"    env:",
			"      IMAGE_NAME: a",
			"  two:",
			"    env:",
			"      IMAGE_NAME: b",
			"    images: ghcr.io/example-org/${{ env.IMAGE_NAME }}"
		);
		expect(workflow(text)).toEqual(gapAt(8));
	});

	it("packages: write and npm publish, no image", () => {
		const text = lines("permissions:", "  packages: write", "run: npm publish");
		expect(workflow(text)).toEqual(gapAt(2, "may write packages, but names none"));
	});

	const call = "    uses: other-org/shared/.github/workflows/publish.yml@v4";
	it("a workflow of another repo, no permissions", () => {
		expect(workflow(lines("jobs:", "  a:", call))).toEqual(gapAt(3, "calls a workflow of another repo that may write packages"));
	});

	it("a workflow of another repo below read-only permissions", () => {
		expect(workflow(lines("permissions:", "  contents: read", "jobs:", "  a:", call))).toEqual(NOTHING);
	});

	it("takes the line of the name, also with CRLF", () => {
		const found = reader?.namesIn("compose.yml", "services:\r\n  a:\r\n    image: ghcr.io/example-org/worker\r\n", REPO);
		expect(found?.names).toEqual([{ type: "container", name: "worker", file: "compose.yml", line: 3 }]);
	});
});

describe("package.json", () => {
	it.each([
		['{"name":"@example-org/lib"}', gives("npm lib")],
		['{"name":"lib","private":true}', gives("npm lib")],
		['{"private":true}', NOTHING],
		['{"name":["lib"]}', gapAt(1, "the package name couldn't be read")],
		["{broken", gapAt(1, "the package name couldn't be read")],
		['{"name":".."}', gapAt(1, "names a package that can't be looked up")]
	])("%s", (text, expected) => {
		expect(read("package.json", text)).toEqual(expected);
	});
});

describe("pom.xml", () => {
	const why = "the Maven name couldn't be worked out";
	it.each([
		[
			"a group and artifact under project",
			["<project>", "<groupId>com.example</groupId>", "<artifactId>lib</artifactId>", "</project>"],
			gives("maven com.example.lib")
		],
		[
			"the same in dependencies only",
			["<project>", "<dependencies>", "<groupId>com.example</groupId>", "<artifactId>lib</artifactId>", "</dependencies>", "</project>"],
			gapAt(1, why)
		],
		[
			"the group only in parent",
			["<project>", "<parent><groupId>com.example</groupId></parent>", "<artifactId>lib</artifactId>", "</project>"],
			gapAt(1, why)
		],
		["a group from a property", ["<project>", "<groupId>${group}</groupId>", "<artifactId>lib</artifactId>", "</project>"], gapAt(2, why)]
	])("%s", (_name, text, expected) => {
		expect(read("pom.xml", lines(...text))).toEqual(expected);
	});
});

describe("Gradle", () => {
	const why = "the Maven name couldn't be worked out";
	const gradle = (files: Record<string, string[]>) => {
		const found = reader?.gradleNames(Object.entries(files).map(([path, text]) => ({ path, text: lines(...text) })));
		return (
			found && {
				names: found.names.map((n: any) => `${n.type} ${n.name}`),
				gaps: found.gaps.map((g: any) => `${g.file}:${g.line}: ${g.why}`)
			}
		);
	};
	const published = ["plugins { id 'maven-publish' }"];

	it("maven-publish, a group and the root project's name", () => {
		expect(gradle({ "build.gradle": [...published, "group = 'com.example'"], "settings.gradle": ["rootProject.name = 'lib'"] })).toEqual(
			gives("maven com.example.lib")
		);
	});

	it("a publication with two artifactIds", () => {
		const text = ["publishing {", '  groupId = "com.example"', '  artifactId = "one"', '  artifactId = "two"', "}"];
		expect(gradle({ "build.gradle.kts": text })).toEqual(gives("maven com.example.one", "maven com.example.two"));
	});

	it('artifactId = "lib-$variant"', () => {
		const text = ["publishing {", '  groupId = "com.example"', '  artifactId = "lib-$variant"', "}"];
		expect(gradle({ "build.gradle": text })).toEqual({ names: [], gaps: [`build.gradle:3: ${why}`] });
	});

	it("artifactId inside a one-line block, with a project name", () => {
		const text = [...published, "group = 'com.example'", 'create("x") { artifactId = "one" }'];
		expect(gradle({ "build.gradle": text, "settings.gradle": ["rootProject.name = 'lib'"] })).toEqual({
			names: [],
			gaps: [`build.gradle:3: ${why}`]
		});
	});

	it("maven-publish and a group, no settings.gradle", () => {
		expect(gradle({ "build.gradle": [...published, "group = 'com.example'"] })).toEqual({ names: [], gaps: [`build.gradle:1: ${why}`] });
	});

	it("a group without maven-publish", () => {
		expect(gradle({ "build.gradle": ["group = 'com.example'"], "settings.gradle": ["rootProject.name = 'lib'"] })).toEqual(NOTHING);
	});
});

describe("NuGet", () => {
	const why = "the NuGet name couldn't be worked out";
	it.each([
		["Example.Lib.csproj", "  <PackageId>Example.Core</PackageId>", gives("nuget Example.Core")],
		["Example.Lib.csproj", "<Project />", gives("nuget Example.Lib")],
		["Example.Lib.csproj", "<PackageId>$(Prefix).Core</PackageId>", gapAt(1, why)],
		["Example.Lib.csproj", "<AssemblyName>Other</AssemblyName>", gapAt(1, why)],
		["example.nuspec", "<id>$id$</id>", gapAt(1, why)],
		["example.nuspec", "<id>Example.Core</id>", gives("nuget Example.Core")]
	])("%s with %s", (path, text, expected) => {
		expect(read(path, text)).toEqual(expected);
	});
});

describe("RubyGems", () => {
	it.each([
		['  spec.name = "example-gem"', gives("rubygems example-gem")],
		["  s.name        = 'example-gem'.freeze", gives("rubygems example-gem")],
		['spec.name = File.basename(__FILE__, ".gemspec")', gapAt(1, "the gem name couldn't be worked out")]
	])("%s", (text, expected) => {
		expect(read("example.gemspec", text)).toEqual(expected);
	});
});

describe("a file that is made to be slow (#390)", () => {
	// A wide limit: a pattern that grows with the square or the cube of such a text misses it.
	const LIMIT = 5_000;
	const inTime = <T,>(work: () => T): T => {
		const start = performance.now();
		const result = work();
		expect(performance.now() - start).toBeLessThan(LIMIT);
		return result;
	};
	const many = (line: string, size = 1_000_000): string => `${line}\n`.repeat(Math.ceil(size / (line.length + 1)));
	const flows = ".github/workflows/a.yml";

	it.each([
		["spaces inside an unclosed ${{ under env:", flows, `env:\n${many(`  A: \${{${" ".repeat(9_900)}x`)}run: docker login ghcr.io`],
		["one long tag name", "pom.xml", `<${"a".repeat(1_000_000)}`],
		["comment openings", "pom.xml", "<!--".repeat(250_000)],
		["thousands of groupIds", "pom.xml", `<project>\n${many("<groupId>a</groupId>")}</project>`],
		["thousands of hosts on a line", "push.sh", many("ghcr.io/example-org/".repeat(499))],
		["long runs before hosts", "push.sh", many(`${" ".repeat(4_000)}${"-ghcr.io/ ghcr.io ".repeat(300)}`)],
		[
			"thousands of env names",
			flows,
			Array.from({ length: 30_000 }, (_, i) => `  A${i}: \${{ env.X${i} }}`).join("\n") + "\nrun: docker login ghcr.io"
		],
		["many starts of an id on a line", "a.nuspec", many(`${" ".repeat(5_000)}${"<id>".repeat(1_200)}`)],
		["many starts of a gem name", "a.gemspec", many("a.name = ".repeat(1_000))],
		["long spaces after group", "build.gradle", many(`group${" ".repeat(9_000)}x`)]
	])("%s", { timeout: 120_000 }, (_what, path, text) => {
		const found = inTime(() =>
			path === "build.gradle" ? reader?.gradleNames([{ path, text: `publishing\n${text}` }]) : reader?.namesIn(path, text, REPO)
		);
		expect(found?.gaps ?? []).not.toEqual([]);
	});

	it.each([
		["a workflow", ".github/workflows/a.yml"],
		["a script", "push.sh"],
		["a project file", "a.csproj"],
		["a gemspec", "a.gemspec"]
	])("a line over the longest is a gap that says so, in %s", (_what, path) => {
		const text = lines("docker push ghcr.io/example-org/worker", "x".repeat(10_001));
		const PackageId = path.endsWith(".csproj") ? "<PackageId>a</PackageId>\n" : "";
		expect(read(path, PackageId + text)).toEqual(gapAt(PackageId ? 3 : 2, "a line is too long to be read"));
	});

	it.each([
		["many uses of a long value on each line", 98, "${{env.X}}".repeat(900)],
		["one use on each of many lines", 1_000, "- ${{ env.X }}"]
	])("values that multiply give the same gap: %s", (_what, count, use) => {
		const long = "ghcr.io/example-org/a,".repeat(450);
		const text = `env:\n  X: ${long}\nrun: |\n${`  ${use}\n`.repeat(count)}`;
		const found = inTime(() => reader?.namesIn(".github/workflows/a.yml", text, REPO));
		expect(found).toEqual({
			names: [],
			gaps: [{ file: ".github/workflows/a.yml", line: expect.any(Number), why: "a line is too long to be read" }]
		});
	});

	it("a line of the longest length is read", () => {
		const text = lines("docker push ghcr.io/example-org/worker", "x".repeat(10_000));
		expect(read("push.sh", text)).toEqual(gives("container worker"));
	});

	it("a long line in a folder's Gradle files gives that gap and no name", () => {
		const found = reader?.gradleNames([
			{ path: "gradle.properties", text: "group=com.example" },
			{ path: "build.gradle", text: lines("publishing", "x".repeat(10_001)) }
		]);
		expect(found).toEqual({ names: [], gaps: [{ file: "build.gradle", line: 2, why: "a line is too long to be read" }] });
	});
});

describe("what is not taken over in silence (#390)", () => {
	const why = "the Maven name couldn't be worked out";
	const published = "publishing {";
	const gradle = (files: Record<string, string>) => {
		const found = reader?.gradleNames(Object.entries(files).map(([path, text]) => ({ path, text })));
		return found && { names: found.names.map((n: any) => n.name), gaps: found.gaps.map((g: any) => `${g.file}:${g.line}: ${g.why}`) };
	};

	it("two names of the project are a gap", () => {
		const settings = lines("rootProject.name = 'one'", "rootProject.name = 'two'");
		expect(gradle({ "build.gradle": lines(published, "group = 'com.example'"), "settings.gradle": settings })).toEqual({
			names: [],
			gaps: [`settings.gradle:2: ${why}`]
		});
	});

	it.each([
		["build.gradle", 'group = "com.$x"'],
		["build.gradle", "group=findProperty('g')"],
		["gradle.properties", "group=${g}"]
	])("a group in %s that can't be read is a gap, and no other is taken", (file, row) => {
		const files: Record<string, string> = {
			"build.gradle": published,
			"settings.gradle": "rootProject.name = 'lib'",
			"gradle.properties": "group=com.example"
		};
		files[file] = file === "build.gradle" ? lines(published, row) : row;
		expect(gradle(files)).toEqual({ names: [], gaps: [`${file}:${file === "build.gradle" ? 2 : 1}: ${why}`] });
	});

	it("a script variable set to the host is a gap beside a named image", () => {
		const text = lines(
			"env:",
			"  REGISTRY: ghcr.io",
			"run: |",
			"  docker push $REGISTRY/example-org/one",
			"  docker push ghcr.io/example-org/two"
		);
		expect(read(".github/workflows/a.yml", text)).toEqual({ names: ["container two"], gaps: [`2: ${UNKNOWN}`] });
	});
});
