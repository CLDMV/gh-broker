# Repo scrub

`scrub` is one tool the broker exposes to a short list of agents. It moves one repository to a new org (or a new account) without losing issue numbers, comment threads, labels, milestones, pins, locks or repo settings — by transferring every issue to a private holding repository, deleting the original, recreating it under the new name, and moving everything back. The agent drives it; the broker holds the pen on every destructive step; the user approves each destructive step with a one-time code, given for one repository or for a [named list of them](#approving-a-list-of-repositories).

This page is the operator's and the user's guide. It covers what scrub does, how to configure and authorize it, the root commands, and the user's part in the loop. There is one scrub chain at a time, and it follows one repository from start to finish.

---

## What scrub does

A scrub chain runs through fixed phases:

1. **open → snapshotted** — the agent calls `reserve`, the user gives one code, and the broker reads and records everything it is about to destroy (the _destruction set_: forks, PRs, discussions, wiki, projects, releases and their assets, packages, Pages, Actions artifacts, security advisories, and the counts of repo/environment/Dependabot/Codespaces secrets whose values are lost for good, deploy keys, stars, watchers). The session opens with that acknowledgement on record.
2. **moved-out** — the broker transfers every issue to the holding repository, one call at a time, pacing each write. Each transfer is recorded by the issue's node id with its original number before the call runs.
3. **deleted** — the user gives one code, the broker re-checks the live repository by id (nothing grew, nothing moved), and deletes it.
4. **created** — the broker recreates the repository under the target name, with Actions, discussions and Dependabot off so nothing can run while the move is in progress, and takes the **holding lock** so no other broker call can touch holding until the chain finishes.
5. **walked** — every issue moves back to the recreated repo by `issue_rebuild` or `issue_transfer_back`, landing on its original number. Anything the rebuild can't reproduce exactly (a leak in the body, a PR, a foreign issue) halts the chain instead of improvising.
6. **restored → actions-on** — labels, milestones, custom properties, variables, environments (wait timer, reviewers, branch policies), webhooks, collaborators, teams, merge settings, metadata, features and the default branch go back from the snapshot; the org secrets and variables that had the old repo selected are re-granted per item; the onboarding workflow is dispatched; and only then do Actions come back on.
7. **finished** — `finish` refuses until every moved-out issue is accounted for, no placeholder remains, every restore item is applied or root-waived, the secret re-grants ran, and the onboarding run concluded success.

Three rules hold the whole thing together:

- **Values are never restored.** Repo, environment and Dependabot secret _values_, webhook secrets and deploy keys are never moved — `manual.md` lists what must be re-entered by hand.
- **The archive is the backstop.** Every issue is archived (title, body, comments, labels, state, timestamps) before its original is deleted from holding, so a crash mid-move loses nothing.
- **The user approves each irreversible step.** `session_open` (the snapshot acknowledgement), `repo_delete` and `npm_ack` each need a single-use code from the **SCRUB** authenticator entry, and each code is bound to one reservation the user can see in the transcript. A reservation covers one repository, or one step for a [list of repositories](#approving-a-list-of-repositories).

While a chain is unfinished, the broker refuses every _other_ tool's writes that touch the chain's repo or the holding repo — no issue edits, no repository forks, no Actions triggers, no forks _of_ the chain's name. The guard lifts when the chain finishes.

---

## Configuration

Add a `scrub` block to the broker's `config.json`. (`config.example.json` is plain JSON, so it cannot carry a commented-out example — the block is simply absent until a real install adds it.) Every field:

```jsonc
"scrub": {
	// The agent users (their Claude Code session users) that see the scrub tool. Everyone
	// else never sees it in tools/list and cannot call it.
	"agents": ["your-agent"],
	// REQUIRED. A dedicated fine-grained PAT, stored like every other credential (a
	// "cred:" reference into the secrets backend). The scrub's GitHub calls run on this
	// PAT and no other — its powers stay off the PAT the other tools use.
	"credential": "cred:example-org-scrub-pat",
	// REQUIRED. A SECOND TOTP seed, separate from the main one, for the scrub's
	// single-use codes. Generate it with `sudo gh-broker otp setup --scrub`.
	"otpSeed": "cred:example-org-scrub-otp-seed",
	// The private repository issues are transferred into while the original is deleted.
	"holdingRepo": "example-org/example-holding",
	// Repositories the scrub refuses to touch (and the holding repo is always one).
	"protectedRepos": ["example-org/example-infra", "example-org/example-holding"],
	// Write pacing and budgets: one write every `pacingSeconds`, at most `hourlyWriteCap`
	// writes per hour, sessions sized from the budgets with `marginPercent` slack,
	// clamped to [minSeconds, maxSeconds], at most `maxOps` operations per chain,
	// reservations held for `reservationSeconds`, and a `cooldownSeconds` slot cooldown
	// that starts after every lapse, void, consume and cancel (no new reservation can
	// exist while a code generated for the old one could still be valid).
	"pacingSeconds": 2,
	"hourlyWriteCap": 500,
	"marginPercent": 25,
	"minSeconds": 900,
	"maxSeconds": 21600,
	"maxOps": 10000,
	"reservationSeconds": 900,
	"cooldownSeconds": 120,
	// Batch approvals: the most repositories one list may name (at most 50), and how long
	// an approved list can be used, in seconds (at most 172800, 48 hours).
	"batchMaxRepos": 25,
	"batchGrantSeconds": 86400,
	"onboardingAllowanceSeconds": 1800,
	// ↑ how long the dispatched onboarding run may take before the chain treats it as
	// failed and the access-granting restores stay locked.
	// The workflows scrub dispatches at fixed points. `repoInput` names the dispatch
	// input that must carry the session repo's name; the input allowlist is the values
	// the workflow accepts. One entry per workflow; `<session>` means the chain's own
	// repo rather than a fixed one.
	"dispatch": [
		{
			"repo": "example-org/example-infra",
			"workflow": "org-onboarding.yml",
			"phase": "walked",
			"repoInput": "repos",
			"inputs": { "dry_run": ["true", "false"] }
		}
	]
}
```

Config validation refuses an empty `agents` list, a missing `credential` or `otpSeed`, a `dispatch` entry without an input allowlist, and an `otp` key inside the scrub tool's rule in `tools` (the scrub codes are gated by the SCRUB seed configured here, not by the tool rule's otp settings). With no `scrub` block the broker simply doesn't expose the tool.

### The scrub PAT's permissions

Create the PAT as a fine-grained PAT with **All repositories** access, and give it:

**Repository permissions, read and write**

- **Actions:** artifact counts, reading environments and their branch policies, and the workflow dispatches and their results
- **Administration:** delete, create and edit the repo, its Actions permissions, its environments' protection rules and branch policies, its collaborators and teams, and its deploy key list
- **Codespaces secrets:** counted for what a delete loses. GitHub offers no read-only level for it.
- **Contents:** issue transfers, the lock marker in the holding repo, the release list, commit checks and the root `package.json`
- **Custom properties:** saved and put back
- **Environments:** environment variables, and counting environment secrets
- **Issues:** transfers, rebuilds, comments, locks and deletes
- **Variables:** saved and put back
- **Webhooks:** saved and recreated, without their secrets

**Repository permissions, read-only**, all for listing what a delete loses

- **Dependabot secrets**
- **Discussions**
- **Pull requests**
- **Repository security advisories**
- **Secrets:** the Actions secrets

**Organization permissions**

- **Dependabot secrets**, **Secrets** and **Variables**, read and write: which repos each one is shared with
- **Administration**, read-only: the organization's Actions settings
- **Issue Types**, read-only: putting an issue's type back
- **Members**, read-only: restoring team access

**Contents has to be read and write for issue transfers.** GitHub doesn't document this. With Contents read-only, a transfer fails with `Resource not accessible by personal access token`, even when Issues and Administration are both read and write.

### Turn on issue deletion

GitHub doesn't let anyone delete issues in an organization's repositories until an owner allows it, and scrub deletes the placeholder issues it creates, and the originals of rebuilt issues left in the holding repo. In the organization's settings, under **Member privileges**, turn on **Issue deletion**. It applies to every repository in the organization: anyone with admin access to one can then delete its issues.

Store it in the secrets backend under the name `scrub.credential` names. The PAT's powers are the scrub's powers; nobody else's tool resolves that credential kind.

### The scrub OTP seed

`sudo gh-broker otp setup --scrub` generates the second TOTP seed and stores it under the name `scrub.otpSeed` names. It prints the entry once; the user adds it to their authenticator as a **SCRUB** entry, separate from the broker's main entry. Codes from the main entry are refused for every scrub action, and vice versa.

---

## Approving a list of repositories

Scrubbing many repositories one at a time takes at least two codes each. A batch reservation covers one step for a named list of repositories with a single code. The per-repository path stays available, and a continuation session always uses it.

1. **`reserve` with `kind: "batch"`** names the step (`open`, `delete` or `npm_ack`), the `scrubId`, the `session`, the `scrubToken` and the `items`. It takes no code. Each item is an `owner` and a `repo`, plus `budgets` for `open` or `packages` for `npm_ack`. If any item fails a check, the whole list is refused and nothing is reserved. The result prints every repository on its own numbered line, ending with `END OF LIST (<N> repos)`.
2. **`batch_approve`** spends the code. The broker first checks every listed repository again. If one has changed, or would now lose more than when the list was reserved, the whole reservation is void. Otherwise it creates a grant: permission to run that one step, once, for each repository on the list.
3. **`batch_draw`** runs the step for one repository, with no code. Every check the per-repository call makes still runs at that moment.

`batch_cancel` drops some or all of the repositories a grant has left.

**Run the repositories one after another.** Scrub's other actions work on whichever chain has a live session, and refuse if there are two. So approve the lists at the start, then draw one repository's `open`, work through that chain to `finish`, and only then draw the next. A `delete` list can be approved before any chain has started, because each repository's phase is checked when it's drawn.

**What a grant can't do.** It covers one step only, so an approved `open` list never allows a delete. Nothing can be added to it and its time can't be extended. It works only on the connection and session that approved it, so a reconnect or a broker restart ends it, and the repositories left need a new approval.

**When a repository fails its draw:**

- **It isn't ready** (it's in the wrong phase, still has issues, or would lose more than was approved): that repository is dropped and its chain is halted. The rest of the list carries on.
- **It isn't the repository that was approved** (it's gone, renamed, or has a different id): the whole grant ends, and that repository's chain is halted.
- **The call comes from another connection or session name:** the whole grant ends. No chain is halted.
- **Another scrub owns the chain, or its recreate isn't confirmed yet:** the whole grant ends, with no new halt.
- **It was already drawn or dropped:** the call is refused and nothing changes. A step that fails after its draw stays drawn, so retrying it needs a per-repository reservation.

