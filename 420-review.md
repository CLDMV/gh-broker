# Review of 420.md (scrub for repos under a personal account)

Read against `backup/382-67180e8`, the designs in this folder and GitHub's documentation on 2026-12-23. Nothing was run. `390.md` didn't exist yet.

**Verdict:** the core is right: one object per owner, the refusal last, a check of the login before the create. I found no path in the finished design that makes a repo public, or creates it in another account without a halt. One rule can lose the record of a running scrub on upgrade (H1). Several points between the steps are open.

## High

### H1. A state with chains of two owners must not be rejected

"One scrub, one owner" rejects such a file as malformed, and test 14 moves it aside. But today's broker can write one. The design's own claims table says so: an open for another owner works and fails only at the first transfer. A finished or aborted chain counts too, for 30 days.

After the upgrade the whole state is then unreadable:

- every scrub stops, also one whose repo is already deleted;
- `guardWrite` refuses every guarded write of the other tools (`service.ts` 7074–7078);
- root is told to `reset`, which drops the record of which issue is in holding.

**Change:** load the file. Give the scrub its owner, and let `ofChain` refuse only the chains of another owner. Root can retire those. For new opens the check in the reserve and at the open is enough. Test 14 changes with it.

## Medium

### M1. Step 4 without step 5 lets root look in the wrong holding repo

After step 4 a second **organization** can be scrubbed; the refusals only stop personal accounts. Root's commands still use the first entry until step 5. Calls with a repo name throw by then, but `lock-clear` only counts issues in "the" holding repo. It would count the first owner's, find none, and clear the second owner's lock. Only the check of the recorded issues is left. The text "Steps 2–8 can be released" isn't true for this pair.

**Change:** join steps 4 and 5, or build 5 first.

### M2. Step 2 alone breaks a working scrub

It accepts `owners`, and the installer asks for the tokens, but nothing uses them until step 4. A protected repo of the new owner is then looked up with the only token, isn't found, and switches scrub off for everybody.

**Change:** build step 2 after 3 and put it in the same PR as 4. Then the order is 3, (2+4+5), 6, 7, 8, 9.

### M3. A running scrub from before has no holding repo recorded

The new fields are written "at the next open". Until then:

- "One lock per holding repo" doesn't say what a lock without a holding repo blocks. If it blocks nothing, a second scrub gets past the state's check. Only the marker and the issue count stop it, and #384 allows a marker to be behind.
- If the config changed with the upgrade, the first open records the **new** holding repo as this scrub's.

**Change:** record both when the owner's first check at start succeeds, only if the marker there is this scrub's or there is none. A lock without a holding repo blocks every owner. If M6 is taken, the first half goes away.

### M4. A scrub without chains has no owner

A batch approval saves the scrub with `chains: []` (`service.ts` 1986). "The owner comes from the first chain's name" gives nothing there, and a second approval under the same id could name another owner. The grant's items have the names.

**Change:** write `owner` at the approval too. For an old one, take it from the grant.

### M5. The test form of `scrubGithub` is missing

The design keeps the old constructor of `ScrubService`, but step 3 also changes `scrubGithub`: it throws for another owner, and an organization's client has no `GET /user/repos`. Tests call `scrubGithub(octokit, "example-org/holding")` directly, more than 40 times. #382's `scrub-reader-routes` test calls `ownerRepoList("scrub-bot", false)` on such a client. It would break, and it isn't in the list of test lines.

**Change:** keep today's function as the unbound inner part and wrap it in `owners.ts`. Then no existing line changes.

### M6. Two scrubs side by side isn't asked for

The issue asks for personal repos, not for parallel scrubs. One lock for the whole broker, as today, leaves the three lock checks, the sentence in the docs and most of test 15 alone, and removes half of M3.

The cost: a scrub that is stuck in one account blocks the other. That is so today between two repos. I would leave it out and add it if somebody misses it.

### M7. List A comes too late

It is planned before step 9. But points 5, 6, 8, 9 and 10 decide what steps 6 and 7 do, and the design itself says that a 403 on environments "has to come back". The calls need no code of ours.

**Change:** try list A before step 6 is built.

### M8. An owner that is off blocks other owners' sub-issues

The guard looks through **all** configured holding repos, and refuses when an owner is off. So a personal account with an expired token and no scrub at all blocks `sub_issue_write` for the organization while that one has a scrub.

**Change:** look only in the holding repos of scrubs with an unfinished chain. The name check can still cover all of them.

