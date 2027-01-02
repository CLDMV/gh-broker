# Switches GitHub shows nobody

Piece 4 of [BY-HAND.md](BY-HAND.md), row 8. Design only, nothing is built or run. It needs the list of 385's pull request 4 (`src/scrub/inventory.ts`). **No choice is left for the owner.**

Eleven settings can't be read or set by any call. The agent asks about them in the chat before the first approval, the opening's approval prints the answer, and its code confirms it. What is in use comes back at the end as a list to put back by hand.

## 1. The switches and their pages

**GitHub's docs give a click path for each, never an address.** `✓`: by that path the switch is on the linked page itself. `†`: the link is the repo's settings, and the menu entry is named beside it. Longer addresses for these are left out, because none could be confirmed.

| Name | The question: is this so? | Link after `https://github.com/example-org/repo` | Where on the page | GitHub's default |
| --- | --- | --- | --- | --- |
| `closing` | Merging a linked pull request does not close the issue | `/settings` ✓ | General, Issues: "Auto-close issues with merged linked pull requests" | [closes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/managing-auto-closing-issues) |
| `wiki` | Everybody may edit the wiki | `/settings` ✓ | Features: "Restrict editing to collaborators only" | [collaborators only](https://docs.github.com/en/communities/documenting-your-project-with-wikis/changing-access-permissions-for-wikis), said for public repos |
| `lfs` | LFS files are in the downloads | `/settings` ✓ | Archives: "Include Git LFS objects in archives" | [not included](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/managing-git-lfs-objects-in-archives-of-your-repository) |
| `pushes` | A push may change only so many branches and tags | `/settings` ✓ | General, Pushes | [no limit](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/managing-the-push-policy-for-your-repository) |
| `archive` | The repo is kept out of the GitHub Archive Program | `/settings` ✓ | Features: "Preserve this repository" | [included](https://docs.github.com/en/get-started/archiving-your-github-personal-account-and-public-repositories/opting-into-or-out-of-the-github-archive-program-for-your-public-repository), public repos |
| `prebuilds` | Codespaces prebuilds are set up | `/settings` † | menu: Codespaces | [none until set up](https://docs.github.com/en/codespaces/prebuilding-your-codespaces/configuring-prebuilds) |
| `reviews` | Only chosen people may approve pull requests | `/settings` † | menu: Moderation options, Code review limits | [everybody](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/managing-pull-request-reviews-in-your-repository), said for public repos |
| `reports` | Reported content is set to something other than "Prior contributors and collaborators" | `/settings` † | menu: Moderation options, Reported content | [that one, for repos made after March 3, 2023](https://docs.github.com/en/communities/moderating-comments-and-conversations/managing-how-contributors-report-abuse-in-your-organizations-repository) |
| `dependabot` | The repo has Dependabot rules of its own | `/settings` † | menu: Advanced Security, Dependabot rules | [none until made](https://docs.github.com/en/code-security/dependabot/dependabot-auto-triage-rules/customizing-auto-triage-rules-to-prioritize-dependabot-alerts) |
| `submission` | Automatic dependency submission is on | `/settings` † | menu: Advanced Security, Dependency graph | [has to be enabled](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/configuring-automatic-dependency-submission-for-your-repository) |
| `marketplace` | An action of this repo is on the Marketplace | `/releases` ✓ | the pencil beside the release: "Publish this action to the GitHub Marketplace" | [not published](https://docs.github.com/en/actions/how-tos/create-and-publish-actions/publish-in-github-marketplace) |

- Every question is asked so that "no" means "as GitHub sets it", and nothing has to be put back. That is all "not in use" says.
- **`reports` was wrong in the last version.** An older repo can have another setting without anybody having chosen it, so "as GitHub sets it" was no safe question. It now names the value. It exists only in public repos of an organization; elsewhere it isn't asked. `archive` is asked only for public repos. **A repo that is private now and public later:** the approval of `publish` prints both, where they were never asked, under `You weren't asked about these`, with the link.
- **Apps limited to chosen repos** aren't asked about and keep their line in every approval.

## 2. One text for every agent

`askText(repo)` in `src/scrub/switches.ts` (new) builds the text from the table. It is used in two places, so they can't differ:

- **The help:** as the description of `reserve`'s argument `switches`, with `OWNER/REPO` in the links.
- **The answer of `reserve`** for an opening where a switch was never asked about: as `ask`, with this repo's links and only the names still open. In a batch once per repo that needs it.

```
Before you reserve an opening, ask the owner in the chat about the settings below. GitHub shows them to no program, and the new repo won't have them. Send the list with its links, and ask which are in use in this repo or any other of the same owner. "No" and "not sure" are full answers. Then pass them in "switches": "unused" for no, "unsure" for not sure, and "used" with the value in the owner's own words. That way there is one approval to read. Don't answer for the owner, and don't guess. Without an answer the scrub goes on, and the approval says that the owner wasn't asked. What you were already told for this owner is kept; leave it out.
- lfs: LFS files are in the downloads? https://github.com/OWNER/REPO/settings, under Archives: "Include Git LFS objects in archives"
- reviews: Only chosen people may approve pull requests? https://github.com/OWNER/REPO/settings, menu: Moderation options, Code review limits
… (one line for each name)
```

In the answer of `reserve` one sentence stands before it: `The owner wasn't asked about 11 settings. The reservation stands. To add the answers, cancel it, ask, and reserve again; the slot is free when this reservation would have expired, and a short wait after that.`

**It is an answer and not a refusal.** A refusal would stop scrubs, and every existing test that reserves an opening would need the new argument. A canceled reservation holds its slot until its old end (15 minutes) plus the wait, which is the reason to ask first.

## 3. The argument

```ts
switches?: {
	used?: Record<string, string>;   // { lfs: "LFS files are in the downloads" }
	unused?: string[];               // in no repo of this owner
	unsure?: string[];
}
```

On `reserve` with `kind: "open"`, and on each item of a batch of openings. A continuation doesn't take it.

- **Also with `kind: "delete"`,** single or per item. This is the one thing added to what was decided: it is the last moment the old page can be looked at, and the delete's approval prints the same lines. The delete's code confirms it. About 10 lines.
- An unknown name, or one in two lists, is refused. A name in none counts as not asked, unless the owner's earlier answer covers it.
- **A value** is one line of 1 to 200 characters. Line breaks and control characters are refused; `escapeText` prints it in quotes. A refusal names the switch, never the value: `The value for lfs is longer than 200 characters.`
- **Found while reading the approval:** the agent cancels and reserves again with the value. No code has been used, so it stays at one.

## 4. The approval

```
SETTINGS GITHUB SHOWS NOBODY. What you said; the broker can't check it.
 In use here, to be put back by hand at the end:
  LFS files in downloads: "LFS files are in the downloads"
   https://github.com/example-org/repo/settings, under Archives
 Not in use in any repo of example-org, as you said on Dec 27, 2026: issues close on merge, wiki, limit on pushes, …
 Not sure. Look now, or this may be lost:
  Who may approve pull requests: https://github.com/example-org/repo/settings, menu: Moderation options, Code review limits
 You weren't asked about these. If one is in use, it is lost:
  Codespaces prebuilds: https://github.com/example-org/repo/settings, menu: Codespaces
 If something here is wrong, don't give the code. Tell the agent.
```

An empty part is left out. In a batch the "not in use" line stands once per owner; the rest stands in each repo's block. The digest of the approval covers all of it.

## 5. What is kept

- **Per owner,** in `scrub-state.json`: `switches: { [ownerId]: { [name]: { at, version } } }`, only for "not in use". It isn't tied to a chain, so the 30-day clean-up leaves it. `import` brings the file's own; after `reset` it is asked again. When a question or a default changes, its `version` goes up and it is asked again.
- **Per repo,** on the chain: `switches: { used: { [name]: { value, done?: { at, by } } }, unsure: string[], unasked: string[] }`.
- Both are saved only with the code, in the save that opens the session (`approvedChange`), in a batch at `batch_approve` and copied to the chain by the draw. What was passed with a delete is saved with the delete's code, for the owner as well as the repo. Canceled, expired or refused: nothing is saved.
- **"In use" in one repo ends the owner's "not in use" for that name.** The next repo is asked again.

**One function:** `spokenFor(name, owner, chain)` in `switches.ts` answers `used` with the value, `unused` with the date, `unsure` or `unasked`. The approvals, `finish`, `session_status`, `manual.md` and root's commands all use it. Any doubt, such as an old version, is `unasked`: more text, never less.

## 6. Put back

From the moment the new repo exists, `session_status` and `finish` print this, and `manual.md` gets the same lines when the repo is created:

```
PUT BACK BY HAND in example-org/repo: 1 of 2 still open. The broker can't check these; a tick only records that somebody said so.
 [ ] LFS files in downloads: "LFS files are in the downloads"
     https://github.com/example-org/repo/settings, under Archives
 [x] Limit on pushes: "5 at most", ticked on Dec 28, 2026 by the agent
Never answered, so perhaps lost: Codespaces prebuilds
```

- **The link is the same address as before,** because the new repo has the old name. That is why it is printed only once the new repo exists.
- **Ticking off:** `switch_done({ repo, name, scrubToken })`, no code, also after `finish`. By root: `sudo gh-broker scrub switch-done <chain> <name>`. Both call `tickSwitch(chain, name, by)`. A name that isn't open is refused. Finished and retired chains count; with two of one repo it is the newest that has its new repo. Without the key only root's command ticks, or the agent a scrub was handed to (`hand-over` in [by-hand-on-server.md](by-hand-on-server.md) moves finished chains too).
- **An open entry doesn't hold `finish`; `finish` names it.** The broker can't check a tick, so a stop would only bring blind ticks. And `reports` and `archive` can be set only once the repo is public. The approval of `publish` prints the open ones too.
- `abort` drops the list: the old repo still has its switches. The chain goes 30 days after its end, open entries included; `manual.md` stays.

## 7. Where the value may appear

- **Nothing writes it to GitHub.** Should a later part do so, it goes through 536's writer, which checks every text against the list of words. The value comes before that list, so it is checked when the list arrives, like the session name. A hit doesn't stop anything: `switchText(entry, list)` then gives `(holds a listed word, not shown)` for everything but approvals and root's terminal.
- **Never in the journal or an audit row.** `manual.md` is the trap: a line that can't be written there goes to the journal whole. So a manual entry gets a second field, `value`, which is written to the file and never logged. The journal then has the line with `(value not logged)`.
- The state file and `manual.md` hold it, both readable by root and the broker only.

## 8. What stays uncertain without the screenshots

The old condition, a look at a new test repo, falls away. So this isn't known:

- **The defaults come from GitHub's docs, not from a look.** For `wiki` and `reviews` they are given only for public repos. If one is wrong, a "no" loses that switch without a word.
- **An organization can set some of them itself,** such as code review limits or dependency submission. The new repo then differs from GitHub's default. The questions ask about the state, so the answer is still right, but nobody is told that the new repo differs.
- **Menu names change.** The links to `/settings` survive that; the words beside them may not.
- **An owner who answers from memory can be wrong.** The approval says that nobody checked.

## 9. Rows that fail first

`tests/scrub-switches.test.vitest.mts`:

1. Reserve with all three lists, code, session: the text exactly; owner and chain hold what was printed.
2. No `switches`: the opening goes on, the approval says "You weren't asked", and the answer holds `ask`. The help's text and that one are the same but for the repo.
3. A second repo of the owner: not asked again, the date is printed. Another owner: asked.
4. "In use" in the second repo: the owner's "not in use" is gone for the third.
5. Canceled, expired, wrong code: nothing saved. Reserved again with a value: printed, one code used.
6. Unknown name, a name in two lists, a value with a line break, an empty one, 201 characters, a continuation: refused, and the value is in no refusal, journal or audit row.
7. `manual.md` can't be written: the journal has the line without the value; the later write has it.
8. A value with a listed word: masked once the list is there, and the scrub goes on.
9. `finish` with an open entry goes through and names it. Two finished chains of one repo: the newest is ticked. Ticked by call and by root: the same chain but for `by`. Ticked after `finish`. Not open: refused.
10. Before the new repo exists nothing is listed; after `abort` nothing is.
11. A batch over two owners: one line each, values per repo; a draw that is refused saves nothing on a chain.
12. A value passed with the delete: printed and saved. The digest changes, so a delete reserved before is refused.
13. A private repo isn't asked about `archive`, and `publish` then prints it as not asked; a personal account isn't asked about `reports`. A raised version is asked again.
14. Survives the state file, `import` and the clean-up; after `reset` it is gone.

## 10. Files and size

| File | Change |
| --- | --- |
| `src/scrub/switches.ts` (new) | table, `askText`, faults, `spokenFor`, `switchText`, `tickSwitch`: +105 |
| `src/scrub/{service,reservations}.ts` | the argument in open, delete and batch, the block, `finish`, `publish`, `session_status`: +95 |
| `src/scrub/{types,store}.ts` | both records, `value` on a manual entry: +40 |
| `src/cli/scrub.ts` | `switch-done`: +20 |
| `src/core/verbs/scrub/actions.ts`, `docs/scrub.md` | argument and action: +15 |

**About 275 source and 345 test lines.** Before: 140 / 180. On top came values per repo, the list to put back, ticks, the shared text and the split manual entry. The kind `answer` and `answer_save` are gone.

**Existing tests,** by reading, not run: `scrub-help-arguments` gets `switches` in the optional arguments of the opening, the delete and the batch, and a case for `switch_done`; `scrub-help-actions` a line for the action if it lists them. `scrub-phases-reserved` no longer changes, since there is no new kind. Tests that compare `reserve`'s whole answer would see `ask`; none was found, but the search was by pattern. Exact lines come for sign-off when built.

## For the second half (after the review of part 1)

- `publicOnly` moves to the inventory's `repo: "public"` (it changes a line of scrub-list, so it needs the owner's sign-off).
- The delete's part.
- The put-back list uses the wording of part 1's approval: "As in a new repo, in every repo of X, as you said on …:", "As in a new repo, here:", "Different from a new repo here, to be put back by hand at the end:", "You weren't asked about these. If one was changed, the change is lost:".
- `manual.md` in part 1 leaves out only what was answered as in a new repo (`here`, `unused`). `used` and `unsure` keep their lines until the put-back list carries them.