---

## The user's part in the loop

The agent does the driving; three things stay with the user:

1. **Check the rendered `reserve` call.** The call's arguments are the user's view: the kind, the repo, and (for a session) the budgets. The broker reads the destruction set itself and shows it in the result — the user's code says "yes, I have read what will be destroyed".
2. **Give ONE code from the SCRUB authenticator entry**, only in reply to the call that asked for it, before the expiry the result shows. Each code is single-use and bound to that one reservation; a code from the main broker entry is refused. For a batch, read the whole numbered list first: one code approves the step for every repository on it, deletes included. If the numbers don't run from 1 to the count in the `END OF LIST` line, don't give a code.
3. **Work the `manual.md` checklist** after the chain finishes (see below).

The first lines of a `reserve` result are what survives a collapsed transcript: the kind, the repo, the reservation id, the session name (marked self-reported) and the expiry. Everything else — the full destruction set, the budgets, the phase — follows.

### The manual.md items

The broker writes `manual.md` next to its state file when the snapshot is taken, and keeps appending as the chain runs. The standing items it opens with:

- repo, environment and Dependabot secret **values** are never restored — re-enter them by hand;
- webhook **secrets** are never restored — re-enter them by hand (the hooks themselves are recreated **inactive**; switch each one on only after its secret is back);
- deploy keys are not restored — re-add them by hand;
- the org secrets and variables are re-granted to the recreated repo, but their **values** were never read.

