# `settle`, part 1: halts and waives under an approval

Piece 6 of [BY-HAND.md](BY-HAND.md), rows 27, 28, 29, 35, 36. Design only: nothing is built or run. Line numbers are commit b9b869ba (386n), those marked 383b are 05f864e3. **No choice is left for the owner.**

A scrub that has stopped goes on with the code it needs anyway for a further session. The agent names what has to be settled, the broker looks for itself, and the approval says both. Root's `resume` and `waive` stay, with the same rules from the same functions.

## 1. One field, shared with 536

`reserve({ kind: "open", continuation: true, settle: { … }, … })`, then `session_open` with the code.

```ts
settle?: {
	halts?: HaltRecord["kind"][];                          // this design: every halt the chain has, by kind
	lost?: true;                                           // this design: the recreated repo is gone; with any halt but `squat`
	waive?: { kind: string; item: string; reason: string }[]; // this design, at most 20
	rebuild?: number[];                                    // 536 part 5, was `rebuild: [12]` at the top level
	// part 2: adopted, gone, delete. Part 3: more keys, not decided here
}
```

- **536 changes in one place:** `rebuild: [12]` becomes `settle: { rebuild: [12] }`. Its rules, texts and rows stay. Whichever is built first brings the object, the block in the approval and the binding, probably this one; the other adds a key.
- One approval can settle several things. An empty `settle`, an unknown key, the same item twice, or `settle` without `continuation` is refused. A batch doesn't take it.
- Every reason goes through `issue_search`'s list like the others (536 part 6), and has at most 300 characters. So does every item name. Both are searched for the words approved so far and for those of a proposal waiting for this approval. Before there is a list, nothing can be searched for.
- **A refusal never repeats an item's name,** because refusals go to the journal: `waive number 2 isn't something this scrub still owes.` Known or not, it is always the position.

## 2. The shared file

`src/scrub/settle.ts`. Two steps for each thing, because a read can't run under the state's lock:

| Function | Does | Used by |
| --- | --- | --- |
| `lookAt(chain, wants, reads)` | All reads of GitHub. Returns facts only: the identity at the name, whether the new id is off the owner's list, which issues are in holding, which moves are open, private or public, Actions on or off. In two sizes, part 3 | both |
| `liftHalts(chain, kinds, seen)` | Pure. The new chain with what was lifted, or a refusal. Also the start over without a halt | `resume`, `settle.halts`, `settle.lost` |
| `giveUp(chain, item, by, seen)` | Pure. `waiveRefusal`, `actionsOnRefusal`'s answer, `waived`, `staysUndone`, in today's order | `waive`, `restore_waive`, `settle.waive` |
| `settled(chain, settle, seen)` | Pure. All of it: first halts, then waives, then 536's `rebuild` | the further session |

- They hold what `resume` (cli 271–400), `heldRefusal` (782), `requireOffOwnerList` (758), `waive` (1131) and `restartRefusal` to `staysUndone` (service 594–760, 833–870) do today, moved. `resume <flag>` means "the halts of this flag's kinds" through `HALT_WAYS`. `--accept-shift` still lifts one halt per call; `settle` lifts all by the same function, in a fixed order whatever the call's: first `foreign`, `gone` and `shift` as they stand in the chain, then `squat`, then the batch halts. A start over is refused while one of the first three stands, so another order could never go through.
- If a `squat` halt can be lifted but the lost repo can't be started over (an issue had been moved into it, say), both do what root's command does today: they lift it and say why the scrub can't go on.
- `reads` is a small interface of what is needed. `ScrubDeps` has all of it (`identity`, `issueNodeById`, `ownerListHas`, `holdingRepoId`); `ScrubGithub` has only `identity` and `issueNodeById`. The agent's side reads the owner's list with `walkTwice` (`reads.ts`) and takes the holding repo's id from its own setup.
- A refusal carries a reason and a way out, not a finished sentence. Root's command adds its words, the agent's call its own. The words root's command prints today don't change.

**Who gave the word.** `waivedItems[].by` gets a third value, `"owner"`, for a waive approved with a code. Four places ask `w.by === "root"` (487, 525, 537, 746). They become one function, `byPerson(w)`: root or owner. `types.ts` 908 takes the new value in the same commit. The audit row and `manual.md` say `approved by the owner in reservation 3f9a…`, and the reason as the agent's.

## 3. The flow

1. A call halts, or `finish` names something that can't be restored. The refusal names the call: `Reserve a further session with settle: { halts: ["foreign"] }. The code for it is the approval.` Root's command follows as today. Where a call finds the recreated repo gone without a halt, it names `settle: { lost: true }` in the same way.
2. **Reserve.** `settle.halts` has to name every halt, as a set. Otherwise: `The chain also has a squat halt. Name every halt, or have it cleared first. Nothing was reserved.` This is the only opening in the rule that a halted chain reserves nothing (service 1749): the gate asks `settled(…)` and goes on if its chain has no halt. Every other kind of reserve, and a further session without `settle`, is refused as today.
3. The rest of the reserve (budgets, session text, what can be reached) is worked out **from the settled chain**, so the text describes what the session will really do. **All long reads are here,** before a code is asked for: the issues in holding by node id, 100 per request (1,400 issues are 14 requests; today one each), and the owner's list twice.
4. **`session_open`** already reads before the code: the repo at the name, the whole destruction set, and, when the lock isn't held, holding's count and marker (383b 4568–4631). `settle` adds up to three small reads: the lost repo by its id, Actions, and for `rebuild` where the issue is. **There is no time limit that fits every repo, so a slow or failed read spends nothing:** with `settle`, a timeout, a rate limit or a 5xx in any of these reads no longer voids the approval (`readForOpen` does that today). `GitHub didn't answer in time. No code was used and the approval still stands; call session_open again with the next code.` A real difference voids it, as today. After the delete the destruction set of the recreated repo isn't needed, because nothing is destroyed: with `settle` it isn't read there. The holding issues are read again where the scrub starts over, 100 per request, as at the reserve: what the approval says is read again before the code counts (250 issues are 3 requests).
5. **Three comparisons, one function,** `stillApproved(chain, approved, seen)`: in `check` before the code, in `check` after it, and in the section that saves the session (`openConsume`, 383b 6175), on the chain read there. That section is a later one, and the marker and perhaps the snapshot are written in between. It takes `settle` from the reservation the call started with (a repeated call may have cleared the saved one), runs `settled` on that chain and saves the **whole** result with the session in one save. Different there: no session, nothing settled, the code was used. Until that save the halt stays. A cancelled, expired or refused approval changes nothing.

