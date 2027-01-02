# Review: #397 part C2, `725e3a4f350d6ff90218d993efd1192aae5f06d7`

By reading only, on `e8c284b`; `casts.mjs` finds nothing. No test was run here.

**Not accepted yet: three must-fixes. The waiting itself is right.**

## Must-fix

**M1. Both rows of "the delete's approval" are red.** A delete's reserve, single and batch, first proves that the repo is in its owner's list (`ownerListHas`). The harness has neither `authenticatedLogin` nor `ownerRepoList`, and the row doesn't add them. The error is caught, the list counts as incomplete, and the reserve refuses with "is not visible in a complete owner list". So all four calls throw before any text is made. The green stage fails, and `run.sh` then skips all 12 mutants. Add to the fake in `reserved`:

    authenticatedLogin: vi.fn(async () => "scrub-bot"),
    ownerRepoList: vi.fn(async () => [{ id: 11, fullName: REPO }])

**M2. The advice for a repo that stays private is never shown.** "Make the repo public and restore environments again. If it is to stay private, first remove these environments from the workflows … a workflow that names a missing environment creates it without protection" stands only in the refusal of `actions` for a chain at `restored`. A chain can't get to `restored` while an environment waits: it needs every one restored or waived, and a protected one only root can waive. The row reaches the text only because it sets `phase: "restored"` by hand. In a real chain:

- `actions` at `walked` says "runs once the chain is restored — every other kind first". True, but no way out: it names neither the environments nor the repo's visibility.
- `manual.md` and the answer say only "make the repo public".
- Root's waive says "It stays unprotected or missing until someone sets it up", and Actions can then go on. Nothing warns that a workflow creates the missing environment without protection. Only `docs/scrub.md` hints at it.

Put the second half into `waitingLine`, so that `manual.md` and the answer have it before anyone waives. At `walked`, add to the old refusal which environments wait and what to do. The old words can stay in front, so `scrub-restore` 846 needs no change. The row should start from a chain at `walked`.

**M3. An answer that doesn't say whether the repo is private counts as public.** `live.private === true` sends the environments then, counts them as restored and lets `actions` through. `RepoIdentity` says "Only when GitHub says so", so the unknown has to be the careful case: `live.private !== false`. It only matters for a repo that was public. One row: no `private` in the answer, nothing sent, `actions` refused.

## The questions

| Question | Answer |
|---|---|
| Counted as restored or waived while it waits? | No. Nothing is sent, nothing goes to `applied`. Each item is recorded as `protected-env` with status 0, which the agent can't waive. An earlier 422 doesn't help it, because the newest failure counts |
| Can the scrub finish without root knowing? | No. `finish` needs every item restored or waived, and only root can waive these |
| Can a session close? | Yes, and that is fine: the chain stays open and keeps the lock. The approval of the delete and `manual.md` have named the environments by then |
| A plan that allows it | Waits all the same, as the design wants: the broker can't tell |
| A repo that stays private | Root waives the environment and each of its variables and policies. See M2 for what is missing. One already restored can't be waived; the text says to make the repo public again |
| Public before the restore | Sent at once. Made private later: not sent again, not recorded as waiting, but `actions` stays off |
| Another refusal with the same status | Told apart by its kind, not by the status. A real try later replaces the waiting entry |
| One function? | Yes. `waitingEnvironments` decides who waits, for the approval, `manual.md` and the restore. "Private now" is asked in one place, and `environmentsRefusal` is the one answer for `actions` |
| Same words everywhere? | `manual.md` and the answer share one line; the approval has the design's sentence. `session_status` says only `restoreComplete: false` and doesn't name what waits |

## Small, optional

- `session_status` could list the waiting environments. A new session has only `manual.md` for it, which the agent can't read. An issue of its own is fine.
- Each further restore while the repo is private writes the same line to `manual.md` again.
- `held` goes by the start of the name: with environments `prod` and `prod/eu`, an entry of the second also names the first.
- The comment at `meta` ("the repo stays private until verify passes") no longer holds.

