# What a scrub still asks the owner to do

An audit of the root commands (`src/cli/scrub.ts` and `docs/scrub.md` at b9b869ba), the designs in this folder and `../scrub-setup/SETUP.md`. By reading only: nothing was run, and sizes are estimates. The rule it is measured by: the agent does the work, the owner approves it.

**How to read it**

- **a** = an agent call does it, under an approval the owner reads and gives a code for. **a, no code** = the broker proves everything itself, so there is nothing to approve.
- **b** = the broker finds it out or does it by itself.
- **c** = stays with the owner.
- **First** = the first real scrub meets it. **Fault** = only after something went wrong. **Setup** = once, or when a token runs out. **Test** = only in the full test.

## The short list: what stays with you

1. **Reading an approval and giving the code.** That is the approval. Nothing else can stand in for it.
2. **Installing and updating the broker, its config, and creating and pasting its tokens.** Whoever can do that controls the broker, so an agent must not.
3. **Secret values** (keys, passwords, webhook secrets) of a scrubbed repo. GitHub never gives them out, so nobody can copy them over. Secrets kept at the organization come back by themselves.
4. **A few things that exist only on GitHub's website:** the preview picture, the Marketplace tick, ten switches such as "who may approve pull requests", and the domain's DNS entry. GitHub has no call for them.
5. **Other people:** asking them to delete old clones, to push open work, and to add the new repo to their own tokens.
6. **Repairing the broker itself:** a broken state file, a wrong clock, a scrub whose key is lost. The broker can't be trusted to judge its own broken memory, and an agent must not be able to wipe it or to clear another scrub's lock.
7. **The emergency stop.** You can always end an approval yourself, without any agent.

After a fault the root commands stay as a second way, for when the broker doesn't answer. You don't need them otherwise.

## Four earlier decisions this would change

Each needs a yes. Until then the table's **a** or **b** on these rows is a proposal.

