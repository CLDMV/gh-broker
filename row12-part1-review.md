# Row 12, first part: review of the source at `1d01550d`

By reading only (`git diff f67ec6cd 1d01550d`). Nothing was run; what needs proof is under "To be run". Lines are `src/scrub/service.ts` at `1d01550d` unless another file is named.

**Verdict: not accepted. Eight musts, one round.** The core holds: I found no way for an issue to leave a repo that doesn't read as private, or to go back into a public one. The faults are in when the switch runs, in what is told, and in what is saved.

## Musts

**M1. A later session makes the finished, recreated repo private again, and its approval doesn't say so.** `switchAtOpen` (5053) runs for every further session, and `ensurePrivate` then takes the recreated repo.
- After the walk the broker itself tells the owner to make the repo public (`waitingLine` 790, `environmentsRefusal` 811), then to run `settings_restore` again. If that happens in a new session, the opening makes the repo private first. The environments can never be finished that way, and the new repo's stars, Pages and (on Free) branch protection go each time.
- The approval is silent about it: `original()` in `session-text.ts` 304 prints the note only before the delete, and only where `abortMatters`. The reservation still gets `private: true` for every repo whose visibility is known (1992).
- Fix: `switchAtOpen` acts on the original only (`whichRepo(chain) === "original"`). The recreated repo is switched only right before a move back. And `private: true` is saved only where the sentence was printed (`!further?.silent`).

**M2. An issue whose move back is already out is not helped by the broker.** `issue_transfer_back` 11501: `privateForReturn` stands inside `if (!open)`. A move sent without an answer, still in holding, with the repo public meanwhile: the last look refuses and prints "Make the repo private again, at the bottom of …", on every call. The chain has the approval that says the broker does it. `abort` does it right, because `requireReturnable` also runs for an open move. Fix: call it for an open move too, when the look says `there`.

**M3. A further session of an older scrub can be locked out at the reserve.** `openingPrivacy` refuses a further session when `may === false`. Older scrub, public original, issues already in holding, organization allows owners only: no session can be reserved any more, so neither `repo_delete` nor #424's steps by hand are reachable. Only `retire` is left. Design part 3 says the chain stays there and the steps are printed. Fix: `may === false` refuses a first open only. A further session goes on, and its text says the token may not do it.

**M4. After a second switch, branch protection rules can be lost for good.** `keptProtection` (`private-first.ts`) takes any public reading that holds rules. On Free: rules on `main` and `release/*` saved, switched, both gone on GitHub. Somebody makes the repo public and adds one rule on `dev`. `protectionBeforePrivate` then saves `[dev]` over `[main, release/*]`, which existed nowhere else. Fix: once `asked` is set, a public reading adds and replaces by pattern; a saved pattern that is missing from the reading stays.

**M5. "Couldn't be read" turns into "there is none".** Same function: `!holdsRules(before)` returns the new reading. Branch protection named as unread, switched, then `settings_snapshot`: Free answers with an empty list for the private repo, and that is saved. The snapshot now says there were no rules. The design says an empty list from a private repo is never taken. Fix: with `asked` set and the reading not made in public, a reading without rules never replaces what is saved, a gap included.

**M6. Ending the chain is written a second time, with less in it.** `endUnmoved` (5039) repeats the end of `abort` (7985–8010) and leaves out two things:
- `abort` drops the chain's ready items from every batch approval ("a later chain on the same repo needs fresh approval"). Here they stay, so an approval for the old chain's delete is still ready when the repo is scrubbed again under the same scrub id.
- `abort` refuses while a DELETE is unsettled (`refuseDeleteInFlight`, `openDeletes`). Here a chain without issues whose DELETE got no answer is ended as `aborted`, though the DELETE can still finish.

Fix: one function for the end, called by both. With a DELETE open or in flight it doesn't end the chain.

**M7. Nothing is read again after the wait for the write slot.** 4947: `chain` comes from before `pacer.acquire()`. For the original, `protectionBeforePrivate` happens to resolve the chain again. For the recreated repo nothing does, so a chain that was halted or ended during the wait still gets its PATCH. `asksFirst` is old too: two calls at once, and the second overwrites `asked` or, on a refusal, removes the note the first one needs. Fix: `resolveSentScope` right after `acquire()`, and use that chain from there on. In `savePrivate` decide on the saved record (`asked: record.asked ?? now`), and remove the note only if it is this call's own and `at` is empty.

**M8. Texts that aren't true.**

