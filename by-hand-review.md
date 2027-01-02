# Review of settle.md, publish.md and asked-once.md

By reading only: no tests, no commits. Code at 383b `05f864e3`; the line numbers are from there. The one thing that was run is a rename in a throwaway git repo (M4). "Used only in these repos" and the automatic return to private are being left out, so they aren't counted as findings; where dropping one leaves a hole, that is said.

**The base holds.** `useApproval` binds each approval to its reservation, token, user, connection and session name, and marks it used before the code is checked. A second use, another chain's approval or a changed list doesn't get through by that route. The musts are places where the texts don't reach that base.

## Must

**M1. settle: the change is saved in a section that checks nothing.** `session_open` has two locked sections. `useApproval` with its `check` runs in the first (4727). The session is written in the second, `openConsume` (6175), after the holding marker's sync and possibly the snapshot read. That section reads the state again but has no halt check, and it writes only `sessions`, `snapshot` and `phase` onto the chain. The design puts the settled chain "in the same save that opens the session", but names only `check` for the comparison. Root's `resume` or a new halt between the two sections would be written over, or a new halt of the same kind lifted without approval.
*Fix:* compare the digest and run `settled` a third time in `openConsume`, on the chain read there, and save that whole chain. Different: no session, code used. A row with a halt landing between the sections.

**M2. settle and publish: long reads before the code outlast the code.** A code is good for its own 30 seconds and one step on either side. `session_open` does its GitHub reads first and checks the code last. For a recreated repo that is gone, `lookAt` reads every issue in holding one by one (`heldRefusal`, cli 905) and the owner's list twice. With 1,400 issues that is minutes, so the code would be refused each time and the scrub stays stuck. `repo_publish` has the same problem in small: all refs, counts, settings and activity before the code.
*Fix:* read the holding issues in batches by node id, as 536 does, and give the look before the code a limit of a few seconds. What can't be read in that time belongs in the reserve, with a cheap comparison at the code (holding's count and newest change). Say which reads run where, and add a row with 1,400 issues and a slow GitHub.

**M3. publish: "the state" isn't defined, neither its start nor its content.**
- *Start.* The text doesn't say when the first state is taken. Taken at the end of a search of several minutes, it already contains an edit made to issue #1 after #1 was read. That edit is never searched, and every later comparison is equal. It has to be taken **before** the first read of `repo_search`, and compared once the last read is done.
- *Content.* It includes "numbers of the rest" and the newest activity entry. A scheduled run, a badge push or a Dependabot branch changes those at any time, so with Actions on, the publish could be refused again and again. The switch itself may add an activity entry, and it starts workflows that run on `public`. The look after the switch would then report an arrival that nobody caused.
*Fix:* two named groups. **Decides:** refs, issues and pull requests with their newest change and counts, the searched settings, releases. **Printed only:** runs, deployments, activity. The look after the switch compares only the first group.

**M4. publish: the command as described misses file names.** `git rev-list --objects --all` prints one path per object. Tried: a file renamed to `a/secretname.txt` with the same content and renamed back; the output never shows that name. The names are inside the tree objects, which are binary, so putting "every object through `wordsIn`" either garbles them or counts them as binary. The approval would still say that paths were searched.
*Fix:* parse trees and search each entry's name; build full paths for the report with `git log --all --name-only` or by walking the trees. The commit in `found` needs that too, as rev-list doesn't tie a blob to a commit. A row with exactly this rename.

## Should

**S1. settle: a repo that is gone without a halt stays root's.** `resume --after-squat` also starts over when the chain has **no** halt (cli 290, `startOver`). `settle.halts` can only name halts that exist, so in that case the agent has no call. Add a key for it (`recreated: "gone"`, say) through the same function.

**S2. settle: order of the halts.** `restartRefusal` (894) refuses a start over while a `foreign`, `gone` or `shift` halt stands. If the squat halt came first and `settled` goes through the list in order, it refuses, and since every halt must be named there is no way round it. Lift number halts first, whatever their order in the list. Also say what happens when the squat halt can be lifted but the repo can't be started over: root lifts it and says so, row 6 refuses, and row 11 demands both be the same.

**S3. settle: words in refusals.** `waiveRefusal` puts kind and item into its text (`"<item>" under <kind>`), and `router.ts` writes a refusal's text to the journal. With `settle`, `item` is free text from the agent. The design searches only `reason`. Say that an unknown item is refused by its position, that known names go through 536's `shown`, and that names and reasons are also searched for words of a **waiting proposal** approved in the same reservation. Without a list (before the delete, or an old chain) say what applies.

