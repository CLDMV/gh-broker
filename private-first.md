# The original becomes private before the first issue moves

Design only: nothing is built or run. Lines are 383b `6bf71e08`. Its own pull request at the end of the line, after 385c and 517; [#424](https://github.com/CLDMV/gh-broker/issues/424) stays as it is below it. It covers row 41 of [BY-HAND.md](BY-HAND.md). **No choice is left for the owner.**

Issues can go from a public repo into the private holding repo, but not back. So the broker makes a public original private itself, at the start. Then every way back is open, and nobody is asked to click anything.

## 1. Where it happens

**At the end of `session_open`, and of a batch's opening draw,** right after the save that holds the snapshot. No action and no code is added. The same function runs in four more places, where it normally finds "private" and does nothing:

| Place | Why |
| --- | --- |
| `settings_snapshot` | The open's snapshot had failed, so nothing was switched yet |
| `session_open` of a further session | A scrub begun with an older version, or stopped in between |
| Before **every** move out, ahead of [517.md](517.md)'s step 1 and of the write slots | The guard: no issue leaves a repo that doesn't read as private, whatever happened earlier |
| Before every move back (`abort`, `issue_transfer_back`), in the first read #424 has already | Somebody made it public meanwhile, the original or the recreated repo |

**The last look** right before a request, out or back, only refuses: `… doesn't read as private any more. Nothing was sent; try again.` Claim and budget go back. A switch there would wait after the slots are taken, which 517 and 536 rule out.

**One function,** `ensurePrivate(chain, …)`, beside `repoPrivacy`. `repoPrivacy` stays the only answer to "is it private now?", before and after the switch.

1. `repoPrivacy` says private: done. Can't tell: refused, read again. **A public fork with nothing to move:** done too, it stays public and the scrub goes on. Before a move out it is refused.
2. Public, the snapshot is saved, and the **chain** has the approval (part 2): the two copies of part 4 that a private repo may not give any more must be complete or left out by name, and branch protection must be read and saved, and read again right here without a difference (part 4); then save the note `private: { asked }` on the chain.
3. `PATCH /repos/{owner}/{repo}` with `private: true`, through `ownWrite`, to the full name from the read that compared the id.
4. Read again, whatever the answer was, up to three times in 7 seconds. Only "private" counts. Then save `at`: **only the call that sent the request saves it,** so `at` means the switch is proven. A clear refusal takes the note away; the approval stays.
   Note, copies and the reading of step 5 are for the original only. The recreated repo is just made private.
5. Once it reads as private with a note, read the settings once and save what the switch changed (part 4).

## 2. The approval

`publicNote` gets a new sentence, the same for an opening, a further session and each repo's line in a batch:

` This repo is public. When its session opens, the broker makes it private, before any issue moves. Its stars and watchers are gone for good then, its public forks are cut off from it and stay public, and its website goes offline. If the website has a domain of its own, remove the domain's DNS entry first, or somebody else can claim it. If somebody makes it public during the scrub, the broker makes it private again. It becomes public again only with an approval of its own.`

- **An original that is private already** gets one sentence: ` If somebody makes it public during the scrub, the broker makes it private again.`
- **The approval counts for the chain.** The save that uses the code puts it on the chain (`private.approved`). From then on the broker may make the repo private in every later session, also the recreated one, until `publish` or the chain's end. The agent can't write it. A chain begun with an older version doesn't have it: today's words come, and its next session's approval has the sentence.
- **Turned public between the approval and the opening:** the approval didn't say what it costs. `session_open` refuses before the code, a batch's draw before its item is marked as drawn: `The repo is public now, and the approval didn't say what making it private costs. Reserve again.`
- **May the token do it?** Read at the reserve. The right is the one the delete needs (Administration: write). An organization can allow the change to its owners only. Allowed when the token's user is an owner, or `members_can_change_repo_visibility` is true.
  - Not allowed: refused. `example-org lets only its owners change whether a repo is public, and the scrub token isn't an owner's. Nothing was reserved.` with the link to the organization's member settings.
  - Can't be read: one sentence more. `Whether the scrub token may do that couldn't be read. If GitHub refuses, the scrub ends there and no issue has moved.`
- **A public fork with issues** is refused at the reserve, in a batch too (open and closed ones count): `example-org/repo is a public fork with 12 issues. GitHub doesn't let a fork be made private, so its issues couldn't come back. Take it out of its fork network first (bottom of https://github.com/example-org/repo/settings), then reserve again.`
- **A public fork without issues** goes on and isn't switched: ` This repo is a public fork, which GitHub can't make private. It has no issues to move, so it stays public until the delete.` If an issue appears later, it can't be moved out, the delete refuses because of it, and `abort` ends the scrub.

## 3. If it doesn't work

| What | Then |
| --- | --- |
| GitHub refuses (422, or a 403 that is no rate limit: `isForbidden`), the repo still reads as public, and **nothing has moved:** `movedOut` is empty and no move is open or waiting for its answer | **The scrub of this repo ends by itself,** as `abort` with nothing in holding: chain `aborted`. The answer has GitHub's reason and the way out of part 2 |
| The same in a batch | Only this chain ends. Its item stays `drawn`, with GitHub's reason. No halt, and the other repos go on |
| The same with something moved or open (older scrub, further session) | Nothing moves, the chain stays, #424's steps by hand are printed. Here and with a broken broker they still have their place |
| No answer, 5xx or a rate limit | Read decides. Still public: the session stays open, and the next move tries again. Nothing has moved |

**Crash, or the service stops:**

| Between | State | Next call |
| --- | --- | --- |
| Snapshot saved, copies unfinished or nothing noted | public | finishes the copies, then switches |
| Noted, not sent | public | reads, sends |
| Sent, answer not saved | private | reads, sends nothing. `at` stays empty |
| Private, changed settings not saved | private | reads and saves them |
| Private, no issue moved | private | the first move |

The note is saved before the request, so that "it was public" is never lost. The holding lock is taken before all this, as today. **Ending a chain doesn't release it:** `lock_release` does, once every chain of the scrub is over, and the answer says so when this was the last one.

## 4. What else it touches

- **Snapshot.** Taken in full before the switch, so it holds the public repo. A later `settings_snapshot` would read less. After the switch it keeps the first snapshot's part for the rows that `inventory.ts` marks as "needs public"; there is no list of its own. Those are visibility, merge and security settings, environments, Actions policy, rulesets and branch protection, Pages, code scanning. Everything else is new, as today. **Never taken from a private repo:** an empty list of protection patterns. On Free GitHub gives one there although it isn't true ([385.md](385.md), "What GitHub answers"). `settings_diff` compares the recreated repo with that snapshot and needs no change.
- **Branch protection is lost by the switch on Free.** Tried on 2026-12-27: public, private, public. Rulesets counted again at once. The protection of `main` and the patterns were gone, and still were after 75 seconds. So:
  - **Read and saved before the switch:** the snapshot has every rule with all its fields, patterns and every page included. Row 8 of [ORDER.md](ORDER.md) does that already.
  - **Read again right before the switch,** where the two copies are compared once more, by the same functions (`protectionOf`, `differences`). The copies can take a while, and a rule added or changed meanwhile would be gone, with the old one set again in its place. **Different:** no note, no PATCH; the new reading is saved, the answer names what changed, and the next call compares again. What is left is the second between this read and the PATCH.
  - **Unread, the first or the second time: no note, no PATCH, nothing moves.** That is new here. The repo stays public, the session stays open, the answer has the reason, and the next call reads again. In a batch only this repo waits. The way on is `unread: ["rules.branch-protection"]` at the reserve of the opening; the approval then says first under "lost": `Branch protection — could not be read. If there is any, it is gone for good once the repo is private.` It applies on every plan, because only Free was tried.
  - **What row 12 needs of the argument `unread` (row 8, third part, which builds it for the delete only):**
    1. `unread` is allowed at the **opening's** reserve too, for branch protection. The list, its check and `said.unread` aren't tied to the delete; row 12 allows the argument there.
    2. Here the line stands under "lost", not "GitHub doesn't say". The function that words a named setting returns the line, and the caller picks the section.
    3. "Changed by the switch" lets the delete accept either of two readings, "can't be read" included, without `unread`. `settingsStop` stays the one place for that comparison; row 12 adds the second reading there.
    4. The ids named at the opening have to be saved on the chain, as the switch can come in a later call. The third part saves only what the DELETE was sent with.
  - **Compared and set again after `publish`,** by row 20's functions: after a full scrub on the recreated repo as a setting that waited for "public", after an abort on the original (part 5).
  - **The recreated repo made private again** during the scrub loses it the same way. `ensurePrivate` then takes the rows of branch protection out of "restored", so they are set again.
- **"Was it public?"** is asked in two places by `meta.private === false` (539, 614). Both, and `publish`, ask one function `wasPublic(chain)`: the snapshot, or the note taken over from an earlier scrub.
- **The delete's comparison of the settings** ([385.md](385.md), part 3, rule 5) reads them at the reserve and stops at every difference. The switch causes some itself: visibility; the wiki shown as switched off (Free); Pages gone or unreadable (Free); branch protection gone (Free); rulesets, branch protection and environment protection unreadable or missing on plans that have them only for public repos; secret scanning, push protection, private reports and code scanning off, or unreadable without the paid product; the approval for workflows from forks gone; access from other repos and fork workflows of private repos there for the first time.
  **Once, right after the switch,** the broker reads the rows marked "needs public", compares them with `differences`, and saves each that differs as "changed by the switch", with the new value or "can't be read". Rows without that mark never get in. From then on a row may equal the snapshot **or** that reading; anything else is a change by somebody and stops the delete, as 385 says. So `unread` needn't name them. The approval prints them: `Changed when the repo became private: website (was docs.example.com, now none), rulesets (2 saved, can't be read now).` A person's change in the seconds between snapshot and reading looks the same, but is printed there too. After a second switch, or a retake of the snapshot, the reading is taken anew.
- **The delete's comparison of the copies** (385, part 5) isn't touched for release notes and files, comments on commits, discussions, pull requests and the old code: `archive_save` runs later, so copy and comparison both see the private repo. **Two kinds may be out of reach by then:** security advisories (public repos only: a private one answered 404) and the wiki (on Free the token could still load it a second after the switch, but once the repo was public again, GitHub called it disabled for visitors; [385.md](385.md), "The wiki"). A switched-off wiki is asked for too: anybody can clone it while the repo is public. Their copies are made **before** the switch:
  - `session_open` starts 385's background job for them and answers. The next call, or the first move out, switches once both are complete. Right before the PATCH both are compared once more (`git ls-remote`, the list of advisories); if one differs, it is copied again.
  - **Failed or incomplete: no note, no PATCH, nothing moves.** The session stays open, the repo stays public, the answer has the reason, and the next call tries again. In a batch only this repo waits: its item stays `drawn`, no halt, the others go on.
  - **The way on:** the reserve of the opening takes `accept: ["copy.wiki"]` and `accept: ["copy.advisories"]`, a further session's too. The approval names it first under "lost": `Wiki — no copy: you left it out. It may be out of reach once the repo is private, and is gone for good after the delete.` The delete's approval repeats it.
  - **After the switch, "GitHub doesn't show it" never means "none".** A 404 for advisories without a copy from before the switch means "not saved", and the delete refuses unless it was left out by name. That goes for `destruction.ts` 274–291 too, which reads a 404 on a private repo as zero. With a copy, the copy stands and the approval gives its time. What GitHub still shows is compared as today.
  - A second switch copies both again; the earlier copies stay until the new ones are complete.
- **Built without the copies.** The switch leaves one empty place between "snapshot saved" and "note saved". [385.md](385.md)'s pull requests add their parts with their own rows: 5 "changed by the switch", 9 the advisories, 13 the wiki. **No release holds the switch without 9 and 13** (nor without 5, or every delete after a switch stops).
- **Delete, "has it grown?"** `destructionGrown` stops only at more, so 3 forks becoming 0 passes. But the delete's list would say "0 forks" and "0 security advisories". For what fell to zero it prints the opening's numbers from `chain.destructionSet`: `3 public forks were cut off when the repo became private. They stay public and keep the old content.`
- **Actions.** What happens to a run in progress isn't documented; nothing waits for it. Runs in a private repo use up the plan's minutes. The scrub doesn't switch Actions off in the original.
- **A session that ends with nothing moved** leaves the repo private. Where `wasPublic` is true, `session_status` and `session_close` say so: `The scrub made this repo private on Dec 27, 2026. It was public before.` Without `at`: `The scrub asked GitHub on Dec 27, 2026 to make this repo private. GitHub never confirmed it. It is private now.` The way back: a further session, `abort`, then `publish`. Root's `retire` prints the settings link.
- **A new scrub of a repo still private from an earlier one** (same id) takes over the note, so that `publish` works, **and the saved branch protection,** which is nowhere else any more. Settings a private repo doesn't show stand as "could not be read" in its snapshot.
- **Kept until it is public again.** `keptUntil` in `store.ts` keeps an aborted chain for good that has a note and `wasPublic`, as it does for issues still in holding. `publish`, or a new scrub that takes the note over, ends that.
- **A further session on a repo that is private already** sends nothing. If the switch is proven, the text says: ` The scrub made this repo private on Dec 27, 2026.`

## 5. Public again

- **After a full scrub:** the recreated repo, as in [publish.md](publish.md).
- **After an abort:** the same kind `publish`, with another first check: chain `aborted` with a note, `wasPublic`, original by id, private now, no scrub running on it. It needs no live session: agent and scrub token as for the chain.

```
You approve: example-org/repo becomes public again. The scrub was canceled, and it was public before.
Nothing was searched: everybody sees again what they could see before, with everything the scrub was meant to remove.
New since Dec 27, 2026, 2:10:00 PM PST, when it became private: 1 push, 2 issues, 4 comments. Everybody sees these too, and the logs of all runs.
Issues that came back have new numbers. Stars, watchers and the link to old forks don't come back.
Branch protection on main and release/* was removed when the repo became private. The broker sets it again right after the switch; until then, some seconds, pushes run without it.
Being private changed these, and the broker doesn't set them back: website, secret scanning.
```

Without `at` the third line begins `New since Dec 27, 2026, 2:10:00 PM PST, when the scrub asked for it (GitHub never confirmed it):` and counts from `asked`.

- **What comes back afterwards.** Rulesets do, at once (tried on Free). Environments do by GitHub's docs. **Branch protection doesn't, so the broker sets it again:** right after the switch it reads what is there, compares with the snapshot, writes what is missing and reads it back. A rule that is there already is compared, not written twice. What can't be written is named with its value and link, and `publish` can be called again for it without a code, because it changes nothing else. After that the answer names each row that still differs from the snapshot; the broker doesn't set those.
- **The wiki** is asked for once without a login. In the try a visitor got `Repository … is disabled` two seconds after the switch. If it isn't readable, the answer says so with the link to the wiki. Whether it comes back by itself isn't known.

## 6. All texts that ask a person to make it private

| Where | Now |
| --- | --- |
| `reservations.ts` 711–712 `publicNote` | Part 2 |
| `service.ts` 830 `privateAgain`, 839 `refuseUnlessPrivate`, 854 `madePublic` | Same words, only after `ensurePrivate` was refused. In front, GitHub's reason |
| `service.ts` 7299–7300 `requireReturnable` | Same. The fork branch only for scrubs begun before this |
| `cli/scrub.ts` 1248 and 1252, steps after `retire --strand` | Stay: the broker is out of it there |
| `docs/scrub.md` 40, 323 and step 2 of the flow | 40 and the step rewritten, 323 stays |
| `service.ts` 579, 600 (`Make the repo public again`), 615, `reservations.ts` 702: make it **public** | With `publish.md`: they name `publish` |

## 7. Rows that fail first

`tests/scrub-private-first.test.vitest.mts`: (1) open of a public repo: order is snapshot, copies, note, PATCH, read, settings, and only then a move; also in a batch draw. (2) Snapshot fails: no PATCH; `settings_snapshot` then does it. (3) 422 with nothing moved: aborted, lock kept until `lock_release`; in a batch the others go on; with an open move or issues in holding: the steps, chain stays; a rate limit as 403 ends nothing. (4) No answer but private; no answer and still public; 200 but still public; a refusal removes the note. (5) Each crash of part 3, against a real daemon; no "the scrub made it private" without `at`. (6) Public again before the third move out and before a move back, **in a later session, and for a repo that was private at the opening:** private again, then moved. At the last look: refused, slots and budget back. After `publish`: never. (7) Turned public after the reserve: refused, no code used, item not drawn. (8) Fork with an open, a closed, no issue; in a batch; the fork without issues is never sent a PATCH and gets as far as the delete; an issue that appears later. (9) Owner, field true, field false, unreadable. (10) **The delete after a switch:** Pages gone and rulesets 403: goes through and prints them; Pages then changed by somebody, or a label: refused. A retake. Advisories and wiki copied before the PATCH; a failed or incomplete copy, or one that changed meanwhile: no PATCH, nothing moved; with `accept` it goes on and says what is lost; a 404 after the switch without a copy: the delete refuses. (The rows of 10 come with 385's 5, 9 and 13.) (11) Abandoned, 31 days, `abort`, then `publish`; a second scrub instead. (12) `publish` after an abort names what is new and what being private changed. (13) Branch protection unread at the opening, or right before the switch: no PATCH, nothing moved; changed in between: no PATCH, the new one saved and named, the next call switches; with `unread` it goes on and says what is lost. An empty list of patterns read in a private repo is never saved over the first one. (14) After `publish` the rules are there again, main and `release/*`, all fields; one that can't be written is named; a second call writes only that one. (15) A second scrub takes the saved protection over.

## 8. Existing tests that change

Checked by reading, not run. In `scrub-abort-public`:

- **35:** the sentence of part 2. **179:** `FORK` becomes the sentence for a fork without issues (36); the harness has none. **180:** a private repo gets the one sentence instead of `""`. **204:** `not.toContain("public")` on the private repo's line of a batch no longer holds.
- 95–109, 155, 277 and `scrub-late-walk` 277 should stand: their chains are written by hand without the approval, and then today's words come.

Mocks that say nothing about private would stop at the guard before a move out. They get `private: true`: `scrub-batch-harness` 146, `scrub-earlier-scrub` 82, `scrub-gone-issue` 107, `scrub-refund-words` 175. The other files that move issues out have it already or use one of these. `scrub-hand-steps` 116, 153 and 161 stay. **Unmerged work of our own:** 517 and 536 have the same two lines, 35 and 36, unchanged from 383, and no others; 180 and 204 come on top there too.

## 9. Size and what isn't known

**About 320 source and 465 test lines: 290 / 395 in this pull request, 30 / 70 in 385's 5, 9 and 13.** Branch protection is 25 / 50 of it; setting it again is counted in [publish.md](publish.md). The function, its calls, note, parser and the chain's approval 115 / 155; reserve and texts 75 / 90; GitHub calls 35 / 40; retake, taking over the note, keeping the chain, status 40 / 60; changed by the switch 0 / 10, because the rows and `differences` do it (in 5); the two copies before the switch 30 / 60 (in 9 and 13).

**Out:** the numbers in the note, taking over an earlier scrub's settings (30 together), and setting back all other settings after an abort (40). **Stays: the question whether the token may do it (35).** It is one of the owner's points: checked at the opening, not found out after a code.

**Not known:** whether the scrub token can read the user's role or the organization's field; how fast a read shows "private"; what happens to runs in progress; whether branch protection goes on Team too; whether it comes back by itself after more than 75 seconds (setting it is then a comparison only); the exceptions inside a ruleset after the way back; how long the token still gets the wiki on Free. All can be tried on a test repo with a second, public one.

**Decided after this (General, Dec 27): every public fork is refused,** not only one with issues, at the first reserve. The refusal gives the reason in one sentence: `GitHub can't make a public fork private, and a scrub keeps the repo private from its start until you make it public again.` After it stays the way out of line 41: take it out of its fork network first. This replaces every sentence above that lets a public fork without issues through ([smaller.md](smaller.md), B2).