### M9. `abort` of a public repo can't bring the issues back (organizations too)

GitHub: "A private repository issue [cannot be transferred to a public repository](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository)." The holding repo is private. So a public repo's issues can go out, but `abort` can't return them until the repo is made private. I found nothing about this in the code's texts, and in the designs only a line in `386.md` about creating the repo by hand. It isn't lost data, but the way back is shut without a word.

It needs its own issue. For #420: list B tries `abort` only with a private repo; add a public one.

### M10. A public repo's name may be retired (organizations too, undocumented)

GitHub [retires owner and name](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository) of some public repos on a transfer: 100 clones or 100 uses of Actions in the week before, or an action on the Marketplace. The page about deleting doesn't say whether that also happens there. If it does, the create gets a 422 for ever, and `repo_create` says "retry". The issues stay safe in holding and the old repo can be restored.

It can't be tried on a small throwaway repo. Say it in the docs, and name it in the text for a 422 with nothing at the name.

## Low

- **No text for an owner without an entry.** `of()` refuses a first open there, but the wording is missing. Suggestion: `example-user has no entry in config.scrub.owners, so nothing can be scrubbed there. Nothing was reserved.` Until step 9 the personal refusal should come first, or somebody adds an entry for nothing.
- **"Token replaced" while running can't happen.** Both secret stores keep the token in memory until a restart. The login can only change by renaming the account. The texts "Store a token and call again" should say that the broker is restarted.
- **#384's `service.start()` runs once** after #400's check. With owners that settle one by one, each needs its own marker check at its own success. The table "What each design has to leave" doesn't say so.
- **`settings_diff`** will always show collaborators as different until the invitations are accepted. Say so in its line, or `finish` reports a false difference every time.
- **Step 3 says "no change in behavior".** Two things do change: a repo of another owner is refused at the reserve, and an unknown kind switches the owner off. Both are right; say it.
- **Codespaces secrets of the account** can be limited to chosen repos. The recreated repo isn't among them. "Nothing is lost" leaves this out; one line in `manual.md` would do.

## Is "one scrub, one owner" enforced by types?

Partly. The types make sure that a call says **whose client** it uses. That the client fits the repo is a check at run time, before any request. That is good enough, with two remarks:

- `split` isn't the only way in today. `repoCreate`, `repoFacts` and four more take the name past it. The text said "every name". Corrected; test 6 has to cover them.
- The seven calls with only a node id rest on the chain's own records and on GitHub refusing. A classic token that sees both accounts would not be refused by GitHub.

The test form with kind `unknown` answers for every name and skips the account check. Only test 9, a search through the source, keeps it out of the broker.

## Config

- **The single form keeps working.** The parser ignores unknown keys, and nothing about `credential` and `holdingRepo` changes.
- **The new form is fine:** `owners.<name>.credential` and `.holding`, no camelCase, and like `ghcr.owners`. Making all owners entries would be neater, but would change installed configs.
- **Adding `owners` can refuse a config that worked**, when a protected repo belongs to a third owner. The text says what to do, and the installer finds it before the restart. Acceptable.

## Changes in between

| Change | Result |
|---|---|
| Owner removed, token swapped, holding repo changed | Covered, except M3 for a scrub from before |
| Account renamed before the delete | The name redirects and the login no longer fits: refused |
| Account renamed after the delete | Refused before the create. If the old name is taken, #386's steps by hand remain; the issues are in holding |
| Restart between two steps | Covered by the saved owner |
| Import of an old state | H1, M3 |
| Personal chain already deleted by an older version | Steps 7 and 8 finish it. Worth a test |

## What can be cut

| Cut | Why |
|---|---|
| Scrubs side by side | M6. The largest one |
| The check for two equal token texts | A token of the wrong account is found by the login or by the holding repo. It also switches off the **working** owner over the other's mistake |
| The account check in the reserve | The start, `sendDelete` and the create have it. Since the token can't change, it only covers a rename |
| The small client for repos of a third owner | Keep it for protected repos. For a fixed `dispatch` repo check first that anybody has one |
| Test 31 (two repos next to an organization) | Tests 8, 15 and 30 cover the parts |
| The sentence about plans in every approval text | Once in `docs/scrub.md`. Keep collaborators and rules, which are about this repo |

Not to cut: step 3, the refusal before the DELETE, the login check before the create, tests 6 and 20–22. Most of the growth over the sizing is step 3 and tests, and that part is justified.

## GitHub claims

