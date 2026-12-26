# Repo scrub

`scrub` is one tool the broker exposes to a short list of agents. It deletes one repository of an organization and recreates it in the same organization under the same name, without losing issue numbers, comment threads, labels, milestones, pins, locks or repo settings. Every issue goes to a private holding repository first and comes back afterwards. Repositories under a personal account are planned ([#420](https://github.com/CLDMV/gh-broker/issues/420)) and refused until then. The agent drives it; the broker holds the pen on every destructive step; the user approves each destructive step with a one-time code, given for one repository or for a [named list of them](#approving-a-list-of-repositories).

This page is the operator's and the user's guide. It covers what scrub does, how to configure and authorize it, the root commands, and the user's part in the loop. There is one scrub chain at a time, and it follows one repository from start to finish.

---

## What scrub does

A first open is refused for a repository under a personal account and for one with Issues turned off. An empty issue list counts only while Issues is on: with Issues turned off later, turn it on again and repeat the step.

A first open is also refused for an archived repository, whose issues can't be moved, and for a SHA-256 repository, because scrub can only create a SHA-1 one.

**Immutable releases.** GitHub never lets the tag of an immutable release be used again under the same repository name, so after the delete and recreate that tag can't be pushed, and whoever installs it by tag can't any more. A `reserve` for a first open refuses such a repository and names the first 20 tags and how many there are, unless the call names `accept: ["release.tags"]`. In a batch, each item carries its own `accept`, and one outside `items` is refused. The approval text lists every tag. `release.tags` is the only name there is: another one is refused, and naming it for a repository without immutable releases changes nothing. A release that turns immutable between a reservation and its use counts as the destruction set having grown.

GitHub also retires a tag when only its immutable release was deleted. Scrub can't see that: the release is no longer in the list. If such a tag is still in the repository, it can't be pushed after the recreate.

A continuation is not refused for any of this, because it deletes nothing; its text lists the tags, or says that they couldn't be read. The delete's `reserve` reads the releases again and stops for tags the chain's open didn't have, which need `accept` in that call. It also refuses a SHA-256 repository whose chain was opened by a version that didn't look at the format: abort that chain.

If whether the repository is archived, its object format or a release's immutable mark can't be read, a first open and a delete reserve nothing, and the refusal says what was missing. When that happens at the use of a code, the call fails like any other failed read: `repo_delete` leaves the reservation pending and a draw leaves the item ready, while `session_open` and `batch_approve` void the reservation.

A scrub chain runs through fixed phases:

1. **open → snapshotted** — the agent calls `reserve`, the user gives one code, and the broker reads and records everything it is about to destroy (the _destruction set_: forks, PRs, discussions, wiki, projects, releases and their assets, packages, Pages, Actions artifacts, security advisories, and the counts of repo/environment/Dependabot/Codespaces secrets whose values are lost for good, deploy keys, stars, watchers). The session opens with that acknowledgement on record.
2. **moved-out** — the broker transfers every issue to the holding repository, one call at a time, pacing each write. Each transfer is recorded by the issue's node id with its original number before the call runs.
3. **deleted** — the user gives one code, the broker re-checks the live repository by id (nothing grew, nothing moved), and deletes it.

   "Nothing grew" is judged by the entries as well as the counts. Environment secrets are recorded as `<environment>/<name>`, so a secret that moves between environments counts as growth even when the totals match. If any environment can't be read in full (too many environments, or too many secrets in one), the environment secrets are unknown and the draw is refused with the walk-cap message rather than compared on a partial list. A restart of the broker ends every grant. It doesn't end a reservation, which lapses at its own time (15 minutes after the reserve by default) and still needs a new code to use. So state saved by an older version, which recorded bare secret names, only survives an upgrade in a reservation made just before it. If one turns up, the bare-name check is a backstop: the draw says the destruction set has grown since the reserve and a new reservation is needed. On a `batch_draw` that drops the item and halts the chain, which then needs `resume --after-batch`.

4. **created** — the broker recreates the repository under the same name, with Actions, discussions and Dependabot off so nothing can run while the move is in progress, and takes the **holding lock** so no other broker call can touch holding until the chain finishes.
5. **walked** — every issue moves back to the recreated repo by `issue_rebuild` or `issue_transfer_back`, landing on its original number. Anything the rebuild can't reproduce exactly (a leak in the body, a foreign issue) halts the chain instead of improvising. The number of a pull request gets a notice issue, see below.
6. **restored → actions-on** — labels, milestones, custom properties, variables, environments (wait timer, reviewers, branch policies), webhooks, collaborators, teams, merge settings, metadata, features and the default branch go back from the snapshot; the org secrets and variables that had the old repo selected are re-granted per item; the onboarding workflow is dispatched (the run counts only when the dispatch sends `dry_run` as `"false"`; a dry run, or a dispatch that leaves it out, never does); and only then do Actions come back on.
7. **finished** — `finish` refuses until every moved-out issue is accounted for, no placeholder remains, no notice on a pull request's number is still open, every restore item is applied or waived, the secret re-grants ran or were waived by root, and the onboarding run concluded success.

### Numbers of pull requests

Issues and pull requests share one sequence, and pull requests don't come back. Their numbers are kept with a notice, so an old `#12` still leads somewhere.

- The snapshot lists every pull request by number, and whether it was merged. The list the delete code is checked against replaces those states when the delete is sent, so a pull request merged just before is named as merged. A retake also raises the highest number to fill, for a pull request opened since the session opened.
- The delete reserve reads the list again. It refuses a list that failed or is shorter than GitHub's count, a number the snapshot doesn't have (take `settings_snapshot` again), and a snapshot with no list at all. The same list check runs again before the delete is sent.
- When there are pull requests, the delete reserve also needs `pulls: { saved: 14 }`, in a batch on each item: how many the agent says it saved, equal to GitHub's count. The broker can't check that the files exist or are complete, and keeps no copy of its own. The approval shows the number of notices, and names the pull requests still open so that they can be merged or closed first.
- On such a number `placeholder_create` takes `kind: "pull"`; a plain placeholder is refused there, because it would be deleted and the number lost. The notice is titled `Pull request 12 (text not brought back)` and says only that the number belonged to a pull request, and whether it was merged. No title, name, branch or text of the pull request goes into it. It is then closed, and it stays: `placeholder_delete` refuses it.
- A notice is taken as gone from the repository only when GitHub shows it: it is in another repository, or its number answers 410 or holds another issue. It then gets a `manual.md` line. When the notice just can't be read, the call is refused and spends nothing.
- If the close fails, the walk doesn't complete and `finish` refuses until a further `placeholder_create` with `kind: "pull"` has closed it. That call does only that.
- The call that makes and closes a notice spends one `placeholders` operation, and a later call that only closes it spends one more.
- A chain whose repository was deleted before the broker listed pull requests goes on with plain placeholders.

Every list the broker reads goes through one reader. The list must be at its key (or be the body), its `total_count` a whole number or absent, and every entry named and distinct; a total must equal the number of entries, and a list of several pages without a total is read twice and must agree. After any mismatch only a fresh equal pair of reads counts, three tries in all. A malformed answer, or a list past the walk cap, is unknown at once; a failed request still fails with its status. In the destruction set an unknown field is `null` with its reason recorded, and a reserve over one is refused before any code is asked for, with the field and the reason named. Stars and watchers are shown only and never refuse. The forks the scrub credential cannot see (GitHub's `forks_count` is higher than the list) are shown beside the count and never compared.

The single reads behind the zero-issue gate follow the same rule: an answer that isn't what it should be is an error, never zero, none or "no marker". The issue list must be an array of rows with a number, and when it is empty GitHub's own `issues.totalCount` (a second, independent read) must be zero as well, or the read throws. The pull-request and commit reads, the newest issue number and the repo identity throw on a body that isn't the list or object they expect, and only a 404 means "no such repo". The holding repo's issue count is a lower bound that throws when its first 1,000 entries are all pull requests. An empty holding repo passes the same second read and needs Issues turned on, so while they are off no first open starts and the lock and its marker stay. The `SCRUB-LOCK.json` marker reads as absent only on a 404: a file that isn't a marker is an error. The adoption search throws on a node without an id or number and on a page without `hasNextPage`. A delete whose follow-up read fails is refused and the record stays attempted. Root's `waive` and `retire` only change the state file; the broker brings the marker up to date.

Whoever wants the holding lock is checked against both records, and every refusal names `sudo gh-broker scrub lock-clear <id>`. A marker with no token hash is refused at a batch draw as it is at `session_open`. A marker that carries the token hash of a scrub in the state which no longer holds the lock is called that. A lock taken over a marker of the same token never gets an `acquiredAt` earlier than the marker's.

The state file decides who holds the lock, and `SCRUB-LOCK.json` in the holding repo is a copy of it, kept by one step in the broker. After every action that changes the state, and from a timer that ticks every minute, the broker reads the marker and compares it with what the state wants: the lock's scrub id and token hash, the lock's `acquiredAt` and one `{repo, phase, id}` entry per chain, in the state's order. A missing marker is created, a different one of ours is replaced through its sha (keeping the `user` the marker has), and a marker of ours that no scrub holds any more is deleted once every chain it names is finished or aborted in the state and holding has no issues. A marker of another broker's scrub is never touched. The timer only calls GitHub when the state moved, the last run failed and its wait is over, a lock is held and the last check is 15 minutes old, or 15 minutes have passed since a write. A 409, 422, 404, 5xx or timeout is retried once with a fresh read; after a 401, 403 or 429 the broker waits, and every failed run doubles the wait up to 60 minutes. While the marker is behind, `session_status` and `lock_release` answer with `marker: { state: "behind", why }`; `state: "other"` means another broker's marker stands. In that case `issue_transfer_out` and `holding_labels` are refused before any budget is spent, while moving issues back and abort still work. `scrub import` of a copy that holds the lock says that the marker will now follow that copy. Two cases aren't covered: a broker whose marker create timed out may start moving issues before that create lands on GitHub, so a second broker can see no marker for a moment; and two brokers that run on the same copy of a state file can't be told apart by the marker.

Repo-linked packages are read through GraphQL, 100 a page. Every entry needs a name and a unique id, every page must report the same total, and the number of unique ids must equal that total (a name alone isn't unique: packages of different types can share one). When that doesn't hold, or a page can't be read, the packages count as unknown: the reserve shows them as not yet read and the delete is refused, never treated as unchanged.

The snapshot reads every list the same way, so a short or malformed answer fails the snapshot instead of being recorded. Labels, milestones, webhooks, collaborators, teams, custom properties, variables, environments, branch policies, issues, and the organization's secret, variable and selected-repository lists each need a key (or a bare list), a named entry and, where GitHub sends one, a matching total. Variables are served 30 a page, so a repo with more is walked to the end. A snapshot is refused, with the route and the reason, when any of these fails, when an organization secret or variable has no usable `visibility`, when the repo reports neither an `Organization` nor a `User` owner, when a variable has no value, or when a pinned issue has no number. A milestone needs both its number and its title. An open that hits this fails with its code spent. A single open is repeated with a new reserve, which reads the snapshot again. A batch open's draw that fails after its chain is written has no way out from the agent's side yet: only root can end that chain, with `sudo gh-broker scrub retire <repo>`. A refusal that names one of the repo's own settings (an environment's protection, say) comes back on every open until that setting is fixed on the repo, so fix it first.

An environment's protection is checked before it is recorded, because the restore skips what it can't use and would otherwise bring the environment back with less protection while counting it as applied. The detail must carry at least one of its own fields; `protection_rules` must be a list of rules with a string `type`; a `wait_timer` rule needs a whole-number timer; a `required_reviewers` rule needs at least one reviewer with a `User` or `Team` type and a numeric id; a `branch_policy` rule needs a `deployment_branch_policy`; and that policy, when present, needs both `protected_branches` and `custom_branch_policies` as booleans. A rule of any other type, and `can_admins_bypass`, are kept as they are; the restore can't recreate them, so they belong in the manual checks.

A snapshot carries a format number, stamped by the open. A snapshot with no number, or a lower one, was taken by a reader that could cut a list short without saying so. The delete reserve, single or batch, refuses it before reading anything or asking for a code; the way out is `abort` until the issues are back (they get new numbers), then a new open. `settings_snapshot` keeps the number of the snapshot it replaces and does not repair an old one. A new snapshot never widens what the approval at the open showed: the collaborators, teams, webhooks and org secret and variable names it doesn't take over are listed in the result as `skipped` and in `manual.md`, to add by hand after the restore.

A webhook with no URL is kept in the snapshot. GitHub's schema allows one, it can't be created again, and the restore skips it, so `manual.md` names it by id (`webhook(s) 12, 15 have no URL in the snapshot and are not recreated — check them by hand`) after a single open and after a batch open's draw. The URL of a webhook never goes into `manual.md`.

The restore counts what it has restored against the snapshot, so a snapshot kind that is present but isn't a list of named objects (a `labels` that is an object, a label without a name) is refused instead of being counted as empty: `settings_restore`, `holding_labels`, `restore_waive` and `finish` stop with "the snapshot's labels cannot be read" before anything is spent, and `sudo gh-broker scrub waive` stops the same way. A kind or an inner list that is absent is empty. The check goes through every kind (`actions` aside), not up to the first item still unrestored, so a malformed kind behind an unrestored one is found by the first call. An environment's protection that the restore could not apply whole (`protection_rules` that isn't a list of objects, a `required_reviewers` rule with no list of reviewers, a `wait_timer` that isn't a whole number, a rule without a type, a `branch_policy` rule with no policy, or a `deployment_branch_policy` without both booleans) is unreadable in the same way, by the same rules the snapshot read uses (a reviewer without an id is reported by the restore itself): it would otherwise come back as an environment with no rules, and the gate before Actions goes back on would count it as unprotected. `session_status` shows `restoreComplete: "unreadable"` for such a chain and the usual answer for the others.

A state file with a malformed part is refused as a whole. The daemon's log and `sudo gh-broker scrub import` name the place, such as `scrubs."s-1".chains[0].finishedAt`, and never the value. A field the file doesn't have reads as none. A read that fails once (an I/O error, too many open files) is not such a file: the call is refused with the error code, the log says it once, and the next call reads again. At start it is the same (see **A failed start** below). A call that had already started says that its result was not saved, and that what it sent to GitHub stands. A file the service user may not read is refused like a malformed one, until a restart after the owner is corrected.

**A failed start.** A file that can't be used when the broker starts doesn't switch scrub off: each call is refused while it can't be used, and the first one that can read it ends the grants from before the restart before anything runs. If ending them can't be saved, that call is refused and the next one tries again. A write that fails at start itself (a full disk, a wrong owner) leaves scrub unavailable until the store is fixed and the broker restarted. An id or login check that fails is tried again after 1, 2, 4 and so on up to 60 minutes, and by a refused call once the last check is a minute old; a changed config or credential still needs a restart.

**A state file that is gone.** No state file is a first start only when nothing lies beside it: an empty folder, or none yet. With a moved-aside `scrub-state.json.*.bak` there (a `reset` or `import` that was stopped half way), every scrub call is refused and names the newest one (by the date in its name; a copy made by hand is named only when there is no dated one), and so is `lock-clear`; `import` of it or `reset` both work, and keep its recorded time. A folder that can't be listed is refused too, naming the folder: the service user needs read and search permission on it.

**What `reset` and `import` leave.** When writing the new state fails and there is no state file, the old one is moved back. Both list the unfinished chains the new state doesn't have and the command that brings them back, or say that they can't tell. `import` drops the file's reservation and ends every grant in it that isn't revoked yet.

**One writer at a time.** The broker and root's commands hold `scrub-state.json.lock` while they write the state file, `reset` and `import` for the move of the old file too. While another process holds it, nothing is written and the refusal names that process and the lock file. The broker waits half a second at most, and does nothing else in that time; a command waits five seconds. A lock is taken over only from a process that is gone. When no lock can be made (disk full, no permission, no folder), nothing is written and the refusal says why. A save of what GitHub answered that is refused for a held lock or a changed file reads the state again and is tried once more, with the same checks; what still can't be saved is said, with what GitHub did.

**A recorded time that is wrong.** Put the clock right first: `--clock` takes whatever it says, and with a clock behind, a session that had run out is live again until it is right. The highest time ever seen is kept, so that setting the clock back can't make an old code or an expired grant valid again. After the clock was ahead, `reserve` is refused until it catches up, and says how root repairs it: `sudo gh-broker scrub reset --clock` or `sudo gh-broker scrub import <file> --clock` take the clock's time and print both. `import <the state file itself> --clock` repairs in place and loses no chain. With `import`, sessions opened later than the clock are closed, and a later claim, `finishedAt` or `abortedAt` is set to now. A running broker takes the repaired time over. Both also name keys whose codes are marked as spent ahead of the clock. Without `--clock` the time never goes back.

An issue's archive is written only when the comments read are the ones GitHub counts. The issue's own `comments` is the list's total: a list that comes back shorter or longer is read again (a fresh pair of the issue and its comments, three tries), and then refused with `the original could not be read for the archive (GitHub counts 3 comments on https://github.com/example-org/holding/issues/7 but lists 2) — nothing was written, and the op is refunded`. A comment whose `body` is `null` is archived as empty text; a comment with no numeric `id`, no `body` or a repeated `id` is refused, never skipped. Labels GitHub sends as plain text are kept with the others, and a label with no name, or an issue with no `labels`, is refused like a missing title, and an author that GitHub no longer has (`user: null`) is archived as an empty author. The same strictness applies to the other reads a rebuild depends on: the comment list a rebuilt issue is checked against, the repo variables (30 a page, read to the end, a variable without a name or text value refuses) and the organization's issue types (a type without a name refuses, so a type is never judged missing from a bad list).

The npm provenance check reads the repo's root `package.json` and the public registry, and only an answer that clearly means "no package" counts as `none`: no `package.json` (404), a folder or a submodule at that path, or a manifest with no name. A file with no readable content (over 1 MB), a file that isn't JSON, or one that isn't a JSON object is refused rather than read as `none`. A registry 404 is `none` with a note, shown in brackets after `npm provenance: none` on a batch line and as `detail.npm.note` on a single delete reserve: `@example/pkg is not on the public registry; a private package answers the same`, because a private package answers a registry lookup the same way and so could still have provenance. A 200 whose `name` matches and whose `versions` is an object is read for attestations; a 200 with no `versions` but a `time.unpublished` entry is `none`; every other 200, and every other status, is refused.

**When the delete says packages were attested after the ack.** Reserve a new `npm_ack` that names every package with provenance, give its code, then reserve the delete again. The old acknowledgement stays recorded until the new code is accepted, so a refused, cancelled or expired reservation changes nothing. An acknowledgement that still covers every package is refused as already recorded, and if the registry can't be read, nothing is renewed. If the refusal says the chain is halted, root runs `sudo gh-broker scrub resume <chain> --after-batch` first, and the repository then takes its own reservations, or a new batch.

Three rules hold the whole thing together:

- **Values are never restored.** Repo, environment and Dependabot secret _values_, webhook secrets and deploy keys are never moved — `manual.md` lists what must be re-entered by hand.
- **The archive is the backstop.** Every issue is archived (title, body, comments, labels, state, timestamps) before its original is deleted from holding, so a crash mid-move loses nothing. The archive is written to a temp file, read back and compared with the text just written, and only then renamed over the old archive; it is compared again from its final place. The original issue is deleted from holding only after that second read-back has matched. If the first read-back fails, the previous archive stays in place.
- **The user approves each irreversible step.** `session_open` (the snapshot acknowledgement), `repo_delete` and `npm_ack` each need a single-use code from the **SCRUB** authenticator entry, and each code is bound to one reservation the user can see in the transcript. A reservation covers one repository, or one step for a [list of repositories](#approving-a-list-of-repositories).

While a chain is unfinished, the broker refuses every _other_ tool's writes that touch the chain's repo or the holding repo — no issue edits, no repository forks, no Actions triggers, no forks _of_ the chain's name. The guard lifts when the chain finishes.

---

## Configuration

`GH_BROKER_SCRUB_TIMEOUT_MS`, in the environment of the service (and of root's `scrub` commands), is how long one of the scrub's GitHub or npm requests may take, in milliseconds. It covers each request on its own, every page and GraphQL call included, not a whole read. The default is 10000. It must be a whole number from 1 to 2147483647: anything else (`0`, a negative number, text) stops the service or the command with an error. The repository delete gets at least 60000, more if the setting is higher. The requests of one operation also end after 60 minutes together. A request that times out is named in the error. A write that times out may still have taken effect, and is recorded as one that got no answer. `GH_BROKER_SCRUB_ID_TIMEOUT_MS`, the limit of the service's own look-up of repository ids and of its login, takes the same values with the same default.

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
	// Optional. A token of its own for reading packages; see "The packages token" below.
	// Nothing reads it yet.
	"packages": { "credential": "cred:example-org-scrub-packages" },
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

### The packages token

`scrub.packages.credential` names a second token, only for reading packages. **Nothing reads it yet:** scrub still reads a repository's packages through GraphQL with the scrub PAT, as described above. The key is there so the token can be stored ahead of the change that uses it, and it can be left out.

- It is a **classic** personal access token, because GitHub's packages REST API takes no other kind: "[you must authenticate using a personal access token (classic)](https://docs.github.com/en/rest/packages/packages)".
- Give it **only `read:packages`**. It never needs `repo`.
- An organization owner creates it; for a personal account, its owner does. Give it an expiry date, and authorize it for SSO where the organization uses that.
- It can't be limited to one repository or one owner: it can read every package its account can, in every organization that account belongs to.
- The name must not be used by any other `cred:` key in the config. `sudo gh-broker install` asks for it at a hidden prompt, and it can be skipped.

### Turn on issue deletion

GitHub doesn't let anyone delete issues in an organization's repositories until an owner allows it, and scrub deletes the placeholder issues it creates, and the originals of rebuilt issues left in the holding repo. In the organization's settings, under **Member privileges**, turn on **Issue deletion**. It applies to every repository in the organization: anyone with admin access to one can then delete its issues.

Store it in the secrets backend under the name `scrub.credential` names. The PAT's powers are the scrub's powers; nobody else's tool resolves that credential kind.

### The scrub OTP seed

`sudo gh-broker otp setup --scrub` generates the second TOTP seed and stores it under the name `scrub.otpSeed` names. It prints the entry once; the user adds it to their authenticator as a **SCRUB** entry, separate from the broker's main entry. Codes from the main entry are refused for every scrub action, and vice versa.

---

## Approving a list of repositories

Scrubbing many repositories one at a time takes at least two codes each. A batch reservation covers one step for a named list of repositories with a single code. The per-repository path stays available, and a continuation session always uses it. A continuation session is reserved only while the repository at the chain's name is its old or its new one, or nothing is there, or the create isn't proven yet.

1. **`reserve` with `kind: "batch"`** names the step (`open`, `delete` or `npm_ack`), the `scrubId`, the `session`, the `scrubToken` and the `items`. It takes no code. Each item is an `owner` and a `repo`, plus optional `budgets` for `open` or `packages` for `npm_ack` (required there). If any item fails a check, the whole list is refused and nothing is reserved. The result prints every repository on its own numbered line, ending with `END OF LIST (<N> repos)`. For `open` and `delete` each line summarises what the repository would lose. A line for `npm_ack` lists that repository's packages instead, because an `npm_ack` reservation reads no loss summary. Its draw therefore doesn't check whether the repository has grown since the approval, as a single `npm_ack` does; it checks the packages only, and the delete makes its own comparison. Reserve refuses an empty package list, a package name that does not match npm's grammar and one over npm's 214 characters. A single `npm_ack` reservation names its packages in the second summary line.
2. **`batch_approve`** spends the code. The broker first checks every listed repository again. If one has changed, or, for `open` and `delete`, would now lose more than when the list was reserved, the whole reservation is void. Otherwise it creates a grant: permission to run that one step, once, for each repository on the list.
3. **`batch_draw`** runs the step for one repository, with no code. It takes the grant id, the repository's `owner` and `repo`, the `session` name and the `scrubToken`, and must come from the connection and under the session name that approved the grant. Every check the per-repository call makes still runs at that moment, except that an `npm_ack` draw checks the packages and not what the repository would lose.

`batch_cancel` drops some or all of the repositories a grant has left.

The reserve text states the grant's real length (for example `20 min` or `1 h 30 min`, not a rounded hour count) and a latest end time: the reservation's expiry plus the grant window. The line reads "Latest end if the code is given before the expiry above": the window starts when the code is spent, so the end time holds only for a code given before that expiry.

**Run the repositories one after another.** Scrub's other actions work on whichever chain has a live session, and refuse if there are two. So approve the lists at the start, then draw one repository's `open`, work through that chain to `finish`, and only then draw the next. A `delete` list can be approved before any chain has started, because each repository's phase is checked when it's drawn.

**One action at a time per repository.** While an action on a repository is running in the broker, another one on the same repository is refused with `<action> is already in flight for <repository> in this daemon`, and nothing is spent. `status`-type calls, `cancel`, `batch_cancel`, `batch_approve`, `lock_release` and `session_close` are never refused this way. Neither is a `reserve` of kind `open`, which saves only the reservation: a `session_open` for it is refused while the action is still running, and leaves the reservation pending. Closing a session doesn't stop an action that is already running:

- What the action has already sent to GitHub is still saved in the chain it was sent for, with or without a live session.
- A loop of writes that has started (a restore, the secret re-grants, the holding labels, the writes that quiet a new repository) runs to its end.
- A write that was already counted against the session's budget still goes out, such as a transfer back after its claim or a write waiting for its turn.
- A repository delete and an npm ack are the exceptions: both need the session the call started in to be live when they happen. A session that was closed or ran out before the delete is sent means no delete, and nothing is recorded as sent.
- Anything else is refused. An action stays with the chain and session it started on, so a session on another repository is never used in its place. The refusal says what was not saved and what had already happened on GitHub.

**What a grant can't do.** It covers one step only, so an approved `open` list never allows a delete. Nothing can be added to it and its time can't be extended. It works only on the connection and session that approved it, so a reconnect or a broker restart ends it, and the repositories left need a new approval.

**When a repository fails its draw:**

- **It isn't ready** (it's in the wrong phase, still has issues, or would lose more than was approved): that repository is dropped and its chain is halted. The rest of the list carries on.
- **It isn't the repository that was approved** (it's gone, renamed, or has a different id): the whole grant ends, and that repository's chain is halted.
- **The call comes from another connection or session name:** the whole grant ends. No chain is halted.
- **Another scrub owns the chain, or its recreate isn't confirmed yet:** the whole grant ends, with no new halt.
- **It was already drawn or dropped:** the call is refused and nothing changes. A step that fails after its draw stays drawn, so retrying it needs a per-repository reservation. The exception: when the session ran out or was closed before anything was sent or recorded, the repository goes back to ready and can be drawn again once a continuation session is open, unless the grant is over or `batch_cancel` named it in the meantime.

---

## The user's part in the loop

The agent does the driving; three things stay with the user:

1. **Check the rendered `reserve` call.** The call's arguments are the user's view: the kind, the repo, and (for a session) the budgets. The broker reads the destruction set itself and shows it in the result — the user's code says "yes, I have read what will be destroyed".
2. **Give ONE code from the SCRUB authenticator entry**, only in reply to the call that asked for it, before the expiry the result shows. Each code is single-use and bound to that one reservation; a code from the main broker entry is refused. For a batch, read the whole numbered list first: one code approves the step for every repository on it, deletes included. If the numbers don't run from 1 to the count in the `END OF LIST` line, don't give a code.
3. **Work the `manual.md` checklist** after the chain finishes (see below).

### What happens to the code

The call that uses a code does its checks first and checks the code last. Everything that can be read from the saved state is checked before the code: the reservation's expiry, its kind, the agent, the connection, the session name and the token, and the chain (its phase, halts and unresolved transfers). Then the reservation is saved as used, and only after that is the code checked. The state is then read again and the action's own checks run once more, so a halt or a change by root that landed while the code was checked is seen instead of being written over. A refusal before the code costs nothing, and the reservation stays unless the refusal voids it. A refusal after the code says that the code was used, and its audit row carries the code's result.

A reservation that has expired is refused before any read, and again inside the section that uses it. The text is `The reservation expired at <time>. The code was not checked. Reserve again.` The slot frees with the cooldown counted from the expiry. If the "used" mark can't be saved (a full disk, say), the code is not checked and the reservation is voided: `The approval could not be marked as used (<error>), so the code was not checked. Reserve again.` If the reservation can't be voided either, it stays, and the message ends in `The reservation stays: send the code again.`

A call that has had its code accepted keeps its reservation until it ends, even when the reservation's expiry passes meanwhile, and `abort` treats a delete in that state as in flight. A repeated `session_open` is refused with "already spent" and clears the reservation, and the first call goes on and opens the chain if the slot is still empty and nobody ran `cancel`. If someone else has taken the slot, or the reservation was cancelled, the first call refuses.

When the one-time code's state is busy (another broker process is writing it), the code is not looked at: the used mark is taken back, the reservation stays, and the same code can be sent again. If the mark can't be taken back, the reservation is voided and the refusal says so.

### How a delete is sent

`repo_delete` and a batch draw of a delete send the DELETE the same way. The last reads come first: the repo's identity, the issue count, the highest issue number and the current name. If one of them fails, shows a change or shows the repo gone, the call refuses and nothing is recorded as sent. Only then does one save check the chain again (its phase, halts and unresolved transfers, that `attempted` is what the call saw, the reservation or the grant) and write `attempted`; if that save fails, the refusal says nothing was sent. The DELETE goes out after the save. The retry is counted when a second DELETE is sent over an earlier attempt, not when it is reserved, so a reserve that is cancelled or refused leaves it alone.

Every DELETE that didn't clearly succeed gets one message, built from facts only. It gives GitHub's answer as it came (`GitHub answered <status>.` only when the error carries a response, otherwise `No answer came from GitHub.`; a network error or timeout has status 500 and no response, and counts as no answer) with the error's text, then what the read after the DELETE saw: the repo is still there, or it could not be read. Then it always gives the same step: until the time ten minutes after the attempt nothing is done (no `abort`, and no deleting, renaming or transferring the repo by hand), and after it the delete is reserved again: if the repo is gone, that confirms it. With the one retry used up, the message says so, and a repo that is still there is deleted on GitHub before the delete is reserved again. The message doesn't guess what GitHub will do with the request. Whatever the answer, look at the repo before `repo_create`. If the read after the DELETE shows the repo gone, the call goes on to the owner's repo list as usual: when the list no longer shows the id, the delete is confirmed and no message is written; when it still shows the id or is incomplete, the call stops with its own text ("the delete landed, but …"), which is not the message above. A different repo at the name is its own refusal. If the repo was already gone when the last reads ran, this call didn't delete it: nothing is recorded, and the way on is to find out whether it was deleted or moved, or to ask root for `retire`. The confirming save clears the reservation only if it is still the call's own.

The first lines of a `reserve` result are what survives a collapsed transcript: the kind, the repo, the reservation id, the session name (marked self-reported) and the expiry. Everything else — the full destruction set, the budgets, the phase — follows.

A wiki or Pages site that exists is listed as `will be lost`.

### The manual.md items

The broker writes `manual.md` next to its state file when the snapshot is taken, and keeps appending as the chain runs. The standing items it opens with:

A line reaches `manual.md` through a queue in the state file (`manual`: `{ id, line }` entries, absent when empty). A line is saved in the same state write as the change it belongs to, by root commands and by daemon actions alike. A line with no state change of its own (a restore step that only calls GitHub) is saved in a small state write of its own at once; when that is refused its text is logged and the next flush saves it. A refused write takes only its own lines with it, and an action that fails drops the lines of the change it didn't save. The broker then appends the queued lines, syncs the file and removes them from the queue, at the end of every action, at start and every minute. The file is only ever appended to. A line saved with its change always reaches `manual.md`, also after a failed write or a restart. After such a failure, or when a root command runs at the same moment, it can be there twice. A failed append never fails the action: the line stays queued and is logged, and the next tries come after a growing wait, up to an hour. A cut-off last line gets a newline before the next append, from the broker and from root commands. An entry is always one line: names and reasons are escaped, so a control, line-separator or bidirectional character shows as `\uXXXX`. The root `scrub` commands print the same way; one message is one line, and an archive or a snapshot keeps its layout. `reset` and `import` keep the queue. A broker from before this change drops the queue at its first write.

- repo, environment and Dependabot secret **values** are never restored — re-enter them by hand;
- webhook **secrets** are never restored — re-enter them by hand (the hooks themselves are recreated **inactive**; switch each one on only after its secret is back);
- deploy keys are not restored — re-add them by hand;
- the org secrets and variables are re-granted to the recreated repo, but their **values** were never read.

Items appended as the chain runs: an environment whose required reviewers could not be mapped, a webhook that had to be recreated, a rule root had to waive. Everything root waived is listed with its reason. When the list is empty, the move is complete.

---

## Root commands

Every command is `sudo gh-broker scrub <command>`; they run as root and read the 0600 state file the daemon writes.

| Command                                                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reset`                                                             | Move the current state file aside and start fresh, with a cooldown. The last resort when the store is unreadable and the daemon refuses everything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `import <file>`                                                     | Replace the state with a known-good copy (the same move-aside rules as `reset`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `resume <chain> --accept-shift`                                     | Clear a `foreign`, `gone` or `shift` halt the walk took (a number was taken, or an issue landed on another one) and let the walk continue with the recorded mapping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `resume <chain> --after-squat`                                      | Clear a halt taken because another repo took the chain's name, after that repo is gone. Also starts the recreate over when the recreated repo itself is gone, see below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `resume <chain> --after-batch`                                      | Clear a halt a failed batch draw left on a chain. For a changed identity the repo is read again first: the original before the delete, nothing at the name between the delete and the recreate, the new repo after it. The dropped step then needs a new approval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `batch-revoke <grantId>`                                            | End a batch grant now. Steps already run are not undone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `resolve <chain> <record> --adopted <node id> \| --not-transferred` | Settle a transfer record the walk could not resolve by itself, after asking GitHub. `resolve <chain> claim` clears a wedging number claim.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `show-archive <chain>`                                              | Print the chain's issue archives (one per scrub) — the only copy of an issue whose original is gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `show-snapshot <chain>`                                             | Print the chain's snapshot (kinds only, no values) — the checklist the restore works from. With no unfinished chain at the name, it prints the retired ones that left something behind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `lock-clear <scrubId>`                                              | Clear a holding lock a dead scrub left behind, and delete the `SCRUB-LOCK.json` marker that carries its id. Refused while an unfinished chain still has in-holding transfer records, while holding still has live issues, or when the marker can't be read. The records of finished and retired chains don't block it, as holding's own count decides for them: they are printed and written to `manual.md`. The state is saved first and the marker deleted by its sha afterwards; if the delete fails the lock stays cleared, the command says the marker is still there and exits 1, and running it again deletes the marker. It also works with no state file, for a marker whose state was lost: the state isn't recreated. Right only if no other broker runs that scrub; the command can't check that. |
| `retire <chain> [--strand <n>]`                                     | Abort a chain for good: the phase goes to `aborted` and the guard lifts. While issues are or may be in holding, or after a delete of the original was sent, it is refused and lists what would be left: the issues by number and where they are, how many settings are not restored or waived, and the access to organization secrets and variables that is left. `--strand` takes that number of issues (0 is a number). Nothing is deleted, but nothing moves them back either. The list goes to `manual.md`, the record is kept past 30 days, and the [steps by hand](#after-a-stranding) are printed.                                                                                                                                                                                                     |
| `waive <chain> <kind> <item> --reason <text>`                       | Root-only waiver of an item the broker recorded as failed, or an org secret grant (`secret_access actions-secret:<name>`). The agent can waive only an item that was tried and answered 404 or 422, never a protected environment. Waiving `actions` leaves Actions off for good and is refused while GitHub says it is on. Every waive is audited and listed in `manual.md`, and for an access item with what stays undone.                                                                                                                                                                                                                                                                                                                                                                                  |

A chain can hold several halts. Each `resume` flag takes only halts of its own kind, wherever they are in the chain's list, prints the reason of every one it lifts and lists the ones left with their commands.

### After a stranding

`retire` prints the steps that apply to the chain. After the original's delete they are:

1. Create the repo again under its old name, as a private repo, unless it was already recreated. GitHub doesn't transfer issues from a private repo to a public one. If the delete wasn't confirmed, or a create got no answer, do this only when the repo's page shows "not found".
2. Open the holding repo's issues, oldest first, and take only those whose timeline says they were transferred from this repo. Move each with "Transfer issue". An issue gets the next free number, so numbers only match where nothing is missing before them. While its copy exists, don't move an original that was already rebuilt: compare the two, then delete the original in the holding repo by hand. If the copy is gone, move the original instead. After a rebuild with no answer, look for the copy first.
3. Restore the settings by hand, from `sudo gh-broker scrub show-snapshot <chain>`.
4. When the holding repo is empty and no other repo of this scrub is unfinished: `sudo gh-broker scrub lock-clear <scrubId>`, if the lock is still held. A new scrub can open after that.

While the original was never deleted, only the steps for the issues and the lock apply.

**Settling a transfer record.** A read that fails or settles nothing refuses, and nothing is changed. `--not-transferred` needs the source issue still in the old repo under the recorded number. `--adopted <node id>` needs an issue in the holding repo whose own transfer history names the chain's old repo and whose creation time is the record's, no chain having it on record, and no other unrecorded issue from that second, or pending record of that repo, that could be it. A pending record of another repo blocks it only when the issue's history names that repo too, so root can otherwise settle such records one after the other. Only pending records of the same scrub count, those of its ended chains too: a scrub starts with an empty holding repo, so an earlier scrub's record can't be of an issue that is there now. Where GitHub's answers can't settle a record, the refusal names `scrub retire`.

**Labels and milestones.** A transfer keeps an issue's labels and milestone only where the other repository has them. Names must be spelled the same, case included, and a milestone needs the same due day. `issue_transfer_out`, `issue_transfer_back` and `abort` read them before anything is spent and move nothing while one is missing; a read that fails refuses too. `holding_labels` creates the snapshot's in the holding repo. A milestone of the same name with another date, left from an earlier scrub, gets the right date there, unless an open or closed issue uses it, another repository of the same scrub still has issues to move with it, or the date would have to be taken off. Only one scrub at a time holds the holding repo, so no other scrub's date is touched. When a label or milestone can't be made the same, note it down, take it off the issue and run the action again. A label that is there in another case is renamed by hand in that repository; in the holding repo, wait until no other repository's issues there carry it. `abort` skips such an issue and returns the others, says how many it skipped in this call and names the first three, and writes what is missing to `manual.md`, once. It reads the old repository's labels and milestones once a call and stops when that fails, or at a rate limit. After ten skipped issues it stops too, and the next call goes on with the ones after them; the broker remembers that place only while it runs. An issue GitHub no longer finds is looked up in the old repository only by a call that could read and look at all the others.

**A transfer without an answer.** The next `issue_transfer_out` or `abort` looks for the issue in the holding repo. It never takes an issue a chain has on record, and takes none when two issues of one second could be it, or two unsettled records would fit one issue. The same holds here: an earlier scrub's records don't count. `abort` looking in the old repo counts them too, but only while issues are still leaving that repo, which can still hold what an earlier scrub put back.

**The recreated repo is gone.** `resume <chain> --after-squat` puts a chain whose create was proven back to `deleted`, halted or not, so `repo_create` starts a new repo. Everything recorded about the gone repo is dropped: its id, the numbering, placeholders, restored and waived items, secrets and the onboarding run. The create attempts and the snapshot stay. The repo counts as gone only when its name answers 404 and the owner's complete repo list, read twice, lacks its id, so one renamed or transferred is not gone. A private repo the token has lost access to looks the same as a gone one. Nothing is lost by starting over then: no issue had been moved back, and the next create is answered 422 and halts the chain. It is not started over when an issue was moved back or rebuilt in it (restore the repo on GitHub, or `retire`), while a `transfer back` got no answer (check the holding repo, then `resolve <chain> claim`, or `retire`), or while a `foreign`, `gone` or `shift` halt stands (`--accept-shift` first). A broker call that was running against the gone repo records nothing afterwards. A session with less than two `create` operations left needs a continuation before `repo_create`.

Status reporting lives in the agent's own `session_status` and `pending` actions — there are no root-side commands for them. Each chain in `session_status` also reports `halts` (a list of `{ kind, reason }` for every halt the chain holds, empty when no halt is recorded), `unresolved` (`{ count, items }`, one `{ issue, node }` per `pending:` record: transfer records whose outcome isn't settled yet; the next `issue_transfer_out` or `abort` settles them, and refuses, naming root's `resolve`, only if it can't; the delete refuses while any remain. They are not halts, so they never appear in `halts`), `npm` (`{ recorded, packages }`: whether the npm acknowledgement is recorded and which packages it covers) and `recreated` (`{ id }` once the broker has proven the recreate, `null` while it is not started, attempted or unproven). Only the caller's own chains are listed, and no token, connection id or secret value appears. `otp_status` carries the scrub's live session counts the same way, with the same fields per chain. A halt's reason is cleaned when it is recorded and when it is shown: control characters are escaped, token-like text is masked, an HTML page is left out, and a very long reason is cut in the middle. A failed batch item's reason is cleaned the same way.

---

## Upgrading while a scrub is running

A downgrade while a scrub is running isn't supported: an older version doesn't know a restore failure recorded because its list could not be read.

Finish or retire every running scrub before upgrading. A scrub that was mid-walk when the broker was upgraded has its earlier archives in the old name-keyed file, and those do not count: `holding_delete` refuses to recover an original that is already gone from holding, and `relink state` refuses an original that was archived by the older version. `show-archive` still prints those files.

## Where the state lives

Each chain of each scrub has its own archive file, `archive/scrub-<hash>-<old repo id>.json`, where `<hash>` is the first 32 hex characters of the SHA-256 of the scrub id, so a repo scrubbed twice has one archive per scrub. `show-archive` finds them by scanning the archive folder, so they show up after a `reset` or with an unreadable state too; each is printed under a `# scrub <id>, old repo id <n>` line. An archive that cannot be read is reported and the others are still printed, and the command exits non-zero. Archives written by older versions (`archive/<repo name>.json`) are printed under a "history only" line but are never proof for a scrub: `holding_delete`'s recovery and `relink state` read only the archive of their own scrub and old repo id, and match the original by its node id.

Next to the OTP state file (`config.otp.statePath`): `scrub-state.json` (the chains, the sessions, the reservation slot, the cooldown), the `archive/` folder (one issue archive per chain of each scrub, named by the scrub id and the old repo id; its entries are matched by the original issue's node id), and `manual.md` (the human checklist). All of it is 0600 and owned by the broker's service user; root reads it through `sudo gh-broker scrub …` (the commands run as root and the sudo wrapper grants the access). The agents never read the state directly — they see it through the tool's own status actions.

The state file and the archives are written to a temp file, synced, renamed into place, and the folder is synced. A write that fails leaves the old file, and a file that landed meanwhile (`reset`, `import`) is read again and the write is refused. Only a file that lands between that last comparison and the rename is still replaced. A folder that can't be synced doesn't stop the state file: it is written, and the log says once that it may not survive a power cut. An archive is different, since its original is deleted next: when its folder can't be synced, nothing is deleted. A file system that has no folder sync at all (EINVAL, ENOTSUP) counts as synced, so an original is deleted there without that last proof. A refund that can't be saved doesn't replace the error that caused it: the message ends with why, and says what stays counted, held or unrecorded.