| Where | Says | But |
| --- | --- | --- |
| 4979, 4998, 5026 from an opening | `Run session_open again` / `Run batch_draw again` | The code is used and the item is drawn; neither can be run again. Say: `The next issue_transfer_out tries again.` |
| `requirePrivate` 5069 | `… still doesn't read as private. … Nothing was sent.` | The PATCH was sent. Say `No issue was moved.` |
| `publicNote`, `may === undefined` | `If GitHub refuses, the scrub ends there and no issue has moved.` | Untrue in a further session with issues out: the chain stays |
| 4943, older scrub of a public fork | `Reserve a further session: its approval covers making the repo private.` | It can't. A code is spent, and only then the next line (4945) says it is a fork. Swap the two checks |
| `refuseUnlessPrivate` with `why` | `stays public: branch protection changed …`, then `Make the repo private again, at …/settings` | It sends the owner to do by hand what the broker just held back to save the rules. The steps by hand belong only behind GitHub's refusal (design, part 6) |

## Should

- **S1. A failed save after the switch breaks the opening.** The saves at 4957, 4975 and 4981 aren't caught. If the disk refuses the save of `at`, `session_open` throws a plain error after the code, though the session is open and the repo private; in a batch the item gets `failed: …`. At an opening, everything but "ended" should come back as `visibility`.
- **S2. The protection reading isn't framed.** 4948–4957: look, then several pages of rules, then the PATCH. If somebody makes the repo private in between, an empty list is taken as "read in public" and saved, because `asked` isn't set yet. Order: slot, reading, look, compare and save, note, PATCH. That is no extra request, and the id is compared closer to the PATCH.
- **S3. `copiesBeforePrivate` stands behind the slot.** Filled in later, it copies a wiki while the slot is held, and between the comparison of the rules and the PATCH. Its place is before `acquire()`. Give it that place now.
- **S4. Switched by hand between snapshot and `settings_snapshot`:** `asked` is empty, so the private repo's empty list replaces the saved rules. This needs `wasPublic`, so it is part 2's. Write it into ORDER.md now.
- **S5. The way out after a refusal is a guess.** 4989 blames the organization's setting for every 422 and 403. `If that is why:` in front makes it true.
- **S6. The answer names all rules, not the changed ones** (5022). The design says "names what changed".
- **S7. ORDER.md has no line that no release goes out before `copiesBeforePrivate` is filled.** Line 273 only mentions the empty place. The brief asks for it.
- **S8. GitHub doesn't say whether a first open's repo is public:** the reserve goes on without a word, the code is used, and nothing can move. Refuse at the reserve, as is done for a fork.

## A. The seven questions

1. **Out of a public repo, or back into one: no.** Every request goes through `moveRequest`'s `prepare`, which looks right before `send`, also for a resend, an older chain, a restart and two calls at once. Left is the moment between that look and the request, which nobody can close. An older chain without the approval is refused.
2. **Without an approval that said the cost: yes, M1.** Another repo: no. The id is compared for both repos, and a rename keeps the id. S2 makes the gap between comparison and PATCH shorter.
3. **The only copy: yes, M4 and M5, and S2 and S4 in rarer cases.** A switch with unread protection that isn't named: no.
4. **After a refusal:** only 422 or a 403 that is no limit, with the repo read as public, no open move and an empty `movedOut`, ends the chain. The lock stays, and the batch goes on without a halt. Faults: M6.
5. **After the slots:** no second wait. Between slot and PATCH there are reads and up to two saves, which can queue for the store. Budget comes back at the last look, out and back; `ensurePrivate` itself runs before any budget is taken.
6. **Approval spent for nothing:** the public fork of an older scrub (M8, row 4) and S8. M3 is the opposite: a refusal where the approval would have been of use.
7. **Texts:** M8. `at` is right: only the call that sent saves it, after reading "private".

## B. Cuts

About 25 to 30 lines, not the 200 above the agreed size. Most of the rest is the four callers and the texts.

| What | Lines |
| --- | --- |
| 4924–4927, the special case "no recreated repo is there": only `switchAtOpen` needs it. It goes with M1; `issue_transfer_back` has `requireCreateDone` | 4 |
| `endUnmoved`'s own end, with M6 | 6–8 |
| `privateForReturn`'s `ended` branch (5082): a move back always has something in `movedOut`, so it can't happen | 1–2 |
| `OpeningPrivacy.lost`: always the same as `named.length > 0`, which the batch already uses | 4 |
| The second `known` in the reserve (1793): the same `findChains` stands ten lines above | 3 |
| The two blocks "private: done, not public: unknown" (4938, 4949): one small inner function | 3 |
| The list of patterns in 5019–5025: use the names of what changed (S6) | 3 |

