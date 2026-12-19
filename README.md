# @cldmv/gh-broker

**@cldmv/gh-broker** is a local **credential-routing MCP proxy** for GitHub. It lets an autonomous agent read and write issues, pull requests and more across several orgs **without ever holding a token**: the agent gets to _act_, never to _possess_ the credential.

The hosted GitHub MCP authenticates with one token per server, so several orgs means several servers, and the token sits in a config file the agent can read. A classic PAT spans orgs but is coarse; a GitHub App acts as a bot and can't drive the MCP; `gh` and raw PATs are readable by the agent (`gh auth token`). gh-broker covers what none of them do together: the user's own identity, least privilege, several orgs, one server, and a secret the agent cannot exfiltrate.

It runs as a dedicated `gh-broker` system user, holds a read-scoped and a write-scoped fine-grained PAT per org in an agent-unreadable secret store (`systemd-creds` or a `0640` file), and picks the right one per call by repo owner and read/write mode. The toolset is config-driven and default-deny: mostly proxied to GitHub's hosted MCP, plus custom verbs for what the hosted MCP has no tool for, and augmented tools that extend a proxied tool's result. The agent reaches it over a permissioned Unix socket that carries MCP frames and never credential material.

> _The agent gets to act, never to hold the credential._

[![npm version]][npm_version_url] [![npm downloads]][npm_downloads_url] [![GitHub downloads]][github_downloads_url] [![Last commit]][last_commit_url] [![npm last update]][npm_last_update_url] [![Coverage]][coverage_url]

