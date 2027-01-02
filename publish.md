# Making a repo public as an agent's call

Piece 3 of [BY-HAND.md](BY-HAND.md), rows 5 and 7. Design only: nothing is built or run. Needs the search of [536.md](536.md) and works on the recreated repo. It replaces "that stays a person's step" in [397.md](397.md) for the scrub's own repo. **No choice is left for the owner.**

**The broker** searches what it reads through GitHub's API anyway. **An agent** searches the files and their history with a command that comes with the broker, on a fresh clone. The approval prints both and says whose word each one is.

## 1. What visitors can see, and who searches it

| What | Searched by | How |
| --- | --- | --- |
| Issues and pull requests: title, text, comments, reviews, old versions, old titles | Broker | It lists all of them itself, also those that came from outside the scrub, and reads each afresh. 536's reader doesn't ask for pull requests yet; that is added |
| Description, homepage, topics, labels, milestones, names of environments | Broker | One read each |
| Files in every version, their paths, commit messages, names and addresses of authors and committers, notes, signed tags | Agent | The command, part 2 |
| Names of branches and tags, `refs/pull/N/head` with their commits | Agent | The same clone |
| Wiki with its history | Agent | A second clone, **also when the wiki is switched off:** in a public repo anybody can clone it then too (tried) |
| Releases: name, text, tag, names of files | Broker | GitHub's list |
| Discussions, comments on commits | **No** | Printed with their number |
| Runs with their logs, artifacts, check results, deployments | **No** | Number of runs and deployments |
| Files at releases, pictures and other binary files, compressed files, files over 20 MiB, files kept with LFS, files attached to issues | **No** | Those in the clone are counted by the command |
| Commits that a forced push replaced. They stay readable, and the public activity page links them | **No** | GitHub's activity list gives number and addresses |
| Packages, linked boards; old clones, forks and caches of the old repo | **No** | Not changed by the switch. One fixed sentence |

An empty part is printed as `none`. A part that can't be read is never "none": it goes under NOT SEARCHED with its reason. The list always ends with the sentence that anything else GitHub shows wasn't searched either.

## 2. The command for the files

```
gh-broker search example-org/repo --lock <state>/<scrub-id>/lock.json
```

It needs no root and runs as the agent's user, with the git access that user has. The agent that cleaned the code has a second agent run it; that agent needs only this line.
1. It connects to the broker through the agent's own socket, as `gh-broker connect` does, and gets the approved list with `search_words {scrubToken, repo}` (`repo` is OWNER/REPO as typed; the broker refuses one that isn't the chain's name, before anything is cloned), which answers `{ list, words, private, wiki }` (`wiki` is the repo's `has_wiki`: the command has no API access of its own).
2. It clones with `git clone --mirror` into a new folder with 0700. There is no option to use an existing clone, a depth or a filter. It stops if the clone is shallow or `git fsck --connectivity-only` fails. **For the wiki it always asks,** whatever the repo's settings say: 404 is "none" in a public repo, and in a private one whose `has_wiki` is true. With `has_wiki: false` it is `wiki: "unsure"`, because a switched-off wiki may answer the same. Every other failure is `wiki: "unread"` in the report and goes under NOT SEARCHED, never "none".
3. **Every git call has `GIT_NO_REPLACE_OBJECTS=1`.** Otherwise git follows `refs/replace/*`, which cleaning tools like `git filter-repo` can leave behind, and hides the replaced commits. **Contents:** `git rev-list --objects --all` and `git cat-file --batch` give every file version, commit and tag once. **Paths:** `git log --all --root -m --no-renames --raw --no-abbrev -z` gives every path each commit added, changed or removed, with its commit and file version. rev-list alone isn't enough: it prints one path per version, so a file renamed and renamed back never shows the other name (tried). A tag that points straight at a tree isn't in that log; its tree is walked. Contents, whole paths and ref names go through `wordsIn`.
4. It sends the report with `search_report` itself, prints numbers and places with the words masked, and deletes the clone, also after an error.