**What the approval is bound to.** The reservation keeps `settle` and a digest over: the halts (kind, time, numbers, node), each waived item's last failure, `phase`, `newId`, `offset`, `nextNumber`, `claim`, for `rebuild` the entry of the open move with its time, and the short facts of step 4. Another digest at the open: `What was approved has changed: another halt landed. Nothing was settled. Reserve again.` Before the code nothing is spent; after it, the text says the code was used.

**A live session.** A further session ends it, as today. Waives don't halt a chain, so the agent collects them and asks once, near `finish`.

**`settle.waive` refuses what needs no code:** an item the agent may give up itself (404 or 422) names `restore_waive`. What nobody may waive stays so: `actions:off`, and a failed onboarding.

## 4. The approval, word for word

Line 2 of a further session starts with `First it settles 2 things, listed below.` After line 3 comes the block. The rest of the text is the further session's own, from the settled chain.

```
YOU APPROVE, before the session starts:
 1. Number 12 is taken by an issue that isn't part of this scrub. The walk goes on after it: issue #12 comes back as #13, and later issues also 1 higher than before.
    The broker saw: issue #12 in example-org/repo, opened Dec 27, 2026, 2:12:00 PM PST. Links to the old numbers will point to the wrong issue.
 2. Environment "prod" is given up: it stays without its 2 reviewers. A workflow that names it runs without protection. Actions can come on after this.
    The broker saw: GitHub answered 403 at the last try, Dec 27, 2026, 2:20:00 PM PST. The repo is private.
    The agent says, not checked: "reviewers are on a paid plan only"
END OF WHAT YOU APPROVE
```

The first sentence for each case:

