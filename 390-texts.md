# Sentences that change with #390

Goes with `390.md`. "Old" is the head of 383b, 05f864e3, on top of which this goes. Where 390c already changed a sentence, the new text here wins. All in pull request 1.

## Code

| Place | Old | New |
| --- | --- | --- |
| `src/core/verbs/ghcr/config.ts:20` | so it needs a classic PAT with `write:packages`, and that token must only ever reach `ghcr.io`. | so it needs a classic PAT with `write:packages`. Two clients use that token: the upload client sends it to `ghcr.io` only, and scrub's packages reader (src/scrub/packages.ts) sends it to GitHub's API, only to read packages. |
| the same, `GhcrOwnerConfig.credential` | "cred:<name>" ref for the classic PAT (write:packages). | "cred:<name>" ref for the classic PAT (write:packages). Scrub reads the owner's packages with it too. |
| `src/verbs/ghcr/registry.ts:20` | The classic PAT is used for exactly one request: | This client uses the classic PAT for exactly one request: |
| `src/cli/install.ts:211` | enable GHCR pushes for <org>; its classic PAT is cred:<org>-packages | enable GHCR pushes for <org>; its classic PAT is cred:<org>-packages (scrub reads packages with it) |
| `src/index.ts`, the id seam | a GET through the scrub credential (the only credential kind the scrub calls use). | a GET through the scrub credential (every scrub call uses it, except the packages reads). |
| `src/scrub/github.ts:462` | every call gets a fresh Octokit over the scrub credential, | every call but the packages reads gets a fresh Octokit over the scrub credential, |
| `src/core/types.ts:159` | A token of its own for reading packages (#390). Nothing reads it yet. | A token of its own for reading packages (#390). Without it scrub uses the owner's config.ghcr credential. |

In 390c, `NO_PACKAGES_CREDENTIAL` goes: `packagesCredential` gives the reason.

Still right as they are: `src/config.ts:82`, `src/cli/secret-store.ts:173`, `src/router.ts` (90, 239, 279, 414) and the header of `src/verbs/ghcr_push.ts`. The last two speak of the upload tools only.

## The approval's text

In a batch, `Looked in GitHub's lists of all six types` stands once below the list. The names looked up stand in each repo's own line, after what was found:

> Looked up by name: example-repo, example-app (Dockerfile line 3), example-lib (named by the agent; exists, not linked to this repo).

Without such a name the sentence is left out. A name of the agent's that no package has doesn't stand there but, as in a single approval, under `Named by the agent and not found: …`. One that was found stands under `Packages found`, with `named by the agent` in its brackets. A single approval says it in one sentence: `Looked in GitHub's lists of all six types, and by name for …`.

## `docs/TOOLS.md`

| Line | Old | New |
| --- | --- | --- |
| 1207 | `cred:<name>` ref to a classic PAT with `write:packages` only. | `cred:<name>` ref to a classic PAT with `write:packages` only. [Scrub](scrub.md#the-packages-token) reads the owner's packages with it too. |
| 1214 | The PAT is sent only in the Basic-auth header of `https://ghcr.io/token`. | The upload tools send the PAT only in the Basic-auth header of `https://ghcr.io/token`. Scrub also sends it to `https://api.github.com`, through a client that can only ask who the token belongs to, list packages and read one by name. |
| 1216 | Push and list only, only to allowlisted images of configured owners. | The upload tools push and list only, only allowlisted images of configured owners. Scrub reads every package of the owner, whatever the allowlist says, and names in its approvals those linked to the repo. |

Line 1082 stays: it is about `ghcr_push`.

## `docs/scrub.md`

**Line 34.** Old: the paragraph "Repo-linked packages are read through GraphQL, 100 a page. … never treated as unchanged." New:

> Packages are read over REST with the owner's image upload token, see "The packages token". All six types are read: container, docker, Maven (Gradle too), npm, NuGet and RubyGems. A package counts when GitHub names this repository as its own; one without a repository isn't linked. GitHub's list can leave an image out, so a list proves that there is a package, never that there is none. That is why packages are also looked up by name, and why every approval says which names were tried and what can't be ruled out. The lists are read once more right before the delete; an image that only its name would show, published after the approval, can be missed. Whatever can't be read makes the packages unknown, never 0, and the reserve refuses before it asks for a code. An approval names every package. A batch that would get too long to read is refused and has to be split.

Pull requests 2b and 3 add where the names come from, how much is read, and that about one batch of 50 repos fits into GitHub's hourly limit; 4 what a delete does to each type: npm, NuGet and RubyGems packages stay and lose their link; container, Docker and Maven packages may be deleted with the repo, so plan to publish them again.

**After the example of the `scrub` block,** in the paragraph that starts "Config validation refuses". Old: `an empty `agents` list,` New: `a key it doesn't know, an empty `agents` list,`

**Lines 88–89.** Old: `The scrub's GitHub calls run on this PAT and no other — its powers stay off the PAT the other tools use.` New: `The scrub's GitHub calls run on this PAT, except reading packages, which GitHub doesn't allow with it. Its powers stay off the PAT the other tools use.`

**Lines 94–95.** Old: `// Optional. A token of its own for reading packages; see "The packages token" below.` and `// Nothing reads it yet.` New: `// Optional, normally left out: a token of its own for reading packages. Without it scrub` and `// uses the owner's image upload token; see "The packages token" below.`

**Lines 173–181, "The packages token".** Old: the introduction and the five points. New:

> GitHub's packages API takes no fine-grained token: "[you must authenticate using a personal access token (classic)](https://docs.github.com/en/rest/packages/packages)". Scrub therefore reads packages with the classic token the broker already stores for image uploads, `ghcr.owners.<owner>.credential`. There is nothing to add to the `scrub` block. To use another classic token, name it in `scrub.packages.credential`: scrub then reads packages with that one only, for every owner. Its name must not be used by any other `cred:` key.
>
> - Scrub only reads with it: who the token belongs to, the owner's package lists, and single packages by name. Its client refuses every other request.
> - The token has to belong to an owner of the organization, or to the personal account itself, and be authorized for SSO where the organization uses that. It needs `write:packages` or `read:packages`. Other scopes don't stop scrub, and it doesn't use them. A token made only for this needs `read:packages` and nothing else.
> - It can read every package its account can, in every organization that account belongs to.
> - Without a token for the owner, or without the stored one, or when GitHub refuses it the list, an open and a delete are refused and nothing is deleted. [Setting it up](../deploy/README.md#ghcr-pushes-one-classic-pat-org-packages).

## `README.md`

| Line | Old | New |
| --- | --- | --- |
| 121 | with a classic `write:packages` PAT the agent never sees. | with a classic `write:packages` PAT the agent never sees. `scrub` reads packages with the same PAT. |

## `deploy/README.md`

| Line | Old | New |
| --- | --- | --- |
| 23, start | `ghcr_push` needs a third credential, because the GitHub Container Registry does not accept fine-grained PATs. | `ghcr_push` needs a third credential, because the GitHub Container Registry does not accept fine-grained PATs. `scrub` reads packages with it too, so it has to belong to an owner of the organization when scrub is used. |
| 23, skipping | and the broker then starts normally with the `ghcr_*` tools hidden until the token is stored. | and the broker then starts normally with the `ghcr_*` tools hidden until the token is stored. `scrub` refuses to open or delete a repo until then. |

Nothing to change in `docs/LIBRARY.md`, `docs/deploy-architecture.md` and `docs/agent-user-model.md`. `docs/changelog/v0/v0.8.0.md:47` describes that release and stays.

## `SETUP.md` (private, already changed)

- 2.4, step 2: what to do if it asks for the image upload token.
- 2.5: scrub reads packages with that token; nothing to create.
- "Good to know": the packages of the first pilot repo.