**The list never leaves memory.** It comes over the socket, not as an argument, environment variable or file, and git never gets it. `ps` shows the repo and the path of the lock file, not the token in it. `search_words` answers only the chain's agent, with the scrub token, for the approved list; neither the words nor the answer is logged. An agent could make that call itself and would then have the words in its transcript, but the cleaning agent already knows them. **One place for the spelling.** The command is part of the package and imports `src/scrub/words.ts` of 536, as the broker does. The report carries one digest over the three built files that decide what is found, `words`, the reader (`git-search`) and the command; the broker compares it with its own and refuses another. The version wouldn't do, since two checkouts can share it.

**The report,** the smallest that is bound to the state of the repo:

```ts
{ list, rules, refs,                         // id of the word list; digest of the three files; one SHA-256
  counted: { commits, files, refs }, unread: { binary, lfs, large, encoding, commits, tags },
  found: { kind, path?, commit?, words }[],  // at most 40; kind: file, path, message, author, committer, tag or name
                                             // (of a branch or tag); path masked, words = how many different ones
  places,                                    // how many there are in all
  wiki: { … } | null | "unsure" | "unread" }
```

`search_report {scrubToken, repo, report}` answers a text, which the command prints. The broker also compares the wiki's refs in the report with GitHub's own, and checks a wiki reported as `null` with GitHub itself. `unread.commits` and `unread.tags` count commits and tags over 20 MiB, which aren't searched; they go under NOT SEARCHED. **Open, for the second part:** with an empty list the command says that there is nothing to search and ends with 0 without a report; whether the broker wants one anyway is decided there. `unread.encoding` counts the files, names, commits and tags that are not UTF-8 and whose encoding is not named or not known; they were searched byte for byte, so a word with a letter outside ASCII can be missed in them, and it is 0 when the list has no such word. It goes under NOT SEARCHED; `counted.files` includes the unread files, so the approval says "of which". The broker checks the shape: commits as hex, whole numbers, paths up to 500 characters. **A second report** for the same refs, wiki and list doesn't replace the first: the one with more places counts, and the approval says so. `refs` is one digest over **every** ref with its commit, sorted, without `HEAD` and `refs/pull/N/merge`, which GitHub makes itself. When the report comes in, the broker reads GitHub's own list (`git/matching-refs/`, following `Link` if it comes), forms the same digest and refuses if it differs. Tried on a public repo (385, try 19): both name the same 511 refs with the same ids, pull requests included. An annotated tag counts with the id of the tag object; git's extra `^{}` lines are left out. A repo without any ref answers 409 `Git Repository is empty`: an empty list. It keeps **its own** list, so it can later name what moved. Branch names can hold a word, so list and report are kept in a file beside the words (0600, deleted with them by `dropUnusedWords`), never in the state. One commit id wouldn't do: another branch, a tag or a pull request could hold the name.

## 3. The flow

**What decides, "the state":** what a visitor can see and the search covers. Refs with commits; issues, pull requests and their comments by number and newest change; releases; description, homepage, topics, labels, milestones, environment names; the wiki's refs with commits. GitHub's times are whole seconds, so "changed since" includes the second in which the state was taken. **What is only printed:** runs, deployments, the activity list. Those change by themselves and never make a search stale.

1. All issues are settled, the code is pushed, onboarding has succeeded. Allowed from `walked` to `actions-on`, so that environments waiting for "public" come back afterwards.
2. **`repo_search`**, about a minute per call. It takes the state **before its first read** and compares when the last read is done. A change in between is in no result, so the search is stale: the next call takes a new state and reads what changed since the old one. The read of an issue of the scrub is also saved as its `result` with `in: "new"`. The command does the files, before or after.
3. **`reserve({ kind: "publish", owner, repo, session, scrubToken })`.** Both results must be there for the same list, the search at most 30 minutes old. A missing or damaged list stops it. The whole state is compared here: `Something changed since the search: branch main moved. Search again. Nothing was reserved.` The reservation holds the chain's nonce, the new id, list, both results and the digest of the state; a new result voids it.
4. **`repo_publish({ reservationId, …, otp })`** takes the **short look** before the code, and again right before the switch: five requests sent together: the repo, its whole list of refs, the newest comment on issues, the newest on pull requests, and one GraphQL query for number and newest change of issues, pull requests, releases, labels and milestones. The wiki's refs are a sixth request. Names of environments are compared only at the reserve. Ten seconds; slower or a 5xx means `GitHub didn't answer in time. Nothing was spent and the approval still stands; try again with the next code`.
5. `PATCH /repos/{owner}/{repo}` with `private: false`. An unclear answer is never repeated: the broker reads whether the repo is public.
6. Right after it comes the short look again, and once more 10 seconds later, because GitHub can show an old state for some seconds. If something arrived in between, the repo stays public, and the answer starts with it: `example-org/repo is public. Something arrived in the second around the switch and wasn't searched: branch main moved, issue #1412 is new. Look at it at once, and at the issue list too, and tell the owner what it is. Then run repo_search and gh-broker search again.` Both also run on the public repo, and `finish` refuses until they have. It is in `manual.md` and the audit as well.
7. Branch protection and rulesets that waited are set. The answer lists what comes next: environments, Pages, private reports.

