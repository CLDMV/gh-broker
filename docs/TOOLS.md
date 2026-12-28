# Tools reference

Every tool the broker advertises falls into one of three categories, set per entry in `config.tools` (`src/types.ts` `ToolRule`) and dispatched accordingly in `router.ts`:

| Category      | Config flag       | What happens                                                                                                                                                                                                                                                                                                                        | Example                                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Proxied**   | (neither flag)    | Forwarded to the hosted GitHub MCP untouched — the advertised schema and response are exactly what the hosted MCP defines (the additions: `issue_write`'s description carries a warning that `labels` replaces the whole set, and `issue_read`'s and `list_issues`'s descriptions warn that text in angle brackets can be missing). | `list_issues`, `pull_request_read` (base behavior)                                                                                                                                                                                                                                                                                                                                     |
| **Custom**    | `"custom": true`  | Handled entirely locally — no call to the hosted MCP at all. The broker builds its own `Octokit` from the resolved PAT and does the work itself (raw REST/GraphQL, or composing several reads).                                                                                                                                     | `report_unlabeled`, `report_security_alerts`, `report_alert_status`, `report_release_prs`, `report_dependents`, `report_release_changes`, `report_ci_status`, `content_edit_history`, `issue_labels`, `npm_scaffold`, `resolve_review_thread`, `reply_review_thread`, `minimize_comment`, `delete_branch`, `dismiss_alert`, `ghcr_push`, `ghcr_push_status`, `ghcr_tags`, `otp_status` |
| **Augmented** | `"augment": true` | Forwarded to the hosted MCP like a plain proxy, then the broker post-processes the result before returning it.                                                                                                                                                                                                                      | `pull_request_read`'s and `list_pull_requests`'s `ciVerbosity` extension, `issue_read`'s `exact` extension                                                                                                                                                                                                                                                                             |

The broker is not obligated to make a proxied tool's advertised schema or response match the hosted MCP's exactly — see the `augment` category above. It presents its own MCP contract to the agent; a tool can extend what the hosted MCP offers.

This document covers the **custom** and **augmented** tools — the ones that don't exist in the hosted MCP at all, or that gh-broker extends beyond what it offers. For everything else, see the hosted GitHub MCP's own tool documentation; gh-broker just routes the credential.

Any tool can additionally be put behind the broker's OTP gate with `"otp": true`; see [OTP gate and `otp_status`](#otp-gate-and-otp_status).

---

## OTP gate and `otp_status`

Some tools should only run after the user has approved them. A tool marked `"otp": true` in `config.tools` (or gated by the built-in default, see [Gated by default](#gated-by-default)) needs a code from the user's authenticator app. The agent can't produce one: it asks the user, and passes the code it's given as the `otp` argument. `"otp": false` turns a default-gated tool off again. Set it on the tool's entry in `/etc/gh-broker/config.json`; `gh-broker install` replaces the tool list with the shipped one on every run but keeps each tool's `otp` and `enabled` settings. Every tool that isn't gated behaves exactly as before.

```json
{ "owner": "cldmv", "repo": "gh-broker", "pullNumber": 12, "otp": "123456" }
```

**Windows.** Each call comes from a known agent user: every registered agent has its own socket (see [Callers](#callers-one-socket-per-agent) below). The first gated call with a valid TOTP code (RFC 6238, SHA1, 6 digits, 30 s step, ±1 step accepted) that is newer than the last accepted one opens a window for that user. For `windowSeconds` (default 300) every gated tool runs for that user when the call carries the same code; the window is fixed, with no renewal. A window only serves the user who opened it: another agent sending the same code is refused. A code can open only one window, ever, for anyone: there is one seed, and the last accepted TOTP step is stored, so a code can't reopen a window after it closes or after a restart. A user can have several windows open at once, one per code. Windows are held in memory, so a restart closes them.

**Refusals.** Nothing runs on a refusal. The answer says which case it was, so the agent can tell the user why it needs another code:

```text
OTP required for <tool>: ask the user for a current code from their authenticator app and pass it as "otp". Nothing was run.
OTP code for <tool> is spent (it, or a newer code, was already used): ask the user for the next code from their authenticator app and pass it as "otp". Nothing was run.
OTP code for <tool> was not accepted (<n> of <maxFailures> bad codes before a lockout of <lockout length>): ask the user for a fresh code from their authenticator app and pass it as "otp". Nothing was run.
```

The first is a missing code (or a non-string one), the second a real code whose time step is already spent (it was used, or a newer one was), and the third a wrong, expired or malformed code. The bad code that starts a lockout says so (`… was not accepted, and that was too many bad codes: OTP is locked for <lockout length>.`), and the one that starts a hard lock names the unlock command. The count is the one `otp_status` already shows the agent.

The `otp` argument is the broker's own: it is removed from the arguments of every call, gated or not, before anything is forwarded upstream or handed to a verb.

**Guessing.** A missing code doesn't count, and neither does a real code whose time step is already spent (reused, or spent by an unlock): it is refused but isn't a guess. Each wrong or expired code does count: after `maxFailures` (default 5) the gated tools are refused for that user for `lockoutSeconds` (default 600) without any code being checked (`OTP is locked for <n> more minute(s) after too many bad codes. Nothing was run.`). After `maxLockouts` (default 3) of those short lockouts in a rolling 24 hours, that user is hard-locked: every tool except `otp_status` is refused for them, ungated ones included, until root clears it. Other agents are not affected.

```text
gh-broker is locked for <user> after repeated bad OTP codes (since <ISO>). Ask the user to run "sudo gh-broker otp unlock <user>" on <host>. Nothing was run.
```

Bad-code counts, short lockouts and hard locks are kept per agent user. A short lockout and a hard lock each get their own audit entry (`otp: "lockout"` with `until`, or `otp: "hard-lock"`), and a call that opens a window logs `otp: "opened"` with the window's `until`. If a bad code can't be saved to the state file (a full disk, say), that user's gated calls are refused until it can, so a restart can't wipe a count that was never written. A code sent as a JSON number is read as six digits (so `12345` is `012345`); any other non-string `otp` is refused without counting as a bad code.

**Setup.** The gate needs `config.otp` and its seed credential (base32, generated and shown once by the installer, stored with the PATs). Without either, every gated tool is hidden and refused with the reason, and the rest of the broker runs normally.

```json
"otp": {
	"seed": "cred:otp-seed",
	"windowSeconds": 300,
	"maxFailures": 5,
	"lockoutSeconds": 600,
	"maxLockouts": 3,
	"statePath": "/var/lib/gh-broker/otp-state.json"
}
```

Only `seed` is required. A gated tool's advertised schema gains a required `otp` string, and its description says it needs a code and how long one lasts.

**State file.** `statePath` holds the last accepted step (global) and, per agent user, the bad-code count, the short lockout, the lockout times of the last 24 hours and the hard lock:

```json
{
	"version": 1,
	"lastAcceptedStep": 0,
	"users": {
		"repo": { "failures": 0, "lockedUntil": null, "lockouts": [], "hardLock": null }
	}
}
```

A user with no entry has nothing recorded, and the broker drops entries that have gone back to all zero/null when it writes. It writes the file atomically (temp file in the same directory, mode 0600, fsync, rename) and re-reads it whenever its inode, mtime or size changes, so `sudo gh-broker otp unlock <user>` applies on the next call. A missing file is a clean state. A file that can't be read or parsed, or has the wrong shape (including a user key that isn't a valid agent name), fails closed: every user counts as hard-locked (the refusal and `otp_status` name `sudo gh-broker otp unlock --all`, the command that rewrites it), and the broker never overwrites it.

**A mark ahead of the clock.** With the host's clock ahead, a used code or an unlock marks every code up to that time as spent. Once the clock is right, both gates refuse each right code until then. When the mark is more than five minutes ahead the refusal says so and names `sudo gh-broker otp status`, which names the key and the command; `otp unlock` prints the same lines, and never lowers a mark. The way back: put the clock right, run `sudo gh-broker otp rotate` (with scrub also `sudo gh-broker otp setup --scrub`) and scan the new keys, then `sudo gh-broker otp unlock --all`, because lockouts from the wrong time end in the future too. Each of the two commands brings its own key's mark back after the restart. A restart that fails leaves the mark as it was. With scrub, end with `sudo gh-broker scrub import <state file> --clock`, which repairs the scrub store's recorded time.

**Audit.** Every audit line carries `user`, the agent the call came from. Gated calls log `otp: "window" | "opened" | "refused" | "locked"`, and hard-locked refusals `otp: "hard-locked"`. Window and opened calls add `window`, an HMAC of the code under a key that exists only in the running process, so lines from one run can be correlated and nothing can be derived from it. Codes and the seed are never logged.

### Gated by default

These need a code unless their entry says `"otp": false`, because each can publish, merge, release or undo something under the user's name:

| Tool                        | Why                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_repository`         | A new repo, private or public.                                                                                                                                                                                                                                                                                                  |
| `fork_repository`           | A new repo in the org.                                                                                                                                                                                                                                                                                                          |
| `merge_pull_request`        | Ships code into the base branch.                                                                                                                                                                                                                                                                                                |
| `pull_request_review_write` | An approval counts toward required reviews.                                                                                                                                                                                                                                                                                     |
| `actions_run_trigger`       | Dispatches a workflow, re-runs or cancels a run. A re-run of a release or publish job releases again; some manual workflows (`v4-bootstrap`, org onboarding) change settings, rulesets, tags and releases. Its `delete_workflow_run_logs` method is refused outright, gated or not: a run's logs are the record of what it did. |
| `label_write`               | Renaming or deleting a repo label changes every issue and PR carrying it, and the release and status workflows match label names exactly.                                                                                                                                                                                       |
| `delete_branch`             | See [`delete_branch`](#delete_branch).                                                                                                                                                                                                                                                                                          |
| `dismiss_alert`             | See [`dismiss_alert`](#dismiss_alert).                                                                                                                                                                                                                                                                                          |

The Copilot coding-agent tools are on this list too, and are also [disabled by default](#disabled-by-default).

Everything else defaults to ungated, including `update_pull_request_branch` (merges the base into the PR branch; GitHub makes that commit, signed by GitHub), `request_copilot_review` and [`minimize_comment`](#minimize_comment).

### Disabled by default

`create_pull_request_with_copilot`, `assign_copilot_to_issue` and `assign_copilot_to_issue_with_intent` ship in the tool list but are off: hidden from the tool list and refused with the reason, like a tool whose integration isn't set up. They hand work to Copilot's coding agent, which then writes code into the repo outside `git`. Turn one on with `"enabled": true` on its entry in `/etc/gh-broker/config.json`; it is then gated by default, like the tools above, and `"otp": false` ungates it. `"enabled": false` turns off any other tool the same way (`otp_status` can't be turned off). Their calls need the account's Copilot coding agent to be available on the repo.

### Never allowed

Some tools are out of scope whatever the config says: file writes (`create_or_update_file`, `push_files`, `delete_file`, and git-data writes of commits, trees, blobs and refs; code changes go through `git`), deleting a repo (`delete_repository`), and repo configuration (rulesets, branch protection, repo settings and visibility, custom properties, Actions variables and secrets, workflow permissions, turning workflows on or off, security and analysis settings, topics, webhooks, deploy keys, collaborators, environments), which org bootstrap manages. Bulk close and locking aren't offered either. No verb is written for any of them and the shipped config lists none, so default-deny already keeps them out. As a backup, `src/denylist.ts` holds their names and name patterns for the same kinds of tool (a write verb plus the subject, in either order, so `get_branch_protection` stays allowed and `repository_rulesets_write` doesn't), and a config that lists one fails to load:

```text
config.tools[12] ("push_files"): never allowed in gh-broker (file writes go through git); remove it from config.tools
```

`"otp": true` doesn't change that.

### `otp_status`

The gate's state for the calling agent user, plus every hard-locked user. Read, `mode: "read"`, `custom: true`, no arguments, no owner or PAT. It is never gated (`"otp": true` on it is a config error) and never blocked by a lock, so a locked-out agent can still tell the user what happened.

```json
{
	"configured": true,
	"user": "repo",
	"gatedTools": [
		"create_repository",
		"fork_repository",
		"merge_pull_request",
		"pull_request_review_write",
		"actions_run_trigger",
		"label_write",
		"delete_branch",
		"dismiss_alert"
	],
	"windowSeconds": 300,
	"openWindows": 1,
	"nextWindowExpiresAt": "2026-11-01T12:05:00.000Z",
	"failures": 0,
	"maxFailures": 5,
	"lockedUntil": null,
	"lockoutsLast24h": 0,
	"maxLockouts": 3,
	"hardLock": null,
	"unlockCommand": "sudo gh-broker otp unlock repo",
	"lockedUsers": [
		{ "user": "your-agent", "since": "2026-11-01T11:00:00.000Z", "lockouts": 3, "unlockCommand": "sudo gh-broker otp unlock your-agent" }
	],
	"host": "broker-host"
}
```

Windows, counts and `hardLock` are the caller's own. `hardLock` is `{ "since", "lockouts" }` while the caller is hard-locked. When the state file is unusable, everyone is locked; the caller's `hardLock` then has `lockouts: 0` and `lockedUsers` lists only the caller, since the file can't say who else there is. It never contains a code, the seed or anything derived from them.

### Callers: one socket per agent

`listen` is `"agents:<dir>"` (the installer sets `"agents:/run/gh-broker/agents"`). An agent user `<user>` is registered when the group `gh-broker-agent-<user>` exists with exactly two members, `gh-broker` and `<user>`; names must match `^[a-z_][a-z0-9_-]{0,15}$`. At start the broker reads `/etc/group`, creates `<dir>` (0755) if needed, and listens on `<dir>/<user>.sock` for each agent, owned by that agent's group with mode 0660, so only that user can connect. Sockets in `<dir>` for agents that are no longer registered are removed. With no agents it logs that and serves nothing. Agents added later take effect on restart (`sudo gh-broker agent add <user>` restarts it). The old shared `unix:` socket is gone; a config still using it fails to load and says to re-run the installer.

---

## Upstream reconnects and write tools

The daemon keeps one MCP session per token with the hosted GitHub MCP. When a proxied call throws, the pool drops that session and retries once on a fresh one, which recovers from an idle session the server has already expired. That retry applies to read-mode tools as is. A write-mode tool (the rule's `mode`, or the manifest's for a tool configured as read) is retried only when the error shows the session was rejected before the tool ran: any HTTP 404 on the request (no tool runs on a 404), or a 400 saying the server isn't initialized or the `Mcp-Session-Id` header is missing. A request timeout, a reset connection, a 5xx or any other HTTP error can happen after the request reached GitHub, so those errors come back to the caller unchanged and the write is never sent twice. After such an error, check GitHub for the result before repeating the call.

---

## `report_unlabeled`

Issues and/or PRs with no labels, for one repo or every non-archived repo an owner has. Read-only, `mode: "read"`.

```json
{
	"owner": "cldmv",
	"repo": "gh-broker",
	"target": "both",
	"state": "open"
}
```

| Param           | Type                                | Default             | Notes                                                                                                                                                                  |
| --------------- | ----------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`         | string                              | — (required)        | Selects the read credential.                                                                                                                                           |
| `repo`          | string                              | —                   | Omit to scan every non-archived repo visible to this owner's read PAT (enumerated via `GET /orgs/{owner}/repos`, falling back to `GET /users/{owner}/repos` on a 404). |
| `target`        | `"issues"` \| `"pulls"` \| `"both"` | `"both"`            |                                                                                                                                                                        |
| `state`         | `"open"` \| `"closed"` \| `"all"`   | `"open"`            |                                                                                                                                                                        |
| `includeDrafts` | boolean                             | `false`             | A draft PR with no labels isn't triage-ready by default; include it explicitly if wanted.                                                                              |
| `maxRepos`      | number                              | 50 (hard cap 200)   | Only relevant when `repo` is omitted.                                                                                                                                  |
| `perRepoLimit`  | number                              | 200 (hard cap 1000) | Items scanned per repo, per resource type.                                                                                                                             |
| `maxApiCalls`   | number                              | 250 (hard cap 1000) | Hard ceiling on total REST calls for one invocation, regardless of the two caps above.                                                                                 |

Real example — `CLDMV/gh-broker` scanned for unlabeled issues/PRs (`state: "all"`):

```json
{
	"scanned": { "repos": 1, "issues": 4, "pulls": 54 },
	"unlabeled": [
		{
			"repo": "CLDMV/gh-broker",
			"type": "issue",
			"number": 9,
			"title": "Deploy/runtime is Linux + systemd only, despite the app being portable Node",
			"url": "https://github.com/CLDMV/gh-broker/issues/9",
			"createdAt": "2026-08-03T02:04:22Z"
		}
	]
}
```

**Fan-out safety.** Hitting a rate limit or the `maxApiCalls` ceiling mid-scan returns `truncated: true` plus a `truncatedReason` (`"rate-limited"` | `"max-api-calls"` | `"max-repos"`) and whatever was already found, rather than discarding partial results. The rate-limit floor is not a hardcoded number — every response's `x-ratelimit-limit` header is read and the scan backs off at 2% of that token's real limit (floored at an absolute minimum for low-limit tokens), so it's correct regardless of which token type is configured.

---

## `report_security_alerts`

Every open Dependabot, code-scanning (CodeQL) and secret-scanning alert, for one repo or everything an owner has. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"types": ["dependabot", "codeql", "secrets"]
}
```

| Param         | Type                                                 | Default             | Notes                                                                                                                                                                    |
| ------------- | ---------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `owner`       | string                                               | — (required)        | Selects the read credential.                                                                                                                                             |
| `repo`        | string                                               | —                   | Omit to cover every non-archived repo the owner has. When given, only the per-repo endpoints are used.                                                                   |
| `types`       | array of `"dependabot"` \| `"codeql"` \| `"secrets"` | all three           |                                                                                                                                                                          |
| `maxRepos`    | number                                               | 200 (hard cap 500)  | Only relevant to a per-repo sweep (see below).                                                                                                                           |
| `alertLimit`  | number                                               | 500 (hard cap 5000) | Alerts fetched per type in org mode, or per repo per type in a per-repo sweep.                                                                                           |
| `maxApiCalls` | number                                               | 700 (hard cap 3000) | Hard ceiling on total REST calls for one invocation.                                                                                                                     |
| `summaryOnly` | boolean                                              | `false`             | Return only the per-repo roll-up and counts. An org run is about 700 KB with the alert list and a few KB without it; `alertsOmitted` says how many alerts were left out. |
| `minSeverity` | `"critical"` \| `"high"` \| `"medium"` \| `"low"`    | —                   | Keep only alerts at or above this severity. Secret-scanning alerts have no severity and are always kept.                                                                 |
| `repos`       | string[]                                             | —                   | Keep only these repos (names, with or without the owner prefix, case-insensitive).                                                                                       |
| `classify`    | boolean                                              | `false`             | Add each repo's flow tier to its roll-up row. About 3 REST calls per repo that has alerts.                                                                               |

**Org-level first, per-repo as the fallback.** For each requested type the verb asks the org-level endpoint (`/orgs/{owner}/dependabot/alerts`, `/code-scanning/alerts`, `/secret-scanning/alerts`) — a handful of calls for the whole owner. If that endpoint is not available to the token (a user-owned account answers 404, a PAT without org alert access answers 403), that type alone falls back to one call per repo. `scope` in the result says which path each type took, and `disabled` counts the repos where a type is switched off or unreadable (code scanning and secret scanning are off on many repos, and that is a normal answer rather than an error).

**Per-repo roll-up.** Every result carries `byRepo`: one row per repo with at least one alert (after the filters), worst first (criticals, then highs, then total), with `total`, per-type counts (`dependabot`, `codeql`, `secrets`) and `critical` / `high` / `medium` / `low`. With `classify: true` each row also has `tier` and `tierSignals`:

| `tier`      | Meaning                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `v4`        | `.github/workflows/next-release.yml` exists on the default branch, and `next` carries its own work (or there is no `dev` branch).          |
| `dev-trunk` | A v4 repo with a `dev` branch that differs from the default branch while `next` is missing or equal to the default branch (scaffold only). |
| `non-v4`    | No `next-release.yml` on the default branch — even if `next` / `hotfixes` branches exist.                                                  |

The tier is a structural signal, not a verdict. A stale `dev` branch on a repo whose `next` happens to equal `master` right after a release reads as `dev-trunk`; `tierSignals` carries the raw facts (`v4Workflow`, `defaultBranch`, `next`, `dev`, `nextEqualsDefault`, `devDiffersFromDefault`) so a caller can cross-check.

Each alert is normalized to one shape: `repo`, `type`, `number`, `severity`, `summary`, `url`, `createdAt`, plus type-specific fields — Dependabot adds `package`, `ecosystem`, `manifest`, `scope`, `ghsa`, `cve`, `vulnerableRange` and `patchedVersion` (the patched version for the range that actually matches the alert); code scanning adds `rule`, `tool` and `location`; secret scanning adds `secretType` and `validity`. Results are sorted critical-first, then by repo and number. Secret scanning returns metadata only: the secret value GitHub sends back is dropped and never leaves the broker.

```json
{
	"scanned": {},
	"scope": { "dependabot": "org", "codeql": "per-repo", "secrets": "per-repo" },
	"counts": { "dependabot": { "high": 1 }, "codeql": {}, "secrets": {} },
	"alerts": [
		{
			"repo": "CLDMV/gh-broker",
			"type": "dependabot",
			"number": 19,
			"severity": "medium",
			"summary": "…",
			"url": "https://github.com/CLDMV/gh-broker/security/dependabot/19",
			"createdAt": "2026-10-02T20:10:30Z",
			"package": "ip-address",
			"ecosystem": "npm",
			"manifest": "package-lock.json",
			"scope": "runtime",
			"ghsa": "GHSA-j6r3-76f7-8jcv",
			"vulnerableRange": "<= 10.7.0",
			"patchedVersion": "10.7.1"
		}
	],
	"disabled": { "codeql": 140, "secrets": 140 }
}
```

**"Open" is the default-branch view.** An alert's state tracks the default branch, so one already fixed on `next` but not yet released still reads as open until the release lands.

**Fan-out safety** works like `report_unlabeled`'s: hitting `maxRepos`, `alertLimit`, `maxApiCalls` or GitHub's rate limit returns what was found so far with `truncated: true` and a `truncatedReason` (`"max-repos"` | `"max-alerts"` | `"max-api-calls"` | `"rate-limited"`). A type that was never reached is left out of `counts` rather than reported as zero. A permission or feature-disabled `403`/`404` from an alert endpoint is never mistaken for a rate limit — only a `403` that carries a `Retry-After`, an exhausted `x-ratelimit-remaining`, or a rate-limit/abuse message is.

---

## `report_alert_status`

For every open Dependabot alert, where its fix stands. `report_security_alerts` says what is open; this answers what has to happen for each one, which otherwise means reading lockfiles and PR lists by hand. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"repos": ["slothlet", "gh-broker"]
}
```

| Param              | Type                  | Default                | Notes                                                                                                                                                                                                     |
| ------------------ | --------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`            | string                | — (required)           | Selects the read credential.                                                                                                                                                                              |
| `repo`             | string                | —                      | One repo.                                                                                                                                                                                                 |
| `repos`            | string[]              | —                      | Several repos, with or without the owner prefix — for example the `byRepo` names of a `report_security_alerts` run. With neither `repo` nor `repos`, every repo with an open Dependabot alert is covered. |
| `buckets`          | array of bucket names | all                    | List only alerts in these buckets. `summary` and each repo's `counts` still cover every alert.                                                                                                            |
| `maxRepos`         | number                | 200 (hard cap 500)     | Only used when the org-level alert endpoint is unavailable and the verb sweeps repo by repo.                                                                                                              |
| `alertLimit`       | number                | 500 (hard cap 5000)    | Alerts fetched in org mode, or per repo.                                                                                                                                                                  |
| `prLimit`          | number                | 200 (hard cap 1000)    | PRs read per repo, newest first, open and closed.                                                                                                                                                         |
| `maxLockfileBytes` | number                | 10 MB (hard cap 50 MB) | Larger lockfiles are not read; the alert's lockfile state is then `unknown` with reason `too-large`.                                                                                                      |
| `maxApiCalls`      | number                | 400 (hard cap 2000)    | Hard ceiling on total REST calls for one invocation.                                                                                                                                                      |

Each alert gets one `bucket`. They are checked in this order, so the bucket is the furthest the fix has got:

| `bucket`              | Meaning                                                                                                                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `released-still-open` | The default branch's lockfile no longer resolves a vulnerable version (or no longer has the package), yet the alert is open. The fix didn't take: another manifest or directory, or a stale lockfile. |
| `fixed-on-next`       | `next` or `hotfixes` resolves only patched versions and the default branch doesn't. Waiting for a release.                                                                                            |
| `open-pr`             | An open PR bumps the package. A PR against the default branch carries `hotfixRedirect` when the hotfix redirector has opened its `hotfix-redirect/pr-<n>` twin.                                       |
| `closed-unmerged`     | Only closed, unmerged PRs touch the package. Each closed PR carries `supersededBy` when a PR for the same package merged after it was closed.                                                         |
| `no-pr`               | Nothing in flight. Merged PRs that did not clear the alert are still listed in `mergedPrs`.                                                                                                           |

**Lockfiles.** For npm-ecosystem alerts the verb reads the lockfile nearest the alert's `manifest` on the default branch, `next` and `hotfixes` (when they exist). A manifest that is itself a lockfile is read directly; for a `package.json` it looks for `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml` and `yarn.lock` beside it and then in each parent directory up to the root, so a workspace package resolves to the workspace's lockfile. A version counts as vulnerable when it falls inside the alert's `vulnerableRange`, falling back to "below `patchedVersion`" when the range can't be read. Lockfiles are read at the branch's commit SHA and cached, so each one is fetched once per commit: a `next` that equals the default branch costs nothing extra. Files over 1 MB come through the blob API (one extra call). Alerts in other ecosystems get no `lockfile` block and are bucketed from their PRs alone.

Each lockfile state is `fixed`, `vulnerable` or `unknown`, with the `path` read and the `versions` it resolves. An `unknown` state carries a `reason`: `no-lockfile`, `too-large`, `unparsed`, `no-version-info` (the alert has neither a readable range nor a patched version) or `no-branch`.

**PR matching.** A PR counts as a dependency PR when Dependabot opened it, its branch starts with `dependabot/` or `hotfix-redirect/`, or its title reads as a bump (`bump`, `update`, `upgrade`, `deps`). It touches the package when the title names the package as a word, or the body has it as a Markdown link or code span, which is how Dependabot's single and grouped PRs list their packages.

**Dependabot paused hint.** Each repo row has `dependabot.looksPaused`: true when a fixable alert (one with a patched version) is more than 7 days old and no Dependabot PR has been opened since it arrived. `lastPrAt` is the newest Dependabot PR found. It is a hint, not a diagnosis; `prListTruncated` says the PR list hit `prLimit`, in which case an older Dependabot PR may not have been seen.

```json
{
	"scanned": { "repos": 1, "alerts": 2 },
	"scope": "repo",
	"summary": { "released-still-open": 0, "fixed-on-next": 1, "open-pr": 1, "closed-unmerged": 0, "no-pr": 0 },
	"repos": [
		{
			"repo": "cldmv/gh-broker",
			"defaultBranch": "master",
			"branches": { "next": true, "hotfixes": true },
			"dependabot": { "lastPrAt": "2026-10-30T08:00:00Z", "looksPaused": false },
			"prsScanned": 200,
			"prListTruncated": true,
			"counts": { "fixed-on-next": 1, "open-pr": 1 },
			"alerts": [
				{
					"number": 19,
					"url": "https://github.com/CLDMV/gh-broker/security/dependabot/19",
					"severity": "medium",
					"package": "ip-address",
					"ecosystem": "npm",
					"manifest": "package-lock.json",
					"vulnerableRange": "<= 10.7.0",
					"patchedVersion": "10.7.1",
					"createdAt": "2026-10-02T20:10:30Z",
					"bucket": "fixed-on-next",
					"reason": "next resolves ip-address 10.7.1; waiting for a release",
					"lockfile": {
						"default": { "state": "vulnerable", "path": "package-lock.json", "versions": ["10.7.0"] },
						"next": { "state": "fixed", "path": "package-lock.json", "versions": ["10.7.1"] },
						"hotfixes": { "state": "vulnerable", "path": "package-lock.json", "versions": ["10.7.0"] }
					},
					"openPrs": []
				}
			]
		}
	]
}
```

**Fan-out safety** works like the other report verbs: hitting `maxRepos`, `alertLimit`, `maxApiCalls` or GitHub's rate limit returns what was finished with `truncated: true` and a `truncatedReason` (`"max-repos"` | `"max-alerts"` | `"max-api-calls"` | `"rate-limited"`, plus `retryAfterSeconds` when GitHub sent one). A repo is only reported once all of its alerts are classified; repos a cap stopped are listed in `pending`. Per-repo reads count repos where Dependabot alerts are off or unreadable in `disabled`. Each repo costs one repo read, three branch reads, one call per 100 PRs and the lockfile reads.

---

## `report_dependents`

Every non-archived, non-fork repo an owner has that declares an npm package, with the declared range, the version the lockfile resolved and the repo's flow tier. Built for the fleet-update skills (bump a shared package everywhere), which all start by finding its consumers. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"name": "@cldmv/fix-headers",
	"latest": true
}
```

| Param          | Type    | Default                     | Notes                                                                                                                                                                                                                                                                                                 |
| -------------- | ------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`        | string  | — (required)                | Selects the read credential.                                                                                                                                                                                                                                                                          |
| `name`         | string  | — (required)                | npm package name, e.g. `@cldmv/fix-headers`. Anything that is not a valid npm name is rejected before any call is made.                                                                                                                                                                               |
| `latest`       | boolean | `false`                     | Look up the latest published version on the npm registry and set `behind` on each declaration whose resolved version is older. The lookup is unauthenticated and uses `npm.registry` from the broker config when one is set. A failed lookup is reported as `latestError` and does not fail the verb. |
| `classify`     | boolean | `true`                      | Add each dependent repo's flow tier (`v4` / `dev-trunk` / `non-v4`) and `tierSignals`, the same classifier `report_security_alerts` uses. About 3 REST calls per dependent repo; pass `false` to skip them.                                                                                           |
| `devBranches`  | boolean | `true`                      | Also read every `package.json` on each repo's `dev` branch when it differs from the default branch, so dev-trunk repos are found. A `dev` whose root `version` is below the default branch's is skipped as abandoned and listed in `abandonedDev`.                                                    |
| `maxRepos`     | number  | 200 (hard cap 500)          | Repos verified, search candidates and dev branches together.                                                                                                                                                                                                                                          |
| `maxFileBytes` | number  | 5000000 (hard cap 20000000) | Largest `package.json` or lockfile that is read. Bigger files are listed in `unread` with reason `too-large`.                                                                                                                                                                                         |
| `maxApiCalls`  | number  | 600 (hard cap 3000)         | Hard ceiling on total REST calls for one invocation.                                                                                                                                                                                                                                                  |

**How it finds repos.** One org-wide code search (`"<name>" org:<owner> filename:package.json`, up to 10 pages of 100) produces the candidate list. Each candidate repo is then read directly: its repo record (archived and fork repos are skipped and counted), then every matching `package.json` at the default branch. A manifest counts only when the package appears as a key in `dependencies`, `devDependencies` or `peerDependencies`; a repo that merely mentions the name in text lands in `scanned.notDeclared`. Code search is not trusted for completeness: it lags recent commits, only indexes default branches and returns at most 1000 hits, so `discovery.note` says so on every result, and `incomplete_results` / a full result window set `truncated`.

**Dev branches.** Code search never sees a dev-trunk repo, whose real manifests live on `dev`. So a second pass lists every repo with GraphQL (one call per 25 repos, since each repo carries two `package.json` texts; a page GitHub times out on with a 502/503/504 is retried at half the size, down to 5, and then the result is `truncated` with `truncatedReason: "github-timeout"`), keeps the non-archived, non-fork ones whose `dev` branch exists and points at a different commit than the default branch, and reads each of those branches in full: one recursive tree call, then every `package.json` outside `node_modules`, then the lockfile on `dev`. Each entry carries `branch`, so a repo that declares the package on both branches shows up twice, default branch first. `scanned.devBranches` counts the branches read; a tree too big for GitHub to return whole is flagged with `unread: [{ "path": ".", "reason": "tree-truncated" }]`.

A `dev` that has fallen behind a release is abandoned, not a trunk: when its root `package.json` `version` is lower than the default branch's, it is skipped and listed as `abandonedDev: [{ "repo", "devVersion", "defaultVersion" }]`. If either side has no readable version the branch is read as usual. Pass `devBranches: false` to skip the whole pass.

**Workspace members.** A `package.json` below the repo root that declares the package is reported as a declaration of its repo with `member` set to the directory, so an umbrella repo and its children appear in one place:

```json
{
	"package": "@cldmv/fix-headers",
	"latest": "1.5.0",
	"discovery": { "source": "code-search", "devBranches": true, "note": "…" },
	"scanned": { "candidates": 14, "archived": 1, "forks": 0, "missing": 0, "notDeclared": 2, "devBranches": 9 },
	"dependents": [
		{
			"repo": "CLDMV/electron",
			"private": false,
			"defaultBranch": "master",
			"branch": "master",
			"tier": "v4",
			"tierSignals": { "v4Workflow": true, "defaultBranch": "master", "next": true, "dev": false },
			"lockfile": "pnpm-lock.yaml",
			"declarations": [
				{ "path": "package.json", "declared": [{ "field": "devDependencies", "range": "^1.4.0" }], "resolved": "1.4.2", "behind": true },
				{
					"path": "tools/rummage/package.json",
					"member": "tools/rummage",
					"declared": [{ "field": "devDependencies", "range": "^1.5.0" }],
					"resolved": "1.5.0",
					"behind": false
				}
			]
		}
	]
}
```

**Lockfile resolution.** The root `package-lock.json` is tried first, then `pnpm-lock.yaml` (other lockfiles are not read). For npm, a member resolves against its own `node_modules` entry and then the hoisted root one; for pnpm, against that member's `importers:` entry (peer suffixes such as `1.2.3(typescript@5)` are stripped, `link:` entries yield no version). `resolved` is simply absent when there is no lockfile, it does not contain the package, or it was too large or unparseable (`unread` says which). Lockfiles over 1 MB are fetched with the raw media type, since the contents API leaves their body out.

`unread` also lists manifests that could not be read: `missing` (the search is stale), `too-large` or `invalid-json`, plus `tree-truncated` for a dev tree GitHub cut short.

**Fan-out safety** works like the other report verbs: hitting `maxRepos`, `maxApiCalls`, the search window or GitHub's rate limit returns what was verified so far with `truncated: true` and a `truncatedReason` (`"max-results"` | `"incomplete-search"` | `"max-repos"` | `"max-api-calls"` | `"rate-limited"` | `"github-timeout"`, the last when the dev-branch listing kept timing out). Code search has its own small quota (10 requests a minute), so the proactive rate-limit floor is not applied to it; a real 403/429 still stops the run with `rate-limited`.

---

## `report_custom_properties`

The custom property values set on one repo, or on every repo in an org. Use it to check what an org-wide property such as `branch-model` is set to. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"property": "branch-model",
	"value": "v4"
}
```

| Param             | Type   | Default              | Notes                                                                                                                               |
| ----------------- | ------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `owner`           | string | — (required)         | The org. Selects the read credential.                                                                                               |
| `repo`            | string | —                    | One repo (`GET /repos/{owner}/{repo}/properties/values`). Omit to list every repo in the org (`GET /orgs/{org}/properties/values`). |
| `property`        | string | —                    | Keep only repos where this property is set, and report only this property.                                                          |
| `value`           | string | —                    | Needs `property`. Keep only repos where the property has this value; for a multi-select property, where its values include it.      |
| `repositoryQuery` | string | —                    | Org listing only. Passed through as GitHub's `repository_query` (repo search syntax, e.g. `archived:false`).                        |
| `maxRepos`        | number | 1000 (hard cap 5000) | Org listing: stop after this many repos.                                                                                            |
| `maxApiCalls`     | number | 30 (hard cap 100)    | Hard ceiling on REST calls. The org listing costs one call per 100 repos.                                                           |

Returns `{ owner, repo?, repos: [{ repo, properties: { <name>: <value> } }], count }`. A value is a string, an array of strings (multi-select) or `null` (unset). `property` and `value` filter what GitHub returned. The org listing returns `truncated: true` with `truncatedReason` (`max-repos`, `max-api-calls`, `rate-limited`) instead of failing when a cap or the rate limit is hit.

The read PAT needs **Custom properties: Read**: the repository permission for one repo, the organization permission for the org listing. A 403 says which one is missing. Custom properties only exist on org repos; the org listing for a user account fails with a message saying to pass `repo`.

## `report_release_prs`

Every open release PR for an owner (or one repo), and whether each one's per-version changelog file is already on the release branch. Built for mass updates: it tells an agent which repos have a release waiting and which of those still need a changelog written. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"onlyMissing": true
}
```

| Param         | Type    | Default             | Notes                                                                                                                                                                                                                |
| ------------- | ------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`       | string  | — (required)        | Selects the read credential.                                                                                                                                                                                         |
| `repo`        | string  | —                   | Omit to search every repo the owner has.                                                                                                                                                                             |
| `onlyMissing` | boolean | `false`             | List only PRs that are not `ready`. `summary` still counts all of them.                                                                                                                                              |
| `analyze`     | boolean | `false`             | Add an `analysis` block per release PR and a `verdicts` tally. About 5 more REST calls per release PR, so raise `maxApiCalls` for a whole org. With `onlyMissing`, "missing" then means "verdict other than `done`". |
| `maxApiCalls` | number  | 300 (hard cap 1000) | Hard ceiling on total REST calls for one invocation.                                                                                                                                                                 |

A release PR is an open PR carrying the `release` label, which the v4 release automation applies to both the `next → master` and the `hotfixes → master` PR. One search call covers the whole owner; each PR found then costs one call for its head/base and up to two to look for the changelog.

The version is read from the `release: vX.Y.Z - …` title. The changelog is looked up **at the PR's head commit** (not the default branch), because the file lands on `next` before the release PR merges. Both `docs/changelog/v<major>/vX.Y.Z.md` and `docs/changelogs/v<major>/vX.Y.Z.md` are checked. Each PR gets one `status`:

| `status`          | Meaning                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `ready`           | The changelog file exists (`changelogPath` says where).                                      |
| `needs-changelog` | The version is known but no changelog file exists (`checkedPaths` lists what was looked up). |
| `unknown-version` | The title has no `release: vX.Y.Z`, so there is nothing to look up.                          |

```json
{
	"scanned": { "releasePrs": 2 },
	"summary": { "ready": 1, "needsChangelog": 1, "unknownVersion": 0 },
	"releasePrs": [
		{
			"repo": "CLDMV/gh-broker",
			"pull": 91,
			"url": "https://github.com/CLDMV/gh-broker/pull/91",
			"title": "release: v0.4.3 - …",
			"version": "0.4.3",
			"head": "next",
			"base": "master",
			"draft": false,
			"status": "needs-changelog",
			"checkedPaths": ["docs/changelog/v0/v0.4.3.md", "docs/changelogs/v0/v0.4.3.md"]
		}
	]
}
```

**`analyze: true`.** Each release PR gains `analysis`: `openPrs` (everything open against its release branch — `next`, or `hotfixes` — as `doc`, `dependency`, `feature` or `draft`; a doc PR's title version is read), `freshness` when a changelog exists, a `verdict`, and a one-line `reason`.

`freshness.status` compares the changelog with the PRs that actually shipped in the release (read from the release PR's commits, first line of each; docs PRs and the version bump are ignored):

| `freshness.status` | Meaning                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `current`          | The heading carries the release's version and every shipped PR is mentioned.                               |
| `minor-gap`        | Every user-facing PR is mentioned; only `ci` / `chore` / `style` / `test` PRs are not (`missingInternal`). |
| `stale`            | At least one user-facing PR is not mentioned (`missingUserFacing`).                                        |
| `version-drift`    | The changelog's heading names a different version than the release PR's current title.                     |
| `thin`             | Looks like a stub (very short, or no Overview section).                                                    |

`readmeMentionsVersion` reports whether the README's What's New block names the version; it does not change the status.

The `verdict` is the release-docs decision table:

| `verdict`   | When                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `done`      | A changelog exists and is `current` or `minor-gap`.                                                                                       |
| `in-flight` | It needs work and a doc PR is already open against the release branch (`docVersionMismatch` is set if that PR names a different version). |
| `wait`      | It needs work and feature/fix PRs are still open against the release branch.                                                              |
| `gray`      | It needs work and only dependency PRs or drafts are open.                                                                                 |
| `write`     | No changelog exists and nothing is open against the release branch.                                                                       |
| `update`    | A changelog exists but is stale, drifted or thin, and nothing is open against the release branch.                                         |
| `inspect`   | The release PR title has no readable version.                                                                                             |

The release PR's version can change while it is open (more PRs landing on `next` can raise the bump), so a `ready` changelog is only as current as the title it was matched against — re-run the report after `next` changes. Truncation follows the same pattern as the other report verbs; the extra reasons are `"max-results"` (more than one page of release PRs matched — GitHub's search returns 100 per page) and `"incomplete-search"` (GitHub reported the search timed out).

---

## `report_release_changes`

The source material for one release's changelog. `report_release_prs` `analyze` says whether a changelog is needed or stale; this returns what goes in it: the PRs that actually ship, each at the detail level asked for, grouped by changelog section, plus the release's net facts. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"repo": "gh-broker",
	"pull": 139,
	"detail": "titles",
	"skeleton": true
}
```

| Param           | Type                                                 | Default             | Notes                                                                                                                                         |
| --------------- | ---------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`, `repo` | string                                               | — (required)        |                                                                                                                                               |
| `pull`          | number                                               | — (required)        | The release PR (`next → master` or `hotfixes → master`).                                                                                      |
| `detail`        | `"titles"` \| `"summaries"` \| `"files"` \| `"diff"` | `"summaries"`       | Per-PR depth, see below.                                                                                                                      |
| `prs`           | number[]                                             | —                   | Only these PRs get `detail`; every other shipping PR comes back at `titles`. Numbers that aren't in the release are listed in `notInRelease`. |
| `skeleton`      | boolean                                              | `false`             | Also return `skeleton`, a markdown changelog in the per-version template: headings, one `### <title> ([#N](…))` entry per PR, no prose.       |
| `maxBodyChars`  | number                                               | 3000                | Per-PR body cap (`bodyTruncated: true` when cut).                                                                                             |
| `maxFiles`      | number                                               | 50 (hard cap 300)   | Per-PR file-list cap (`filesTruncated: true` when the PR has more).                                                                           |
| `maxPatchChars` | number                                               | 3000                | Per-file patch cap with `detail: "diff"` (`patchTruncated: true` when cut).                                                                   |
| `maxDiffChars`  | number                                               | 60000               | Total patch characters across the whole report. Files past it get `patchSkipped: "max-diff-chars"`.                                           |
| `maxApiCalls`   | number                                               | 300 (hard cap 1000) | Hard ceiling on total REST calls for one invocation.                                                                                          |

| `detail`    | Each PR carries                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `titles`    | `number`, `url`, `title`, `type` (and `scope`), `labels`, `author`, `mergedAt`, `closes`, `additions` / `deletions` / `changedFiles`, `breaking`, `section`, `documented` |
| `summaries` | adds `body`                                                                                                                                                               |
| `files`     | adds `files`: `path`, `status`, `additions`, `deletions`                                                                                                                  |
| `diff`      | adds each file's `patch`. Lockfiles, `dist/` and `types/` get `patchSkipped: "generated"` instead.                                                                        |

A good pattern is one call at `titles` to see the whole release, then a second with `prs` set to the few PRs that need a closer look.

**Which PRs ship.** The list starts from the release PR's commits, reading only the first line of each, with the same extraction `report_release_prs` `analyze` uses: squash commits by their trailing `(#N)`, merge commits by `Merge pull request #N`, branch commits without a number ignored, docs PRs and the version bump dropped. It is then scoped by net change rather than by the commit list, because `next` keeps its pre-squash history when it isn't reset after a release, and already-shipped PRs show up again. These are moved to `excluded`, each with a `reason`:

| `reason`              | Meaning                                                                                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `earlier-release`     | The PR is in the commits of an earlier release PR on the base branch.                                                                                                                                       |
| `earlier-changelog`   | The previous version's changelog names it.                                                                                                                                                                  |
| `reverted` / `revert` | The PR was merged and then reverted inside the same range, so it nets to zero; `pair` names the other half. A revert of something outside the range stays in the list.                                      |
| `not-a-pr`            | The number isn't a pull request. A PR merged with a merge commit brings its branch commits into the range, and one whose subject ends in an issue number, like `(#223)`, looks the same as a squash commit. |

Earlier releases are found from the `release:` commits on the base branch (newest first, up to 5), walking back through any hotfix releases to the most recent full one. The newest is returned as `previousRelease` (`version`, `tag`, `pull`, `sha`, `kind: "full" | "hotfix"`). `tag` is the conventional `v<version>` name; it isn't looked up.

**Hotfixes.** A hotfix release (its PR came from `hotfixes` or `hotfix/*`) newer than the last full release whose commit is not on the release's head branch is listed in `hotfixes`, so its changes aren't missed. A `hotfixes → master` release PR never lists any.

**Per PR.** `closes` holds the same-repo issues the body closes with a closing keyword (`Closes #12`, `fixes owner/repo#12`); links made only in the PR sidebar are not seen. `documented` is `true` when the current version's changelog (looked up at the release PR's head commit, both `docs/changelog/` and `docs/changelogs/`) already mentions the PR, so one call serves a first draft and an update; `changelog.path` says which file was found, or `null`. `breaking` lists the hints found: `!` in the type, `BREAKING CHANGE` in the body, a `semver: major` label. A PR whose fetch was cut off by the budget keeps `fetched: false` and only what its commit title says.

**Grouping.** `groups` maps each section to PR numbers: `breaking`, `features`, `fixes`, `security`, `ciTooling`, `documentation`, `dependencies`, and `ungrouped`. A breaking hint wins, then security (a `security` type or scope, or any label containing "security"). Otherwise the title's type and the labels must agree on one section:

| Section         | Types                                                          | Labels                                                        |
| --------------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| `features`      | `feat`                                                         | `type: feature`, `type: feature request`, `type: enhancement` |
| `fixes`         | `fix`                                                          | `type: bug`                                                   |
| `dependencies`  | `deps`, any `(deps)` / `(deps-dev)` scope, a Dependabot author | `type: dependencies`, `dependencies`                          |
| `ciTooling`     | `ci`, `chore`, `build`, `test`, `style`                        | `type: ci`, `type: config`                                    |
| `documentation` | `docs`                                                         | `type: documentation`, `documentation`                        |

When they disagree (a `chore:` labelled `type: enhancement`), or neither says anything (`refactor`, `perf`, a non-conventional title), the PR goes to `ungrouped` for the author to place.

**`net`.** The release as a whole, base branch against the release PR's head commit:

- `packageJson`: which of `version`, `engines`, `exports`, `bin`, `files`, `publishConfig`, `main`, `type` changed (`changed`), with `version` and `engines` before/after and the `exports` subpaths `added` and `removed`.
- `dependencies`: direct dependencies added, removed or changed per scope (`runtime`, `dev`, `optional`, `peer`), with the ranges and, when `package-lock.json` is readable, the locked versions (`lockedFrom` / `lockedTo`). A dependency whose range is unchanged but whose locked version moved counts as changed. Transitive-only changes are not listed.
- `files`: the release's `changed` / `additions` / `deletions`, and the same totals `excludingGenerated` (lockfiles, `dist/`, `types/`) over up to 300 listed files; `complete: false` when there were more.
- `breakingHints`: a removed `exports` entry or a changed `engines` field.

```json
{
	"repo": "CLDMV/r",
	"pull": 100,
	"version": "1.3.0",
	"head": "next",
	"base": "master",
	"previousRelease": { "version": "1.2.1", "tag": "v1.2.1", "pull": 90, "sha": "…", "kind": "hotfix" },
	"changelog": { "path": null, "checkedPaths": ["docs/changelog/v1/v1.3.0.md", "docs/changelogs/v1/v1.3.0.md"] },
	"prs": [
		{
			"number": 10,
			"url": "https://github.com/CLDMV/r/pull/10",
			"title": "feat: add x",
			"type": "feat",
			"fetched": true,
			"labels": ["type: feature"],
			"author": "Shinrai",
			"mergedAt": "2026-10-30T00:00:00Z",
			"closes": [3],
			"additions": 120,
			"deletions": 4,
			"changedFiles": 6,
			"documented": false,
			"breaking": [],
			"section": "features"
		}
	],
	"groups": {
		"breaking": [],
		"features": [10],
		"fixes": [],
		"security": [],
		"ciTooling": [],
		"documentation": [],
		"dependencies": [],
		"ungrouped": []
	},
	"excluded": [{ "number": 5, "title": "fix: old thing", "reason": "earlier-release" }],
	"hotfixes": [{ "version": "1.2.1", "pull": 90, "title": "release: v1.2.1 - …", "url": "https://github.com/CLDMV/r/pull/90", "sha": "…" }],
	"net": {
		"breakingHints": [],
		"packageJson": { "changed": ["version"], "version": { "from": "1.2.1", "to": "1.3.0" } },
		"dependencies": [
			{ "name": "a", "scope": "runtime", "change": "changed", "from": "^1.0.0", "to": "^1.1.0", "lockedFrom": "1.0.5", "lockedTo": "1.1.2" }
		],
		"files": {
			"changed": 9,
			"additions": 400,
			"deletions": 30,
			"excludingGenerated": { "changed": 7, "additions": 150, "deletions": 20 },
			"complete": true
		}
	}
}
```

**Cost.** About 10 calls of fixed overhead (the release PR, its commits, the base branch's history, each earlier release's PR and commits, the changelog and package files), plus one per shipping PR and one more per PR at `files` or `diff`. Hitting `maxApiCalls` or GitHub's rate limit returns what was gathered so far with `truncated: true` and `truncatedReason` (`"max-api-calls"` | `"rate-limited"`, with `retryAfterSeconds` when GitHub sent one). PRs not yet read stay in the list as `fetched: false`, and `net` is absent if it wasn't reached. Grouping and the skeleton still run over what was read.

---

## `report_ci_status`

CI health for a PR, or every open PR in a repo, at a verbosity the caller chooses. Read-only, `mode: "read"`, `custom: true`.

```json
{
	"owner": "cldmv",
	"repo": "droidsock",
	"pull": 35,
	"verbosity": 3
}
```

| Param           | Type    | Default             | Notes                                                                                        |
| --------------- | ------- | ------------------- | -------------------------------------------------------------------------------------------- |
| `owner`, `repo` | string  | — (required)        |                                                                                              |
| `pull`          | number  | —                   | Omit to scan every open PR in the repo — only PRs with a failure are included in the result. |
| `verbosity`     | `0`-`3` | `0`                 | See tiers below.                                                                             |
| `logLines`      | number  | 200 (hard cap 2000) | Tier-3 only: tail lines per failing job's log.                                               |
| `maxPulls`      | number  | 50 (hard cap 200)   | Only relevant when `pull` is omitted.                                                        |
| `maxApiCalls`   | number  | 250 (hard cap 1000) |                                                                                              |

### Verbosity tiers

| Tier        | Adds                                                                     |
| ----------- | ------------------------------------------------------------------------ |
| 0 (default) | `summary: { passed, failed, pending }` only                              |
| 1           | Which run/job failed: `workflow`, `job`, `runId`, `runUrl`, `conclusion` |
| 2           | + which step in that job failed, with `durationMs`                       |
| 3           | + a tail of the failing job's log (`logTail`)                            |

Detail beyond tier 0 is fetched **only for runs that are actually failing** — a healthy PR costs exactly one API call regardless of the requested verbosity.

**Classification.** A run, job, or step with `status !== "completed"` is `"pending"`. A completed one is `"failed"` unless its `conclusion` is `success`, `neutral`, or `skipped` — those three are the only non-blocking outcomes. Notably, a `cancelled` job (e.g. a matrix sibling killed after another leg failed) counts as **failed**, not skipped, matching how GitHub's own UI treats it as needing attention.

### Real example (tier 3, `CLDMV/droidsock#35`)

A dependency-bump PR with a genuine `npm ERESOLVE` peer-dependency conflict:

```json
{
	"pull": 35,
	"summary": { "passed": 6, "failed": 1, "pending": 0 },
	"failures": [
		{
			"workflow": "🧪 CI Tests & Build",
			"job": "Build & Test (24)",
			"runId": 34787050719,
			"conclusion": "cancelled",
			"steps": [{ "name": "Build and Test", "number": 2, "conclusion": "cancelled", "durationMs": 16000 }]
		},
		{
			"workflow": "🧪 CI Tests & Build",
			"job": "Build & Test (22.12)",
			"runId": 34787050719,
			"conclusion": "failure",
			"steps": [{ "name": "Build and Test", "number": 2, "conclusion": "failure", "durationMs": 8000 }],
			"logTail": "npm error ERESOLVE could not resolve\nnpm error While resolving: @cldmv/slothlet@3.15.1\nnpm error Found: typescript@7.0.2\n…\nnpm error peerOptional typescript@\"^6.0.3\" from @cldmv/slothlet@3.15.1\n…"
		}
	]
}
```

Note the first entry (a `cancelled` matrix leg) has no `logTail` even at tier 3 — the hosted MCP's `get_job_logs` (see below) only has log content for jobs whose conclusion is exactly `"failure"`, not `"cancelled"`. A lookup miss like this yields no `logTail` on that entry, never an error for the whole report.

### Tier 3's log fetch: `get_job_logs`, not a hand-rolled REST call

Tier 3 does not call GitHub's job-logs REST endpoint directly. It calls the hosted MCP's own `get_job_logs` tool (already allowlisted, plain proxied) with `failed_only: true` and the failing run's `run_id` — which returns every failing job's log **in that run** in a single call, already tailed to `logLines`. One call per failing **run**, not per failing job. This is dispatched from `router.ts`'s `makeJobLogsFetcher`, which both `report_ci_status` and the `pull_request_read` augmentation (below) share.

Because this goes through the hosted MCP rather than a direct REST call, it is **not** counted by `report_ci_status`'s own `CallBudget`/rate-limit-floor (that machinery is REST-response-header-based, and an upstream-forwarded MCP call exposes no such headers). This is an accepted gap, not an oversight — the fan-out is already bounded by "one call per actually-failing run," so it can't grow unboundedly regardless.

---

## `content_edit_history`

The edit revisions GitHub keeps for an issue body, a PR body or a comment. REST doesn't expose them; GraphQL does, as `userContentEdits` on every editable item. Use it to scan which revisions still contain some text, and to check afterwards that deleted revisions are really gone. Read-only, `mode: "read"`, `custom: true`, ungated, on the read PAT. GitHub has no mutation that deletes a revision, so there is no write half.

```json
{ "owner": "cldmv", "repo": "gh-broker", "kind": "issue", "number": 287 }
{ "owner": "cldmv", "repo": "gh-broker", "kind": "issue_comment", "commentId": 4511223344 }
{ "owner": "cldmv", "kind": "review_comment", "nodeId": "PRRC_kwDO…" }
{ "owner": "cldmv", "repo": "gh-broker", "items": [{ "kind": "pull", "number": 12 }, { "kind": "issue_comment", "commentId": 4511223344 }] }
```

| Param             | Type   | Default                     | Notes                                                                                                                                                           |
| ----------------- | ------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`           | string | — (required)                | Selects the read credential.                                                                                                                                    |
| `repo`            | string | —                           | Needed with `number` or `commentId`; not with `nodeId`.                                                                                                         |
| `kind`            | string | —                           | `issue`, `pull` (a PR's body), `issue_comment` (issue or PR conversation comment) or `review_comment` (PR review comment).                                      |
| `number`          | number | —                           | Issue or PR number, for `kind` `issue` or `pull`.                                                                                                               |
| `commentId`       | number | —                           | REST comment id, for the comment kinds. Looked up to its node id first, the way `minimize_comment` does.                                                        |
| `nodeId`          | string | —                           | GraphQL node id, for any kind. The node's type must match `kind`, and it must belong to `owner` (and `repo`, when given).                                       |
| `items`           | array  | —                           | Batch form: up to 25 `{ kind, number \| commentId \| nodeId }` entries from the same `owner`/`repo`. Replaces the single-item fields; passing both is an error. |
| `maxDiffChars`    | number | 20000 (hard cap 200000)     | Each revision's `diff` is cut to this length.                                                                                                                   |
| `maxEditsPerItem` | number | 500 (hard cap 5000)         | Revisions read per item.                                                                                                                                        |
| `maxApiCalls`     | number | 100 (hard cap 500)          | REST id lookups plus GraphQL pages, for the whole call.                                                                                                         |
| `maxOutputChars`  | number | 2000000 (hard cap 20000000) | Total `diff` characters for the whole call. The diff that crosses it is cut, and the call stops with `max-output`.                                              |

Pass exactly one of `number`, `commentId` or `nodeId` per item. Inputs are checked strictly; every error is prefixed `content_edit_history:`.

Returns `{ scanned: { items, requested }, results }`. Each result has `kind`, the `number` or `commentId` it was asked with, `nodeId`, `url` (GitHub's own `url` for the item, which carries the `#issuecomment-…` anchor for a comment) and `edits`. Revisions are in GitHub's order, **newest first**; each one is:

```json
{
	"id": "UCE_kwDO…",
	"createdAt": "2026-11-20T18:02:11Z",
	"editedAt": "2026-11-20T18:02:11Z",
	"editor": "shinrai",
	"deletedAt": null,
	"deletedBy": null,
	"diff": "the whole body as of this revision"
}
```

`diff` is the whole body as of that revision, not a patch. It is `null` once a revision has been deleted (`deletedAt` and `deletedBy` are set then), which is what a verify pass looks for. A diff longer than `maxDiffChars` is cut and carries `diffTruncated: true` and `diffLength` (the original length). `editor` and `deletedBy` are logins, or `null` when GitHub has no user for them.

The call shares one budget and the REST verbs' rate-limit floor (the GraphQL `rateLimit` is read on every page). Pages hold 50 revisions, since each one carries a whole body. When the budget, the per-item `maxEditsPerItem` cap, the `maxOutputChars` total or the rate limit is hit, the result comes back with `truncated: true` and `truncatedReason` (`max-api-calls`, `max-edits`, `max-output`, `rate-limited`, plus `retryAfterSeconds` when GitHub sent one) instead of failing. The item that was cut carries the same fields, and in a batch the items after it are not read (`scanned.items` is lower than `requested`). A rate limit that GitHub reports on the last page needed is not a cut: nothing is marked truncated unless an item was cut or left unread. A single item that doesn't exist, whose node is a different kind, or whose node belongs to another repository fails the call with an error. In a batch, that item comes back with an `error` string and the revisions read before the error (`edits: []` when it failed on its first page), and the rest of the batch still runs; a budget or rate-limit stop still ends the batch as described above.

---

## `pull_request_read` + `ciVerbosity` (augmented)

A normal `pull_request_read` call (`method: "get"`) can carry CI status inline by adding `ciVerbosity`:

```json
{
	"owner": "cldmv",
	"repo": "droidsock",
	"pullNumber": 35,
	"method": "get",
	"ciVerbosity": 1
}
```

`ciVerbosity` (0-3, same tiers as `report_ci_status`) and `logLines` are gh-broker's own extension on top of the hosted MCP's real `pull_request_read` schema — they're stripped before the call is forwarded, since the upstream schema doesn't know them. The response comes back with a `ci` field appended, computed from the PR's head sha already present in the forwarded response (no redundant PR lookup):

```json
{
	"number": 35,
	"title": "deps: bump typescript from 6.0.3 to 7.0.2",
	"...": "…every other real pull_request_read field, untouched…",
	"ci": { "pull": 35, "summary": { "passed": 6, "failed": 1, "pending": 0 }, "failures": ["…same shape as report_ci_status…"] }
}
```

**Opt-in only.** Omitting `ciVerbosity` makes this call byte-identical to a plain forward — augmenting every `pull_request_read` by default would add an unrequested API call (and cost) to every ordinary PR read. Only `method: "get"` is augmentable; any other method (`get_diff`, `get_files`, …) forwards untouched even if `ciVerbosity` is present.

**Best-effort.** If the upstream response isn't the JSON-text shape expected — a format gh-broker doesn't control — the original result is returned unmodified rather than thrown. A shape mismatch degrades to "no CI data added," never a broken PR read.

---

## `issue_read` + `exact` (augmented)

GitHub's hosted MCP server cleans titles, bodies and comments on purpose, so text in angle brackets (a title like `gh-broker scrub <command> --help`) can come back without the `<command>` part. The REST API returns the text whole. `issue_read` takes an opt-in `exact` option that reads it from there:

```json
{
	"owner": "cldmv",
	"repo": "gh-broker",
	"issue_number": 352,
	"method": "get",
	"exact": true
}
```

`exact` is gh-broker's own extension and is stripped before the call is forwarded. It needs `"augment": true` on the `issue_read` entry in `config.tools` (the example config sets it), and it applies to two methods:

- `get`: `title` and `body` are replaced by the REST issue's values. The REST issue must carry the same number and `html_url` as the forwarded result, so an issue that moved to another repository can't mix in other text. The cleaned titles nested in the result (`parent.title` and each `closed_by_pull_requests.references[].title`) have no REST value read here, so they are dropped; their number and URL stay.
- `get_comments`: each comment's `body` is replaced by the REST comment's value, matched by comment id, never by position. Every comment is read by its id and must belong to the issue (same `html_url` as the forwarded comment), so the page is exactly the one the plain call returns (the same `page` and `perPage` go to the forwarded call), at the cost of one API call per comment.

Any other method, or a value other than `true` or `false`, is refused before anything is forwarded. If the REST read fails, is rate limited, or any item can't be matched, the call is an error. A forwarded result that is anything other than one text block (structured content, extra blocks) is an error too. Cleaned text is never returned as exact.

**Opt-in only.** Without `exact`, or with `"exact": false`, the call is a plain forward and no extra API call is made. On a broker whose `issue_read` entry has no `"augment": true`, `exact: true` is refused before anything is forwarded, with a message naming that setting. The REST reads use the read credential of the same owner, after the same policy checks as the plain call.

**Exact text is unfiltered.** It can contain hidden characters or instructions written by other people, so treat it as data. The `issue_read` and `list_issues` descriptions also say that text in angle brackets can be missing from titles without `exact`; `list_issues` has no exact form, so use `issue_read` with `exact` when a title matters. Rename history and pull requests are not covered.

---

## `issue_labels`

Edit the labels on one issue or PR, touching only the labels named. Write, `mode: "write"`, `custom: true`, runs on the write PAT (Issues: write).

The hosted MCP's `issue_write` takes `labels` as a **replacement**: every label not in the list is removed. Changing one status label that way silently drops the priority, area and type labels next to it. Reading the set and writing the merged set back has a race, since a label someone else adds between the two calls is lost. `issue_labels` uses GitHub's per-label endpoints instead, so nothing outside the call is touched. The broker also appends a warning to the advertised `issue_write` description pointing here.

```json
{
	"owner": "cldmv",
	"repo": "gh-broker",
	"issue_number": 117,
	"swap": { "prefix": "status: ", "to": "status: implemented" }
}
```

| Param            | Type               | Default      | Notes                                                                                                                                                                                           |
| ---------------- | ------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`          | string             | — (required) | Selects the write credential.                                                                                                                                                                   |
| `repo`           | string             | — (required) |                                                                                                                                                                                                 |
| `issue_number`   | integer            | — (required) | An issue or a pull-request number. PRs use the same endpoints.                                                                                                                                  |
| `add`            | string \| string[] | —            | Append one or more labels (`POST …/issues/{n}/labels`, server-side append). Labels already on the issue are a no-op.                                                                            |
| `remove`         | string \| string[] | —            | Remove one or more labels (`DELETE …/issues/{n}/labels/{name}` each, using the spelling already on the issue). A label the issue doesn't have is skipped: no request, not an error.             |
| `swap`           | `{ prefix, to }`   | —            | Remove every current label whose name starts with `prefix`, then add `to` (one label or several). A `to` label already on the issue is left in place rather than removed and re-added.          |
| `set`            | string \| string[] | —            | Replace the whole set (`PUT …/issues/{n}/labels`). Only as an explicit choice; cannot be combined with `add`, `remove` or `swap`. An empty `set` is refused, so it can never clear every label. |
| `create_missing` | boolean            | `false`      | Create add-side labels that don't exist in the repo instead of refusing the call.                                                                                                               |
| `color`          | string             | `ededed`     | 6-digit hex color (with or without `#`) for labels created by `create_missing`. Anything else is refused.                                                                                       |

`add`, `remove` and `swap` combine freely in one call. Naming the same label on both sides is refused, and a label on the add side is never removed by a `swap` prefix match (it stays put rather than being deleted and re-added).

**Strict arguments.** The handler enforces the schema itself: an unknown key (a typo such as `remvoe`), a non-integer `issue_number`, a non-string `owner`/`repo`, a non-boolean `create_missing`, an empty list or a bad `color` refuses the call before any request. Each list holds at most 100 labels (GitHub's per-issue limit), and so does the add side as a whole.

**Write order and partial failure.** Writes run in this order: create missing labels, one POST for the whole add side, then the DELETEs. Adding before removing means a failure part-way never leaves the issue with fewer labels than it should have; a `swap` whose POST is rate-limited keeps its old status label. If any write fails, the error names what was applied and what was not, and keeps the HTTP status:

```text
issue_labels: failed part-way on cldmv/gh-broker#117: API rate limit exceeded. Applied: nothing. Not applied: added [status: verified]; removed [status: in progress].
```

A failure before the first write (the read of the issue's labels, or a label lookup) is passed through unchanged; nothing was written.

**Unknown labels are refused.** Every name the call would add (`add`, `swap.to`, `set`) is looked up in the repo first. If any is missing and `create_missing` is not set, the call fails with the missing names and **nothing is written**. Names to remove are not checked, since removing an absent label is already a no-op. Matching is case-insensitive, as GitHub's is, and the repo's own spelling is what gets applied.

**Result.** Always the issue's resulting label set, plus what this call changed:

```json
{
	"issue": "cldmv/gh-broker#117",
	"labels": ["type: enhancement", "priority: medium", "status: implemented"],
	"added": ["status: implemented"],
	"removed": ["status: not started"],
	"created": []
}
```

`added` lists only labels this call asked for that were not already there; a label someone else added meanwhile shows in `labels` but not in `added`.

**Calls.** One read of the issue's current labels (which also fails a wrong issue number before anything is written), one lookup per add-side label, one create per missing label with `create_missing`, at most one POST, and one DELETE per label actually on the issue. With the 100-label caps a call makes at most a few hundred requests. `swap` and `remove` work from that first read, so a matching label added by someone else in the moments between that read and the DELETEs is not removed; nothing outside the call is ever affected.

---

## `npm_scaffold`

Create a new npm package and register its GitHub Actions trusted publisher, so the repo's own publish workflow can release it through OIDC from then on. Write, `mode: "write"`, `custom: true`. It needs the optional `npm` integration (set up by the installer, see [deploy/README.md](../deploy/README.md#npm-integration-npm_scaffold)); without it, or while its token is not stored, the broker does not expose the tool at all (it is left out of the tool list, a call is refused like an unlisted tool, and startup logs the reason).

npm only accepts a trusted publisher on a package that already exists, and that first publish needs a human's 2FA. The broker holds an npm granular access token created **without** 2FA bypass, and each call carries a one-time password the user reads from their authenticator, in `npm_otp`. The token alone cannot write anything; the OTP is the human's approval for that one call. Ask the user for each code right before the call that uses it, since codes expire in about 30 seconds.

```json
{ "owner": "cldmv", "repo": "new-thing", "package": "@cldmv/new-thing", "npm_otp": "123456" }
```

A package published from a subfolder, before its `package.json` reaches the default branch:

```json
{
	"owner": "cldmv",
	"repo": "slothlet",
	"package": "@cldmv/slothlet-migrate",
	"path": "packaging/slothlet-migrate/package.json",
	"ref": "next",
	"npm_otp": "123456"
}
```

| Param      | Type   | Default            | Notes                                                                                                                                                                                                                                |
| ---------- | ------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `owner`    | string | — (required)       | A configured owner. Its **read** PAT does the GitHub reads; the verb never writes to GitHub.                                                                                                                                         |
| `repo`     | string | — (required)       | The repo whose `package.json` (see `path`) names the package.                                                                                                                                                                        |
| `package`  | string | — (required)       | Lowercase npm name — scoped, e.g. `@cldmv/new-thing`, under a scope in `config.npm.scopes`, or unscoped, e.g. `example-pkg`, listed in `config.npm.packages`.                                                                        |
| `npm_otp`  | string | — (required)       | 6–8 digit npm one-time password. Never logged or returned. (Named `npm_otp` because `otp` is the broker's own gate code, see [OTP gate](#otp-gate-and-otp_status); a gated `npm_scaffold` call carries both.)                        |
| `workflow` | string | `publish.yml`      | The repo's publish workflow file in `.github/workflows`; the trusted publisher names it.                                                                                                                                             |
| `path`     | string | `package.json`     | Repo-relative path of the `package.json` that names the package, for a package published from a subfolder (e.g. `packaging/thing/package.json`). No leading `/`, no `.` or `..` segments, and the file must be named `package.json`. |
| `ref`      | string | the default branch | Branch to read that `package.json` and the workflow file from, e.g. `next` for a package that only reaches the default branch with its first release. Must be an existing branch of the repo; tags and commit SHAs are refused.      |

**Guardrails, checked before any npm write.**

- The name is allowed by the config: a scoped name under one of `config.npm.scopes`, or an unscoped name listed in `config.npm.packages`. The npm token must cover the approved names — the installer grants it through `--npm-package` (npm's selected-packages grant) or, when npm refuses a selected-packages grant for a name that does not exist yet, through `--npm-packages-all`.
- The repo exists under exactly the owner and name given (a renamed or transferred repo, which GitHub answers with a redirect, is refused), isn't archived, the `package.json` at `path` on `ref` (the root `package.json` on the default branch unless given) names exactly this package and is not `"private": true`, and `.github/workflows/<workflow>` exists on that same branch. A `ref` that isn't a branch of the repo is refused. An unscoped name additionally needs a public repo: unscoped npm packages are always public (npm has no restricted access for them), so a private repo refuses one before anything is written.
- The package does not exist on the registry yet. A package that exists is refused unless it is this verb's own placeholder from an earlier call (every version is a `0.0.0-…`/`0.0.1-…` prerelease marked `scaffoldedBy: "gh-broker"`, or npm's own `0.0.0-stage`, which may be the only version while a staged first publish goes live), which is how an interrupted call resumes. `0.0.0-stage` records no repository, so a package holding only that is guarded by the name and repo checks alone. npm's placeholder is left next to ours by every staged first publish. Every placeholder's recorded repository must be the one in this call. The lookup uses `?write=true`, so it reads the registry's primary copy rather than a possibly stale cache. The verb can never publish a version of a real package.

**What it writes.**

1. **Placeholder publish** (`PUT /<package>`, the request `npm publish` sends). The broker builds the tarball itself, so the agent supplies no files: a `package.json` (name, `0.0.1-placeholder`, the repo's `license` or `UNLICENSED`, repository, homepage, the `scaffoldedBy` marker) and a README pointing at the repo. The broker then reads the package back from the registry and only reports the publish as done once the placeholder is there. npm stages a new package's first publish: it answers `202`, creates the package with its own `0.0.0-stage` version, and makes the real version live by itself shortly after (77 s in one case; nothing needs approving). Either version means the package exists and its trusted publisher can be added, so the call waits up to two minutes, checking every 5 s, for either one. If neither shows, the result is `status: "pending"` with `done: ["publish"]` and `remaining: ["trust"]`, not an error: call again a minute later with a fresh code. A call that finds the package holding only npm's `0.0.0-stage` goes straight to the trust step; it never publishes a second placeholder. Access is `public` for a public repo and `restricted` for a private one — scoped names only, since unscoped packages are always public (which is why a private repo refuses an unscoped name) — the rule the CI publish uses too.
2. **Trusted publisher** (`POST /-/package/<package>/trust`, the request `npm trust github <package> --repo <owner>/<repo> --file <workflow> --allow-publish` sends). Permission `createPackage` is npm's internal name for publish.

**One code per write, so two calls.** npm requires a one-time password for every write, and a code works once. The first call publishes the placeholder and returns `status: "needs_otp"` with `done: ["publish"]` and `remaining: ["trust"]`, without sending the spent code again. Ask the user for the next code (after the authenticator changes) and call again: the publish is skipped, since the placeholder now exists, and the trusted publisher is added. A refused or expired code also returns `needs_otp` with what is left, and when npm answers that the package already has a trusted publisher (HTTP 409), the verb reads the existing configuration: if it is this repo and workflow the call is done, otherwise it fails naming what is configured (and if npm wants another code just to show it, it says so and points at the package's access page).

**Add the trusted publisher close to the first release.** npm expires a trusted publisher that hasn't published anything within 2 days of being added. The expired entry stays listed on the package's access page as "Expired", but it can't be used or edited, only deleted. A trusted publisher that has published once never expires. So make the second call (the trust step) when the release that first publishes the package is about to merge, not when the repo is first set up. Every `done` result says so.

When the existing trusted publisher for this repo and workflow is already expired, the call returns `status: "expired"` with `remaining: ["trust"]` and writes nothing. Delete the entry at `https://www.npmjs.com/package/<package>/access`, then call again with a fresh code. npm doesn't document the trust list's fields, so the verb treats any of these as expired: a `status`/`state` containing "expired", `expired: true`, an `expires_at`/`expiresAt`/`expires` time that has passed, or a `created_at`/`createdAt`/`created` time more than 48 hours ago. The verb only reaches this check while the package holds nothing but placeholders, so no release has used the entry. If the listing carries none of those fields, the call reports `done` and says to check the access page shows the entry as valid.

**Result.**

```json
{
	"status": "done",
	"package": "@cldmv/new-thing",
	"repository": "CLDMV/new-thing",
	"workflow": "publish.yml",
	"access": "public",
	"done": ["trust"],
	"skipped": ["publish"],
	"version": "0.0.1-placeholder",
	"url": "https://www.npmjs.com/package/@cldmv/new-thing",
	"trustId": "…",
	"message": "@cldmv/new-thing exists with a trusted publisher for CLDMV/new-thing (.github/workflows/publish.yml); its next release can publish through OIDC."
}
```

That is the second call's result; `skipped` lists the steps an earlier call already did. Any other registry or GitHub failure fails the call with npm's or GitHub's own message; neither the OTP nor the token ever appears in a result, an error or the audit log.

**Calls.** GitHub: one repo read and two file reads (read PAT). npm: one package lookup, at most one publish and one trust request.

---

## `resolve_review_thread` / `reply_review_thread`

Resolve/unresolve, or reply inside, a pull-request review thread (e.g. addressing a Copilot review comment) — gaps the hosted MCP has no tool for. Both run on the **write** PAT (`Pull requests: write`), via the `resolveReviewThread`/`unresolveReviewThread`/`addPullRequestReviewThreadReply` GraphQL mutations.

```json
{ "owner": "cldmv", "threadId": "PRRT_kwDO…", "resolve": true }
```

`threadId` is the review-thread **node id**, taken verbatim from `pull_request_read`'s `get_review_comments` method (each returned thread carries it as `id`). `resolve_review_thread` defaults to resolving; pass `resolve: false` to unresolve. `reply_review_thread` takes the same `threadId` plus a `body` (Markdown).

---

## `minimize_comment`

Hide a comment on an issue or PR, the way GitHub's "Hide → Resolved" does, or show it again. Meant for folding away bot review comments once they're addressed. Write, `mode: "write"`, `custom: true`, ungated. Runs the `minimizeComment` / `unminimizeComment` GraphQL mutations on the write PAT (`Issues` or `Pull requests: write`).

```json
{ "owner": "cldmv", "commentId": "PRRC_kwDO…" }
{ "owner": "cldmv", "repo": "gh-broker", "commentNumber": 2471, "type": "issue", "classifier": "OUTDATED" }
```

Name the comment by node id (`commentId`), or by REST id (`commentNumber`) with `type` (`issue` for an issue or PR conversation comment, `review` for a PR review comment) and `repo`; the node id is then looked up first. `classifier` defaults to `RESOLVED` (also `OUTDATED`, `DUPLICATE`, `OFF_TOPIC`, `SPAM`, `ABUSE`); `unhide: true` shows the comment again. Returns `{ commentId, isMinimized, minimizedReason }`.

---

## `delete_branch`

Delete one branch. Write, `mode: "write"`, `custom: true`, gated by default. Runs on the write PAT (`Contents: write`).

```json
{ "owner": "cldmv", "repo": "gh-broker", "branch": "feat/otp-gate" }
```

It refuses, before deleting anything, the repo's default branch, the release-flow and bot branches (`master`, `main`, `next`, `hotfixes`, `dev`, `badges`, `gh-pages`), and a branch that is the head or the base of an open PR in the repo, or, in a fork, the head of an open PR into the parent repo or the root of the fork network, since deleting it would close the PR. Rulesets still apply on top. Returns `{ deleted, sha, restore }`, where `restore` is the `git push` that puts the branch back at the same commit.

**Calls.** One repo read, two open-PR lookups (by head and by base, plus one each in the parent and the root for a fork), one ref read, then the delete.

---

## `dismiss_alert`

Dismiss one code scanning, Dependabot or secret scanning alert, or reopen it. Write, `mode: "write"`, `custom: true`, gated by default. Runs on the write PAT (`Code scanning alerts`, `Dependabot alerts` or `Secret scanning alerts: write`).

```json
{ "owner": "cldmv", "repo": "gh-broker", "kind": "dependabot", "alertNumber": 41, "reason": "not_used", "comment": "dev-only transitive" }
```

A dismissal needs a `reason`, spelled the way GitHub's API takes it for that kind:

| `kind`            | Reasons                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------- |
| `code_scanning`   | `false positive`, `won't fix`, `used in tests`                                          |
| `dependabot`      | `fix_started`, `inaccurate`, `no_bandwidth`, `not_used`, `tolerable_risk`               |
| `secret_scanning` | `false_positive`, `wont_fix`, `revoked`, `used_in_tests` (the alert is marked resolved) |

`reopen: true` (no reason) sets the alert back to open. `comment` is optional; on a reopen only secret scanning stores one, so it's refused for the other two kinds. The answer is `{ kind, number, state, reason, url }` and nothing else: a secret scanning alert's API response carries the secret, which is never returned.

---

## `merge_pull_request`

Merge a PR into its base branch. Proxied to the hosted MCP, `mode: "write"`, gated by default, and never resent after a timeout (see [Upstream reconnects and write tools](#upstream-reconnects-and-write-tools)). On a clean run the upstream result comes back unchanged.

**Merge pacing.** In production data, a merge that started within a few seconds of the previous merge on the same account finishing hung ~11 s and came back 502/504, while merges with a gap of 5 s or more never did. A merge therefore waits until at least `config.merge.pacing` (default 8000) milliseconds have passed since the previous `merge_pull_request` for the same owner finished — whatever that one returned. Merges for the same owner that arrive together go through one at a time, in arrival order, each spaced from the previous one's finish; other owners and other tools never wait, and a merge with no recent previous merge doesn't wait either. Pacing is per configured owner — the owner the call names, not the GitHub account behind the PAT — so calls under different configured owners never wait for each other. The wait sits after the OTP check (a call that is waiting has already passed the gate, so waiting never shortens the code's 300 s window) and before the merge call. The lane is released as soon as the merge has landed or failed for good, so the recovery's check-suite poll (below) runs outside it and the next same-owner merge waits only the pacing interval from the merge itself finishing, never the check-suite window. An aborted call stops waiting at once, on the daemon and in a library host alike (the daemon passes the MCP request's cancel signal into the call), without holding up the merges behind it; a merge aborted while it waits in the pacer never reaches GitHub and is audited as an error row. A client disconnect cancels that connection's in-flight calls, a queued merge included. `pacing: 0` turns pacing off.

```json
"merge": {
	"pacing": 8000
}
```

When a merge waited, its audit row says so (`"detail": "paced 6.2 s"` on the success row, `paced 6.2 s; …` before the error detail), so a slow batch is explainable afterwards. The figure is the whole wait, from the call's arrival to its merge starting — time queued behind an earlier same-owner merge included — and a wait under 50 ms records no detail.

**Failure recovery.** GitHub sometimes fails the merge call with a 5xx or a "merge already in progress" error while completing the merge anyway, and then never creates the push event for the merge commit — so no check suite appears on it and no CI runs on the base branch. A thrown timeout or network error from the merge call is recovered the same way. On such a failure the broker does not retry the merge (the one-time approval code was already spent): it polls the PR for up to 60 seconds until it shows `merged: true`, stopping early if the PR is closed unmerged or in a merge conflict, then waits up to another 60 seconds for a check suite on the merge commit. When the merge landed, the answer is a recovered result instead of the error:

```json
{
	"merged": true,
	"merge_commit_sha": "abc123…",
	"recovered": true,
	"push_event": "present",
	"note": "merge call returned 502; the merge completed on GitHub. A check suite is on abc123…; base-branch CI should run."
}
```

`push_event` is `present` when a check suite landed on the merge commit. It is `missing` when no check suite appeared within the window — an observation, not a proof: the push event may be missing, so base-branch CI may not have run (a base branch with no push-triggered checks looks the same). It is `unknown` when the outcome was never observed: the check-suite read couldn't be answered (for example a token without Checks read — the HTTP status is in the `note`), no read ever succeeded through the window, the merge result carried no `merge_commit_sha`, or polling was aborted.

When the PR never merges within the window, the original error comes back with a note that the merge wasn't seen during polling. The other exits return the original error exactly as it was, with no note: a PR that closed unmerged or sits in a merge conflict (the merge will not land without a new, human merge call), a PR that vanished (404 during polling), and a call that was aborted.

---

## `create_repository` / `fork_repository`

Both are proxied and gated by default, with two rules on top. `organization` is required and must be a configured owner: upstream creates the repo in the token owner's personal account when it's left out. Repos are only created in orgs: a configured user-owner passes this check but GitHub then refuses the call, since upstream sends the name to the org endpoint. `organization` also picks the write PAT, so for a fork the PAT is the destination org's, not the source repo owner's, and the audit line adds `source` for the repo that was forked. `create_repository` also needs `private` given as `true` or `false`, so a repo's visibility is never left to a default. These checks run before the OTP gate, so a call that fails them never asks for a code. The advertised schemas mark these fields required.

---

## `ghcr_push`

Push a container image to `ghcr.io/<owner>/<image>:<tag>` from a `docker save` archive, without the agent ever holding a registry credential. Write, `mode: "write"`, `custom: true`. It runs on the owner's **GHCR credential** from `config.ghcr` (a classic PAT with `write:packages`), not on the owner's GitHub PATs: GHCR does not accept fine-grained PATs. The three `ghcr_*` tools are only exposed when `config.ghcr` is present and at least one of its owners' credentials is stored; otherwise they are left out of the tool list, refused like an unlisted tool, and startup logs why.

```sh
# as the agent
docker save your-image:1.4.0 -o /srv/gh-broker/ghcr-drop/your-image-1.4.0.tar
chmod g+r /srv/gh-broker/ghcr-drop/your-image-1.4.0.tar
```

```json
{ "owner": "your-org", "image": "your-image", "tag": "1.4.0", "archive": "your-image-1.4.0.tar" }
```

| Param     | Type   | Default      | Notes                                                                                                                                                       |
| --------- | ------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`   | string | — (required) | Must be configured in `config.ghcr.owners` (registry credential + allowlist), with its credential stored. No `config.owners` entry or GitHub PAT is needed. |
| `image`   | string | — (required) | The name under `ghcr.io/<owner>/`, e.g. `your-image`. Lowercase OCI path syntax. Must match one of `config.ghcr.owners.<owner>.images`.                     |
| `tag`     | string | — (required) | OCI tag grammar: `[A-Za-z0-9_][A-Za-z0-9._-]{0,127}`.                                                                                                       |
| `archive` | string | — (required) | Path to the archive inside `config.ghcr.dropDir`, absolute or relative to it.                                                                               |

The call validates everything, exchanges the PAT for a registry token, checks a protected tag, and then **returns at once** with a job id; the upload itself runs in the background (images are 1–3 GB). Poll [`ghcr_push_status`](#ghcr_push_status).

```json
{
	"owner": "your-org",
	"image": "ghcr.io/your-org/your-image",
	"tag": "1.4.0",
	"archive": "/srv/gh-broker/ghcr-drop/your-image-1.4.0.tar",
	"archiveBytes": 1288490188,
	"format": "oci-layout",
	"job": "4c0f2a8e-61b1-4f3e-9b0e-5d1a7e9b2c11",
	"state": "queued",
	"createdAt": "2026-10-31T18:02:11.412Z"
}
```

**Archive formats.** Both outputs of `docker save` are read: the OCI image layout written by Docker 25+ (`index.json` + `blobs/sha256/…`, also what `docker buildx build --output type=oci` writes) and the older docker-archive (`manifest.json` + `<id>/layer.tar`). An archive must hold exactly one single-platform image; buildx attestation manifests are ignored. Layers that are already gzip- or zstd-compressed are pushed byte-for-byte, and so is the manifest when nothing had to change. Layers stored uncompressed (what `docker save` writes for the classic image store) are gzipped while they upload, and the manifest is then written as an OCI image manifest.

**Push flow.** The OCI distribution API, driven from Node with no docker socket and no extra binaries: for each blob a `HEAD` (skip it when the registry already has it), otherwise `POST` an upload, `PATCH` the bytes, and `PUT` with the digest; then `PUT` the manifest under the tag. To make the `HEAD` check work for layers it compresses, the broker gzips each such layer once to learn its digest before uploading it, so re-pushing an unchanged image uploads nothing. That costs a second pass of CPU, but nothing is buffered in memory or written to disk. An expired registry token mid-push triggers one fresh token exchange.

**Refusals, all before any upload.**

| Check           | Refused when                                                                                                                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arguments       | an unknown key, a missing or mistyped field, an invalid image name or tag                                                                                                                                               |
| Owner           | not in `config.ghcr.owners`                                                                                                                                                                                             |
| Image           | not on the owner's `images` allowlist (`*` matches within one path segment, never across `/`)                                                                                                                           |
| Archive path    | outside `dropDir` (checked on the path text before anything is opened)                                                                                                                                                  |
| Archive file    | a symlink, reached through a symlinked directory that leads outside `dropDir`, a hard link (`nlink > 1`), a FIFO, device or directory, empty, larger than `maxArchiveBytes`, or not readable by the broker              |
| Archive content | not an image archive, several images, an unsupported or foreign layer, a blob that is missing or doesn't match its digest or size                                                                                       |
| Credential      | the token exchange fails (expired PAT, missing `write:packages`)                                                                                                                                                        |
| Release tag     | `protectReleaseTags` is on, the tag looks like `1.2.3` / `v1.2.3`, and it already exists. Checked at submit and again right before the manifest `PUT`, so two queued pushes of the same new release tag can't both land |

**Queue.** Jobs run one at a time in submission order. At most 8 can be queued or running; a ninth push is refused until one finishes. Job state is kept in memory only, so a broker restart forgets every job. A push interrupted that way leaves nothing tagged, because the tag only moves with the final manifest `PUT`.

**Audit.** Two audit lines per push, besides the router's usual one: `queued` (job id, tag, archive path, size, format, layer count) and the outcome (job id, tag, manifest digest, size, blobs uploaded and skipped, archive path, or the error).

**What it can't do.** Talk to any registry but `ghcr.io`, push outside `ghcr.io/<owner>/<allowlisted image>`, delete a package or version, change visibility, or read a file outside the drop directory. The broker can't delete the archive afterwards either (the drop directory belongs to the agent), so clean it up yourself.

---

## `ghcr_push_status`

Progress of a `ghcr_push` job, then its result. Read, `mode: "read"`, `custom: true`. No network call.

```json
{ "owner": "your-org", "job": "4c0f2a8e-61b1-4f3e-9b0e-5d1a7e9b2c11" }
```

Omit `job` to list this owner's recent jobs (the newest 50 finished jobs are kept, plus everything queued or running). A job id from another owner reads as unknown.

```json
{
	"job": "4c0f2a8e-61b1-4f3e-9b0e-5d1a7e9b2c11",
	"state": "succeeded",
	"image": "ghcr.io/your-org/your-image",
	"tag": "1.4.0",
	"progress": { "phase": "done", "layersTotal": 9, "blobsUploaded": 4, "blobsSkipped": 6, "bytesTotal": 431209876, "bytesSent": 118220311 },
	"result": {
		"digest": "sha256:9f2c…",
		"mediaType": "application/vnd.oci.image.manifest.v1+json",
		"size": 431209876,
		"blobsUploaded": 4,
		"blobsSkipped": 6
	}
}
```

`state` is `queued`, `running`, `succeeded` or `failed` (then `error` says why). `progress.phase` moves through `preparing` (computing digests of layers that will be compressed), `uploading`, `manifest` and `done`. `bytesTotal` covers every blob the image references; `bytesSent` counts only what was actually uploaded.

---

## `ghcr_tags`

List the tags of an allowlisted image, e.g. to check a push landed. Read, `mode: "read"`, `custom: true`. Runs on the GHCR credential with a pull-only registry token.

```json
{ "owner": "your-org", "image": "your-image" }
```

```json
{ "image": "ghcr.io/your-org/your-image", "exists": true, "tags": ["1.3.2", "1.4.0", "latest"] }
```

`exists: false` with an empty list means the repository hasn't been pushed yet. The same allowlist as `ghcr_push` applies, so this can't be used to probe other images.

---

## GHCR configuration and threat model

```json
"ghcr": {
	"dropDir": "/srv/gh-broker/ghcr-drop",
	"protectReleaseTags": true,
	"owners": {
		"your-org": { "username": "your-login", "credential": "cred:your-org-packages", "images": ["your-image", "your-image-worker-*"] }
	}
}
```

| Key                     | Default      | Notes                                                                                                                                                                                                                                                                                                                    |
| ----------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dropDir`               | — (required) | Absolute, normalized, at least two levels deep, and not under `/etc`, `/run`, `/home`, `/tmp`, `/root` or other system paths. The unit runs with `ProtectHome=true` and `PrivateTmp=true`, so `/srv` is the natural place. The installer creates it `2750 <agent>:gh-broker`.                                            |
| `protectReleaseTags`    | `true`       | Refuse to overwrite an existing tag matching `^v?\d+\.\d+\.\d+$`.                                                                                                                                                                                                                                                        |
| `maxArchiveBytes`       | 16 GiB       | Largest archive accepted.                                                                                                                                                                                                                                                                                                |
| `owners.<o>.username`   | — (required) | GitHub login the classic PAT belongs to; sent as the Basic-auth user in the token exchange.                                                                                                                                                                                                                              |
| `owners.<o>.credential` | — (required) | `cred:<name>` ref to a classic PAT with `write:packages` only. [Scrub](scrub.md#the-packages-token) reads the owner's packages with it too. The credential itself is optional: while no owner's credential is stored the `ghcr_*` tools are not exposed, and a call for an owner whose credential is missing is refused. |
| `owners.<o>.images`     | — (required) | Allowlist of image names under `ghcr.io/<o>/`. `*` matches `[a-z0-9._-]*` within one segment.                                                                                                                                                                                                                            |

Unknown keys anywhere in the block are refused. The block is operator data, not shipped policy: `config.example.json` carries none of it. Set it with `--ghcr-owner <org> --ghcr-username <login> --ghcr-image <glob>` (plus `--ghcr-drop-dir`, `--ghcr-max-archive-bytes`, `--[no-]protect-release-tags`) or with a `ghcr` block in an installer `--config` file, which is the way to configure several owners. The installer keeps the deployed block on upgrade. See [`deploy/README.md`](../deploy/README.md#configuring-the-install).

**Threat model.** The agent is untrusted with credentials but trusted to decide what to push within the allowlist.

- _Credential exfiltration._ The upload tools send the PAT only in the Basic-auth header of `https://ghcr.io/token`. Scrub also sends it to `https://api.github.com`, through a client that can only ask who the token belongs to, list packages and read one by name. The registry token is sent only to `https://ghcr.io`: every URL the registry returns (upload `Location`, pagination `Link`) is refused unless it is on that origin, and redirects are never followed. The registry host is a constant, not configuration. Every error message passes through a scrubber that replaces both secret values and anything shaped like an auth header or a GitHub token, and registry error bodies are reduced to their `code: message` pairs. Results, audit lines and log lines are built from the same scrubbed strings.
- _Confused-deputy file reads._ The broker can read files the agent can't, including its own credentials. Pushing such a file as a "layer" would put it in a registry the agent can pull from. So the archive path is checked as text first, then opened once with `O_NOFOLLOW | O_NONBLOCK`, and the open descriptor is checked: a regular file with a single link, whose real path (`/proc/self/fd/<n>`) is inside the real drop directory. Every later read is a positional read on that descriptor. Links inside the tar are resolved against the tar's own members only.
- _Reach._ The upload tools push and list only, only allowlisted images of configured owners. Scrub reads every package of the owner, whatever the allowlist says, and names in its approvals those linked to the repo. No delete, no visibility changes. The PAT should carry `write:packages` and nothing else (`write:packages` implies `read:packages`). `delete:packages` must not be granted.
- _Resource abuse._ Archive size, tar member count, JSON member size, layer count and the job queue are all bounded.
- _Release integrity._ With `protectReleaseTags`, a published `1.2.3` can't be replaced, so a compromised agent can't swap a released image. Mutable tags such as `latest` can still move; keep the allowlist tight.

---

## `list_pull_requests` + `ciVerbosity` (augmented)

`list_pull_requests` takes the same opt-in parameters, and adds a `ci` field to every PR in the returned array:

```json
{
	"owner": "cldmv",
	"repo": "droidsock",
	"state": "open",
	"ciVerbosity": 1,
	"maxDetail": 5
}
```

- `ciVerbosity` (0-3) uses the same tiers as `report_ci_status`; `logLines` tunes tier 3's tail length. Both are stripped before the call is forwarded.
- `maxDetail` (default 10, hard cap 50) limits how many PRs, counting from the top of the list, get tier 1-3 detail. Every PR still gets its tier-0 counts, so a long list costs at least one Actions call per PR. A PR past the cap comes back with `"ci": { "pull": 41, "summary": { … }, "truncated": true, "truncatedReason": "max-detail" }`, which means the detail was withheld, not that the PR is healthy.
- The whole list shares one call budget (250 REST calls, hard cap 1000) and the same rate-limit floor as `report_ci_status`. When either runs out, the PR being evaluated and every PR after it get an empty summary with `truncated: true` and `truncatedReason` of `max-api-calls` or `rate-limited` (plus `retryAfterSeconds` when GitHub sent one).
- Head shas come from the forwarded list, so there is no extra PR lookup. Items without a `number` or `head.sha` are returned untouched.

**Opt-in only.** Omitting `ciVerbosity` is a byte-identical forward. If the upstream response isn't a JSON array in a text block, it is returned unmodified.

---

## Extending this: adding a new custom verb or augmented tool

- **Custom verb**: implement in `src/verbs/<name>.ts` (export the function + a `*_SCHEMA` JSON Schema constant), add a `case` in `router.ts`'s `dispatchCustom`, advertise it in `catalog.ts`'s `if (rule.custom)` branch, and add a `{ "name": ..., "mode": ..., "custom": true }` entry to `config.example.json`.
- **Augmented tool**: add a `case` in `router.ts`'s `dispatchAugmented` that forwards via `this.upstream.forward(...)` and post-processes the result, layer the extra schema properties onto the real fetched schema in `catalog.ts` (see the `pull_request_read` branch for the pattern), and mark the allowlist entry `"augment": true` instead of `"custom": true` — the two are mutually exclusive.
- If the new verb needs data another proxied tool already provides (like `report_ci_status`'s tier 3 needing `get_job_logs`), give `dispatchCustom`/`dispatchAugmented` access to `this.upstream` and inject a fetcher function into the verb rather than reimplementing the underlying REST call — see `router.ts`'s `makeJobLogsFetcher` for the pattern.
