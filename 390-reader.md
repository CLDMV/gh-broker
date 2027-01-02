# Package names from a repo's files

Goes with `390.md`. For pull requests 2a and 2b. No new dependency, no YAML or XML parser. Each kind of file has the few patterns below. **What doesn't match one of them exactly is a gap with file and line, never a guess.**

The examples belong to the repo `Example-Org/Example-Repo`.

## The function

```ts
namesIn(path: string, text: string, repo: { owner: string; name: string }): { names: FoundName[]; gaps: FileGap[] }
gradleNames(files: Array<{ path: string; text: string }>): { names: FoundName[]; gaps: FileGap[] }
type FoundName = { type: PackageType; name: string; file: string; line: number };
type FileGap = { file: string; line: number; why: string };
```

Both are pure and live in `src/scrub/package-names.ts`. `gradleNames` gets the Gradle files of one folder together, `namesIn` every other file on its own. `kindOf(path)` in the same place says which kind of file a path is, or none. Lines count from 1 and end in `\n` or `\r\n`. A name's line is the one it is written on; for `package.json`, and for a NuGet project named after its file, it is always 1. The same name twice in a file is one name, the first line counts. Every name still goes through `validPackageName`; one that fails is a gap: `names a package that can't be looked up`.

`ws` below is spaces and tabs. A quoted value is `"…"` without a backslash or `'…'` without `''`. A plain word is `[A-Za-z0-9_][A-Za-z0-9_.-]*`.

## Which files

| Kind | Paths |
| --- | --- |
| Workflow | `.github/workflows/*.yml`, `*.yaml`, not in subfolders |
| Action | `action.yml` and `action.yaml` at the root and anywhere under `.github/actions/` |
| Image text | `compose*.yml`, `docker-compose*.yml`, the same with `.yaml`, `Makefile`, `*.mk`, `*.sh` |
| npm | `package.json` |
| Maven | `pom.xml` |
| Gradle | `build.gradle`, `settings.gradle`, the same with `.kts`, `gradle.properties` |
| NuGet | `*.csproj`, `*.fsproj`, `*.vbproj`, `*.nuspec` |
| RubyGems | `*.gemspec` |

File names are compared without case. Skipped: any path with a folder `node_modules` or `vendor`, symbolic links (`mode` 120000), submodules. **A `Dockerfile` isn't read:** `FROM` and labels don't publish.

## Images

For workflows, actions and image text. Lines whose first character after `ws` is `#` are skipped. Everything else is text, also the scripts in `run: |`.

**1. Fill in** (workflows and actions only), with any spaces inside the braces:

| Text | Becomes |
| --- | --- |
| `${{ github.repository }}` | `Example-Org/Example-Repo` |
| `${{ github.repository_owner }}` | `Example-Org` |
| `${{ env.X }}` | The value of `X`, when step 2 gives exactly one |

Nothing else is filled in: no `$X`, no `inputs`, `vars`, `matrix`, `steps` or `github.event`.

**2. The `env` values.** A line that is only `ws`, `env:`, and maybe a comment starts a block. The block goes on while lines are indented deeper than `env:`, blank and comment lines included. Its first line sets the depth. A line at that depth `NAME: value`, with a quoted value or a value without spaces that starts with none of `| > & * ! { [`, and maybe ` # comment`, gives a value. The two `github` fills are applied to it. A value with spaces inside `${{ … }}` counts as one without.

**`X` is filled in only when every line that sets it is such a value, and all of them are equal.** A line sets `X` when it holds `X` as a whole word (no letter, digit or `_` beside it), then maybe a quote and `ws`, then `:`, `=`, `+=` or `<<`. It doesn't matter where the line stands: another job or step, `- env:`, `env: { X: b }`, `X: >-`, `with:`, or `echo "X=b" >> "$GITHUB_ENV"`. One such line that isn't a read value, or has another value, and `X` isn't filled in. The first value is never taken instead.

**3. Look for names.** Every `ghcr.io/` and `docker.pkg.github.com/`, without regard to case.

- With a letter, digit, `.` or `-` directly before it, or `${<word>=` or `${<word>:=`, it is a gap, whoever the owner is. So `${IMAGE:-ghcr.io/example-org/worker}` is one: the variable can name another image.

- `ghcr.io/<owner>/<name>`: `<owner>` is `[A-Za-z0-9-]+`, `<name>` is `[A-Za-z0-9._/-]+`. After it comes the end of the line, `ws`, or one of `" ' , ; : @ ) ] }` or a backtick.
- `docker.pkg.github.com/<owner>/<repo>/<name>` ends in the same way. It gives two names: `<name>` as `docker`, and `<repo>/<name>` as `container`, because GitHub [moved these to `ghcr.io`](https://docs.github.com/en/packages/working-with-a-github-packages-registry/migrating-to-the-container-registry-from-the-docker-registry).
- The owner is compared without case. **Another owner's image is neither a name nor a gap.**
- Names go to lower case.
- Anything else after the slash is a gap. Every gap of this step reads `an image name that couldn't be worked out`.

**4. `ghcr.io` or `docker.pkg.github.com` without a slash** (`registry: ghcr.io`, `docker login ghcr.io`) is a gap when the file gave no name and no gap in step 3: `uses ghcr.io without naming an image`. The first such line counts.

**It is always a gap, whatever else the file names,** with the text of step 3, when the host without a slash

- comes after `=` or `:-`, maybe with `ws` and a quote between: `REGISTRY=ghcr.io`, `REGISTRY ?= ghcr.io`, `${REGISTRY:-ghcr.io}`;
- is on a line that sets an `X` which step 2 doesn't fill in, and the file has `${{ env.X }}`;
- is alone on its line.

**5. Workflows that may write packages.** A line may write packages when it has `packages:` followed by `write`, or `permissions:` followed by `write-all`; quotes and spaces between them don't matter. Such a file with no name and no gap so far is a gap at that line: `may write packages, but names none`.

**6. Workflows of other repos.** A line `ws`, `uses:`, then `<owner>/<repo>/.github/workflows/<file>.yml@<ref>` (or `.yaml`, or quoted). Gap at that line: `calls a workflow of another repo that may write packages`. No gap when the file has a line that starts with `permissions:` without any indentation **and** no line of step 5. A call of `./.github/workflows/…` is no gap: that file is read itself.

| In | Out |
| --- | --- |
| `env:` with `REGISTRY: ghcr.io` and `IMAGE_NAME: ${{ github.repository }}`; later `images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}` (GitHub's own example) | `container` `example-repo` |
| The same with `IMAGE_NAME: example-org/worker` | `container` `worker` |
| `tags: ghcr.io/example-org/tools/worker:latest` | `container` `tools/worker` |
| `run: docker push "ghcr.io/Example-Org/Worker@sha256:…"` | `container` `worker` |
| `image: ghcr.io/other-org/base:1` | Nothing |
| `images: ghcr.io/example-org/${{ matrix.app }}` | Gap |
| `images: ghcr.io/example-org/worker-${{ matrix.app }}` | Gap: `$` can't follow a name |
| `docker push ghcr.io/$OWNER/worker` | Gap |
| `registry: ghcr.io` and `tags: ${{ steps.meta.outputs.tags }}`, nothing else | Gap at the `registry` line |
| `docker push docker.pkg.github.com/example-org/example-repo/worker:1` | `docker` `worker` and `container` `example-repo/worker` |
| `image: ${IMAGE:-ghcr.io/example-org/worker}` | Gap |
| `REGISTRY=ghcr.io`, `docker push $REGISTRY/example-org/worker`, and `docker push ghcr.io/example-org/other` | `container` `other`, and a gap at the `REGISTRY` line |
| GitHub's example with `REGISTRY: ghcr.io` and, in a step, `REGISTRY: example.com`; also `image: ghcr.io/example-org/other` | `container` `other`, and a gap at the line `REGISTRY: ghcr.io` |
| `IMAGE_NAME: a` under `env:`, `images: ghcr.io/example-org/${{ env.IMAGE_NAME }}`, and in a step `- env:` with `IMAGE_NAME: b` below | Gap at the `images` line |
| The same, with `env: { IMAGE_NAME: b }` in the step | Gap at the `images` line |
| The same, with `IMAGE_NAME: >-` and `b` on the next line | Gap at the `images` line |
| The same, with `run: echo "IMAGE_NAME=b" >> "$GITHUB_ENV"` | Gap at the `images` line |
| `IMAGE_NAME` is `a` in one job and `b` in another; `${{ env.REGISTRY }}/example-org/${{ env.IMAGE_NAME }}` | Gap |
| `packages: write` and `npm publish`, no image | Gap: `may write packages, but names none` |
| `uses: other-org/shared/.github/workflows/publish.yml@v4`, no `permissions` in the file | Gap |
| The same below `permissions:` at the start of a line with `contents: read` only | Nothing |
| `# docker push ghcr.io/example-org/old` | Nothing |

## npm: `package.json`

`JSON.parse`. `name` is text: the name without `@scope/`, whatever the scope. No `name`: nothing. Not JSON, not an object, or a `name` that isn't text: gap at line 1. `private` doesn't matter.

| In | Out |
| --- | --- |
| `{"name":"@example-org/lib"}` | `npm` `lib` |
| `{"name":"lib","private":true}` | `npm` `lib` |
| `{"private":true}` | Nothing |
| `{"name":["lib"]}`, or broken JSON | Gap, line 1 |

## Maven: `pom.xml`

1. Replace each `<!-- … -->` by as many line breaks as it had. A file with `<!DOCTYPE`, `<!ENTITY`, `<![CDATA[` or an open comment is a gap at that line.
2. Go through the tags with one pattern: `<`, maybe `/`, a name, anything but `<` and `>`, maybe `/`, `>`. `<?xml … ?>` is skipped. Keep the list of open tags. A closing tag that doesn't fit the last open one is a gap, and reading ends.
3. The text of `<groupId>` and `<artifactId>` counts only when the open tags are exactly `project` and that one. It is a plain word, with `ws` and line breaks around it taken off.

Both there once: `groupId.artifactId`. One missing, twice, or not a plain word: gap at the line of `<project`, or of the wrong one. **A group that comes from `<parent>` isn't used:** gap.

| In | Out |
| --- | --- |
| `<project><groupId>com.example</groupId><artifactId>lib</artifactId>…` | `maven` `com.example.lib` |
| The same in `<dependencies>` only | Gap |
| `<artifactId>` under `<project>`, the group only in `<parent>` | Gap |
| `<groupId>${group}</groupId>` | Gap |

## Gradle

One name needs a group and a name from the files of the same folder. Nothing is taken from another folder.

| What | Form, a whole line apart from `ws` at the end |
| --- | --- |
| Group, `build.gradle(.kts)` | At the start of the line: `group = "x"`, `group "x"`, also with `'` |
| Group, `gradle.properties` | `group=x`, spaces around `=` allowed |
| Group of a publication | Indented or not: `groupId = "x"`, `groupId "x"` |
| Name of a publication | Indented or not: `artifactId = "x"`, `artifactId "x"` |
| Name of the project, `settings.gradle(.kts)` | `rootProject.name = "x"` |

`x` is a plain word. Lines that start with `//` are skipped.

- A folder whose build file has neither the word `maven-publish` nor a line with `publishing` publishes nothing: no name, no gap.
- Otherwise the group is the one `groupId`, else the one `group`. The names are all `artifactId`, else the project's. Each gives `group.name`.
- No group, two different ones, or no name: gap at the line of the second group, else at the line with `maven-publish` or `publishing`.
- A line with the whole word `groupId` or `artifactId` anywhere, in another form than the table's: gap at that line. With such an `artifactId`, the project's name isn't taken; names in the right form still count. With such a `groupId`, the folder gives no name.
- An indented `group = …` isn't read. It is mostly the group of a task.

| In | Out |
| --- | --- |
| `build.gradle` with `id 'maven-publish'` and `group = 'com.example'`; `settings.gradle` with `rootProject.name = 'lib'` | `maven` `com.example.lib` |
| `publishing {`, `groupId = "com.example"`, `artifactId = "one"` and `artifactId = "two"` | `com.example.one`, `com.example.two` |
| `artifactId = "lib-$variant"` | Gap |
| `create("x") { artifactId = "one" }` on one line, with `rootProject.name = "lib"` | Gap, and no name |
| `maven-publish`, group there, no `settings.gradle` in the folder | Gap |
| `group = 'com.example'` without `maven-publish` | Nothing |

## NuGet

- Project files: a whole line `<PackageId>x</PackageId>` with a plain word, once. No `<PackageId` and no `<AssemblyName` in the file: the file's name without its ending, [NuGet's default](https://learn.microsoft.com/en-us/nuget/reference/msbuild-targets#pack-target). Anything else: gap. An `AssemblyName` set in another file isn't seen; GitHub's NuGet list was complete in the tries, so the package is still found.
- `*.nuspec`: a whole line `<id>x</id>`, once. Otherwise gap.

| In | Out |
| --- | --- |
| `Example.Lib.csproj` with `<PackageId>Example.Core</PackageId>` | `nuget` `Example.Core` |
| `Example.Lib.csproj` without either | `nuget` `Example.Lib` |
| `<PackageId>$(Prefix).Core</PackageId>`, or only `<AssemblyName>` | Gap |
| `<id>$id$</id>` | Gap |

## RubyGems

A whole line `<word>.name = "x"`, also with `'` and `.freeze` at the end, once. Any number of `ws` around `=`, because aligned gemspecs have them. Otherwise gap.

| In | Out |
| --- | --- |
| `  spec.name = "example-gem"` | `rubygems` `example-gem` |
| `  s.name        = 'example-gem'.freeze` | `rubygems` `example-gem` |
| `spec.name = File.basename(__FILE__, ".gemspec")` | Gap |

## Routes

All `GET`, with the scrub PAT, through `req` and the limited client.

| What | Route | From the answer |
| --- | --- | --- |
| Default branch | None of its own: `readDestructionSet` already reads `/repos/{owner}/{repo}` | `default_branch`. Missing: gap, `the default branch isn't known` |
| File list | `/repos/{owner}/{repo}/git/trees/{tree_sha}`, `tree_sha` is the branch's name, `recursive: "1"` | `tree[]` with `path`, `type` `blob`, `mode`, `sha`, `size`; `truncated: true` is a gap. An entry without `path` or `sha` refuses. |
| A file | `/repos/{owner}/{repo}/git/blobs/{file_sha}` | `content` in base64 |
| Runs (pull request 3) | `/repos/{owner}/{repo}/actions/runs`, `per_page` 100, `page` | `workflow_runs[]` with `path`, `head_sha`, `created_at` |
| A run's file (pull request 3) | `/repos/{owner}/{repo}/contents/{path}`, `ref` is `head_sha` | `content` in base64. `encoding` `none` is a gap. |
| What is left this hour | `/rate_limit`, [which doesn't count itself](https://docs.github.com/en/rest/rate-limit/rate-limit) | `resources.core.remaining` and `reset`, in seconds since 1970 |

A file whose text isn't valid UTF-8 or holds a NUL is a gap at line 1. `size` over 1,000,000 bytes: not read, a gap.

**Status codes,** for every route here:

| Answer | Meaning |
| --- | --- |
| 409 for the file list | Empty repo: no files, no gap |
| 404 or 410 | Gap |
| 403 or 429 that is GitHub's limit | Refused, with the time the limit starts again |
| Anything else that isn't 200, and a timeout | Refused: `the repo's files could not be read (status 451) — try again` |

## Runs (pull request 3)

- A `path` that starts with `dynamic/` is skipped. From `@` on, it is cut off. Only paths of the kind "Workflow" count.
- For each path the newest run by `created_at`. When the path isn't in the file list, its file is read at that run's `head_sha` and goes through `namesIn`.
- A gap of steps 5 and 6 gets the date of that workflow's newest run: `may write packages, but names none; last ran on Dec 3, 2026`. Without a run among those read, it stays as it is.