**Edits the short look sees** (tried on 2026-12-27, each after 2 seconds): title and text of an issue, title of a pull request, an edited older comment, a deleted one, an edited older comment on a line. An edited older comment shows only in "newest comment", not in the issue's own date, so both are needed. An edited review doesn't show, so reviews are compared one by one at the reserve.

**Is all the code there?** A half-pushed repo looks whole to a clone. At the reserve the branches and tags of the old code that are missing are named, from the list saved at the delete ([385.md](385.md), "The cleaned code goes up in parts"). Without that list the approval says that nothing was compared.

**After the switch, branch protection is written first,** and rulesets that waited, before environments and Pages. On Free a private repo can't have them. After an abort the original gets its own back, because the switch to private removed it ([private-first.md](private-first.md), parts 4 and 5). Both use row 20's functions, so 29 needs 20.

**Many refs.** GitHub sent 511 in one answer. The broker always reads the whole list and compares the digest. If the list is cut or takes too long, it refuses and says why: `GitHub's list of refs isn't complete (or didn't come in time), so nobody can say that nothing changed. Nothing was spent.` It never compares less.

**What stays open** is about a second between the last look and the switch. **The wiki** is compared like the code. GitHub's API doesn't show its commits, but the request git begins with does (`GET …/repo.wiki.git/info/refs`, tried with the token): one answer with every ref and its commit. **Always an approval of its own.** No batch, no `settle`, no further session. One repo per code.

**`finish`** refuses for a repo that was public, still is private, and has no environment given up because it stays private: `The repo was public. Make it public with publish, or end with finish({ private: true }), and it stays private.` Otherwise an agent could end too early. `finishedLine` then says `It stays private`, not "make it public by hand": the list is gone, so that would be without a search.

## 4. The approval, word for word

```
SCRUB PUBLISH example-org/repo (new id 22) — reservation 3f9a… — session sess-1 (self-reported), connection c1a2
Everybody can see this repo as soon as you give the code: files with their whole history, issues with old versions, releases, runs with logs. What somebody loads or forks then can't be taken back.
Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before Dec 27, 2026, 4:15:30 PM PST, and only after reading the lines below.
You approve: example-org/repo becomes public. It was public before the scrub. Nothing else is approved with it.
The broker searched for 14 words, ended Dec 27, 2026, 3:58:00 PM PST:
 FOUND: issue #31, an old version of the text: 1 of the words
 Nothing found in: 1,398 other issues, 2 pull requests, 9 releases, description, topics, labels, milestones
The agent says, not checked: it searched a fresh clone for the same words, ended Dec 27, 2026, 3:55:00 PM PST:
 FOUND: file "docs/old.md" in commit 4f2a91c07d3e: 2 of the words
 Nothing found in the rest of: 8,214 file versions, 1,102 commits with names and addresses, 4 branches, 31 tags. Wiki: none
 The broker can't tell who ran this search, or whether it ran at all.
The broker saw: all 37 branches, tags and pull requests are at the commits the agent named, and nothing else has changed since. This doesn't show that they were searched.
NOT BACK, OR GIVEN UP: environment "prod" without its 2 reviewers; ruleset "tags" (you gave it up). Workflows and pushes run without them in a public repo.
COMES BACK RIGHT AFTER THE SWITCH, set by the broker; until then, some seconds, pushes run without it: branch protection on main and release/*
UNLOCKED BY THE SCRUB, and open to everybody's comments until finish locks it: issue #7
NOT SEARCHED, and visible to everybody:
 14 files at releases, 40 runs with logs, 6 deployments
 18 pictures or other binary files, 2 files kept with LFS (the agent's count)
 1 forced push: the replaced commits stay readable: 77ab01c2d9e4
 1 issue that can't be read completely: #44
 Anything GitHub shows that isn't on this list wasn't searched either.
Misspellings, other alphabets and encoded text aren't found. Old clones and forks of the old repo aren't changed by this.
Something that arrives in the second between the last look and the switch is public without a search. The broker looks right after it and names it.
END OF LIST
```