## Existing lines, rows, mutants, pod files, commits

- **Existing test lines:** none changed. The new field of the identity read doesn't reach an existing exact comparison (`scrub-config` 495 has no `private` in its answer).
- **Rows:** all others green by hand, to the last line. "is sent when …" and "names none …" are guards.
- **Mutants:** all 12 change exactly one line. Each has a row that would fail, once M1 is fixed; until then none runs. `no-single-sentence` and `no-batch-sentence` depend on the two red rows.
- **Pod files:** sum and patch match.
- **Commits:** three, signed, conventional, neutral. The changelog should say that a formerly public repo has to be made public before Actions come back.

# Second look: `063db3a3378770771fb80cae4fb3499f0eef54d4`

By reading only; `casts.mjs` finds nothing. Read: `725e3a4..063db3a`.

**M1 and M3 are done. M2 is half done: the way out is shown now, but the command it names doesn't always work. One must-fix.**

## Must-fix: root's waive as named

Root can waive only an item with a recorded failure (`waiveRefusal`: "is not root-waivable: the broker has recorded no failure for it"). And the line names a command for the environment only, never for its variables and policies.

| Where the line is shown | Does the named command work? |
|---|---|
| `manual.md`, written with the snapshot | No, not until `settings_restore` for environments has run once. Nothing says so |
| `actions` at `walked`, environments not tried yet | No, refused for the same reason. The row "names them also before they were tried" holds this text |
| Answer and `manual.md` after the environments were tried | Yes for the environment. The parts need their own waivers, and `manual.md` doesn't name them: their failures get no line of their own |
| `actions` at `walked`, environment waived, parts open | It runs, but changes nothing: that one is already waived. The parts aren't named, so the same line comes back each time |
| `actions` at `walked`, environment restored, a part waiting | No, refused: the environment has no failure any more. Only the part can be waived, and after that `actions` still needs the repo to be public |

Once every item is recorded and root waives each of them, it works: the chain goes to `restored` as soon as the other kinds are done, and `actions` is let through while the repo is private.

Proposed:

- One command for each item that is still open, parts included (`prod`, `prod/var/REGION`, `prod/policy/main`). `restoreItemsOf` has the names.
- Before the first try, say first: `have the agent run settings_restore for environments once, so that they can be waived`.
- For a restored environment with a part waiting, only "make the repo public" is a full way out.
- Rows: run the named commands through root's `waive` from `walked`, all of them, until the chain is `restored` and `actions` goes through; and one before the first try. Today's row starts from `restored` with the waivers already written, so it can't see any of this.

## Small, optional

`actions` at `walked` answers before the repo is read. If the repo is public by then and GitHub refused the environment for another reason, the line still says it waits for the repo to be public.

## Rows, mutants, files

- **Rows:** all green by hand to their last line. The approval rows now get past the owner's list (`authenticatedLogin` isn't the owner, so the organization's list is read, twice the same, with id 11), then name, id, phase, session, snapshot format, provenance, issues and destruction set. The saved reservation reads back, so the names are found for the sentence. Single and batch, with and without it.
- **M3:** right, with a row and a mutant.
- **Mutants:** all 16 change exactly one line and each has a row that fails, the new ones too. The new ones are five, not four: `unknown-is-public`, `walked-says-nothing`, `done-still-named`, `waiting-part-dropped`, `no-private-advice`; `no-hidden-advice` went with its text.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed; the changed row is new on this branch. The old words of the `walked` refusal still come first.
- **Commits:** two, signed, conventional, neutral.

# Third look: `4714515e9f31a3bd7a523b4665b05bbeb8b8b715`

By reading only; `casts.mjs` finds nothing. Read: `063db3a..4714515`.

**The must-fix of the second look is done. The question about a restored environment gives one new must-fix.**

## Must-fix: a restored environment in a repo that stays private is a dead end

