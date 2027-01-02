# Scrub on a repo under a personal account: what it takes

A sizing for [#420](https://github.com/CLDMV/gh-broker/issues/420), not a design. Read at e5274cd (`tmp/worktree/382b`). `service.ts` and `github.ts` are in `src/scrub/`; `snapshot.ts` and `destruction.ts` in `src/core/verbs/scrub/`. Nothing was run. "To try" means that GitHub's documentation doesn't say.

## The short answer

GitHub doesn't stop it. Everything scrub needs exists for a personal account. The broker was built for one owner with one token and one holding repo, and that is most of the work.

**Recommendation: the next release (decided since: v0.21.2).** The refusal ([#391](https://github.com/CLDMV/gh-broker/issues/391)) stays in v0.21.2. Reasons at the end.

## 1. Every place that assumes an organization

### Needs a change

| Place | Where | For a personal account |
|---|---|---|
| **Creating the repo** | `github.ts:1726`, `POST /orgs/{org}/repos` | `POST /user/repos`. It always creates in the token's own account, so the owner must be checked against the token's login first |
| **Holding repo** | `github.ts:431`, `service.ts:388`, `service.ts:8938`: one for the broker | One per owner. Issues only transfer [between repos of the same user or organization](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository). Nothing in scrub compares the two owners today |
| **Onboarding** | `service.ts:6419`, `7237`, `7529`, `7818` | `finish` and the restore of access need a successful `org-onboarding.yml` run. A personal account has no such thing, so the scrub could never finish. Needs a rule, see the question below |
| **Environments, reading the loss** | `destruction.ts:329`, `366` | Skipped today, and the reserve refuses because of it. The same reads [exist for personal repos](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) |
| **Environments, restore** | `service.ts:6725` on | Depends on the plan, see "Plan limits" |
| **Environment reviewers** | `service.ts:6746–6762` | Users work, teams don't exist. No code change, only a test |
| **Teams, reading** | `snapshot.ts:215` | Don't exist. The call is made for every owner. What GitHub answers is to try; an error stops `session_open` after its code is used. Skip the call |
| **Custom properties, reading** | `snapshot.ts:227` | [Assigned by an organization](https://docs.github.com/en/rest/repos/custom-properties). Same problem, same fix |
| **Collaborators** | `service.ts:6904–6934`, `github.ts:961` | `permission` is [only valid on organization-owned repos](https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator), so leave it out: a collaborator [can read and write, nothing else](https://docs.github.com/en/account-and-profile/reference/permission-levels-for-a-personal-account-repository). Each one gets an invitation to accept again, and `manual.md` has to say so. Whether the list contains the owner is to try; if so, skip that row |
| **Issue types** | `github.ts:767`, `service.ts:9015` | Personal accounts [have issue types](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization). `GET /repos/{owner}/{repo}/issue-types` [works for both kinds of owner](https://docs.github.com/en/rest/repos/issue-types) |
| **Texts** | `service.ts:4030` and others | `manual.md` names "the org Code Security configuration" and "the org's standard" |
| **The guard on other tools** | `service.ts:7083`, `7131` | Must protect every holding repo, not one |

### Already works

| Place | Where | Why |
|---|---|---|
| Deleting the repo | `github.ts:507` | Same route |
| The owner's repo list | `github.ts:515–516`, `service.ts:3760` | Has the `GET /user/repos` route already |
| GraphQL | `github.ts:1140`, `1183`, `1381` and others | All queries use `repository(owner, name)` or a node id. None uses `organization` |
| Deleting issues | `github.ts:554` | The account itself [can always delete them](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/deleting-an-issue). The organization's "Issue deletion" switch isn't needed |
| Rulesets and branch protection | `service.ts:7588–7597` | Only read and reported, never restored, for any owner |
| Repo variables, webhooks, labels, milestones, merge settings, Actions permissions | the restore | Repo routes, no owner type |
| npm | `github.ts:1743` on | Reads the public registry. No owner involved |
| Restoring a deleted repo | not in the code | The account's Settings, Repositories, Deleted repositories, [for 90 days](https://docs.github.com/en/repositories/creating-and-managing-repositories/restoring-a-deleted-repository). `383.md` already has the text |

### Doesn't exist, and is skipped

| Place | Where | Note |
|---|---|---|
| Organization secrets and variables | `snapshot.ts:391` | Already skipped. `secret_access` runs over empty lists and counts as done |
| Restoring teams and custom properties | `service.ts:6937` | Nothing to do when the snapshot has none |
| Organization Actions settings | `github.ts:1007` | Nobody calls it |

### Packages: the same open problem

Linked packages can't be read with a fine-grained token for any owner ([#390](https://github.com/CLDMV/gh-broker/issues/390)): GitHub Packages [only takes classic tokens](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages). Personal support has to use whatever #390 ends up with, once more for the user's own packages.

### Plan limits and visibility

The new repo is always created private (`github.ts:1729`), and settings come back while it is private.

| | Public repo | Private repo, Free | Private repo, Pro |
|---|---|---|---|
| Environments, their secrets and variables | yes | [no](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) | yes |
| Required reviewers, wait timers | yes | [no](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) | no |
| Branch protection, rulesets | yes | [no](https://docs.github.com/en/get-started/learning-about-github/githubs-plans) | yes |

So a public repo with environments on a Free account can be deleted and then not get its environments back until it is public again. The reserve would have to say so or refuse. Reading environments of a private Free repo is to try.

**This also hits organizations.** On the Team plan, required reviewers and wait timers don't work in private repos either. A public repo that has them runs into [#419](https://github.com/CLDMV/gh-broker/issues/419). That belongs in this release whatever is decided here.

## 2. The credential

**Per owner today? No.** `scrub` holds one `credential` and one `holdingRepo` (`src/core/types.ts` `ScrubConfig`, `src/core/config.ts:240–248`). Both are used in the daemon (`src/index.ts:129`, `148`), root's commands (`src/cli/real-deps.ts:221–245`), the secret store (`src/secrets.ts`) and the installer (`src/cli/secret-store.ts`).

**Needed:** an entry per owner, for example `owners: { "<account>": { credential, holdingRepo } }`. Today's two fields stay valid as they are, so no installed config changes.

**The broker's owner list.** `config.owners` can hold a personal account now; `deploy/README.md` says "user or org". Scrub never looks at that list. A personal owner only has to be in it if the other tools should work there too. `create_repository` and `fork_repository` refuse personal accounts, and that can stay.

**Checks at start** (`src/scrub/setup.ts:198–259`). They look up the protected repos, the holding repo and the token's login, all with the one token. With two owners:

- Each repo has to be looked up with its own owner's token. Today a private personal repo in `protectedRepos` switches scrub off for everything.
- A broken personal token must only switch off the personal account.
- For a personal owner, the token's login has to be the owner.
- The login is also used to recognize scrub's own issues (`service.ts:8169`), so it has to be kept per owner.

**`scrub setup` doesn't exist.** I found no such command in the code or the designs, only `otp setup --scrub`. Nothing checks the token's permissions. A missing one shows up when a call fails.

**Can a fine-grained token call `POST /user/repos`? Yes, by the documentation.** It is [listed for fine-grained tokens](https://docs.github.com/en/rest/repos/repos#create-a-repository-for-the-authenticated-user) with **Administration** write or **Repository creation** write. Not tried.

**The token:**

- Resource owner: the personal account. Only that account can make it. A fine-grained token [doesn't work](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) on a personal repo where someone is only a collaborator.
- Access: All repositories. The recreated repo couldn't be in a selection made before it existed.
- Repository permissions: the list in `docs/scrub.md`, without Custom properties.
- Organization permissions: none, [they don't apply](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).
- Account permissions: none needed when issue types are read through the repo.

## 3. What docs/scrub.md promises today

Line 3: "It moves one repository to a new org (or a new account) without losing issue numbers, comment threads, labels, milestones, pins, locks or repo settings".

That is wrong twice. Scrub recreates the repo under its **old** owner and name (`service.ts:5834`); it can't move anything to another org or account. And a personal account doesn't work.

Line 24: "A repo that no organization owns has its environment secrets unknown, because its environments aren't read." Together with the rule before it, that means a refusal, but it doesn't say so.

Line 30 refuses a snapshot only "when the repo reports neither an `Organization` nor a `User` owner", which reads as if personal repos worked. Part A of `397.md` fixes lines 3 and 24. **Line 3 needs more than losing "(or a new account)":** "to a new org" is wrong too.

## 4. Size

Estimates, product code first.

| Step | What | Source | Tests |
|---|---|---|---|
| 1 | Config per owner, secret store, installer, checks at start | +130 −30 | 220 |
| 2 | Token, holding repo, login and guard chosen by owner, in the daemon and in root's commands. One scrub stays with one owner | +160 −70 | 260 |
| 3 | Snapshot and loss: environments read, teams and properties skipped, issue types through the repo | +50 −20 | 140 |
| 4 | Restore: collaborators, plan limits, the onboarding rule, texts | +110 −20 | 260 |
| 5 | Create through `POST /user/repos` with the login check, and the refusal goes. Last, so nothing can be deleted before all the rest is in | +50 −20 | 150 |
| 6 | Docs, and a full run against the fake GitHub, which learns `POST /user/repos` | +40 | 120 |

Together about 540 lines added, 160 removed, and 1,150 lines of tests. Three PRs: 1 and 2, 3 and 4, 5 and 6. Then a live try. Step 2 is the risky one: `service.ts` calls GitHub in about 110 places through one client.

**Parts being built now that it touches**

| Part | Where |
|---|---|
| [#382](https://github.com/CLDMV/gh-broker/issues/382) | Environments of personal repos, the reserve's refusal |
| [#383](https://github.com/CLDMV/gh-broker/issues/383) | The count in holding. Its texts for personal accounts are ready |
| [#384](https://github.com/CLDMV/gh-broker/issues/384) | One marker per holding repo, step 2 |
| [#386](https://github.com/CLDMV/gh-broker/issues/386) | The onboarding condition, restore failures, approval text (steps 2, 4, 10, 11) |
| `397.md` | The personal half of part A is reversed, part C touches the same restore code |
| [#400](https://github.com/CLDMV/gh-broker/issues/400) | The installer and the state parser, if the state records the owner |
| [#387](https://github.com/CLDMV/gh-broker/issues/387), [#414](https://github.com/CLDMV/gh-broker/issues/414) | Nothing |

**Cheap to prepare now, without extra steps**

- Part A: keep the refusal in the one function `refuseRepoKind`, and correct line 3 fully.
- #384 step 2: hand the holding repo's name to the marker code instead of reading it from the config there.
- #386: ask for onboarding in one place only, `onboardingOk`.
- #382: keep new test 25, which guards the `GET /user/repos` route.

Don't add the config form now. It can come later without breaking an installed one.

**Would it delay v0.21.2?** Yes, by all six steps, three reviews and a live try of its own. Steps 2 to 5 change code that #383, #384 and #386 rewrite, so they can only start after those. They would come at the end and hold everything else up.

**Test lines of #382 that would come back**

- `scrub-crash:482–529`, the open, the transfer and the delete reserve of a user-owned repo. #382 only skips it (`it.skip`). It is switched on again, with a holding repo of the same owner added.
- `scrub-verbs:108`, `124`, `125`: these don't return. They said "zero", which was wrong. They change once more, to a real count, and line 126 ("never requested") goes.

## 5. Trying it safely

**First, single calls, no scrub.** On an empty throwaway repo: create through `POST /user/repos`, read teams, properties and environments, add a collaborator with and without `permission`, move one issue to a second repo and back. That settles every "to try" above. The most it can cost is the throwaway repo.

**Then a full scrub:**

1. The owner makes the token, a private holding repo and a throwaway repo with a few issues, labels, a webhook and an environment. Nobody else can: the token belongs to the account.
2. Best on a personal account that holds nothing else. Otherwise every other repo goes into `protectedRepos`, and is cloned first.
3. An agent drives it. The owner reads each approval text and gives the codes.
4. A separate script compares before and after, as in [#404](https://github.com/CLDMV/gh-broker/issues/404).
5. The token is deleted afterwards.

**What a wrong step could cost**

| What goes wrong | Cost |
|---|---|
| The token leaks or the wrong repo is named | The token can delete **every** repo of the account. `protectedRepos` is only the broker's own check |
| The create fails after the delete | The issues are safe in holding, the repo can be restored for 90 days. Not if it is part of a fork network that isn't empty |
| Always, also when all goes well | Stars, watchers, secret values and deploy keys are gone, and collaborators must accept again |

## Question for the owner, when it is built

**What replaces onboarding on a personal repo?** Onboarding puts branch rules in place before access and Actions come back. Recommendation: nothing replaces it. Access comes back once the issues are back, and `manual.md` lists the rules to set by hand. The other way is to let scrub restore rulesets itself, which is new work for every owner.

## Recommendation: the next release (decided since: v0.21.2)

Nothing at GitHub prevents it, but it needs a token and a holding repo per owner in code that this release is rewriting, so it could only be built after everything else. It adds six steps and its own live try to a release that hasn't yet passed its first live try with an organization ([#404](https://github.com/CLDMV/gh-broker/issues/404)). Until then the refusal costs nothing: a personal repo is turned away before anything is touched.