- The approval prints the settings still to be put back by hand: the lines of `putBack()` (row 19, `src/scrub/switches.ts`), with `hiddenValues()` for what may be shown.
- A hit doesn't block: some are wanted, and the owner sees each. More than 40 places: the first 40 and the number. No words: `NOTHING WAS SEARCHED. No words were given: "<reason>"`, and no report is needed.
- One line each, only when it applies: `3 tags of the old repo aren't in the new one: v0.1.0, v0.1.1, v0.2.0.` or `Not compared with the old repo's branches and tags: there is no list of them.` Under NOT SEARCHED: `Wiki: GitHub shows none. If one was switched off, that can't be seen.` It is no stop here: the repo is new, and the owner sees the line.
- With a wiki: `The wiki was searched too, and nothing in it has changed since.` If GitHub will switch off rules on pushes, that is one line more.
- Paths stand in quotes through `escapeText`, one place per line, and only under the agent's heading. The two lines after `The broker saw` come from the records and functions `finish` uses (517's `lockDue` for the second), and are left out when empty. If an earlier report for the same state had more places, that one is listed, with `A later report named only 1 place.`
- The numbers behind a place count different words, as in 536, not how often they occur. A word inside a path or branch name is masked with 536's `shown`, here as in `manual.md` and in refusals ("branch main moved").

## 5. What only a fetch by the broker itself would close

| Case | With this design | Left open |
| --- | --- | --- |
| The agent forgets the search, or it is out of date | No report, or another digest: refused | Nothing |
| The agent is sloppy: wrong repo, old clone, partial clone, forgotten branch, old rules | The command clones itself, checks the clone, and sends the report itself | Nothing, as long as the command is what runs |
| A bug in the search | The same code would run in the broker | The same either way |
| **A report made up** | **Not noticed.** An agent with the token can read the refs, form the digest and send "nothing found" | **Open** |
| The cleaning agent runs it, not a second one | Not noticed. Both look the same to the broker: same user, same token; a session's name is self-reported and a second connection proves nothing | Open, so the approval doesn't claim it |

**How serious.** A made-up report takes intent; a mistake doesn't lead there. An agent with that intent could already leave words out of the list, or push the old files to any public repo it can write to. So a fetch by the broker wouldn't stop a hostile agent either, it would only make this one lie impossible. But the result can't be taken back, and an agent that is stuck and "helps itself" by sending the report by hand is thinkable. What is left against that: the description of `search_report` says it is for the command only, and the approval says twice that it is the agent's word. A fetch by the broker can replace the report later without changing the approval's shape.

## 6. Pages of a repo that stays private

A different decision, so an approval of its own: kind **`site`**, action **`site_publish`**. For a repo that was public Pages come back with `settings_restore` after the switch, with no code. It uses the same report and the same refs; there is no second kind of search. Later pushes to that branch are published without another approval; the text says so.

```
You approve: the site of branch gh-pages, folder /, at https://docs.example.com. Everybody can see it as soon as you give the code. The repo itself stays private. The site was there before the scrub.
```

The agent's result follows as above, with places on that branch first, and `NOT SEARCHED: pictures and other binary files, and pages a build makes from these files.` For a site built by a workflow that is the whole site.

## 7. Checks, failures, one function each

**Before the code and again after it:** the chain is the caller's, live and not halted; the repo at the name is the recreated one by id and private now; the snapshot says it was public; every issue settled, no placeholder, no open claim, no late original (the function `finish` uses for 536); onboarding succeeded; both results complete; the short look equal. The age counts only at the reserve. Different after the code: nothing is switched, and the code was used. **Failures.** Only owners of the organization may change this (422): the text says so, with the link. The look after the switch can't be read: the answer says the repo is public and that nobody knows whether something arrived, with the same two steps. The service stops in between: a mark saved before the switch makes the broker look by itself at its next start, in `settleSwitches`, which does this for Actions already. The mark also stays when the switch got no answer and the repo still reads as private, because GitHub may still carry it out. **Functions** in `src/scrub/publish.ts`: `publishRefusal` for reserve, code and `finish`, only for what isn't about the approval (chain, onboarding, issues); `stateOf` gives the facts of a look, and the entry `publish` in `approval.ts` compares them through `stillApproved`, the refs as a digest that must be `equal`; reads go through `readNow` with its limit of ten seconds; `refsOf` and `digestOf` for the refs, used by the command and the broker; `placesText` for both approvals and `manual.md`. Root gets no command: the way beside it is GitHub's settings page. "Public again" after an abort is the same kind with another first check: [private-first.md](private-first.md), part 5.

