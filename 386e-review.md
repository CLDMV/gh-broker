# #386 step 5: `resume` per halt kind (review)

Head reviewed: `b7e47da017db77d368c2703164f331be9a4da7ba` (e39bf70, 877359e, b7e47da) on bb4e359. By reading only. No test, mutant or build was run, and I have no pod result: the green, red and mutant runs still have to be confirmed from the pod.

**Accepted. No must-fix. Nothing found that gets past A or B.**

## Findings (none blocks the merge)

**L1. The record of an unanswered transfer back can be gone before `--after-squat` asks for it.** `restartRefusal` reads the open `transfer-back` claim, but two other steps clear that claim:

- `haltChain` writes `claim: null`. Steps: the transfer back of #8 gets no answer; it landed, but on #9, because a foreign issue had taken #8 (or it landed on #8 and was then deleted). After ten minutes the retry's pre-check halts `foreign` (or `gone`) and clears the claim. Root runs `--accept-shift`. The recreated repo disappears before the next retry could adopt the issue. `--after-squat` now starts over, although #8 went with the repo and is still recorded `in-holding`.
- `resolve <chain> claim`. The texts of `claimInAction` and `preCheckNumber` tell root to run it for any stuck claim, without saying to look in the holding repo first. Only the new refusal says that.

The start-over doesn't cause the loss (deleting the repo did), and it isn't silent: the next `issue_transfer_back` for #8 fails with NOT_FOUND. `issue_rebuild` from the archive is still possible. What is missed is the warning before starting over. Own issue: keep the unanswered transfer on the chain when a halt clears the claim, or check that the `in-holding` nodes are still on holding before starting over.

**L2. Docs say more than the check can prove.** `docs/scrub.md` (and 386.md) say a repo the token can't see is not gone. A private repo the token has lost access to answers 404 and is also missing from the owner list as the token sees it, so it counts as gone. No issue is lost: nothing had been moved back, and the next create gets a 422 and halts. The sentence should say that. Docs only.

**L3. Row tests/scrub-store:847.** The builder is right. The fixture has `newId: 42`, the name is free and the fake list lacks the id, so the command now starts the chain over as well as clearing the halt. The row checks only the wrong flag and the cleared halt. No old protection is lost, since it never checked other fields, but the title "clears only a squatter halt" no longer describes what happens. Row 856 has the same effect in its second half. `newId: null` in both fixtures would restore the plain squatter case; those are existing lines, so they need the owner's yes. The new rows cover both the plain case (`unproven`) and the start-over.

**L4. Design rows only partly there.** Test 13 asks for every pair of halts, and there are three pairs in both orders. Test 14 asks for the whole walk after the start-over, and the row stops at `repo_create`. The code has no branch per pair, and the walk starts from the same values as a first create, so the risk is small.

**L5. Cosmetic.** Three comments say where a phase goes back (`dropActionsWaiver`, `restartedRecreate`, `advance`). One is enough, and two of them wrap unevenly.

## The questions

1. **Start-over.**
   - Issues back or rebuilt: refused through `movedOut`, `rebuilt`, and a standing `shift` halt of a transfer or rebuild. After `--accept-shift` that shift is in the records and still refuses.
   - Unanswered transfer back: refused while the claim is there (see L1). Unanswered rebuild or placeholder: allowed, and right, because the original is still in holding.
   - An action still running: a call that started with new id 42 finds another new id and saves nothing. A claim taken before root's save makes that save fail on the changed file; one taken after it is refused. A `repo_create` that started with no new id is stopped by its `proofId` and new id check.
   - A second start-over is refused as "not halted" until a new create is proven, then works again.
   - Hidden: see L2. Renamed or transferred: the old name redirects, so it is refused. Back by the time of the save: the second read of the name catches it.
   - Owner list incomplete, differing or failing (the cap of 1000 included): refused, nothing written.
   - Restored on GitHub afterwards: `repo_create` finds it at the name and halts, unless it is empty, private, inside the attempt's window and still carries this chain's create marker. Then it is ours and is adopted.
   - Dropped: exactly the design's list. Kept: snapshot, attempts, moved-out records, dispatch records, sessions with their budgets. Attempts still count. The kept dispatch records block nothing: the refusal reads the phase and `onboarding`.
2. **`HALT_WAYS`** covers every kind (the type requires it). Halts further down are found. `--accept-shift` takes one per call, and the others are printed with their command, so it is said. `--after-squat` and `--after-batch` take all of theirs.
3. **`batch-identity`** between delete and recreate: only with nothing at the name. Before and after it is unchanged.
4. **Owner-list walk:** moved as it was, inside the same try/catch with the same cap handling. The delete behaves exactly as before.
5. **Phase going back:** delete, npm and batch approvals belong to the original repo and are untouched. Budgets stay, and a session with under two `create` operations is told to continue. The marker follows at its next write. `finish` needs `actions-on`, so it can't run early.
6. **Existing lines:** the scrub-cli row had to change (it expected the refusal the design removes) and its title is true. The new line in the `cliDeps` fake is needed because rows 847 and 856 now ask for the list. Other fakes without `ownerListHas` never reach it.
7. **Rows, mutants, pod, commits:** all 20 mutants match exactly one place and name an existing row, and by reading each would fail there. `src.patch` equals the diff from bb4e359, and `head.sum` matches the tree. The one red-pass row is a real guard. Help and docs match the code apart from L2. Commits are signed and neutral, with `Refs #386` and no closing keyword.