| | Decided earlier | Now | Recommended |
| --- | --- | --- | --- |
| **Q1** | Making the repo public again stays a click by hand ([#397](https://github.com/CLDMV/gh-broker/issues/397)) | An agent call with its own code. The approval says what was searched and what was found | Yes. It costs one code more per public repo, and saves a visit to the settings page |
| **Q2** | v0.21.2 reads a short list of settings and writes back only part (385, "A with a short first list") | It reads all of them and writes back all that GitHub allows | Yes. Otherwise every scrub asks you to look up and note down 23 things first, and to set up to 11 kinds of things by hand afterwards |
| **Q3** | Saved copies are deleted only by root (385, decision 5) | Also by an agent call with a code | Yes. It is the same kind of approval as the delete of the repo |
| **Q4** | Four single cases are left to a person or to root: Pages of a private repo (385, 8), a delete without an answer (383, 4), an original whose comments don't add up (386), a second retry of a delete | Each by an agent call with a code that names exactly this case (rows 7, 34, 42, 43) | Yes. The broker still does none of them on its own |

No token with rights over the organization is proposed. That decision (385, 9) stands, see row 11.

## The table

### In a scrub that goes well

| # | What the owner would have to do | How often | | Instead, and what the broker checks | When |
| --- | --- | --- | --- | --- | --- |
| 1 | Read each approval, give its code | Every scrub: open, npm if the package is attested, delete. Lists take one code for many repos | **c** | It is the approval | First |
| 2 | Look up and note down 23 settings the version doesn't read (385, "do first" 12 to 34) | Every scrub, every repo | **b** | Read all of them. Then the approval names only what the repo really has. Needs Q2 and 12 more read permissions, already filled in when the token is created. One stays: other people's Codespaces, row 16 | First |
| 3 | Note down type, parent, "blocked by", board place and close reason of issues ("do first" 7 to 11) | Every scrub | **b** | The tries answered it: a moved issue keeps them. The lines go. For an issue that is written again the broker saves and sets them (385, part D). The close reason was only read after one move, so it is compared after the return | First |
| 4 | Set by hand what isn't written back yet: rulesets, branch protection, deploy keys, invitations, topics, automatic links, private reports, Pages, small settings | Every scrub | **b** | Parts E to I of 385, moved into this release (Q2). A deploy key that may write goes back last, and the approval names it | First |
| 5 | Make the repo public | Every public repo | **a** | New reserve kind `publish`, always an approval of its own ([publish.md](publish.md)). The broker searches issues, pull requests and settings again right before, an agent's command searches files and history in a fresh clone. The approval prints both results, whose word each is and what wasn't searched, and says that everybody can read it at once. The broker checks: its own recreated repo by id, all issues settled, every issue searched in the new place, onboarding succeeded, and that the snapshot says it was public. Needs Q1 | First |
| 6 | Afterwards: bring back environments, Pages, secret scanning that wait for "public" | Every public repo with one | **b** | Already an agent call for environments. The others join it with row 4 | First |
| 7 | Switch Pages on for a repo that stays private | Rare | **a** | An approval of its own, kind `site` ([publish.md](publish.md), part 6): "everybody can see this website as soon as you give the code" | First, if used |
| 8 | Go through ten switches GitHub doesn't show ("look yourself") | Every scrub | **c, but once** | The approval asks once per owner: "these are in use nowhere". The answer is saved with its date, and later approvals show one line instead of ten. An agent can't save it without a code. A switch that is in use somewhere stays "not sure" and is printed in full | First |
| 9 | Enter secret values again, and webhook secrets, then switch the webhook on | Every repo that has some | **c** | GitHub never gives them out. The list names each with its link. Fewer over time: a secret moved to the organization comes back by itself. A workflow that reads the values out was considered and rejected, because it would be a way to steal them | First |
| 10 | Upload the preview picture, tick the Marketplace, own discussion categories, "administrators may bypass", Copilot agent settings, runners, invitations by e-mail | Only repos that have one | **c** | No call exists. Listed only when the repo has it, with the saved value | First, if used |
| 11 | Put the repo back on five kinds of organization lists (385: 66, 73, 81, 91, 101) | Only repos that are on one | **b**, partly | The onboarding workflow already runs with rights over the organization, and the agent starts it. It can put the repo back on lists that apply to every repo. Not checked which rights it has. The rest: **c**, by name | First, if used |
| 12 | Check which Apps have this repo | Every scrub, one line per App | **b**, partly | An App with "all repositories" needs nothing and isn't listed. For one with chosen repos GitHub doesn't tell: it keeps its line in every approval | First |
| 13 | Check npm's Trusted Publisher | Packages with provenance | **c** | npm's side, the broker has no access there. Not known whether the entry survives a repo of the same name. Worth one look at the first such package; if it does, the line goes | First, if used |
| 14 | Save artifacts of workflow runs | Repos that have some | **b** | One more kind of saved copy, with the same job as release files | First, if used |
| 15 | Save pictures and files in issue texts | Repos that have some | **c** for now | Not tried whether a token may load them (385, try 18). If it may, **b** | First, if used |
| 16 | Ask people to delete old clones and to push open work | Every scrub with other people in the repo | **c** | Only they can. The agent can write the message, and list who has write access | First |
| 17 | Verify the domain or take out its DNS entry | Pages with an own domain | **c** | The broker has no access to DNS | First, if used |
| 18 | Merge or close open pull requests | Repos that have some | **a** | Exists: the normal tools with the normal code | First |
| 19 | Unarchive a repo | Rare | **a** | Named in the open's approval; the broker unarchives and archives again at the end | Rare |
| 20 | Switch discussions on to see whether there are old ones | Rare | **a** | Named in the open's approval; switched off again after the count. The broker has the right already | Rare |
| 21 | Read the saved texts and settings, `show-saved`, and search them with a file of words | Every scrub, as a check | **b** | The search of 536 does it with the approved list, and nothing with a hit is written. `--find` isn't needed. `show-saved` stays for whoever wants to look | First |
| 22 | Make the list of words | Every scrub | **b**, done | 536: the agent makes it, the approval prints it | First |
| 23 | Look at GitHub's packages page | Every scrub | **b**, done | 390: found by the broker, named in the approval | First |
| 24 | Delete the saved copies | Once per scrub, later | **a** | Reserve kind `copies`: names the folder, what is in it, that it is the only copy. The broker checks that the scrub is over, from the manifest, as `scrub copies delete` does. Needs Q3. `session_status` lists the copies | After a scrub |
| 25 | Leave out a copy, accept used-up version tags or an unreadable wiki | Rare | **a**, done | 385's `accept`, printed in the approval | Rare |
| 26 | Compare settings, "check them by hand" at the end | When something differs | **b** | `settings_diff` names the kinds, `settings_restore` sets them again. Only what differs after that is listed | First |

### After a fault

Rows 27 to 36 share **one** new argument, `settle`, on the further session: `reserve({ kind: "open", continuation: true, settle: […] })`, then `session_open` with the code. It is the way 536 already takes for a stuck issue. A halted scrub needs a further session anyway, so **most of these cost no extra code**.

| # | What the owner would have to do | How often | | Instead, and what the broker checks | When |
| --- | --- | --- | --- | --- | --- |
| 27 | `resume --accept-shift`: accept that a number is taken | When somebody creates an issue during the walk | **a** | The approval says which number is lost and from where on numbers move by how much | Fault |
| 28 | `resume --after-batch` | A step of a list was refused | **a** | The broker reads the repo's identity again itself | Fault |
| 29 | `resume --after-squat`: another repo took the name, or the new one is gone | Very rare | **a** | Name free or the repo gone, by name and by the full list read twice; every issue still in holding. Removing somebody else's repo stays **c** | Fault |
| 30 | `resolve --adopted <id>` and `--not-transferred`, where GitHub proves it | Rare | **a, no code** | The next `issue_transfer_out` or `abort` settles nearly all of them. For the rest the agent names the issue and the broker proves it. A wrong name is refused | Fault |
| 31 | `resolve claim`, after 10 minutes | Rare | **b** | Falls away with [383-move-retry.md](383-move-retry.md): the next call looks where the issue is | Fault |
| 32 | `resolve --adopted <id> --reason`, where GitHub can't say which issue it is | Very rare | **a** | Prints both issues with title and link, what the broker could not check, and "the agent says: …". Voids earlier delete approvals, as root's form does | Fault |
| 33 | `resolve --gone --reason`: an issue is lost | Very rare | **a** | The broker looks everywhere first, as for root. Prints "issue #4, "title", is written off. GitHub answers: does not exist. The agent says: …" and whether a saved text exists | Fault |
| 34 | `resolve delete`: a delete got no answer, a day later | Very rare | **a** | Time and repo are read by the broker. The approval says what can still happen (383, "For the owner to accept") | Fault |
| 35 | `waive`: give up a setting that can't be restored, also a protected environment, Actions, an organization secret | Now and then | **a** | `restore_waive` keeps its rule for 404 and 422 without a code. The rest goes into `settle`. For an environment: "a workflow that names it runs without protection". The broker reads GitHub again first | Fault, sometimes first |
| 36 | `waive` for an issue that stays unlocked ([517.md](517.md), choice 2) | Very rare | **a** | The same, "issue #7 stays open for comments" | Fault |
| 37 | `retire [--strand n]`: give up a scrub | Rare | **a** | Reserve kind `retire`, one code. Prints the list root's command prints, with every issue left in holding. Only with the scrub's own token, for the caller's own repo; refused if the list changed since. Without the token: row 45 | Fault |
| 38 | After giving up: move each issue back by hand, set all settings from `show-snapshot` | Rare, but the longest work of all | **a** | Mostly avoidable, see 39 and 40. What is left: `retire` isn't offered while the scrub can go on another way | Fault |
| 39 | The repo was deleted, but not by the broker | Rare | **a** | `settle` records the delete, so the scrub goes on: create, move back, restore. Refused unless the old id is gone by name and by the full list read twice, and every issue is accounted for. 386 left this out; today it ends in row 38 | Fault |
| 40 | Move an issue with "Transfer issue": too many in holding, in a third repo, or refused twice | Rare | **a** | `settle` with the issue. The broker takes the destination from the issue's own history, never from the agent, and moves only to the scrub's repo or holding. A refusal by GitHub that lasts: **c** | Fault |
| 41 | Make the original private so that issues can come back ([#424](https://github.com/CLDMV/gh-broker/issues/424)), and public again after a canceled scrub | Every scrub of a public repo | **a** | The broker does it itself when the session opens, before any issue moves, and the opening's approval says so with what it costs ([private-first.md](private-first.md)). Public again with row 5 | First |
| 42 | Delete an original whose comments don't add up, after comparing by hand | Rare | **a** | The agent compares. The approval gives both numbers, the difference and both links, and says that it is for good. The broker still never does it on its own. Changes 386's "a person deletes it" | Fault |
| 43 | Delete the repo on GitHub after the one retry is spent | Very rare | **a** | One more try for one more code. The broker checks id, issue count and the wait, as for the first | Fault |
| 44 | Fix the default branch, a placeholder with comments, an onboarding run that failed | Rare | **a**, mostly there | Code and workflow with the normal tools. The placeholder: `settle` deletes it and prints the comments that go with it | Fault |
| 45 | `lock-clear`, also with `--unchecked`: a dead scrub's lock | Very rare | **c** | The token is what proves whose scrub it is. An agent without it could end somebody else's. With the token `lock_release` exists | Fault |
| 46 | `reset`, `import`, `--clock` | The state is broken or the clock was wrong | **c** | They replace the memory all checks rest on: spent codes, waits, locks. The broker often doesn't run then | Fault |
| 47 | `batch-revoke` | Emergency | **c** | The agent has `batch_cancel`. This one works against the agent | Fault |
| 48 | `show-archive`, `show-snapshot` | After rows 33 and 38 | **c**, rarely needed | They print variable values and webhook addresses, which an agent must not get. With 39 and 40 there is hardly a reason to look | Fault |
| 49 | Restore a deleted repo on GitHub's page, within 90 days | Very rare | **c** | No call for it was found | Fault |
| 50 | Ask GitHub Support to delete a picture or old views | Rare | **c** | Only the account's owner can. The agent writes the text | Fault |

### Setup and test

| # | What the owner would have to do | How often | | Instead | When |
| --- | --- | --- | --- | --- | --- |
| 51 | Update the broker, compare versions, copy the config and check its sum (2.1, 2.3) | Once | **c**, shorter | The step as root stays. The installer can compare the version, keep the old config and print what the new part changes, so there is one command and no sum to compare | Setup |
| 52 | Create the scrub token and paste it (2.2, 2.4) | Once | **c**, shorter | GitHub creates tokens only on its website. The installer checks owner, "all repositories" and permissions and names what is missing, instead of the owner checking | Setup |
| 53 | Scan the QR code of the SCRUB entry | Once | **c** | It is the key the codes come from | Setup |
| 54 | Packages token, pasted once ([390.md](390.md)) | Once | **c** | As 52, in the same prompt | Setup |
| 55 | Renew the tokens: remember the date, delete a file, install, paste | Every 90 days, each token | **c**, shorter | The broker reads the end date from GitHub's answers and says so 14 days before, also at an open the token won't outlive. One command asks for the new one and tests it before the old one goes. A longer life, up to a year, is the owner's choice | Setup |
| 56 | Personal accounts: config entry and a token each (420) | Once per account | **c** | As 51 and 52 | Setup |
| 57 | Allow deleting issues in the organization | Once, done | **c** | Needs rights over the organization | Setup |
| 58 | Fill in the pass and fail tables of runs A to D | Test, about 14 lines | **b** | `session_status`, `settings_diff` and the issue reads answer all of them. The agent fills them in and shows what it read | Test |
| 59 | Create a milestone, pin an issue, lock a conversation in a test repo | Test | **a** | A small workflow in the test repo can do all three with the repo's own token. Pinning that way isn't confirmed | Test |
| 60 | Delete the test repos | Test | **c**, or leave them | Private and empty of anything that matters. They can stay for the next test | Test |

**60 items.** 22 stay with the owner in some form, and of those only 1, 8, 9 and 16 come up in an ordinary scrub. 8 is asked once.

## Why an approval is as good as the command

For the rows with **a** after a fault, the owner would type a command the agent wrote, and judge it by what the agent said. An approval is better: the broker writes the text itself, from what it has just read. Three rules keep it that way:

1. **What the agent says is marked as such.** The text has three parts: `You approve:`, `The broker saw:`, `The agent says, not checked:`. Something GitHub couldn't answer is never in the second part.
2. **The approval is tied to what it showed.** The chain, the caller's token, the halt or record, and what was read are saved with the reservation and compared before and after the code. If one changed, nothing happens.
3. **Everything it changes ends earlier delete approvals** where root's form does so today. So the next delete shows it again.

**One function each.** `resume`, `resolve`, `waive` and `retire` in `src/cli/scrub.ts` hold their rules in the command today. Those rules move to `src/scrub/settle.ts` as functions that take the chain and the reads and return the new chain or a refusal. The root command and the agent call both use them; only the text and who gives the word differ. No rule is written twice, and the root command does what it does now.

**One check has to open a little:** a halted chain can't reserve anything today. It may then reserve a further session if `settle` names every halt. The halt goes in the same save that uses the code. Until then it stays, so a cancelled approval changes nothing.

## The work, in pieces

Ordered by how often the owner would otherwise be asked. Source / test lines. "385" means the size given there; all others are guesses from reading. Pieces 3, 4 and 6 are designed now, and their sizes are those of the designs.

| | Piece | Rows | Size | Needed for |
| --- | --- | --- | --- | --- |
| 1 | Read all settings, not the short list (Q2) | 2, 12 | 180 / 215 ([ORDER.md](ORDER.md), row 10) | **First scrub** |
| 2 | Write back rules, Pages, keys, small and rare settings: parts E to I (Q2) | 4, 6, 7 | 395 / 510 (rows 20, 22, 24) | **First scrub** |
| 3 | Make public as a call (Q1) | 5, 7, 41 | 580 / 790 ([publish.md](publish.md); rows 17, 29) | **First scrub** of a public repo |
| 4 | "In use nowhere", asked once | 8 | 275 / 345 ([asked-once.md](asked-once.md), in review) | **First scrub** |
| 5 | Drop the lines the tries answered; details of issues that are written again: part D | 3 | 275 / 390 ([385.md](385.md), part D; row 26) | **First scrub:** some details have to be saved before the first move |
| 6 | `settle` part 1: the shared file, halts and waive | 27–29, 35, 36 | 290 / 440 ([settle.md](settle.md)) | Fault. Waive can come up in the first scrub |
| 7 | Token's end date, one command to renew, the installer's checks | 51, 52, 55 | 90 / 140 | Setup, before the first 90 days are over |
| 8 | Delete copies as a call (Q3) | 24 | 50 / 80 | After the first scrub |
| 9 | Artifacts as a saved copy | 14 | 60 / 90 | First, if used |
| 10 | Unarchive, discussions on and off | 19, 20 | 60 / 100 | Rare |
| 11 | `settle` part 2: records and the late delete | 30, 32–34 | 130 / 230 | Fault |
| 12 | `retire` as a call | 37 | 80 / 130 | Fault |
| 13 | `settle` part 3: a repo deleted elsewhere, moving single issues, third delete, comments that don't add up, a placeholder with comments | 38–40, 42–44 | 260 / 420 | Fault |
| 14 | The original becomes private before the first issue moves. A pull request of its own, after 385c and 517 | 41 | 320 / 465, of which 30 / 70 in 385's pull requests 5, 9 and 13 ([private-first.md](private-first.md)) | **First scrub** of a public repo |

**Total: about 3,045 source and 4,345 test lines.** Of these 850 and 1,115 are parts 385 had put off, and 2,195 and 3,230 are new.

- **For a first scrub:** pieces 1 to 5 and 14, 2,025 / 2,715. With piece 6 a halt doesn't lead to a root command either: 2,315 / 3,155.
- **Only after a fault:** 11 to 13, 470 / 780. Until they are in, the root commands do it.
- **No code:** rows 58 and 59 change only `SETUP.md`.

**Where pieces 3, 4 and 6 grew.** The first numbers were guesses.

| Piece | First guess | Now | What came on top | Left out |
| --- | --- | --- | --- | --- |
| 3 | 140 / 220 | 580 / 790 | The search of the files and its report, every ref compared several times, numbers of what isn't searched, an approval of its own for a site, branch protection set again after the switch | Private again after a late arrival: 40 / 60 |
| 4 | 90 / 150 | 275 / 345 | Values per repo, a list to put back with ticks, one text for every agent. No approval of its own: the opening's prints the answer | Apps, which keep their line |
| 6 | 260 / 380 | 290 / 440 | The binding to what GitHub showed, a third kind of waive, a sentence for each case | – |

**Order with the rest.** 6 needs 386m and 386n, and shares the further session with 536 part 5: whoever is second uses the other's field. 11 needs 383b, 13 also [383-move-retry.md](383-move-retry.md). 1, 2 and 5 follow 385's pull requests 4 and 5. 3 needs 536's search.

**Existing tests.** Not run. Moving the rules out of the commands should change no line, because the commands' words stay. Texts that name only `sudo gh-broker scrub …` as the way out would name the call first, and tests pin some of them: those lines come back for sign-off, listed per piece.

## Not verified

- Whether the scrub token may change a repo to public. Its permission fits; an organization can restrict it to its owners.
- Which rights the onboarding workflow has over the organization's lists (11).
- Whether npm's publisher entry survives (13), whether files in issue texts can be loaded (15), whether a workflow may pin an issue (59).
- That GitHub sends the end date for each kind of token (55).