## 8. Rows that fail first

1. `tests/scrub-publish.test.vitest.mts`: search, report, reserve, code, public; then a waiting environment comes back and `finish` goes through. `finish` before that refuses, and ends with `private: true`.
2. Report refused: other refs, list, rules or token, a wrong shape; a second one with fewer places doesn't hide the first; missing at the reserve; older than 30 minutes. A moved pull request ref alone is enough.
3. An edit to issue #1 after it was read, while the search still runs: stale. A new run, deployment or activity entry: not stale. A change after the search, before the code (not used), after it (used, not switched), after the switch (stays public, named first in the answer, both searches run again); that last look fails. A ref list that is cut or slow: refused with the reason, nothing spent. A late arrival: `finish` refuses until both searches ran again.
4. The approval exactly: with hits, none, no words, 41 places, a wiki, unreadable parts, a protection given up, a lock owed, a path that imitates a line. No word in state, journal, audit, `manual.md` or a refusal, also with one in a path and a branch name. A word in a pull request's review and in an issue from outside the scrub is found.
5. Refused: was private, wrong id, halted, an issue open, a late original in the new repo, a lost word list, a batch, `continuation`, `settle`. A `publish` code doesn't switch a site on, nor the reverse.
6. A push to the wiki after the search: refused. A switched-off wiki with a hit is found; one that answers 403, or 404 with `has_wiki: false` in a private repo, is under NOT SEARCHED. Protection that waits is in its own line, never under GIVEN UP. Protection missing after the switch is set, and named if it can't be.
7. `tests/search-command.test.vitest.mts`, real git and a real socket: a word only in an old version, a path, **the name a file had between two renames**, one behind a `refs/replace` ref, a tag on a tree, an author's address, a message, a signed tag, `refs/pull/1/head`; binary, LFS and large files counted; a shallow clone refused; no word in `argv`, environment, any file or the output; the clone gone after success and error.

## 9. Size, existing tests, not known

| Part | Source / test |
| --- | --- |
| `src/cli/search.ts` (new): socket, clone, search, report | 170 / 220 |
| `src/scrub/publish.ts` (new), `service.ts`, `reservations.ts`, `phases.ts`, `types.ts`, `actions.ts` | 190 / 265 |
| `src/scrub/{github,history}.ts`: list and pull requests, refs, numbers, activity, the switch | 105 / 115 |
| `site` | 40 / 60 |
| Public again after an abort | 30 / 60 |
| Branch protection compared and set again after the switch; the wiki's refs; the look at the wiki without a login; the lines about missing refs and what comes back | 45 / 70 |

**About 580 source and 790 test lines:** 170 / 220 for the search command, 410 / 570 for the rest. The approval's facts, the reading rules and the digest are the shared functions of [ORDER.md](ORDER.md). The broker doesn't make the repo private again by itself after a late arrival. **Existing tests,** by reading: `finish` for a repo that was public, in `scrub-restore-public` (209, to be looked at) and `scrub-restore-compare` (221, 261), would need `private: true` or a publish before it. One added line each in the lists of actions, arguments and kinds. Exact lines for sign-off when built.

**Not known:** whether the list of refs is also complete in a private repo with several thousand refs (a list that is cut short gives another digest, so the report is refused, never wrongly taken); how long the command takes on a large history; which rights the token needs for the activity list; what edits to releases, labels and milestones change; what an organization's policy answers. All can be tried on a test repo.

**Changed after this ([smaller.md](smaller.md), A2):** `publish` and `site` run on one path with `copies_delete` and `retire`, each still with an approval and a code of its own; what that path must keep stands in [ORDER.md](ORDER.md), part 2.