It can happen when the repo was public during one `settings_restore` for environments, so that `prod` was restored, and is private again before Actions are back on. If it then stays private for good, the scrub can't finish, with or without a part that waits:

1. A waiting part isn't the obstacle: its failure is recorded, so root's waive takes it, and the chain can get to `restored`. The line doesn't name that command, though.
2. `actions` is refused, because `prod` is restored and not waived by root (`environmentsRefusal`, "Make the repo public again").
3. Root can't waive `prod`: it has no recorded failure.
4. Root can't waive `actions` either: the refusal comes before anything is tried, so no failure is recorded there.
5. `finish` runs only at `actions-on`. What is left is making the repo public once more, or `retire`, which ends the scrub as aborted.

The design accepts "public once more" (`397.md`, "One that was already restored can't be waived"). My first look repeated that without calling it a dead end. By the measure asked for here it is one.

Proposed, in the one function that decides (`waiveRefusal`): root may also waive a protected environment that is restored, for a repo that was public. Everything after that is already right: `environmentsRefusal` honours root's waive before it looks at what is restored, and a later restore leaves a waived environment alone. To go with it:

- `waitingLine` and "Make the repo public again" name the command, and `waitingLine` also names those for the waiting parts.
- The advice for such an environment differs: it exists, but GitHub ignores its protection while the repo is private. So remove it from the workflows, or accept that they run without it.
- `staysUndone` would print "last failure: undefined" for it.
- The agent stays refused.
- Rows: restored while public, private again, root's printed commands, `actions` on; once with a part waiting and once without.
- The sentence in `397.md` changes too.

## Quoting

Every name inside a command goes through `waiveWords`, so through `shellQuote`. Outside the commands the names stand as they are ("environment my env", "first remove …"). They aren't meant to be pasted, so that is fine; quotation marks would make a name with a space or a comma easier to read (optional).

## The rest

- **Commands only where root's waive takes them:** yes, `waitingLine` asks `waiveRefusal` itself. Before the first try it names none and says what has to run first, in `manual.md` too. After a try it names one for each open item, parts included, going by what that call saves.
- **The new row from `walked`:** green by hand to its last line. The restore records three failures, the three printed commands are taken in turn by root's real `waive`, the chain is `restored`, and `actions` goes through while the repo is private.
- **Mutants:** all 20 change exactly one line, and each has a row that fails, the four new ones too.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed; the changed rows are new on this branch.
- **Commits:** two, signed, conventional, neutral.

# Fourth look: `3b4f14be5e5f5160047748bb1de878f1713c91b0`

By reading only; `casts.mjs` finds nothing. Read: `4714515..3b4f14b`.

**The dead end is gone. One must-fix, a sentence in `manual.md`.**

## Must-fix: nothing says what to do when the repo becomes public later after all

`finish` itself writes that switching the repo back to public is a step for a person, so this will happen. What was given up then stays as it is:

- **An environment that was never created:** it doesn't come back. `settings_restore` leaves a waived one alone, and after `finish` no restore runs. If a workflow created it meanwhile, it has no protection, and Actions is on in a public repo.
- **A restored environment:** by GitHub's documentation its protection counts again. A variable or branch policy given up under it stays missing.

`manual.md` says none of this. The earlier line in it even says "make the repo public … Then have the agent run settings_restore for environments again", which does nothing for a waived environment.

Proposed, in `staysUndone`, for an item given up because of the private repo:

- Never created, and every variable and policy: `If the repo becomes public later, set it up by hand: https://github.com/<repo>/settings/environments. settings_restore leaves it alone.` For a variable or policy, leave out the second sentence as long as the restore still sends them (see below).
- A restored environment: `If the repo becomes public later, its protection counts again.` And without "a workflow that names a missing environment creates it without protection": it isn't missing.
- One assertion for each in the new row. One sentence in `docs/scrub.md`, step 6.

## Can it finish now, by the printed commands?

Yes. Restored while public, private again, stays private:

