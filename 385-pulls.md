# Pull requests after a scrub: can they come back as real ones?

Goes with `385.md`, which covers everything else. There, "Pull request numbers" and "Pull request texts" are the two halves of step A here, with the same sizes.

Read, not run: `docs/scrub.md` and the code at 67180e8 (`backup/382-67180e8`), the two base designs, `383.md`, `384.md`, `386.md`, the brief of the outside tool, and GitHub's docs on 2026-12-23. Nothing was tried on GitHub. Line numbers without a file are `src/scrub/service.ts` at 67180e8.

**[doc]** means GitHub documents it. **[try]** means it isn't documented, or not clearly, and has to be tried first.

## The answer

**The question:** if everything is created again in the same order, can the pull requests (PRs) come back with their old numbers, with outside authors named in the text?

- **The numbers: yes.** GitHub gives issues and PRs numbers from one row, one after the other. Scrub already fills that row in order today. So each PR's number can be kept, with an issue on it that names the author in its text. That needs nothing new from GitHub.
- **As real PRs: probably yes, but not proven.** GitHub documents how an issue is turned into a PR. That the number stays the same, and that merged ones show as merged, has to be tried.
- **In the outside author's name: no.** Every PR would show the token's owner as author and today's date. The real author can only be named in the text. No comment, review or commit is ever made in another person's name.
- **It is final.** A real PR can't be deleted afterwards by anybody but GitHub Support. A text issue can.

### How real PRs would work

**More simply than by creating PRs in the right order.** GitHub can [turn an existing issue into a PR](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request): the `issue` field of "Create a pull request" is "An issue in the repository to convert to a pull request. The issue title, body, and comments will become the title, body, and comments on the new pull request." **[doc]** That the number stays the same follows from this, but isn't stated. **[try]**

So the walk stays as it is. It puts an issue on each PR's number, with the PR's cleaned title and text (a PR takes both over from the issue, so real PRs need the texts first). After the cleaned history is pushed, that issue is converted. If the conversion fails, the issue with the text is still there and no number is lost.

| Original | Comes back as | Certainty |
| --- | --- | --- |
| Merged with a merge commit | a merged PR | the rule is documented, our use of it is to try |
| Squash-merged, rebase-merged | a merged PR, if the outside tool also cleans `refs/pull/N/head` | same |
| Closed, not merged, deleted fork included | a closed PR | converting and closing are documented, the same number is to try |
| Open, from a branch in the repo | an open PR | same |
| Open, from a fork | an open PR from a branch in the repo. Its author can't push to it | same |
| Nothing left of its commits after cleaning | an issue with the text | documented for the issue |

What can never come back: the real author, the dates, approvals that count, and line comments under their authors' names.

**Recommendation:** in v0.21.2 keep the numbers: a closed issue with a short, harmless notice on each PR's number. The texts can follow later on the same issues, real PRs after that. A deleted number can't be filled again, so without this a repo scrubbed with v0.21.2 can never get its PRs back.

## 1. Numbers