| Case | Sentence |
| --- | --- |
| `foreign` | as 1 above |
| `gone` | `Number 12 was used and its issue is deleted. The walk goes on after it: issue #12 comes back as #13, and later issues also 1 higher than before.` |
| `shift` | `Issue #12 came back as #14. It stays there, and later issues come back 2 higher than they were.` For a rebuilt one `was written again as #14`, for a placeholder `The placeholder for #12 landed on #14` |
| `squat`, name free | `Another repo had taken the name example-org/repo. It is gone, and the scrub creates the repo again.` For `create-unproven`: `The scrub stopped because the repo at example-org/repo couldn't be shown to be its own. It may have been. The name is free now, and the scrub creates the repo again.` |
| `foreign`, but made in the same second as a rebuilt issue's original (536) | `Number 14 is probably the original of issue #12, which was written again. It can hold a listed word: open it and delete it if so.` Then the numbers as in 1 |
| `squat`, the broker's own repo | `The recreated repo (id 22) stopped before its settings were quiet. The scrub goes on with that repo and quiets it again.` |
| `squat` or `lost`, new repo gone | `The recreated repo (id 22) is gone. The scrub starts over with a new one. No issue had been moved into it. The settings, secrets and onboarding done in it are done again, and what was given up there is asked again.` The broker saw: `the name answers "not found"; at 3:58:00 PM PST the id wasn't in the owner's list, read twice, and all 12 issues were in the holding repo.` |
| `batch-refused` | `A step of the list you approved was refused: <reason>. The stop is lifted. The broker didn't check again whether the reason still holds. The step doesn't run; it needs a new approval.` |
| `batch-identity` | the same, and The broker saw: `example-org/repo is the repo the scrub began with (id 11).` |
| waive, access kinds | `<what> is given up: <staysUndone's sentence>` |
| waive, `actions` | `Actions stays off. The broker won't switch it on again.` The broker saw: `Actions is off.` |
| waive, protected environment of a repo that stays private | `Environment "prod" is given up because the repo stays private.` and `ifPublicLater`'s sentence |
| waive, organization secret | `The repo can't use the organization secret DEPLOY_TOKEN until someone adds it.` |
| waive, lock ([517.md](517.md)) | `Issue #7 stays open for comments. It was locked before.` Kind `lock`, item `7`; needs 517's debt |

Names and reasons go through `escapeText` in quotes, so an item can't fake a line. The numbers for `foreign`, `gone` and `shift` come from the settled chain's `offset`, never from a second sum. With an earlier shift the text gives the whole distance: `issue #12 comes back as #14, and later issues also 2 higher than they were.`

## 5. What can't be passed this way

- **A squatter that is still there.** `example-org/repo is taken by a repo that isn't this scrub's (id 99). Someone has to remove or rename it. Nothing was reserved.`
- **Another agent's chain, another scrub, a lost token:** refused by the checks a further session has today.
- **A stolen approval:** same binding as every open: connection, agent, session name, token.
- **Actions that are still on:** refused as for root. The way out named first is `settings_restore` for `actions` in a further session, which switches Actions off again when it fails.

## 6. Rows that fail first

`tests/scrub-settle.test.vitest.mts`, unless named.

1. Each halt kind: reserve, code, session open, the halt gone, the walk goes on with the right number. Today: "the chain is halted".
2. Two halts, one named: refused. Both named: lifted, and `offset` is what two `resume` calls give. A `squat` before a `shift`, in either order in the call.
3. Reserved, then cancelled, expired, or a wrong code: the state file still has the halt.
4. A new halt, a changed failure, an open move that ended or was sent again, or another repo at the name between reserve and code: nothing settled, no code spent. The same landing while the code is checked: not settled, code used. **The same landing after `check`, while the holding marker is written:** no session, the new halt stands. Also with a new halt of the same kind.
5. The save fails: no session, halt still there.
6. The squatter still there; a failed read; the new repo gone but one issue not in holding: refused at the reserve. A lost repo without a halt: `lost: true` starts over; with the repo there, refused. `lost` together with `foreign`. 1,400 issues in holding: 14 requests at the reserve and 14 at the open, none read one by one. Each read of the open in turn times out, answers 5xx, or differs: the first two leave the approval, the third voids it.
7. The text of each case, exactly; a line break in an item's name and in a reason. A word in an item's name: masked in the approval, in no refusal, journal or audit; also a word that is only proposed.
8. The session's text describes the settled chain: after "start over" it says "recreates it".
9. Waive of a 403, a failed read, a protected environment, `actions`, an organization secret; afterwards `finish` goes through. A 422 is sent to `restore_waive`. `actions:off` and Actions on: refused.
10. `by: "owner"` counts in each of the four places and survives the state file.
11. **One rule:** `tests/scrub-settle-same.test.vitest.mts` puts every halt and every kind of failure through root's command and through `settle`, and compares the chains. Only `by` and the reason may differ. One exception: a 404 or 422, which root takes and `settle` sends to `restore_waive`.
12. `settle` with a first open, a batch, another kind, an unknown key, an empty object: refused.
13. A real daemon: halt, reserve, code, next issue moved back.