1. **With a part waiting** (`walked`): `actions` is refused and prints root's waive for `prod` and for `prod/var/REGION`. Root's waive takes both, and the chain is `restored`.
2. **Without one** (`restored`): `actions` is refused and prints the waive for `prod`.
3. `actions` goes through, since root's waive is honoured before what is restored. The chain is `actions-on`.
4. `finish` goes through, with the usual conditions (issues back, org secrets granted, onboarding succeeded).

With one environment restored and another waiting, step 1 names the waiting one and step 2 the restored one. No waive for `actions` is needed.

## Can the new waive be used where it must not?

- **By the agent:** no. The refusal for a protected environment comes first, and the new line asks for root.
- **For an item that failed for another reason:** the new line covers only a restored protected environment of a repo that was public. Everything else goes the old way, with the old text. One small exception: a restored environment that is sent again while public and refused with 422 can be waived, as before, but is then listed as given up because the repo stays private.
- **When the repo is already public:** yes. Root's waive goes by the state file and doesn't ask GitHub. Nothing is lost on GitHub, but the line "given up because the repo stays private" and `waived.private` are then untrue, and `actions` is no longer refused if the repo turns private again. No command is printed for it in that state, so root would have to type it unasked. Small, optional: read the visibility in the command, as the waive for `actions` already reads whether Actions is on.

## Small, optional

- `docs/scrub.md`, table of root's commands: `waive` is still "of an item the broker recorded as failed, or an org secret grant". A restored environment is now a third case.
- When the repo is public before `finish`, `settings_restore` skips a waived environment but still sends its waived variables and policies. Without the environment, each should get a 404 and a new line in `manual.md`, and drops out of `waived.private`. That was so before this change.
- No mutant touches `givenUpForPrivate`, although a row checks both of its uses.

## The rest

- **`session_status`:** `waived: { private: [...] }` is there, only when there is something to list, also for a finished chain. It is worked out from what is stored, by the same function as the line in `manual.md`. An unreadable snapshot doesn't break the report.
- **Old state files:** load. No field is new, and a scrub that is stuck today can use the new waive.
- **Rows:** both new ones are green by hand to the last line: through the 422, the two waivers, `actions`, `finish`, the line in `manual.md` and the report. The three `settings_restore` calls that count stay within the budget of five.
- **Mutants:** all 20 change exactly one line. `restored-not-waivable` makes both new rows fail.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed; the replaced row is new on this branch.
- **`397.md`:** its sentence about restored environments is updated. Its table still says "only the first sentence" for the refusal, which now also names the command.
- **Commits:** three, signed, conventional, neutral.

# Fifth look: `5315330c8ef135e8c45c18d3ed502b09eb2c1c1f`

By reading only; `casts.mjs` finds nothing. Read: `3b4f14b..5315330`, and all new rows of 397c and 397c2.

**Accepted. The must-fix of the fourth look is done. Small points only.**

## Are the three texts true to what the restore does afterwards?

| Item | Text | True? |
|---|---|---|
| Restored environment | its protection counts again once the repo is public | Yes, by GitHub's documentation. The restore leaves the waived environment alone |
| Variable or policy | set it up by hand | After `finish`, yes. If the repo becomes public before `finish`, only partly: the next `settings_restore` for environments still sends it. Under a restored environment that puts it back by itself. If it was added by hand first, the restore's create is likely to be refused and recorded as a failure, which holds nothing up because the item is waived |
| Environment never created | set it up by hand, `settings_restore` leaves it alone | Yes, before and after `finish` |

Small, for the second: "… set it up by hand once the scrub is finished" would be true in both cases.

## The privacy read in root's command

- **Token:** the scrub credential from the config, decrypted as root; the same client `lock-clear` and the waive of `actions` use.
- **Time limit:** 10 seconds by default (`GH_BROKER_SCRUB_TIMEOUT_MS`), on the request itself.
- **A failed read refuses:** yes. An error, a 404 and an answer without `private` all count as unknown, and nothing is saved.
- **Asked only where needed:** for an item that is given up because of the private repo. Every other waive works without GitHub, as before.
- **No new dead end:** a public repo's item is restored instead. If that fails, the newest failure is a real one, and the waive is open again without the privacy question. The waive for a reviewer added by hand isn't affected.