**Second answers:** M6 (`abort`'s end) is the only real one. `repoPrivacy`, `openMoves`, `endChain`, `settingsChanged`, `unsaid` and `namedRefusal` are used, not rebuilt.

**Second part:** nothing here has to move there. `keptProtection` belongs here, since row 13 needs it. One thing is in neither part so far: design part 4 says that a recreated repo made private again loses its branch protection, so those rows must come out of "restored". Write it down for part 2.

## C. What the tests must prove beyond rows 1 to 9 and 13

1. M1: recreated repo public, chain at `walked` or `restored`, further session: no PATCH. The same before a move back: PATCH.
2. M1: a further session whose text has no sentence about private leaves no `approved` on the chain.
3. M2: open move back, still in holding, repo public: one PATCH, then the issue moves, and no budget is taken twice.
4. M3: `may === false` with issues in holding: the further session opens, and `repo_delete` can be reserved.
5. M4 and M5: rules A and B saved, switched, public again with only C: A, B and C are saved. Named as unread, switched, retake with an empty list: still "couldn't be read".
6. M6: ready delete item in a batch approval, refusal ends the chain: item dropped. Open DELETE: chain not ended.
7. M7: chain halted, and chain ended, while `acquire()` waits: no PATCH, for both repos. Two calls at once, one refused: the note stays if the other has `at`.
8. The refusal is judged by the read: 422, but the repo reads as private: goes on. 422, but it can't be read: chain not ended, note stays.
9. A 403 that is a rate limit, primary and secondary: ends nothing.
10. The last look refuses on a **locked** issue: it is locked again, the budget is back, and no record is left.
11. An open move out on an older chain without the approval: not sent again, and `abort` still finds the issue if it had arrived.
12. The PATCH carries `private: true` and nothing else, and writes one audit row, also when it fails.
13. A failed save of `at`: the session is open, the answer says so, and the next call sends nothing (S1).
14. Reservations and batch approvals saved by the older version: they load, and no `approved` comes from them.
15. A mutant for each: `asked` saved after the PATCH; `at` saved without the read; the fork check at the opening taken out; `movedOut` or `openMoves` alone in `endUnmoved`.

## To be run

- What GitHub answers to the PATCH when the organization forbids it: 403 or 422, and with which text. `isForbidden` and the way out depend on it.
- Whether the scrub token can read the membership and the organization's field at all. If not, every approval carries the extra sentence.
- What the branch protection query gives for a private repo on Free with this token: an empty list or an error. M5 is about the empty list.
- How long after the PATCH a read still says "public". The function waits 7 seconds.

# Second look: the round at `e4103af2`

By reading only (`git diff 478dc9d0 e4103af2`, and the whole piece from `c6c6d316`). Lines are `src/scrub/service.ts` at `e4103af2` unless another file is named.

**Verdict: the logic of the source is accepted; M1 to M8 are done as meant. Left are one sentence in the approval and three test rows.** No new way for an issue out of a public repo or back into one, and no other fault in the switch itself.

## Musts

**N1. The approval no longer says that the scrub can end.** `publicNote` (`reservations.ts` 1147–1151) said `If GitHub refuses, the scrub ends there`, which was untrue only for a further session with issues out. Now it says `If GitHub refuses, no issue moves while the repo is public.` The chain still ends by itself when nothing has moved. In a further session with `may === false` and nothing moved that is all the code buys, and the text is silent about it. True in every case, and short: `If GitHub refuses, no issue moves while the repo is public, and if none has moved yet, the scrub of this repo ends.`

**N2. Three test rows** (details under 4):
1. C3 proves less than its title. The row "switches for a move that is out and still in holding, then sends it" (test file, line 335) ends in `toContain("")`, which every text passes. Neither the move nor the budget is checked.
2. `abort` with an open move **out** in a public repo has no row at all.
3. S2, the repo made private while the protection is being read, has no row.

## Should

- **`abort` swallows GitHub's refusal** (7967). The result of `ensurePrivate` is dropped, which is right, because the open move must still be looked up. But if GitHub refuses, or the protection stops the switch, the caller only reads `doesn't read as private any more. Nothing was sent; try again.`, on every call. Keep the `why` and put it in front of the refusal when the move stays open.
- **The caught error in `switchAtOpen`** (5105): if the chain was halted or ended meanwhile, `The next issue_transfer_out tries again.` isn't true. Leave that sentence out for a `ScrubRefusal`; its own text says what holds.
- **`docs/scrub.md` 73:** the recreated repo "is yours to make public", and the next sentence says "It becomes public again only with an approval of its own". Begin the second with "The original".

## 1. The points of the review

| Point | Now |
| --- | --- |
| M1 | Done. An opening switches the original only, and `private: true` is saved only where the sentence was printed |
| M2 | Done. An open move whose issue is still in holding is switched first. Without the approval it goes to the last look, as before |
| M3 | Done. Only a first open is refused. Text: N1 |
| M4, M5 | Done, see 3 |
| M6 | Done. One end for both, and no end with a delete attempted, open or in flight |
| M7 | Done. The chain is read again after the slot. The note is decided on the saved record and removed only by its own call |
| M8 | Four rows done. The third is N1 |
| S1 | Done, with the small point above |
| S2 | Done: reading, look, compare and save, note, PATCH. Row missing (N2) |
| S3, S5, S6 | Done |
| S4, S7 | Done, ORDER.md 353 and 355 |

## 2. The builder's own decisions

- **`openMoves` out of `endUnmoved`: right.** `openMoves` only walks `movedOut`; it can't return a move without a record there, whatever version wrote the chain. A new move out saves its `pending:` record before the request is built. A second call that has looked but not saved yet finds the chain over and stops. An empty `movedOut` is therefore the stricter question.
- **Any thrown error becomes `visibility`: right.** The session is open and the code used. "Ended" is returned, not thrown, so it still comes out as a refusal. See the small point under "Should".
- **The switch for an open move back only with the approval: right.** Without it nothing can be switched, and the last look refuses with today's words.
- **S8 left: fine.** It costs one code in a case GitHub's answer for a repo doesn't normally have, and nothing moves. The lines on origin/next would need the owner. The other changed test files (`scrub-abort-public`, `scrub-approval-said`, `scrub-earlier-scrub`, `scrub-gone-issue`) aren't on origin/next, so the harness line stays the only one to ask about.

## 3. `keptProtection` and `abort`

| Case, with `asked` set | Saved afterwards |
| --- | --- |
| M4: saved `main`, `release/*`; public, only `dev` | `dev`, `main`, `release/*` |
| The next call, same reading | the same, so it switches; no loop |
| Public, empty list | the saved rules |
| M5: saved "couldn't be read"; private, empty list | "couldn't be read" |
| Private repo that shows other rules | the saved rules |

S2: before the first switch `asked` is empty, so the order protects the copy: a list read while somebody makes the repo private is followed by a look that says "private", and nothing is saved.

What this means until part 2: rules that are kept but gone on GitHub make the delete stop as "changed". ORDER.md 353 already holds the release for that.

**`abort` does exactly what it did.** `endAborted` holds the same steps in the same order: end, archive line, chain saved, state read again, ready items dropped, saved. `refuseDeleteInFlight` asks the same question with the same text.

## 4. The tests

**Must be filled:**

| Row | Why a fault could hide |
| --- | --- |
| C3: `transferNode` called once, the call doesn't refuse, `transfersBack` unchanged | The new block stands right beside the one that claims the op. If the two are merged again, the op is spent twice and this row stays green |
| C11, for `abort`, on a chain **with** the approval and an open move out, repo public: (a) still in the original: one PATCH, then the move; (b) GitHub refuses, and the issue had arrived in holding: it is recorded as arrived | Nothing covers 7967–7968. Taking the lines out, or turning the ignored result into a refusal, fails no row; the second would lock `abort` |
| S2: the reading returns an empty list and the repo is private from then on; saved rules `main`, no `asked`: no PATCH, `main` still saved | It guards the only copy, and swapping the two lines back fails no row |

**Worth a line each, not a must:**
- `delete.attempted` alone, without `deleteSent`, keeps the chain. An older version may have saved it that way, and only `deleteSent` is tested.
- `abort` where the protection changed: no steps by hand. Where GitHub refused: the steps are there.
- An opening without an answer: the text says `The next issue_transfer_out tries again.`

**Can stay as they are:**
- **C1 in `created`:** the code asks `whichRepo`, never the phase.
- **C4 without `repo_delete`:** the lock-out was at the reserve, and that is tested. The delete's own checks didn't change here.
- **C7, halted recreated repo:** the same line refuses halted and ended chains, and both are tested for the original, one for the recreated repo.
- **C7, two calls by editing the state:** what counts is what the second save finds, and that is what the row sets up.
- **C11 without the approval:** `abort` skips the new lines there.
- **C14, the old batch approval:** it goes through the same `approvedPrivate`, which the row for the old reservation covers.

The other rows prove what their titles say, as far as reading shows. Mutants and the run itself: to be run.