## 7. Files and size

| File | Change |
| --- | --- |
| `src/scrub/settle.ts` (new) | about 355 lines, of them about 220 moved |
| `src/scrub/service.ts` | reserve, open and the third comparison: about +110; about −130 moved out |
| `src/cli/scrub.ts` | `resume` and `waive` become look, decide, save, print: about −90 |
| `src/scrub/reservations.ts` | the block: +75 |
| `src/scrub/types.ts` | `settle` on the reservation, `by: "owner"`: +30 |
| `src/core/verbs/scrub/actions.ts` | the argument: +20 |
| `docs/scrub.md` | agent's way first, root's second |

**New: about 290 source and 440 test lines,** 30 / 120 for the move and 260 / 320 for the field. The table's figures are from before the shared functions of [ORDER.md](ORDER.md), and count what is moved too. [BY-HAND.md](BY-HAND.md) said 260 / 380 at first. **Each case is an entry:** its facts, its condition, what it sets. Root's command and the call use the same one, and one table test (row 11) compares both ways instead of a set of tests per case. As two pull requests: first the move, with row 11 comparing the old and new form, then the field. Needs 386m and 386n; the lock waive needs 517.

## 8. Existing tests

By reading, not run. Texts that name root's command keep their words and get a sentence before or after them. So `scrub-halt-text` 101 and 140, `scrub-resume-kinds` 145–343, `scrub-restore-failures`, `scrub-restore` 1031–1232 and `scrub-actions` 2949 should stand. To look at in the first run:

- `scrub-ack-way-out` 33 pins `root first runs sudo gh-broker scrub resume … then reserve a new npm_ack` as one piece. The new sentence goes behind it; then nothing changes.
- `scrub-help-arguments` and `scrub-phases-reserved` compare lists of arguments and reserved kinds: one added line each is likely. `scrub-holding-delete-refund` 135 pins a whole message; it isn't one of the changed ones.
- Tests that import `waiveRefusal`, `restartRefusal` or `staysUndone` from `service.ts`: the names stay exported there.

Any line that has to change comes back for sign-off with its exact text.

## Not known

- Whether a further session with an empty budget is of use after a waive alone. It is allowed today; `finish` needs none.
- An older broker refuses a state with `by: "owner"` as a whole. Going back during a scrub isn't supported anyway (`docs/scrub.md`).

**Changed after this ([smaller.md](smaller.md), A2):** `retire` runs on the path that `publish` brings, still with a code of its own, so it comes after row 29 of [ORDER.md](ORDER.md).

## Left for row 23 by row 21 (the move)

Row 21 ended with the waive and restart rules in `settle.ts`, `waivableByPerson`, and (with #561) `shiftDetails` and `liftHalts`. Still to fold in, and part of row 23's size (about 60 more source and 60 more test lines):

- `heldRefusal`, `requireOffOwnerList` and the order of `waive`'s checks still sit in `cli/scrub.ts`.
- `skippable` in `service.ts` answers the first half of `waivableByPerson`: one function with `by` serves both. A snapshot that can't be read must not make it throw where it doesn't today.
- `w.by === "root"` stands in `privateWay`, `stillWaiting`, `environmentsRefusal` (`service.ts`) and `givenUpItems` (`status.ts`): `byPerson`.

## For row 23's second half (from the review of the first, 2026-12-28)
- Keys of `things` are printed in refusals: a waive's key is "waive number 2", never the item's name.
- `waiveChecks` reads while it decides, so `settled` can't call it inside the section: privacy and "Actions on" go into `SettleSeen`, and `waiveRefusal` is asked there.
- `by: "owner"` is needed in `types.ts`, `waived` and `byPerson`. `parseSettle`'s "is empty" check has to know `waive`.