**One sequence.** GitHub [treats every PR as an issue](https://docs.github.com/en/rest/issues/issues#list-repository-issues) **[doc]**. The docs I read don't say in words that they share numbers, but the broker already relies on it (`max-number.ts`), and discussions count too.

**Can a PR take its number directly in the walk?** Yes, but it is the worse way:

- `head` and `base` are required and must be [existing branches](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) **[doc]**. The code would have to be pushed before or during the walk.
- The base design keeps the repo empty until the walk is over (steps 11 and 15b). A push can wake Dependabot or an app, whose PR then takes a number in the middle of the walk.
- If creating a PR fails, the walk stops at that number until a placeholder fills it. Whether a refused create uses up a number isn't documented.

**With the conversion:**

- Issue transfers, rebuilds and placeholders run as today, in number order.
- Conversions use no new number, so their order doesn't matter. A PR that Dependabot opens in between gets a number after the highest one and does no harm.
- They need: the branches pushed, PRs allowed in the repo ([on by default](https://docs.github.com/en/rest/repos/repos#update-a-repository): `has_pull_requests`) **[doc]**, and the scrub token's **Pull requests** permission raised from read to [write](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) **[doc]**.
- A default branch isn't named as a condition. It will be set by then anyway.

**If one fails half way.** Each PR has a recorded state: text issue, converted, merged or closed. Before each step the broker reads the number. If it is still our issue, convert. If it is already a PR with our marker, author and expected commits, record it and go on. If it is something else, stop. An unanswered call is settled by the same read.

## 2. Merged, closed, open

### Does GitHub mark a PR as merged by itself?

Yes. "A pull request can be marked as merged if its head branch commits become reachable from the base branch outside that pull request. This can happen when the same commits are merged through another pull request or pushed directly to the default branch." ([Indirect merges](https://docs.github.com/en/pull-requests/reference/pull-request-merges#indirect-merges)) **[doc]**

Two gaps: it says "can", and its example is the default branch. That it also works for a push to a temporary base branch is **[try]**.

### One method for every merge kind

A PR page shows the changes [since the branches parted](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/about-comparing-branches-in-pull-requests#three-dot-and-two-dot-git-diff-comparisons) (a three-dot diff) **[doc]**. So the base branch can start exactly at that point, the merge base:

1. Push two temporary branches: `scrub-pr/N/base` at the cleaned merge base, `scrub-pr/N/head` at the cleaned last commit of the PR.
2. Convert issue N with these two.
3. Merged PRs: move `scrub-pr/N/base` forward to the head. That is always a plain fast-forward, because the merge base is an ancestor of the head. No new commit is made.
4. Closed PRs: set `state: closed`.
5. When the state is right, delete both branches.

This doesn't depend on how the PR was merged. The default branch is never touched, and the real merge or squash commit is already in the pushed history.

**Merging through the API instead** is the fallback if step 3 doesn't work. A [merge](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) into the temporary branch surely gives "merged" **[doc]**. It makes an extra commit there, dated today, and must first be allowed by the rules on that branch. GitHub now recommends the asynchronous version.

### Case by case

| Case | What happens |
| --- | --- |
| Merge commit | Method above. The PR's own commits are in the default branch's history too. |
| Squash, rebase | The original commits are only in `refs/pull/N/head`. They must be fetched before the delete, cleaned and pushed as a temporary branch. The page shows the original commits, not the squash commit. The text names the cleaned squash commit. |
| Deleted fork | No problem in itself. The PR's commits are [in the repo](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/checking-out-pull-requests-locally) under `refs/pull/N/head`, also after the fork is gone **[doc]**. |
| Nothing left after cleaning | `git filter-repo` [drops commits that become empty](https://github.com/newren/git-filter-repo/blob/main/Documentation/git-filter-repo.txt) **[doc]**. If head equals base, GitHub is expected to refuse with 422 (the code is documented, this reason isn't) **[try]**. The tool sees it beforehand and doesn't ask. The number keeps its text issue. |
| Closed | Convert, close. The base branch isn't moved. |
| Open, branch in the repo | Convert with the real, cleaned branches. No temporary ones. |
| Open, from a fork | A fork PR needs both repos [in the same network](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) **[doc]**. The recreated repo starts a new network, so the old fork can't be the source. The PR comes from a branch in the repo. The author has to fork again and open a new PR. **Their old fork still holds the uncleaned history.** |
| Stacked (base is another PR's branch) | Merged and closed ones have their own temporary base, so nothing depends on another PR. Open ones use the real branches, which are all pushed by then. GitHub's newer "stacks" grouping isn't restored. |
| Draft | `draft: true` on create. In private repos [only on paid plans](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) **[doc]**. Together with `issue`: **[try]**. |
| Merge base unknown (base branch was once force-pushed) | Text issue. |

The tool checks the number of commits and changed files against the archive. A difference is listed, not hidden: cleaning can change it for good reasons.

### What stays behind

- **The temporary branches can go.** You [can delete a branch](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-branches-in-your-repository/deleting-and-restoring-branches-in-a-pull-request) of a merged or closed PR when no open PR uses it **[doc]**. That page speaks of the PR's branch. What the PR shows once its **base** branch is gone isn't documented **[try]**.
- **If the base branch is deleted while the PR is still open,** the outcome isn't documented in what was read **[try]**. So nothing is deleted before the state is right.
- **`refs/pull/N/head` stays for good.** That namespace is [read-only](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/checking-out-pull-requests-locally) **[doc]**. See "Safety".

### What the page shows

- The token's owner as author, and today as opened and merged date. The API has [no field for author or date](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) **[doc, by its absence]**.
- The temporary names, such as "merged 2 commits into `scrub-pr/2/base` from `scrub-pr/2/head`" **[try]**. The first line of the text names the real ones.
- The commits with their real authors and dates, and the token's owner as committer, because every commit is signed again. That is the same as for the code itself. No commit is made up in somebody's name.

## 3. Attribution and noise

**Faking is not possible, and the honest form is enough.** First lines of the text:

```text
Originally opened by example-user on 2025-03-04, merged on 2025-03-06 into main (merge commit abc1234).
Recreated after a history cleanup. Times and the author shown by GitHub are those of the cleanup.
```

Each comment and review follows in the same text, in order, under a line with name, date and kind ("approved", "requested changes", "on src/a.ts line 12"). **The old text itself is quoted, every line with `>`.** So it is visibly a quote, and an old comment can't imitate such a line, open a code block that swallows the rest, or hide something in an HTML comment.

- **Comments that were hidden** (spam, abuse) stay out. The text says "1 hidden comment left out".
- **Reviews are text only.** An approval in the token owner's name would be false.
- **Diff hunks are left out.** They are pieces of old files. The text gives the file and line.
- **An outside contributor keeps the commits, but not the PR in their profile.** One of the ways a commit [counts on a profile](https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference) is having opened a PR or issue in that repo **[doc]**, and that is lost. The token's owner gets the new PRs instead.
- **No `@`.** A mention [notifies people](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#mentioning-people-and-teams), but only those who can read the repo, and in an organization's repo only its members **[doc]**. So outsiders wouldn't be told, members would. The tool removes the `@` in front of names and teams, in the first lines and in old text. Inside code marks it stays, because `@types/node` needs it; that this doesn't notify is **[try]**.
- **No traces in other repos.** "By default, references generate a backlink" ([autolinks](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/autolinked-references-and-urls#avoiding-backlinks-to-linked-references)) **[doc]**. Old text such as `other-org/other#5` or a full link would write "mentioned this" into somebody else's issue, in the token owner's name, hundreds of times. Whether that shows once the repo is public is **[try]**. The tool puts short references to other repos in code marks **[try]** and writes links to them with `redirect.github.com`, which GitHub names for this **[doc]**. `#12` inside the repo stays a link.
- **Closing words.** GitHub documents them for a PR's description and for commit messages, not for an issue's text. In a PR they are [ignored unless it targets the default branch](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue) **[doc]**. Text issues and temporary bases are therefore safe. An open PR on the default branch would act when someone merges it, also on `Fixes other-org/other#5`. There the word is broken up, and the text says so.
- **Commit messages are another matter.** "The issue will be closed when you merge the commit into the default branch" (same page) **[doc]**. The first push of the cleaned code brings all old messages at once. Whether an open issue with a `Fixes #5` somewhere in the history is closed by that is **[try]**. This has nothing to do with PRs and concerns every scrub; it is try 14 of `385.md`.

### What fires

The rows on notifications, webhooks and apps hold for text issues too, so for step A.

| | Fires? | How it is kept quiet |
| --- | --- | --- |
| Notifications | Creating, commenting and merging [trigger them](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) **[doc]** | The repo is new and private. Only people watching it, or named, can get one. This can't be switched off per call. |
| Actions | No, they are off until the end | Workflows [don't run while Actions are off](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) **[doc]**. That nothing is caught up later: **[try]** |
| The repo's webhooks | No | They come back later, and inactive |
| Organization webhooks, installed apps | **Yes.** Organization webhooks [cover all its repos](https://docs.github.com/en/webhooks/types-of-webhooks) **[doc]** | The broker can't stop them. The rebuilt issues have the same effect today. The approval text has to say it. An app that obeys commands in comments could react to old text; the quote marks make that unlikely, not impossible. A review bot could comment on hundreds of PRs, so switch such apps off for the repo first. |
| CODEOWNERS | The file on the PR's **base** branch counts, and [an old base commit can have one](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) **[doc]** | Only people with write access are asked **[doc]**. So this runs before teams and collaborators are restored. Organization owners remain. Drafts don't ask anyone **[doc]**, but whether a draft can become "merged" by a push is **[try]**. |

### How long 400 PRs with 2,000 comments take

GitHub allows "in general" [80 content-creating requests a minute and 500 an hour](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#about-secondary-rate-limits) **[doc]**, and "some endpoints have lower content creation limits" without saying which. It also asks for [at least one second between writes](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#pause-between-mutative-requests) **[doc]**. The broker's own limit is the same 500 an hour. Example: 300 merged, 100 closed.

| | Writes | At 500 an hour |
| --- | --- | --- |
| Today: placeholders made and deleted | 800 | 1 h 36 min |
| Notice on every number (step A, numbers) | 400 issues + 400 closes = 800 | 1 h 36 min |
| Text issue, all comments in its text (step A, both halves) | the same 800, plus one for every text that is too long for one piece | about 1 h 40 min |
| Texts added later to the notices | 400 edits more | 48 min more |
| Real PRs, all comments in the text | 400 issues + 400 conversions + 100 closes = 900 | 1 h 48 min |
| Real PRs, each comment on its own | 2,900 | 5 h 48 min |

Moving the 300 base branches is one `git push` and isn't counted. **So the comments go into the text.** Only what exceeds GitHub's length limit (not found in the docs, **[try]**) goes into further comments, before the conversion. A repo's scrub then takes hardly longer than today.

## 4. Safety

### The texts (step A)

PR texts, review comments and commit messages quoted in them can hold exactly what the scrub removes. So they go through the same rules and the same scan as issue texts: titles, texts, comments, review comments, branch names, file names, label names. One finding stops the run.

- **Nothing goes back unseen.** The history is rewritten before the delete, so the old-to-new list of commits exists by then, and the tool can write all cleaned texts to a folder on the owner's machine. The owner looks through them there. The delete call then carries one digest per number, `pulls: { texts: { "12": "3f9a…" } }`. The approval names how many texts go back and how many don't. The broker writes only a text with exactly that digest. A number without one gets the notice.
- **Nothing is public.** The new repo is private. Whoever may read all private repos of the organization can read it. Making it public is always done by a person, and that publishes these texts too.
- **What cleaning doesn't reach:** pictures and attached files (the link stays and may still open the old file), words written another way, facts described without the word, text in pictures. An author's name that has to go must be in the rules like any other word. The list before the approval says this.
- **A mistake can be repaired.** Edit the issue, then remove the old version from its edit history. A person with write access [can do that on the website](https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment) **[doc]**; the API can't. Deleting the issue instead loses the number for good.
- **Old commit ids** in texts are translated. One that isn't in the list is left out, because an old id can still lead to the old commit in a public fork.

### The commits (step B)

**This is the real price.** A pushed PR head is new public surface once the repo is public, and a mistake can't be undone: `refs/pull/N/head` can't be pushed to or deleted by us, and GitHub's API has no way to delete a PR: [its list of PR mutations](https://docs.github.com/en/graphql/reference/pulls) only deletes reviews and review comments (there is `deleteIssue` for issues) **[doc, by its absence]**. The way out would be a second scrub or GitHub Support, which can remove a PR's commits or the whole PR, but [only helps with sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository#fully-removing-the-data-from-github) whose risk can't be ended by changing a password or key **[doc]**. A name isn't sure to count.

**Where cleaned heads come from.** The outside tool (`repo-scrub`, base design §1 and §8) rewrites the history. It runs with the owner's own git access. The broker never touches git. Today:

- its full copy (`git clone --mirror`) contains `refs/pull/*`, and it goes into the backup;
- its **scan leaves `refs/pull/*` out on purpose** (brief, "Clone with `--no-local`…"), and the design's ref rules don't name them.

`git filter-repo` can clean those refs too. Its [`--sensitive-data-removal`](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository) fetches all refs for that reason **[doc]**. The tool needs these changes:

1. Include `refs/pull/N/head`. Drop `refs/pull/N/merge`, which are GitHub's test merges.
2. Clean, re-sign and scan them like every branch. One finding stops the run, before anything is pushed.
3. Work out base and head with the old commits, then translate them with the old-to-new list (`commit-map`).
4. Push them under temporary names, clone afresh, scan again. **Only then may the broker convert.** Before that, a bad branch isn't yet tied to a PR.
5. Include `refs/pull/*` in the final `verify`.

**What the broker checks itself:**

- When it takes its snapshot, it reads each PR's state, head, base and commit ids from GitHub. It does not take them from the tool.
- Before a conversion it reads both branches: they are at the commits named in the call, and head is ahead of base.
- **None of the commits between them has an old id.** Every commit is re-signed, so every id has to be new. This catches the worst mistake, pushing the old heads. A PR where an old id appears stays a text issue.
- `list commits` ends at [250 per PR](https://docs.github.com/en/rest/pulls/pulls#list-commits-on-a-pull-request) **[doc]**. Above that the ids are read page by page from the commit list, or the PR stays a text issue.
- After it: the number, the commits and the state are what was asked for.

**What it can't check:** whether the cleaning was complete. The broker doesn't know which words are being removed. The same is true today for rebuilt issues: it writes the text it is given. A list of forbidden words, given to the broker by root and compared with every title, text and patch, would be a real second check. It should cover issues as well, so it is an issue of its own. I would want it before real PRs are used on a public repo.


## 5. GitHub's own importers

| | Usable? |
| --- | --- |
| **Enterprise Importer** | **No.** From GitHub.com it goes [to an account on GitHub Enterprise Cloud](https://docs.github.com/en/migrations/using-github-enterprise-importer/migrating-between-github-products/about-migrations-between-github-products), and repos owned by personal accounts aren't migrated **[doc]**. A Team plan isn't named as a target. It copies "Git source (including commit history)" and the edit history of comments **[doc]**, so exactly what has to go. It needs a [classic token](https://docs.github.com/en/migrations/using-github-enterprise-importer/migrating-between-github-products/managing-access-for-a-migration-between-github-products) **[doc]**. Authors become [placeholder people ("mannequins")](https://docs.github.com/en/migrations/overview/mannequins-and-user-activity), which organization members can claim **[doc]**. The pages I read don't say whether numbers stay. |
| Same, with a cleaned archive | The API has fields for an [own git and metadata archive](https://docs.github.com/en/graphql/reference/migrations#startrepositorymigration) **[doc]**. I found no description of the metadata format. It would be the only way to real dates and separate authors, but on Enterprise Cloud and unsupported. |
| **Source imports API** | **No.** [Retired](https://docs.github.com/en/rest/migrations/source-imports), off since April 2024. It only took git history **[doc]**. |
| **Migrations (export) API** | **Not for bringing back.** It [exports for Enterprise Server](https://docs.github.com/en/rest/migrations/orgs), and imports "cannot be started using the REST API" **[doc]**. |

## 6. Rules that could get in the way

- **The repo's own rules and branch protection** aren't back yet, if this runs before onboarding. It should.
- **Organization-wide rulesets apply at once.** They can [limit who creates, moves and deletes branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) and demand signed commits **[doc]**. An allowed list of branch names, as CLDMV has, refuses `scrub-pr/…` unless the pushing user may bypass it. The prefix therefore has to be configurable, and the tool tries one branch before pushing hundreds.
- **Required reviews** don't stop the method: an indirect merge counts "even if branch protection rules on that pull request were not satisfied" **[doc]**. They would stop the fallback through the API. A rule that demands PRs for every branch would block moving the base.
- **PRs switched off, or for collaborators only:** [repo settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/disabling-pull-requests) **[doc]**, open by default in a new repo. The token's owner has write access anyway. There is also a [limit on open PRs per user](https://docs.github.com/en/rest/interactions/repos), which matters only for open ones.
- **The two repo switches** `has_pull_requests` and `pull_request_creation_policy` aren't in the snapshot today. They are row 6 of `385.md` (part H there).

## The smallest design

### Step A: an issue on the PR's number

Two halves. Each can be released alone, the numbers first.

**Numbers (in the broker 200 / 420, in the tool 60 / 80).**

- The snapshot gets a list of all PRs with number and state. Today it only has their count. The reserve of the delete reads the list again and refuses if a number is new.
- On a number of that list `placeholder_create({ kind: "pull" })` creates an issue with a fixed title and text: `Pull request 12 (text not brought back)` and `This number belonged to a pull request, merged. Its text was not brought back after a history cleanup.` No name, no word of the old PR, so nothing can leak.
- **A plain placeholder on a PR's number is refused.** It would be deleted later and the number lost.
- The issue goes into a new list, `pulls`, by original number, with its node id and `closed: false`, not into `placeholders`. `walkComplete` (`reservations.ts:330`) and `finish` (7798) then don't demand its deletion, and `placeholder_delete` refuses it.
- Then it is closed, also when the PR was open: the notice is no task. The PRs that are still open are named under "do first" in the approval, so that they can be merged or closed before.
- Before the delete the tool saves `prs.json` with everything a later text or real PR needs, and the delete needs the agent's word `pulls: { saved: 14 }`, equal to GitHub's count. The broker can't check that file. So it also saves its own copy, `pulls.jsonl`, and a missing or outdated one stops the delete (K6 in part 5 of [385.md](385.md), decided on 2026-12-23; not in the sizes here). Edited reviews and comments count as outdated. Edit history, reactions and the timeline of a pull request are in neither file; the approval names them under "lost".
- Numbers that were deleted issues keep the empty placeholder, which is deleted as today.

**Texts (140 / 310 and 250 / 380).**

- The tool builds the cleaned text, see "Attribution" and "Safety". `placeholder_create` takes `pull: { title, body }` and checks the digest that the delete approved.
- A text too long for one issue continues in comments. `comment_rebuild` accepts numbers of the `pulls` list for that; today it takes only rebuilt issues.
- **The texts can come later.** They are then edited into the notices. The first version in the edit history is the notice, which holds nothing. After `finish` that is an ordinary issue edit, without the digest check.

**A crash in the middle.**

| Where | What happens |
| --- | --- |
| Before GitHub answered the create | The number is claimed. The next call reads it: free, so it creates; or our issue, so it takes it over, as today (`preCheckNumber`, 8113) |
| Taken over, but as what? | The hidden marker has a kind of its own, `pull`. With today's kind, `placeholder`, a retry without `kind` would put the issue among the ones to delete, and the number would be gone |
| Created, not yet closed | The number is right already, the walk goes on. A second call with the number closes it. `finish` refuses while one is open |
| Landed on another number | The chain stops, as today. Root's `resume --accept-shift` has to put it into `pulls`, not into `placeholders` |
| Between text and further comments | Each comment has its own marker, so none is written twice |
| A chain opened before the update | Its snapshot has no list. Before the delete it takes a new one. After the delete it goes on as today, because its approval said so |

**Does it keep step B possible?** Yes, if what B needs outlives the scrub. The broker forgets a finished chain after 30 days, and with it the key of its markers. So the tool also saves the list from number to issue id. In a finished repo the issues are closed, so B depends on try 3 or has to reopen them first.

### Step B: the conversion

A new action, `pull_restore({ number, head, base, state, scrubToken })`. It runs in `walked`, before onboarding and before teams and collaborators.

1. It makes the checks from "Safety".
2. It converts and records the result.
3. For a closed PR it closes. For a merged one it answers "move the base". The tool moves all of them with one push and calls again, and the broker records `merged` once GitHub says so.
4. `finish` wants every `pulls` entry to be merged, closed, open or left as text, each with a reason, and lists the text ones in `manual.md`.

The tool deletes the temporary branches with one push at the end.

This can run in a scrub that is still going on, with the issues left open until the conversion. New budget: `pulls`. The approval text says: "400 pull requests come back in your name, dated today. Outside authors are named only in the text. Apps and organization webhooks will see them. They can't be deleted afterwards."

### Example: `example-org/repo`, 6 numbers

```text
main:   A ── B ── M2 ── S4          M2 merges PR 2, S4 is PR 4 squashed
PR 2:   A ── C1 ── C2               by example-user, merged with M2
PR 4:   M2 ── D1 ── D2              squash-merged as S4
PR 5:   B ── E1                     closed, its fork is deleted
```

A name in file `A` is removed, so every commit gets a new id (written `A'`).

| # | Was | Walk | After the push | Result |
| --- | --- | --- | --- | --- |
| 1 | issue | transferred back | – | **exact** |
| 2 | merged PR | issue | base at A', head at C2'; convert; base moves to C2' | **merged PR**, 2 commits by example-user, author is the token's owner |
| 3 | issue with the name in it | rebuilt | – | cleaned text, token's owner as author (as today) |
| 4 | squash-merged PR | issue | base at M2', head at D2'; convert; base moves to D2' | **merged PR** with D1' and D2'. The text names S4' |
| 5 | closed PR | issue | base at B', head at E1'; convert; close | **closed PR** |
| 6 | issue | transferred back | – | **exact** |

**Exact:** the numbers, so `#2` in old texts still leads to PR 2; title, text, commits, commit authors and dates, the cleaned changes, merged or closed.

**Different:** the PR's author, all its dates, branch names on the page, comments and reviews as one text.

**Gone:** approvals and requested reviewers, check results, line comments at their lines, reactions, edit history, the "Merged" link to M2 or S4, the external author's PR in their profile. Labels, milestone and assignees could be set like on an issue; left out here.

## Size

Estimates. Existing walk code is reused.

| Step | What | Source lines | Test lines |
| --- | --- | --- | --- |
| A numbers | Broker: PR list in the snapshot and at the delete, notice, own marker, `pulls` list, closing, `finish`, root's `resume`, help, docs | +200 | 420 |
| A numbers | Outside tool: `prs.json` with reviews, commits, merge data; list of issue ids | +60 | 80 |
| A texts | Broker: digests, `pull` text, further comments, approval text | +140 | 310 |
| A texts | Outside tool: PR to one text (names, dates, quotes, no `@`, no links to other repos, no hunks, length), folder to look through | +250 | 380 |
| B1 | Broker: head, base and commit ids in the snapshot | +110 | 220 |
| B2 | Broker: `pull_restore`, its reads and writes, the states, ways out, approval text | +420 | 900 |
| B3 | Outside tool: `refs/pull` cleaned and scanned, bases, temporary branches, two scans, clean-up | +380 | 650 |

**Step A: numbers 260 source and 500 test lines, texts 390 and 690, together 650 and 1,190. Step B: about 910 and 1,770**, over half of it in the broker. The earlier figure for step A, 380 and 700, left out the PR list, the digests, the marker, the further comments and the bigger `prs.json`. Step A comes after [#382](https://github.com/CLDMV/gh-broker/issues/382) and [#386](https://github.com/CLDMV/gh-broker/issues/386), whose action table gets the new row.

## To try on GitHub first

On a throwaway private repo in an organization on the Team plan, with the kind of token scrub uses. One question each:

1. Convert issue 2 with `issue: 2`. Is the PR number 2, and are title, text, comments and labels kept?
2. Does this work with a fine-grained token that has Pull requests write?
3. Does it work on a **closed** issue? (Needed to add PRs later.)
4. Move a temporary base branch to the head with `git push`. Does the PR become "merged", and how fast?
5. The same with 50 base branches in one push.
6. If 4 fails: merge through the API into the temporary branch.
7. Delete head and base branch of a merged PR. Are state, commits and changes still shown? Again a day later.
8. The same for a closed PR.
9. Convert where head equals base. Is it refused, is the issue unchanged, and is the next number unchanged?
10. Convert with `draft: true`. Does a draft become "merged" by a push?
11. An old base commit with a CODEOWNERS file: who is asked?
12. An `@name` in code marks, with a second account that can read the repo: is there a notice?
13. Actions off, convert, push, Actions on: does anything start afterwards?
14. How long may the text be?
15. Push `scrub-pr/1/base` under the organization's rulesets.
16. Look at the finished page of a merged PR.
17. In a text issue: a reference to another repo in code marks, and one with `redirect.github.com`. Does the other issue show anything, before and after the repo is made public?

Step A's numbers need none of these. Its texts need 12, 14 and 17. Number 1 decides whether step B holds at all. Numbers 4 and 7 decide about merged PRs.

## Risks

- **A leak that comes back for good.** The largest one, see "Safety".
- **The rule for merged PRs is GitHub's own behaviour, not a promise.** If it changes, the PR stays open. The broker sees that and can close it, with "merged on …" in the text.
- **A flood in apps and webhooks** that the broker can't stop.
- **It looks like the token's owner wrote everything**, in lists, searches and statistics. The first line corrects that only on the page itself.
- **More steps between delete and finish.** Because a failure leaves a text issue, none of them can block the end.
- **Personal accounts:** no drafts in private repos on the Free plan. Everything else should be the same, but isn't tried.

## Compared

| | Archive only | Notice (A, numbers) | Text issue (A, both) | Real PRs (A and B) |
| --- | --- | --- | --- | --- |
| `#2` in old texts | leads nowhere | leads to the notice | leads to the text | leads to the PR |
| Who can read the text | the owner, offline | the owner, offline | everyone who can read the repo | the same |
| Changes and commits visible | no | no | named only | yes |
| Shown as | – | a closed issue | a closed issue | a merged or closed PR |
| New leak risk | none | none | texts. Can be repaired by hand | texts and commits, not deletable |
| Can be improved later | **no, the number is gone** | yes | yes | – |
| GitHub behaviour to rely on | none | none new | tries 12, 14, 17 | tries 1, 4 and 7 |
| Writes for 400 PRs | 800 | 800 | a little over 800 | about 900 |
| Lines, source / tests | in `385.md` | 260 / 500 | 650 / 1,190 | 1,560 / 2,960 |

## Recommendation

1. **Real PRs: after v0.21.2.** They depend on three undocumented behaviours and on changes to the outside tool, whose push step isn't built yet. A mistake is permanent.
2. **Step A, numbers: in v0.21.2.** It needs no new permission and no new GitHub behaviour, can't leak anything, and keeps everything else possible. If the release can't take it: don't scrub repos whose PRs matter until it is there.
3. **Step A, texts: next.** Nothing is lost by waiting, because they fit into the notices later.
4. **Also now, without broker code:** the outside tool's backup must be kept, not only until `finish`. Needed later are the full copy with `refs/pull/*`, `prs.json` with head, base and merge commit ids, the rules, the old-to-new commit list and the list of issue ids. The broker also saves the old code (K8 in part 5 of [385.md](385.md)), and its `code.bundle` has every `refs/pull/N/head` as well, checked against GitHub's list of refs, and root can hand it out for step B. Then the tool's full copy is no longer the only one. `refs/pull/N/merge` isn't compared, because GitHub changes it by itself; step B doesn't depend on it, since the merge commit ids are in the saved data. **This backup holds the uncleaned data**, so it belongs offline with the owner, never on GitHub.
5. **This week, if wanted:** tries 1, 3, 4 and 7. They take minutes. If 1 fails, step B is off and step A is the final answer.

**Adding PRs later to a finished repo** would work like step B, but with Actions, teams, rules and webhooks already back. It needs Actions switched off meanwhile and its own approval, because the scrub is over by then. It depends on try 3, or on reopening the issue first.

## Decided, and for later

**Decided on 2026-12-23:** the numbers are in v0.21.2 (pull request 3 of part 5 in [385.md](385.md)). The texts come later. Nothing is lost by that.

To be decided when the texts are built:

1. All comments in one text, or each on its own (about 6 hours instead of 2 for the example)? Recommended: one text.
2. Open PRs from forks: recreate them from a branch in the repo, or leave a text issue that asks the author to open them again? Recommended: the text issue. It is clearer, and nobody else's branch ends up in the repo.

## Not verified

- That issues and PRs share one row of numbers and that GitHub gives them out in order isn't stated in the pages read. Scrub relies on it today.
- Everything marked **[try]**, and all sizes.
- The docs were read through a page reader that returns quotes. The API texts were compared with GitHub's published API description, as saved for `385.md`.
- The outside tool was read as brief and design, not as code.