> [!NOTE]
> **Status: 0.x, in production.** Running under systemd and brokering live GitHub reads and writes. Linux and systemd only for now ([#9](https://github.com/CLDMV/gh-broker/issues/9)). `link_issue` (App-token only) is implemented but not wired in, see [deploy/README.md](deploy/README.md#enabling-link_issue-github-app--deferred).

[![Contributors]][contributors_url] [![Sponsor shinrai]][sponsor_url]

---

## ✨ What's New

### Latest: v0.21.0 (December 2026)

- **Unscoped npm packages.** `npm_scaffold` can now create an unscoped package when its exact name is listed in `npm.packages`; scoped names under `npm.scopes` work as before, and a private repo is refused for an unscoped name because those packages are always public. The installer's new `--npm-package` flag sets the list and requests npm's selected-packages grant for it, with `--npm-packages-all` as the fallback when npm won't grant a name that doesn't exist yet.
- **Safer merges and writes.** `merge_pull_request` spaces back-to-back merges on the same owner (8 seconds by default, `merge.pacing`) and recovers when GitHub answers a merge with a 5xx but completes it anyway, reporting whether the merge commit's CI was triggered. Write tools are no longer resent after a timeout or dropped connection, so a slow call can't create a duplicate issue, comment or merge, and a call the agent cancels stops instead of going out later.
- [View full v0.21.0 Changelog](https://github.com/CLDMV/gh-broker/blob/master/docs/changelog/v0/v0.21.0.md)

### Recent Releases

- **v0.20.2** (December 2026) — a fix for a scrub crash test that could compare against a stale read of the store, and dev tooling on `@cldmv/vitest-runner` 2.1.0 and `@cldmv/configs` 1.7.1 ([Changelog](https://github.com/CLDMV/gh-broker/blob/master/docs/changelog/v0/v0.20.2.md))
- **v0.20.1** (December 2026) — a CLA check for pull requests from forks, and a fix for a flaky scrub crash test that raced the restarted daemon's repo-id check ([Changelog](https://github.com/CLDMV/gh-broker/blob/master/docs/changelog/v0/v0.20.1.md))
- **v0.20.0** (December 2026) — `scrub`, a write tool that rebuilds a repository in place and brings every issue back on its original number, gated by a separate single-use authenticator code ([Changelog](https://github.com/CLDMV/gh-broker/blob/master/docs/changelog/v0/v0.20.0.md))
- **v0.19.0** (November 2026) — `content_edit_history`, a read verb for the edit revisions GitHub keeps on issue bodies, PR bodies and comments ([Changelog](https://github.com/CLDMV/gh-broker/blob/master/docs/changelog/v0/v0.19.0.md))

📚 For the complete version history, see the [docs/changelog/](https://github.com/CLDMV/gh-broker/tree/master/docs/changelog/) folder.

---

## 🚀 Key Features

### 🔒 **Use ≠ Possession**

The agent can trigger a GitHub read/write; it can never hold the token that performs it. A separate system user owns the secret store and the daemon; the agent reaches it only over a permissioned Unix socket carrying MCP frames, never credential material.

🔒 **For the full isolation model — users, groups, filesystem permissions, verified against this host — see [docs/agent-user-model.md](docs/agent-user-model.md)**

### 🎯 **Default-Deny, Config-Driven Toolset**

A tool not listed in `config.tools` is neither advertised nor executable. Adding an org is a config entry plus two credentials — no new server, no new agent-visible tool-list bloat. Each entry is `mode: "read"` or `"write"`, optionally `custom` (handled entirely locally) or `augment` (proxied, then enriched) — see below.

### 📊 **CI Visibility Without Per-Call Log Fetches**

`report_ci_status` answers "does this PR have failing checks" at whatever detail level you ask for — counts only by default, escalating to which job failed, which step failed, and a tail of the failing job's actual log — paying for that detail only on runs that are genuinely failing. The same status can ride inline on a normal `pull_request_read` or `list_pull_requests` via an opt-in `ciVerbosity` parameter.

```json
{ "owner": "cldmv", "repo": "droidsock", "pull": 35, "verbosity": 2 }
```

📊 **For every tier, the classification rules, and real verified examples, see [docs/TOOLS.md](docs/TOOLS.md#report_ci_status)**

### 🏷️ **Cross-Repo Label Auditing**

`report_unlabeled` finds every issue/PR with no labels — in one repo, or every repo an owner has — bounded by fan-out safety caps and a rate-limit floor that reads the token's own real limit rather than assuming one.

🏷️ **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_unlabeled)**

### 🏷️ **Label Edits That Leave Other Labels Alone**

The hosted MCP's `issue_write` takes `labels` as a full replacement, so changing one status label that way drops every other label on the issue. `issue_labels` edits labels one at a time instead: `add` and `remove` (one or several, combinable), `swap` (drop every `status: ` label and add `status: verified` in one call), and an explicit `set`. A misspelled label is refused rather than created, and the call returns the resulting set.

```json
{ "owner": "cldmv", "repo": "gh-broker", "issue_number": 117, "swap": { "prefix": "status: ", "to": "status: implemented" } }
```

🏷️ **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#issue_labels)**

### 📦 **New npm Packages Without a Manual First Publish**

npm only accepts a trusted publisher on a package that already exists, so every new package used to need a hand-run first publish and a form on npmjs.com. `npm_scaffold` does both: it publishes a broker-built placeholder (`0.0.1-placeholder`, no code) and registers the repo's publish workflow as the trusted publisher, after which CI publishes every release through OIDC. The broker's npm token has no 2FA bypass, so every npm write needs a one-time password from the user: one call publishes, a second call with the next code adds the trusted publisher. The verb refuses any package that already exists.

The name must be pre-approved in the config: a scoped name under a scope in `npm.scopes` (e.g. the package `@cldmv/new-thing`), or an unscoped name in `npm.packages` (e.g. `example-pkg`). The npm token must cover the approved names too — through the installer's `--npm-package` (npm's selected-packages grant) or `--npm-packages-all` when npm refuses a selected grant for a name that does not exist yet.

```json
{ "owner": "cldmv", "repo": "new-thing", "package": "@cldmv/new-thing", "otp": "123456" }
```

📦 **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#npm_scaffold)**

### 🛡️ **Org-Wide Security Alerts**

`report_security_alerts` lists every open Dependabot, CodeQL and secret-scanning alert — for one repo or across everything an owner has — using the org-level endpoints where the token can read them and a per-repo sweep where it can't. Secret values are never returned.

🛡️ **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_security_alerts)**

### 🩹 **Where Each Alert's Fix Stands**

`report_alert_status` puts every open Dependabot alert in one bucket — `released-still-open`, `fixed-on-next`, `open-pr`, `closed-unmerged` or `no-pr` — by reading the lockfile nearest the alert's manifest on the default branch, `next` and `hotfixes`, and the repo's PR history. An alert that reads open because its fix is waiting on `next` stops looking like work to do.

🩹 **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_alert_status)**

### 🚢 **Release PR Discovery**

`report_release_prs` finds every open release PR across an owner's repos and says which ones still lack their per-version changelog file — the list an agent needs during a mass update.

🚢 **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_release_prs)**

### 📝 **Changelog Source Material**

`report_release_changes` returns the PRs one release actually ships — already-released and reverted PRs dropped — grouped by changelog section at the detail level you ask for, with the release's `package.json` and dependency deltas and an optional skeleton in the per-version template.

📝 **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_release_changes)**

### 📦 **Package Dependents**

`report_dependents` finds every repo an owner has that declares an npm package, with the declared range, the lockfile-resolved version and the repo's flow tier — where a fleet-wide version bump starts. It reads `dev` branches too, so dev-trunk repos are included, and skips a `dev` whose version has fallen behind the default branch.

📦 **Full parameter reference: [docs/TOOLS.md](docs/TOOLS.md#report_dependents)**

### 🐳 **Container Image Pushes Without a Registry Token**

`ghcr_push` pushes a `docker save` archive to `ghcr.io/<owner>/<image>:<tag>` with a classic `write:packages` PAT the agent never sees. The image must be on an allowlist, the archive must sit in a dedicated drop directory (symlinks, hard links and paths outside it are refused), and an existing release tag is never overwritten. The push runs as a background job, uploads only the blobs the registry doesn't already have, and is tracked with `ghcr_push_status`; `ghcr_tags` checks the result.

```json
{ "owner": "cldmv", "image": "hoot", "tag": "1.4.0", "archive": "hoot-1.4.0.tar" }
```

🐳 **Full parameter reference and threat model: [docs/TOOLS.md](docs/TOOLS.md#ghcr_push)**

### 📚 **The Core as a Library**

`@cldmv/gh-broker` (and `@cldmv/gh-broker/core`) exports the broker's core for other hosts: `createBroker` gives a host `invoke(name, args, ctx)` running the same policy, OTP checks and dispatch as the daemon, while the host keeps its own tokens, OTP flow and audit log. The daemon itself is not part of the export.

📚 **Host guide: [docs/LIBRARY.md](docs/LIBRARY.md)**

### 🔧 **Extensible By Design**

The broker presents its **own** MCP contract to the agent — a proxied tool's schema and response are not required to match the hosted MCP's exactly. Adding a custom verb or extending a proxied tool with new parameters follows a documented pattern, not a one-off hack.

🔧 **How to add one: [docs/TOOLS.md § Extending this](docs/TOOLS.md#extending-this-adding-a-new-custom-verb-or-augmented-tool)**

### 📦 **One-Command Install & Upgrade**

`sudo gh-broker install` (or `sudo ./deploy/install.sh` from a checkout, which builds as the checkout's own owner first, no `chown` ever) handles first install: it merges shipped config defaults over the deployed config, lets you choose how PATs are stored at rest, and runs a post-deploy smoke test. For every later upgrade run `sudo gh-broker upgrade` instead — the npm install, the reinstall and the agent reconnect under one sudo.

📦 **Full prerequisites, PAT scopes, and flags: [deploy/README.md](deploy/README.md)**

---

## 📦 Installation

### Requirements

- **Linux with systemd.** The broker runs as a hardened systemd service and listens on a Unix socket.
- **Node.js 22.0.0 or later** (`engines.node` is `>=22.0.0`; development needs 22.22.0+). The installer keeps a root-owned copy of a qualifying node at `/usr/local/lib/gh-broker/node` (leaving any existing `/usr/local/bin` links alone).
- **The agent runs as its own Linux user**, without passwordless sudo, so it can't read the broker's secrets. The model behind that is in [docs/agent-user-model.md](docs/agent-user-model.md).
- **Two fine-grained PATs per org** (read and write). The scopes are listed in [deploy/README.md](deploy/README.md).

### Install

gh-broker is a system service, not a library. The installer handles the first install, and you can run it from npm or from a checkout.

From npm ([`@cldmv/gh-broker`](https://www.npmjs.com/package/@cldmv/gh-broker)), with `dist/` prebuilt, as a global install:

```sh
sudo npm install -g --prefix /usr/local --ignore-scripts @cldmv/gh-broker
sudo gh-broker install <agent-user>
```

From a checkout:

```sh
git clone https://github.com/CLDMV/gh-broker.git
cd gh-broker
sudo ./deploy/install.sh <agent-user>
```

Both take the same flags. From a checkout, `deploy/install.sh` first installs node if there is none, then builds `dist/` and `bin/` as the checkout's owner, then runs `bin/gh-broker.mjs install`. The installer creates the service user, registers each agent user (its own group, socket and MCP config; see `gh-broker agent`), merges the shipped defaults with the deployed config, stores the PATs in the backend you pick, installs the unit and runs a smoke test. Prerequisites, PAT scopes, unattended installs and every flag: [deploy/README.md](deploy/README.md).

### Upgrade

One sudo does the whole thing:

```sh
sudo gh-broker upgrade
```

It runs, in order and stopping at the first failure (which it reports, with the commands to finish by hand): the npm install (`npm install -g --prefix /usr/local --ignore-scripts @cldmv/gh-broker@latest`, or `@<version>` with `--version <v>` — a semantic version; the install flags are validated before anything runs), the **newly installed binary's** `gh-broker install` as a child process with the same flags (`--claude-config <user>:<dir>`, `--no-mcp-config`, …), and the **new binary's** `agent reconnect` — every running Claude Code session's connection was dropped by the restart, so `/mcp reconnect <key>` is typed into each of its tmux panes (skipping panes where someone is typing, Claude isn't the foreground job, or the key isn't safe to type blind, listed so they can be retried; every tmux command runs as the agent user, not as root; `--dry-run` on `agent reconnect` previews it). `--wait 5m` keeps retrying the sessions it had to skip until each is clear (or the time runs out), `--no-reconnect` skips that last step, and `--force` reinstalls even when the target version is already installed **and deployed**. First install and checkout installs are unchanged: run `gh-broker install` (or `deploy/install.sh`) as above.

---

## 🚀 Quick Start

The installer writes each agent's MCP config for its own socket ([deploy/README.md § 3](deploy/README.md#3-agents-one-socket-and-one-mcp-config-each)). From then on the client sees an ordinary `tools/call`, and the broker resolves the credential, routes it, and (for custom/augmented tools) does the extra work in between:

```json
// tools/call
{ "name": "report_ci_status", "arguments": { "owner": "cldmv", "repo": "droidsock", "pull": 35, "verbosity": 1 } }
```

```json
// result
{
	"pull": 35,
	"summary": { "passed": 6, "failed": 1, "pending": 0 },
	"failures": [
		{
			"workflow": "🧪 CI Tests & Build",
			"job": "Build & Test (22.12)",
			"runId": 34787050719,
			"runUrl": "https://github.com/CLDMV/droidsock/actions/runs/34787050719",
			"conclusion": "failure"
		}
	]
}
```

No token ever appears in the request, the response, or anywhere the agent can read. See [docs/TOOLS.md](docs/TOOLS.md) for every custom and augmented tool, with full parameter tables and real verified examples.

---

## 📁 Layout

```text
src/
  index.ts          entry — resolve paths, load config + secrets, start server
  paths.ts          platform-neutral config/secrets path resolution
  config.ts         load + validate the token-free config
  secrets.ts        resolve cred refs from the secrets file (provider seam)
  router.ts         allowlist (default-deny) + owner/mode → PAT + dispatch (custom/augment/forward)
  upstream.ts       pool of MCP clients to the hosted GitHub MCP (per-token, Bearer)
  catalog.ts        build the advertised tool list (real upstream schemas + custom + augmented)
  server.ts         Unix-socket MCP server toward the agent (StdioServerTransport)
  audit.ts          structured audit log (never tokens)
  denylist.ts       tools refused at config load, gated or not (file writes, repo deletion, repo configuration)
  bin/
    gh-broker.ts    the `gh-broker` command (package bin, built to bin/gh-broker.mjs, which imports the CLI from dist/)
  cli/
    cli.ts          `gh-broker otp` / `gh-broker agent` / `gh-broker upgrade` dispatch (otp-cli.ts, agent-cli.ts, reconnect.ts, upgrade.ts)
    install.ts      the installer (`gh-broker install`)
    upgrade.ts      `gh-broker upgrade` — npm install, the new binary's install, agent reconnect, one sudo
    reconnect.ts    `agent reconnect` — /mcp reconnect into each running Claude Code tmux pane
    real-deps.ts    the real host effects the CLI modules take as deps
    *.ts            installer and CLI pieces (config merge, secret store, system ops, MCP config, OTP, smoke test, npm token setup)
  verbs/
    report_unlabeled.ts  issues/PRs with no labels, one repo or org-wide
    report_security_alerts.ts  open Dependabot/CodeQL/secret alerts, one repo or org-wide
    report_release_prs.ts  open release PRs + whether each has its changelog file
    report_dependents.ts  repos that declare an npm package, with range, resolved version and flow tier
    report_custom_properties.ts  custom property values for one repo or every repo in an org
    report_alert_status.ts  where each open Dependabot alert's fix stands (lockfiles + PRs)
    report_release_changes.ts  the PRs a release ships, grouped, with net package/dependency deltas
    lockfile.ts          npm / pnpm / yarn lockfile readers shared by the report verbs
    report_ci_status.ts  tiered CI status for a PR or every open PR in a repo
    content_edit_history.ts  edit revisions of an issue, PR or comment (userContentEdits)
    rest-client.ts       shared rate-limit-floor + call-budget REST helpers
    issue_labels.ts      add/remove/swap/set labels on an issue or PR (write PAT)
    npm_scaffold.ts      create an npm package + its trusted publisher (npm token + user OTP)
    npm-registry.ts      the npm registry requests npm_scaffold makes
    npm-tarball.ts       minimal npm tarball builder for the placeholder
    review_thread.ts     resolve/reply PR review threads (write PAT)
    minimize_comment.ts  hide or show a comment (write PAT)
    delete_branch.ts     delete a branch, refusing flow branches and open-PR heads/bases (write PAT, gated)
    dismiss_alert.ts     dismiss or reopen a code scanning, Dependabot or secret scanning alert (write PAT, gated)
    ghcr_push.ts         ghcr_push / ghcr_push_status / ghcr_tags (GHCR classic PAT)
    ghcr/                config policy, tar + image-archive reader, OCI registry client, push, job queue
    link_issue.ts         addClosingIssueReference (App token) — DEFERRED, not wired in
deploy/
  install.sh        install from a checkout — set up node if missing, build as the checkout's owner, run the installer
  gh-broker.service systemd unit (hardened)
  README.md         prerequisites + PAT scopes + install/upgrade/wiring
docs/
  TOOLS.md                reference for every custom/augmented tool, with real examples
  deploy-architecture.md  config merge, secret store, node handling, installer flow
  agent-user-model.md     the agent-as-separate-user isolation model (example setup)
  changelog/              per-version release notes
config.example.json  shipped generic defaults (socket, upstream, tools allowlist)
config.sample.json   a full config with placeholder values, for reference only
```

---

## 📚 Documentation

- **[Tools Reference](docs/TOOLS.md)** — every custom and augmented tool: `report_unlabeled`, `report_security_alerts`, `report_alert_status`, `report_release_prs`, `report_release_changes`, `report_dependents`, `report_custom_properties`, `report_ci_status`, `content_edit_history`, the `pull_request_read` and `list_pull_requests` `ciVerbosity` extensions, `issue_labels`, `npm_scaffold`, `resolve_review_thread`/`reply_review_thread`, `minimize_comment`, `delete_branch`, `dismiss_alert`, `ghcr_push`/`ghcr_push_status`/`ghcr_tags`, `otp_status`, the OTP gate and the deny list, and how to add a new one
- **[Agent-as-Separate-User Model](docs/agent-user-model.md)** — the isolation model behind "use ≠ possession": users, groups, filesystem permissions, verified against a real host
- **[Deploy Architecture](docs/deploy-architecture.md)** — config merge, secret store backends, node handling, the installer's full flow
- **[Repo Scrub](docs/scrub.md)** — move a repository to a new name without losing issue numbers, threads or settings: the config block, the scrub PAT's permissions, the root commands, and the user's part in the loop
- **[Install Guide](deploy/README.md)** — prerequisites, PAT scopes, install/upgrade command, flags
- **[Changelog](docs/changelog/)** — per-version release notes

[![CodeFactor]][codefactor_url] [![OpenSSF Scorecard]][ossf_scorecard_url] [![npms.io score]][npms_url] [![npm unpacked size]][npm_size_url] [![Repo size]][repo_size_url]

---

## 🤝 Contributing

Bug reports and pull requests are welcome on [GitHub](https://github.com/CLDMV/gh-broker/issues). Pull requests target the `next` branch; releases ship from `next` to `master`. Run `npm run build:ci` and `npm run ci:coverage` before opening one; coverage is held at 100%.

[![Contributors]][contributors_url] [![Sponsor shinrai]][sponsor_url]

---

## 🔗 Links

- **npm**: [@cldmv/gh-broker](https://www.npmjs.com/package/@cldmv/gh-broker)
- **GitHub**: [CLDMV/gh-broker](https://github.com/CLDMV/gh-broker)
- **Issues**: [GitHub Issues](https://github.com/CLDMV/gh-broker/issues)
- **Changelog**: [docs/changelog/](https://github.com/CLDMV/gh-broker/tree/master/docs/changelog/)
- **Releases**: [GitHub Releases](https://github.com/CLDMV/gh-broker/releases)

---

## 📄 License

[![GitHub license]][github_license_url] [![npm license]][npm_license_url]

Apache-2.0 © Shinrai / CLDMV. See [LICENSE](https://github.com/CLDMV/gh-broker/blob/master/LICENSE) for the full text.

<!-- Badge definitions -->
<!-- [github release]: https://img.shields.io/github/v/release/CLDMV/gh-broker?style=for-the-badge&logo=github&logoColor=white&labelColor=181717 -->
<!-- [github_release_url]: https://github.com/CLDMV/gh-broker/releases -->
<!-- [release date]: https://img.shields.io/github/release-date/CLDMV/gh-broker?style=for-the-badge&logo=github&logoColor=white&labelColor=181717 -->
<!-- [release_date_url]: https://github.com/CLDMV/gh-broker/releases -->

[npm version]: https://img.shields.io/npm/v/%40cldmv%2Fgh-broker.svg?style=for-the-badge&logo=npm&logoColor=white&labelColor=CB3837
[npm_version_url]: https://www.npmjs.com/package/@cldmv/gh-broker
[npm downloads]: https://img.shields.io/npm/dm/%40cldmv%2Fgh-broker.svg?style=for-the-badge&logo=npm&logoColor=white&labelColor=CB3837
[npm_downloads_url]: https://www.npmjs.com/package/@cldmv/gh-broker
[github downloads]: https://img.shields.io/github/downloads/CLDMV/gh-broker/total?style=for-the-badge&logo=github&logoColor=white&labelColor=181717
[github_downloads_url]: https://github.com/CLDMV/gh-broker/releases
[last commit]: https://img.shields.io/github/last-commit/CLDMV/gh-broker?style=for-the-badge&logo=github&logoColor=white&labelColor=181717
[last_commit_url]: https://github.com/CLDMV/gh-broker/commits
[npm last update]: https://img.shields.io/npm/last-update/%40cldmv%2Fgh-broker?style=for-the-badge&logo=npm&logoColor=white&labelColor=CB3837
[npm_last_update_url]: https://www.npmjs.com/package/@cldmv/gh-broker
[coverage]: https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FCLDMV%2Fgh-broker%2Fbadges%2Fcoverage.json&style=for-the-badge&logo=vitest&logoColor=white
[coverage_url]: https://github.com/CLDMV/gh-broker/blob/badges/coverage.json
[contributors]: https://img.shields.io/github/contributors/CLDMV/gh-broker.svg?style=for-the-badge&logo=github&logoColor=white&labelColor=181717
[contributors_url]: https://github.com/CLDMV/gh-broker/graphs/contributors
[sponsor shinrai]: https://img.shields.io/github/sponsors/shinrai?style=for-the-badge&logo=githubsponsors&logoColor=white&labelColor=EA4AAA&label=Sponsor
[sponsor_url]: https://github.com/sponsors/shinrai
[codefactor]: https://img.shields.io/codefactor/grade/github/CLDMV/gh-broker?style=for-the-badge&logo=codefactor&logoColor=white&labelColor=F44A6A
[codefactor_url]: https://www.codefactor.io/repository/github/cldmv/gh-broker
[openssf scorecard]: https://img.shields.io/ossf-scorecard/github.com/CLDMV/gh-broker?style=for-the-badge&label=OpenSSF%20Scorecard
[ossf_scorecard_url]: https://scorecard.dev/viewer/?uri=github.com/CLDMV/gh-broker
[npms.io score]: https://img.shields.io/npms-io/final-score/%40cldmv%2Fgh-broker?style=for-the-badge&logo=npms&logoColor=white&labelColor=0B5D57
[npms_url]: https://npms.io/search?q=%40cldmv%2Fgh-broker
[npm unpacked size]: https://img.shields.io/npm/unpacked-size/%40cldmv%2Fgh-broker.svg?style=for-the-badge&logo=npm&logoColor=white&labelColor=CB3837
[npm_size_url]: https://www.npmjs.com/package/@cldmv/gh-broker
[repo size]: https://img.shields.io/github/repo-size/CLDMV/gh-broker?style=for-the-badge&logo=github&logoColor=white&labelColor=181717
[repo_size_url]: https://github.com/CLDMV/gh-broker
[npm license]: https://img.shields.io/npm/l/%40cldmv%2Fgh-broker.svg?style=for-the-badge&logo=npm&logoColor=white&labelColor=CB3837
[npm_license_url]: https://www.npmjs.com/package/@cldmv/gh-broker
[github license]: https://img.shields.io/github/license/CLDMV/gh-broker.svg?style=for-the-badge&logo=github&logoColor=white&labelColor=181717
[github_license_url]: https://github.com/CLDMV/gh-broker/blob/master/LICENSE