| Claim | Documentation |
|---|---|
| `POST /user/repos` has no owner, always the token's account | Yes |
| A fine-grained token may call it, with Administration or Repository creation | [Listed under both](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), not tried |
| Issues move only within one owner | Yes |
| `permission` only for organization repos; 50 invitations in 24 hours; 201 | Yes. What a personal repo answers when it is sent isn't said |
| `GET …/issue-types`, types on personal repos | Yes: [inherited from the owner](https://docs.github.com/en/rest/repos/issue-types), and [user-owned repos have them](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization) |
| Environments: not in private repos on Free, yes on Pro | Yes |
| Deleted repos can be restored for 90 days | Yes, except in a fork network that isn't empty. Whether a new repo of the same name is in the way isn't said |

**Try first, undocumented:** the create with a fine-grained token; the new repo visible to it at once; environments of a private repo on Free; the account's own row among the collaborators (the page describes `direct` only for organizations); teams and properties; `permission` on a personal repo; restoring with the name taken; M9 and M10.

## Existing test lines

- The lines quoted are exact. The numbers fit the branch.
- One was missing: the comment at `scrub-verbs` 112 would have been wrong. Added, so there are 10.
- What the changed tests no longer check is reversed on purpose, and each is replaced by the opposite check. Nothing is lowered.
- Open: M5.

## The question about onboarding

The recommendation is right: a personal account has no such workflow, and restoring rulesets is work for every owner. It is really the owner's question, because access and Actions then come back without branch rules. But it should be asked as a yes or no with that consequence, not as an open question. On a Free plan the rules can't even be set until the repo is public again, so "set them first" isn't always possible.

## Corrected in the files

- Step 1 and test 1 are out and point to #421. The other numbers stay.
- Packages: the options are gone, and the config, step 9 and the questions refer to `390.md`.
- `split`: the six calls that go past it are named.
- The compare of `full_name` after the create ignores case.
- Test 9 is about `src/`; many tests call `scrubGithub`.
- Totals of the sizes, and the added test line.

# Second review: the reworked design

Read against `386.md`, `384.md`, `390.md` and the code. Nothing was run.

**Verdict: ready to build**, with the corrections below, which are already in `420.md`. The last PR still waits for `390.md` and list A, and for the owner's yes or no.

## Corrected

| # | Was | Now |
|---|---|---|
| High | An old scrub always belonged to the first entry's owner. If a personal account had been the first entry and an organization takes its place in the upgrade, the running scrub would go to the organization, and root would read "Its issues were never moved. Have root retire it", with the issues in holding | The owner is that of a chain with a recorded issue; the first entry only without one. Test 14 has the case |
| Medium | PR 1 wasn't safe alone. Its wrapper refuses a `dispatch` to another owner, but the check of the config came in PR 2. In between a repo could be deleted and never onboarded | The check is in PR 1 |
| Medium | That check stopped the whole broker with a config error, on a config that is accepted today | It switches scrub off, and the installer warns |
| Low | `--unchecked` accepted every 403, a rate limit included | A rate limit refuses |
| Low | "Only one onboarding workflow can be configured" isn't quite true: `<session>`, or another file name with the same ending | Said as a choice |
| Low | An earlier entry whose check succeeds late could switch off a second organization in the middle of a scrub | The later one waits |

## The questions

- **H1:** solved. Mixed states load, the guard keeps working, and only the foreign chain is refused.
- **Order:** right. PR 2 in one piece solves M1 and M2. Each PR but the last leaves both refusals standing.
- **`lock-clear --unchecked`:** needed, because one lock serves all owners. It can free the lock while issues are still in holding; that is its purpose. It can't lose them: every chain has to be ended first, `retire --strand` has listed the issues, nothing in holding is touched, and the next open there needs zero issues. Used in a hurry it does no more than `retire` did before it. It relies on step 6 of `386.md`, which lets `lock-clear` pass over the records of ended chains.
- **The table of 83 methods:** the count is right. It is one line per method, a missing one doesn't compile, and it covers the calls that go past `split`. Keep it.
- **One organization at most:** takes nothing away that moves issues today. Only a repo without issues, with a classic token, could be scrubbed in another organization.
- **`dispatch` repo of another owner:** acceptable, because the documented token can't reach it. The installed config has to be looked at first.
- **Size:** the sums are right (960, 355, 1,480), and the source estimate is believable. The tests of PR 2 look low; expect about 200 more.
- **What could still go:** nothing large. The row about a changed kind of account and the Codespaces line, about 15 lines together. I'd keep both.