Small:

1. **The reason is swallowed.** A missing or unreadable credential, a 401 and a repo that isn't there all give "Read again: run the command once more", which then never helps. The waive for `actions` names the error (`actionsOnRefusal`); this one should too.
2. **The id isn't compared.** `settings_restore` checks that the repo at the name has the chain's `newId`; this read takes the privacy of whatever repo is there. Another id should count as unknown.
3. For a restored environment the refusal says "so it can be restored: have the agent run settings_restore". It already is, and nothing is left to do.
4. In `src/cli/scrub.ts` the new `repoPrivacy` stands between `waive` and its comment, so the comment now describes the wrong function.

## Do the new rows reach the code under test?

Yes, all of them. None stops early for want of repo ids: only `reserve` among the actions used here asks for them, and the approval rows build their own service with ids.

- **397c, `scrub-restore-truth`:** all rows walked. The label, milestone, environment and webhook rows go through `settings_restore` with a live session, a successful onboarding run and the matching id 42. The waivers go through the agent's action and root's real command; there the snapshot says private, so the privacy isn't asked and the missing `identity` in that fake doesn't matter. The two client rows call the real client.
- **397c2, `scrub-restore-public`:** all rows walked. Root's fake now has `identity`, which follows the visibility the row sets, so the two new refusals come from the privacy check. `finish` is reached with the secrets, the issues and the onboarding run in place. The approval rows get past the ids and the owner's list to the sentence.
- **Rows that expect something to be absent:** each first gets a real answer or a refusal of its own, so none passes on an early stop.

No row has a privacy read that throws; the unknown row has an answer without `private` (optional).

## The rest

- **Mutants:** all 23 change exactly one line, and each has a row that fails, the three new ones too.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed in these commits; the edited assertion is new on this branch. In 397c the changed lines are the known ones: the partly mapped environment's row, and `updateLabel` in two files.
- **Docs:** step 6 and the table of root's commands are right.
- **Commits:** two, signed, conventional, neutral.

# Sixth look: `8f9da2e6217efca7c598f7456ce925ee4d77c309`

By reading only; `casts.mjs` finds nothing. Read: `5315330..8f9da2e`.

**Accepted. All four small points are done, and so are the wording for a variable or policy and the row with a read that throws.**

- **The reason is named:** an error with its own text, no repo at the name, another repo at the name, an answer without `private`. Each refuses and saves nothing.
- **The id is compared,** and a restored environment of a public repo says that nothing is left to do. The comment of `waive` is back in its place.

## `isRecreated` in the two older checks

`settings_restore` and `requireNewIdentity` behave as before: the same comparison, the same text word for word, the same audit context, and no repo at the name still refuses. A missing `newId` (`null`) never equals an id, so it still refuses; both also run `requireCreateDone` first, which refuses it earlier with its own text.

## What still compares by itself

All of it is older than this branch's change and none of it is wrong:

- **The same question:** `resume` for a failed quieting (`src/cli/scrub.ts` 248), `actionsOffById` (`service.ts` 1099), `repo_create`'s adoption (7133 and 7162), the transfer back's look at its destination (9187). Their answers and texts differ, so only the comparison could be shared. For an issue of its own, not for this PR.
- **Other questions:** finding a chain by any of its ids (1200, 4276), and `resume`'s choice between the old and the new id (`src/cli/scrub.ts` 211).

## The rest

- **Rows:** the four new ones are green by hand and reach the code. The three refusals get past the state file and the snapshot to the privacy read; the fourth has the environment really restored first.
- **Mutants:** all 25 change exactly one line, and each has a row that fails.
- **Pod files:** sum and patch match.
- **Existing test lines:** none changed; the edited ones are new on this branch.
- **Commits:** two, signed, conventional, neutral.