Items appended as the chain runs: an environment whose required reviewers could not be mapped, a webhook that had to be recreated, a rule root had to waive. Everything root waived is listed with its reason. When the list is empty, the move is complete.

---

## Root commands

Every command is `sudo gh-broker scrub <command>`; they run as root and read the 0600 state file the daemon writes.

| Command                                                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reset`                                                             | Move the current state file aside and start fresh, with a cooldown. The last resort when the store is unreadable and the daemon refuses everything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `import <file>`                                                     | Replace the state with a known-good copy (the same move-aside rules as `reset`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `resume <chain> --accept-shift`                                     | Clear a halt the walk took (a rebuilt issue landed on a shifted number) and let the walk continue with the recorded mapping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `resume <chain> --after-squat`                                      | Clear a halt taken because another repo took the chain's name, after the squatter is gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `resume <chain> --after-batch`                                      | Clear a halt a failed batch draw left on a chain. If the repo had changed identity, it must match the chain's record again first. Other halts on the chain stay. The dropped step then needs a new approval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `batch-revoke <grantId>`                                            | End a batch grant now. Steps already run are not undone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `resolve <chain> <record> --adopted <node id> \| --not-transferred` | Settle a transfer record the walk could not resolve by itself. `resolve <chain> claim` clears a wedging number claim.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `show-archive <chain>`                                              | Print the chain's issue archive — the only copy of an issue whose original is gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `show-snapshot <chain>`                                             | Print the chain's snapshot (kinds only, no values) — the checklist the restore works from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `lock-clear <scrubId>`                                              | Clear a holding lock a dead scrub left behind. Refused while the chain still has in-holding transfer records or holding still has live issues.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `retire <chain>`                                                    | Abort a chain for good: the phase goes to `aborted`, the holding issues stay for a later cycle, the guard lifts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `waive <chain> <kind> <item> --reason <text>`                       | Root-only waiver. The agent can waive only a 404/422 the broker itself recorded; a 403, a mapping failure, or an environment whose snapshot held protection rules needs root. Every waive is audited and listed in `manual.md`. When the waive completes the restore it first checks that the scrub credential can be read, and refuses with nothing changed if it can't. If the marker update fails after the save, the message says what was saved; running the same command again finishes it: it updates only the marker, adds a `manual.md` line or audit row an interrupted run lost, and records nothing twice (a different reason on the rerun is not recorded). A rerun leaves a marker that is newer or belongs to another scrub alone, and once the scrub no longer holds the lock it neither writes the marker nor needs the credential. A `SCRUB-LOCK.json` of the wrong shape can't be replaced from here; the message says to fix or delete it by hand |

Status reporting lives in the agent's own `session_status` and `pending` actions — there are no root-side commands for them. `otp_status` carries the scrub's live session counts the same way.

---

## Where the state lives

Next to the OTP state file (`config.otp.statePath`): `scrub-state.json` (the chains, the sessions, the reservation slot, the cooldown), the `archive/` folder (one file per chain, the issue archive), and `manual.md` (the human checklist). All of it is 0600 and owned by the broker's service user; root reads it through `sudo gh-broker scrub …` (the commands run as root and the sudo wrapper grants the access). The agents never read the state directly — they see it through the tool's own status actions.