**S4. settle: a late original is described wrongly.** If the original of a rebuilt issue arrives late during the walk, the chain halts `foreign`. The approval then says "an issue that isn't part of this scrub", although it is the scrub's own issue with the removed words. 536's check by creation second can tell: `This is probably the original of #12, which was written again. It holds a listed word.`

**S5. settle: two sentences claim more than was read.** `batch-refused`: root's command prints "(not checked again)"; the approval must say so too. `squat` covers three labels: for `create-unproven` it isn't known that "another repo had taken the name"; it may have been the broker's own create.

**S6. publish: the approval doesn't say which protection is missing.** An environment given up "because the repo stays private" (settle), rules not yet restored, or a failed switch: after the switch, workflows run in a public repo without them. Print `Not back, or given up: environment "prod" without its reviewers`, from the records `finish` uses.

**S7. publish: a lock still owed.** 517 pays lock debts at `finish`, which comes after publish. An issue the broker unlocked would be open to everybody's comments. Pay them before, or refuse while `lockDue` returns any.

**S8. publish: agent text must not look like the broker's.** In the approval, paths stand without quotes in the middle of a line, so a path can continue the sentence. Put them in quotes through `escapeText`, one place per line, all under the agent's heading. Check the report's shape: commit as hex, counts as whole numbers, at most 40 entries, a length limit for paths. The heading `The broker saw: all 37 … are at the commits the agent named` should add `This doesn't show that they were searched.`

**S9. publish: a second report replaces the first silently.** The cheapest sign of a made-up report: same refs, same list, fewer places than before. Keep the highest number and print `An earlier report for the same state named 3 places.`

**S10. publish: the version doesn't prove the same rules.** Two checkouts between releases carry the same package version. Send a digest of `words.ts` and the command's own file instead.

**S11. publish: the look after a stop hangs on the agent.** "`session_status` takes the last look first" means that nothing happens if the agent is gone, and it makes a reading action write. `settleSwitches` (1419) already does this for Actions, at the daemon's start as well: use that. The mark must also stay when the switch got no answer and the repo still reads as private, because the request may still be carried out.

**S12. asked-once: an App can't be "in use nowhere".** The question only covers Apps limited to chosen repos, and such an App normally has at least one. Without `used` the honest answer is nearly always "not sure", or a "nowhere" that is wrong. Its `updated_at` may not change when a repo is added, so it would also go wrong silently. Take Apps out of the question until `used` is built, and correct row 12 of BY-HAND.md.

**S13. asked-once: a wrong default is a silent loss.** "In use nowhere" is only as good as the third column, which isn't checked. The checks on a new repo have to be a condition of the build, with the result and date in the table. Save the answer per name **with a version of its meaning**, so that a corrected default or wording asks again. The approval also needs its exact sentence for every name; five are given.

## Low

- **L1. publish, age.** Check the 30 minutes only at the reserve. The code may come up to 15 minutes later, and the comparison of the state covers that; otherwise a reserve at minute 29 is wasted.
- **L2. publish, reservation.** Name what it holds: chain nonce, new id, list id, both results' ids, state digest. A result replaced after the reserve then voids it.
- **L3. publish, `finish({ private: true })`.** `finishedLine` (607) then still says "make it public by hand", and the list is gone, so that would be without a search. Change the sentence.
- **L4. publish, releases.** Name and text of a release are one read each. Searching them costs little and shortens NOT SEARCHED.
- **L5. publish, `site`.** Later pushes to the branch are published without a new approval. One sentence. Clean-up of the report and refs files belongs in 536's `dropUnusedWords`.
- **L6. publish and BY-HAND row 41.** "Back to public" after an abort isn't covered: publish runs only from `walked` to `actions-on`, and the list is deleted at the end of an abort. Say that it comes with piece 13.
- **L7. settle, start over.** The text should say that what was restored or given up in the lost repo is dropped (`restartedRecreate`, 910).
- **L8. settle, row 11.** Items with a 404 or 422 are refused by `settle` and taken by root, so the row needs that exception.
- **L9. settle, `foreign` with an earlier shift.** "Number 13 is taken … issue #12 comes back as #14, and later issues also 1 higher than before": say "2 higher than they were" instead, as the `shift` sentence does.

## Can the four pieces be built from these texts?

| Piece | |
| --- | --- |
| settle (6) | After M1, M2, S1 and S2. The move into `settle.ts` as a first pull request can start now |
| publish (3) | Not yet: M2, M3 and M4 change its core. It also needs 536 pieces 1 to 4 and 6, and a try whether GitHub's list and git name the same refs |
| asked-once (4) | After S12 and the checked defaults |
| 536 with `settle.rebuild` | Yes. The shared field fits; M1 holds for it too |

**One function per decision:** the split into `lookAt`, `liftHalts`, `giveUp` and `settled` is right. `byPerson` has its four places, all in `service.ts` (548, 586, 598, 807).

**No root rule gets weaker** in what may be waived or lifted. The remaining gaps are the time between check and save (M1) and the texts (S4, S5).

**Accepted in the design and said openly:** a made-up report can't be noticed. S8 and S9 make it harder to miss.

---

# Second look: only the changes

By reading, code at 383b `05f864e3`. The `git log` commands of N2 were run in a throwaway repo.

| Point | |
| --- | --- |
| M1 | Solved. The third comparison is in the right section and the whole chain is saved. When building: take `settle` from the approved reservation `r`, not from the state, because `openConsume` also goes on after a repeated call has cleared the reservation (`clearedByRepeat`) |
| M2 | Solved for the new reads, not for those `session_open` already makes: N1 |
| M3 | Solved. Three details: N3 |
| M4 | Solved for renames (run: the name between two renames shows up, also with `log.showRoot=false`). One gap: N2 |
| S1–S13, L1–L9 | Worked in. S7 is printed instead of paid, which is honest: it says until when |

## Must

**N1. settle: "at most four things before the code" isn't true of the open as it is.** With a live repo, `session_open` also reads the whole destruction set again (4580s, `destructionSet`), and the holding repo when the lock isn't held. A timeout there **voids** the reservation (`readForOpen`), the opposite of "the approval stays valid". `settle.rebuild` needs one more read, the issue's place (536: "reserve and open both look").
*Fix:* list all the reads of this open, the existing ones included, under one time limit. Say which failure leaves the approval standing: a timeout or 5xx does; a real difference voids. For a further session after the delete, say whether the destruction set is still needed at all; that would be a change to today's rule and needs its own row.

**N2. publish: replaced commits hide paths and contents.** git follows `refs/replace/*` by itself, and a mirror clone brings them along. Run: with a replace ref on the commit that had the name, `git log` as designed finds it 0 times; with `--no-replace-objects`, 2 times. This isn't exotic: `git filter-repo`, the usual cleaning tool, can write such refs. Set `GIT_NO_REPLACE_OBJECTS=1` for **every** git call of the command, with a row.

## Should

**N3. publish, details of the state.**
- GitHub's times are whole seconds. "Changed since" has to include the second in which the state was taken.
- Whether an edited comment or review changes the "newest change" is under "Not known", but the stale check rests on it. Make the try a condition of the build, as for the defaults of asked-once. If a review doesn't, compare those per pull request at the reserve and say so.
- The short look counts to more than eight requests (repo, three pages of refs, issues, two kinds of comments, releases, labels, milestones). Use one GraphQL query for the numbers, or give the right number.

**N4. publish, more than three pages of refs: honest yes, enough no.** The sentence says exactly what is compared. But:
- the line `The broker saw: all … are at the commits the agent named, and nothing else has changed since` must not stand beside it unchanged;
- it isn't shown that `pushed_at` moves for a tag on an existing commit, a deleted branch, a ref changed through the API, or a pull request from a fork. A tag's name or message can hold a word;
- at the reserve, `pushed_at` has to be read **before** the refs, as 385 already requires (1047). Otherwise it hides a push in between.

*Better:* `git ls-remote` gives every ref in one go at any size, and 385's try 19 shows that it names the same refs. If the service may run git (385, try 20), use it for all repos, and this special case goes away. If not, keep `pushed_at`, try the four cases, and name in the approval those it misses. The case may be rare: GitHub sent 511 refs in one page.

**N5. settle, `lost`.** "Nothing halted" is too narrow. With a `foreign` or `gone` halt and a lost repo, the agent needs both in one approval, or two codes. Allow `lost` whenever there is no `squat` halt; the fixed order already fits. Also name the refusal that points the agent to `lost: true`: only halts have such a sentence now. Otherwise `lost` is right: same function as root, long reads at the reserve, both ids again at the open.

**N6. publish, a late arrival.** The answer asks for both searches again, but nothing holds the agent to it. Let `finish` refuse until both are done, or the owner learns of it only from `manual.md`. GitHub showed wrong states up to 7 seconds after a move, so one look right after the switch can miss something: look once more after about 10 seconds.

## Low

- **N7. publish, second report.** "The one with more places counts" needs the wiki's own state in its key. Otherwise a wiki that was cleaned keeps its old hits, as the refs of the code don't change.
- **N8. publish, paths.** Add `--no-abbrev`, since `--raw` shortens the file version's id. A tag that points straight at a tree isn't in `git log` (run); walk those trees or count them as not searched.
- **N9. asked-once.** The lines under NOT SURE (`Codespaces prebuilds`) aren't the sentences of the table. Add a column for them.

## Ready to build?

| Piece | |
| --- | --- |
| settle, first pull request (the move) | **Ready** |
| settle, second (the field) | **After N1**, a change of text; N5 with it |
| publish | **After N2**, one line. N3's try and the choice in N4 come before the code of the looks; the command and the approval's text can start. Still needs 536 |
| asked-once | **Ready**, with the check of the defaults as its first step |
| 536 with `settle.rebuild` | **Ready** in its order; its read counts in N1 |

---

# private-first.md, and N1–N9

By reading, code at 383b `6bf71e08`. No tests, no commits.

**N1–N9: solved** in the texts. N4 is solved another way: the whole list of refs is now compared every time, with no special case for large repos. N3's try stays a condition of the build.

## What holds

- **Order.** Snapshot, note, switch, read is the right order. Each crash in the table of part 3 leads to a next call that can go on, and the guard before each move out catches the rest. I found no path on which an issue is sent without a fresh "private", apart from the moment between that read and the request. The guard before the move back can repair that.
- **Destruction set.** Vanished stars, watchers, forks and Pages never stop the delete: `destructionGrown` (reservations 480) stops only at more. Repo advisories answer 404 once private and are then read as a known zero (`destruction.ts`), so no "unknown" stops it either.
- **Another repo.** One unfinished chain per repo, and the id is compared before the switch. A rename follows the redirect with the same id.

## Must

**P1. "This session's approval said so" is too narrow, and breaks the rule "makes it private again".** A further session on a repo that is already private gets no such sentence (part 4, last item). If somebody makes the repo public during that session, `ensurePrivate` refuses at step 2, and so does `abort`: stuck until another code.
*Fix:* the approval belongs to the **chain**. Once a code covered the sentence, every later session may switch again. For an original that was private at the opening, put one sentence into the opening's approval: `If somebody makes it public during the scrub, the broker makes it private again.`

**P2. A public fork without issues ends the scrub.** Part 2 lets it go on, public. Part 1 knows no exception: at the end of `session_open` it is public, and either the approval "didn't say so" or GitHub answers 422 and part 3 aborts the chain, after a code was used.
*Fix:* `ensurePrivate` leaves a fork alone while nothing is to be moved, and refuses only at a move out. Say what happens if an issue appears later: it can't move, the delete refuses, `abort` ends the scrub.

**P3. The delete's comparison of 385 isn't mentioned.** 385's A2 compares the saved settings with the live ones at the reserve of the delete, and a setting that can't be read (403) stops the delete until the call names it. After the switch Pages, rulesets, branch protection and security settings differ or can't be read on many plans. Every formerly public repo would then stop there. Part 4 names only the retake and `settings_diff`.
*Fix:* this comparison also leaves out `LOST_WHEN_PRIVATE` once the switch is noted, and the approval shows those values from the snapshot. A failing row for it.

## Should

**P4. The switch inside `prepare`.** 517 and 536 rule that nothing waits after the write slots are taken. A switch there needs one more slot and up to 7 seconds of reads, after the search and after the unlock. Do the look and the switch **before** step 1; at the last look only refuse with "try again".

**P5. The note alone doesn't prove the switch.** It is saved before the request, so it also exists when GitHub refused or the request never went out. `publish` after an abort can't do harm by that: it needs the repo to be private now, and a code. But its text says "when it became private" and takes the time from `at`, which may be missing, and `session_status` would claim "because the scrub made it so" about a switch somebody else made.
*Fix:* a clear refusal removes the note. Without `at` the text says `The scrub asked for it at …; GitHub never confirmed it`, and counts what is new from `asked`. `publish` stays available then, because the request may have worked late.

**P6. Batch.**
- "Lock free" is wrong: ending a chain doesn't release the lock. `lock_release` does, and only when **every** chain of the scrub is over (service 11628). With one refused repo of many the lock has to stay.
- Say that the item stays `drawn` with GitHub's reason, that only this chain ends, that no halt lands, and that the scrub's other repos go on.
- A grant lives for hours. A repo that turns public between reserve and draw must be refused at the draw **before** the item is marked drawn, as part 2 says for `session_open` only.

**P7. "Nothing has moved" needs a definition.** An older chain can have a `pending:` record or an open move with nothing recorded in holding. The scrub may end by itself only when `movedOut` is empty and no move is open. A rate limit also comes as 403: use `isForbidden` (5691), which tells the two apart.

**P8. The delete's list.** Besides forks, advisories and Pages also drop to zero, so it would say "0 security advisories". `chain.destructionSet` already holds all numbers of the opening. Print from there; then the note needs no numbers.

**P9. After 30 days the way back is gone.** The sweep removes an aborted chain, and with it `publish` and the note; a later scrub would take the repo for always private. Keep the note while the repo is still private because of the scrub, or print the last day in `abort`'s answer and in `session_status`.

**P10. `publish` after an abort sets settings back under the same code,** but the approval's text doesn't say so. Add: `Afterwards the broker sets back what being private switched off: website, secret scanning, …`

## Low

- **P11.** Texts: `service.ts` 600 ("Make the repo public again") is missing from part 6. I found no `scrub status` command; `docs/scrub.md` 340 says there is none. The rest of the list is complete.
- **P12.** Send the PATCH to the full name from the read that compared the id, not to the recorded name.

## One function, and what could go

`ensurePrivate` over `repoPrivacy` is the right split. `wasPublic` is right too; with P5 it is the snapshot first, then the note.

| Could go | About, source | What is lost |
| --- | --- | --- |
| The question at the reserve whether the token may (owner, organization's field, unreadable) | 35 | Nothing for safety. A refusal then costs one code, and the scrub ends with nothing moved. Keep one sentence in the approval |
| The numbers in the note (P8) | 10 | Nothing |
| Taking over an earlier scrub's settings part; the note alone is enough for "it was public" | 20 | Settings that a private repo can't show would be listed as not known in the second scrub |
| Setting back after an abort (in publish.md) | 40 | Not before it is tried: if GitHub keeps those settings, it isn't needed |

That leaves about 255 of 320 lines. The guard, the note, the retake list and the crash rows have to stay.

**Ready to build: after P1, P2 and P3.**

---

# private-first.md, second look: P1–P12, and the two copies before the switch

By reading only, against the current text, [385.md](385.md) and 383b at `2d69aa89`.

**P1–P12: all solved in the text,** P11 with the `service.ts` 600 row. No new fault in those changes.

**Copy first, then switch: right order.** The way it treats a failure isn't.

## Must

**Q1. A failed copy must stop before the switch.** Part 4 says: "If a copy fails three times, the switch goes on: nothing is lost before the delete." But after the switch the copy may be out of reach for good. Then only two ways are left: lose the wiki and the advisories (385, row 94: drafts are nowhere else), or abort, publish and start over. Instead:
- Failed or incomplete: no note, no PATCH, nothing moved. The session stays open, the repo stays public, the reason is printed. The next call tries again.
- **It needs a way on.** 385 takes `accept: ["copy.wiki"]` only at the delete's reserve. The reserve of the opening has to take it too, for the wiki and the advisories, and its approval names what is lost. 385 line 774 already does this for `release.tags`. Without it, a switched-off wiki that git may not read blocks every opening.
- In a batch: only this repo waits. Its item stays `drawn`, no halt, the others go on.
- Row 10's "a failed copy" then expects no PATCH.

**Q2. "GitHub no longer shows it" must not count as "none".** `destruction.ts` 274–291 takes a 404 for advisories on a private repo as a known zero. If the copy uses the same reading after a switch, it is "complete" with 0 advisories. Once the chain has a note, a 404 without a copy from before the switch means "not saved", and the delete refuses.

**Q3. Say what waits for which pull request of 385.** The text says "after 385c", which is 385's pull request 3. Two parts need later ones:

| Part | Needs |
| --- | --- |
| Copy of the advisories | 7 (job, folder, manifest) and 9 |
| Copy of the wiki | 7 and 13; 13 also waits for tries 15 and 20 |
| "Changed by the switch" in the delete's comparison | 5, which brings that comparison |

**It can be built without them.** Build the switch now, with one empty place between "snapshot saved" and "note saved". 5, 9 and 13 each add their part there, with their own rows. This is safe only because the release waits for all fourteen. Write that down as a condition: **no release holds the switch without 9 and 13.** 385 needs the same change: line 990 says copies are made in `moved-out`; these two are made before the switch.

## Should

- **Compare once more right before the PATCH:** `git ls-remote` for the wiki, the list for the advisories. A page edited between copy and switch is otherwise missing, and nothing can notice it later. If it differs, copy again.
- **A large wiki can't be cloned inside `session_open`.** 385 has a background job for this. The open starts it and answers; the next call, or the first move out, waits for "complete" and then switches. The guard before every move already makes that safe.
- **A second switch** (somebody made it public) makes both copies again. The earlier ones stay until the new ones are complete.

**Not ready as written. Ready to build after Q1–Q3;** all three are changes to the text, and the switch itself needs none of the copies.
