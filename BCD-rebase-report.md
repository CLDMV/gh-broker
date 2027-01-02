# BCD rebase report

New base: 506 = b8111f88e4256311c6f392e9597b327764197b4a. Old base: dc339cc.

## 386d
f32c731 → 37638df6fdce5a18777909b9d8dc78ed64760242 (backup/386d-r1). Types, casts, lint, format ok; existing test lines same; 22 mutants match; src.patch and head.sum anew.
Differences (all in "decide who may waive"):
- shellQuote: the copy from src/shell-quote.ts (#513) stays; the move into escape-text.ts, the re-export in upgrade.ts and that paragraph of the commit message are gone.
- escape-text.ts, restore-failure parser: next's side (cleanHaltText, refuse(place, …)), parser also takes "read".
- Restore's save after a GitHub error: the branch's `saveRestore` is the one save; next's `savingAfter` reading moved into `readOrReason`, used by both. The catch path turns a throw into next's "could not be recorded (…)" words (this also covers a throw from switching Actions off there).
- Secret access: one `record(state)` for the normal save and for next's `savingAfter`; next's refund/unsaved words stay, with the branch's "done or failed" condition.
- cli/scrub.ts imports: next's, without asRecord and ChainPhase.

## 386e
39d352d → 751caf604c8b1726ad1228a3456df020d0698333 (backup/386e-r1). Types, casts, lint, format ok; existing test lines same; mutants match; src.patch and head.sum anew.
Differences: conflicts took 386e's side with cleanHaltText (session_status halts, create refusal, the lifted/still-halted lines in cli resume, which used escapeText); docs keep next's cleaning sentences under 386e's new paragraphs. 587bab0 and 625c2d1 added at the end (30db826, 751caf6), applied cleanly: drop them from 383b.

## 386f
6f841ed → 4b93095727561174f70a8edbfe0d54f2d5fb18df (backup/386f-r1). Types, casts, lint, format ok; existing test lines same; mutants match.
Differences: imports unite both (shellQuote from shell-quote.ts); the "stranded" guard refuses with next's refuse(place, "stranded"); cb0d72e added at the end (4b93095), its string put on this branch's "held" line. Drop cb0d72e where it comes again.

## 386g
46360eb → d312dfb30f4f20d0bfc1b376f4eae97664302284 (backup/386g-r1). Types, casts, lint, format ok; existing test lines same; mutants match.
Differences: imports united; "Recorded as in the holding repo" (cb0d72e) kept through the rewrite to `standing`; lock-clear's new record filter calls next's `chainOver` instead of repeating the two phases.

## 386h
98e5260 → 8653a7eeeed7380ab55629aaf6a6d5accbe74ae5 (backup/386h-r1). Applied without conflict; types, casts, lint, format ok; existing test lines same; mutants match. limitedClient as 386.md says: issueOrigin and issuesAt call octokit() and signal().

## 386i
6dd4819 → bfd1ff8a74abcf17810e72f36075ce37a3c3053b (backup/386i-r1). Types, casts, lint, format ok; existing test lines same; mutants match. Only conflicts: import lists in github.ts, reservations.ts, service.ts (united).

## 386j
5b14454 → 872ce741c451828793eff42497af733e565184ca (backup/386j-r1). Types, casts, lint, format ok; existing test lines same; mutants match. Only conflicts: the import list in cli/scrub.ts (united, now wrapped by prettier).

## 386k
8bb3dc0 → eea70a86b5b4b44871834cbfc075a56150a1b8d9 (backup/386k-r1). Types, casts, lint, format ok; existing test lines same; mutants match.
Differences: reservations.ts takes shellQuote from shell-quote.ts. refundBudget keeps next's savingAfter form and gains the branch's `also`. abort's refund text ends with what refundBudget returned (not a fixed "the op is refunded"). DECIDED: the by-hand steps, which say nothing of a refund, get next's "could not be saved / not refunded" line added when the refund didn't happen. The restore of `retry` goes with the refund, so it is not made when the op can't be refunded (as before on the branch).

## 386l
d99bb05 → 7041920b0c60426e2d7d2daae619858c6cde0dae (backup/386l-r1). Types, casts, lint, format ok; existing test lines same (also cumulative dc339cc..386l against b8111f8..new); mutants match. Only conflicts: import lists (secondOf follows the branch).
pod: two red patches here; src-7b.patch = new 386k..df50978, src.patch = df50978..head (df50978 is the new a0a2119), both revert cleanly in turn.

## 383b
03f80a7 → a333c34709d7483408b7f1b4eac2069ee2eeefe1 (backup/383b-r1). Move first (head a5a405e: 587bab0, 625c2d1 dropped as they are on 386e), then 4 commits. Casts ok, mutants 86/86 match, existing test lines same as old apart from those two commits' lines, src.patch/head.sum regenerated.
Which side stays: next's savingAfter/refund/unsaved words kept everywhere, the branch's move logic inside them; unmarkTransfer now answers like releaseClaim (note string); patchStartedChain and unmarkTransfer share changeStartedChain; next's chainOver import kept, pendingAt/rivalChains dropped (moves.ts has them); answerStatus from core/verbs/scrub/rest.ts (branch moved it); shellQuote from src/shell-quote.ts in moves.ts and unanswered.ts, fixed in the commits that added it; reset's forgotten-chain warnings read next's `before`.
Lost a little: a refused move that is NOT refunded (missing right) whose entry/claim save fails no longer says so (the savingAfter note is only added to refunded refusals and by-hand text). The next call looks first, so nothing is wrong on disk.
On top:
- 20c4973 the two duplicate rows out.
- 56269de abort archives via resolveStartedScope; a transfer back refused by the broker because the chain was replaced or started over refunds (new sameChain(), used by startedChain) and says "was not sent". Row 39b, two mutants.
- 1ba4976 the counter-tests. By reading: 37b failed because the check ran inside transferNode (looks like no answer); 27, 28a, "while GitHub counts", 33b fail with the refusal thrown, not an assertion; all rows now assert it. "transfers not an object" now uses []. None of this is run.
- a333c34 #518, Resolves #518. Row and mutant.
- run.sh prints the failing rows; mutants 46 and 82 retargeted (the rebase changed their lines). mutants4.log had no SURVIVED line.

## 405
9033707 → ac9540188551d5b1c51243245e1cc69ef745d358 (backup/405-r1). No conflicts. Types, casts, lint, format, mutants ok; existing test lines same.
## 424
61e5180 → 89711be1e46f883422f4e36eed495e4ec8e08299 (backup/424-r1). Conflicts: repo-id.ts keeps next's hasIssues/refuseRepoKind and adds private/fork; docs keeps both paragraphs with next's longer snapshot one; refused transfer back keeps next's refund/claim words with the branch's `held` and `way` added. Checks ok, existing test lines same.

## 386m
e030020 → 6788477947b522ff4fcc3f7067df9b9d2ce2b15a (backup/386m-r1). cb0d72e skipped (on 386f already; its test lines are therefore not in this branch's diff any more, nothing else differs). Conflicts: the branch's unfinishedChain replaces next's four inline finders, with next's `unreadable()` refusal inside; imports united; `confirmed` parsed with next's refuse(place, …). Checks ok.

## 386n
970e159 → e6ffe8365f4391895480176e0b18e41e8062b95d (backup/386n-r1). Conflicts: `lost` parsed with next's refuse(place, …); store import united. Checks ok, existing test lines same.


# Pass 2 (onto 494, 7809840)

## 386d
37638df → 1af5553378a8c1ef52299d59b36cf530b4a128b6 (backup/386d-r2). Decisions: `savingAfter` = 494's (through `savingAnswer`) with the chain's `readOrReason`, which now throws `unreadRefusal`. `saveRestore` makes both saves with `savingAnswer`; normal path says "the restore ran on X" (the second save adds "Actions was switched off again" / "switching Actions off again failed"), error path says nothing itself. `secret_access` saves with `savingAnswer`; new `grantWords`: all granted keeps 494's words; some refused and all refused are worded as such; nothing done says nothing. New file tests/scrub-restore-save-again.test.vitest.mts (4 rows), 2 mutants (24 in all, no split needed). Green stage now also runs scrub-action-table, -advance, -continuation-texts, -crash, -e2e, -escape-text, -halt-text, -help-arguments, -marker, -refund-words, -reservations, -snapshot-service, -unknown-counts, -walk, -save-again, -write-order, -restore-save-again. The rows pass on the base (it has 494's rule), so they are not in the red stage; the mutants are their proof. Types, casts, lint, format ok; existing test lines same. Nothing run.
## 386e
751caf6 → b3ada98ae3ae9d89f93dffeff5ef7cfe971356f5 (backup/386e-r2). No conflicts. M1 is the last commit (b3ada98, "test: …"), so it can be taken out; waits for the user's yes: in scrub-halt-text "in root's resume", `const printed = out.join("\n"); expect(printed).toContain("is still standing");` becomes the one `still halted: ` line (`toHaveLength(1)`); `expectClean` and the way-out check are unchanged. Green stage also runs scrub-actions, -advance-cli, -halt-text, -manual-file, -save-again, -write-order, -restore-save-again. 20 mutants, no split. Types, casts, lint, format ok. Nothing run.

## 386f
4b93095 → da9b0ebd7cf495307bdda19ec48094390315f1e6 (backup/386f-r2). No conflicts. Green stage also runs scrub-cli-dispatch, -escape-text, -manual-file, -manual-queue, -state-parser, -halt-text, -write-order (no scrub-crash or scrub-e2e, and no row of theirs is known to need a change). 19 mutants, no split. Existing test lines same; types, casts ok. Nothing run.

## 386g
d312dfb → 8817b852721a7a2c2a27484269365d3809b6c7d0 (backup/386g-r2). No conflicts. Green stage adds scrub-cli-dispatch, -manual-queue, -escape-text, -halt-text, -write-order. 19 mutants, no split. Existing test lines same; checks ok.

## 386h
8653a7e → b32816a8f65b84f43efddacdffdea481facb02d5 (backup/386h-r2). No conflicts. Green stage adds the other files that build the real adapter (archive-reads, npm-reads, reader-routes, repo-kind, request-limit, reservations, rest-routes, unknown-refusals) and write-order.

## Heads after P1 and P2 (these replace the pass-2 heads above)
386d a2690906151235fa3b39cd25cc7b53e8ddb0a4d6: test + fix commit on 1af5553. The Actions words go to `savingAnswer` as `warn` on both paths; 12 rows in one it.each, 2 rows for refused grants; 28 mutants, no split.
386e df0d6bf427db30b0c6b5c9ee2f902fe98d7d9cd7 (plain rebase)
386f 1183d4ba051a76fe2d3bea494333b34622e9b897 (plain rebase)
386g f0048cb8aa4a70c68abdbb87c752066b8cc239d5: plain rebase, then P2 as a test + fix pair (one granted and one gone says "some … were granted … others are gone"; 1 row, 1 mutant, 20 in all). Green stage now also runs restore-save-again.
386h 7bec59c22c3f8a4534a2214e940a47f366f0e84f (16 mutants)
386i 79e04b338c0501198e7b1a2816d168d026e8ba71 (7 mutants; no conflicts; green stage adds scrub-advance, -reservations, -one-action, -unknown-counts, -write-order)
All: no conflicts in the rebases, types/casts/lint/format ok, src.patch and head.sum anew, nothing run. scrub-crash and scrub-e2e are not in any green stage from 386e on (386d's run-all.sh: taken out by the coordinator).

## Heads after the 386g row fix (these replace the ones above for 386g to 386i)
386g's P2 row counts only the record's writes (the 404's manual.md line has its own), amended into its test commit.
386g 42655df4eab560aded7d6e4a9345c547cd4c4acd
386h a428d3c1e961264e9aefeb4faf36d8290905b6e2
386i a172dcd852e0eb701738d00646ccc3916a950461
386j a00db6ad9b4e7453b640107d1c9b919403862818 (backup/386j-r2; no conflicts; 9 mutants; green stage adds scrub-cli-dispatch, -halt-text, -write-order; existing test lines same)
486 4ef95b593eba77f3431883748f28d4da5e8cc5be (backup/486-r2; no conflicts; 3 mutants; green stage adds scrub-write-order)

## 386k
eea70a8 → af3f2d389e650ca5c58f59851c6aca7fc6c22d94 (backup/386k-r2). One conflict, abort's last save: 494's `savingAnswer` around the chain's `writeReturned`; 494's own `phaseChanged` line dropped. S2: `REFUNDED` / `wasRefunded` in service.ts. S3: `retry` and `movedOut.<node>.landedNode` name their place (new file tests/scrub-state-places.test.vitest.mts, 2 mutants, 11 in all). Green stage adds scrub-state-places, -state-parser, -manual-file, -halt-text, -write-order. Existing test lines same; checks ok.

## 386l
7041920 → 102b1d3d75f18f348b9fbade36b7d3a12265e7c5 (backup/386l-r2). No conflicts. S1: `inOldRepo` uses `chainOver` (a "refactor:" commit on top). Green stage adds scrub-state-places, -write-order. 13 mutants; src-7b.patch and src.patch anew. Existing test lines same; checks ok.


## 383b (pass 2)
a333c34 → e9cde86c167e4d3ab009b80e4764a48909ff3216 (backup/383b-r2; backup/383b-p2 = the moved head before the commits on top). Casts, lint, format ok; types ok (every commit up to ef61be7 on a copy, the last three at their trees); existing test lines same as before the move; src.patch = 386l..head; mutants 90, all match; signed. Nothing run.
Conflicts, which side stays: the branch's move logic everywhere; 494's `savingAnswer` around every save of what GitHub answered (the delete's confirm, saveArrivals, the transfer to holding, abort's last save, which now names the numbers); #518's `savingAfter` note replaces 494's words for the moved-out save; `REFUNDED` / `wasRefunded` kept; import lists united.
On top:
- "refactor: one function finds the same chain again": `sameChain(state, scrubId, chain)` in reservations.ts (`chain` is `Pick<ChainRecord, "oldId" | "nonce">`, since 383b holds less than a whole record; #497's calls fit unchanged); 383b's is `openChain`, which adds `!chainOver`. The written-out comparison in cli/scrub.ts `reportLost` is left for #487 / #497.
- item 6, rows then fix: a refused move that is not refunded now adds what could not be saved to GitHub's words (transfer out, abort's move back, transfer back). 2 rows in scrub-late-transfers, 1 in scrub-late-walk, 4 mutants.
Green stage: run-all.sh gets a fourth part, targeted4 (22 existing scrub files, write-order among them; no crash or e2e). Mutants stay in 4 parts (23 at most each).
Left: transfer back's "was not sent" path (chain replaced; the op is refunded) still doesn't add `unmarked`. `isLiveChain` in service.ts is `!chainOver` written again, as on next.

## 405 (pass 2)
ac95401 → b8416a8dd0acf898f023e0b76c25601d18ebaa2b (backup/405-r2; on 386l). No conflicts. Checks ok, existing test lines same, mutants 18 match. Green stage adds scrub-write-order, -continuation-texts, -advance-batch-open, -closed-reserve, -advance-waive-length, -drawn-item-back, -save-again. No split.

## 424 (pass 2)
89711be → 7025f564a30efd520590dd180c62652a2ec97aa2 (backup/424-r2). One conflict, abort's refused transfer back: `wasRefunded` kept, the branch's `way` added. Checks ok, existing test lines same, mutants 17 match. Green stage adds scrub-write-order, -repo-kind, -reservations, -phases, -advance. No split.

## 386m (pass 2)
6788477 → 5b5521358c8d38b60575f1f9c29a33fb8da5c3e3 (backup/386m-r2). No conflicts. Checks ok, existing test lines same, mutants 22 match. Green stage adds scrub-write-order, -state-parser, -state-places, -resume-kinds, -halt-text, -manual-file, -manual-queue, -reservations, -graphql-schema, -adoption-rival. No split.

## 386n (pass 2)
e6ffe83 → 47665fe2f25321324ca265fed0c2d1c73d42da8f (backup/386n-r2). One conflict, cli/scrub.ts's import list: both. Checks ok, existing test lines same, mutants 22 match. Green stage adds scrub-write-order, -state-parser, -state-places, -store, -halt-text, -manual-file, -manual-queue, -reservations, -delete-send, -root-record. No split.

None of 383b, 405, 424, 386m, 386n touches scrub-retire-strand or the order retire lists in, so the row fixed on 386f/386g is theirs only to carry at the last move. These five are on 386l 102b1d3.

## Red rows, the new 405, and 383b on the line (none of this has run)

Heads: 405 f16811970028b70cf2f420d390dd6c040583461b (on 386l c7eaa4c3), 424 8b03a54662801e440e773070ba570c8333aaf5e0, 386m ad748242c3876259bec4e91c72d964d5520d7381, 386n b5578086f5055a6d3c0f112f08be69bd6167cc83, 383b a8d0184263cbb80ecae0196a8b1926d063380d90. Types, casts, lint, format ok; commits signed; mutants match; src.patch and head.sum anew.

- Red rows: new test files seed `grants: []` and a whole `orgSecretAccess`; `resolve --gone` wording brought up to date.
- 405: the further session says the original was found instead of "would be refused" (two rows with `live: 11`); dead branch removed; new row for the walked-only action; 18 mutants. 424: `publicNote` takes the repo alone.
- 386m move, conflict in service.ts: the batch note is `publicNote(identity)` for both steps, as 386m had it.
- 383b: M1 (`resolve --gone` refuses an open move unless its destination is shown gone), M2 (`archiveHolds` skips `movedBack`), M3 (privacy look before every request). Must-fixes: 1 a `unsent` outcome, one `neverSent`; 2 a resent move is named when the save fails; 3 `chainOver`; 4 second try for a refused DELETE's entry, else the entry and `resolve <chain> delete` are named. Rows of mutants "not sent on by abort" and "read before an open move" now fail by assertion. `repoIssuesAt` merged into `issuesAt`.
- 383b MUTANTS: 103, run-all.sh now splits in 5 (`mutants1`..`mutants5`); `scrub-never-sent` added to the new files. red-pass-ok.txt has no never-sent entries: the red run shows whether any row passes on the base.
- Existing test lines of origin/next (f75f612b): same as before this round.
- Open: on 424 standing on the line, two rows of scrub-archive-days (522) need `private: true` (the user's yes), with existing-lines.txt. 383b's session-text rows run on 383b's move code for the first time.

## 383b, after the second review

Head `e5fd0a5945629a0caf830a716b707dab90fe12b4` (all signed). No pod run.

- `resolveGone` asks `openMoves`; the 10 minutes stay for a rebuild's claim only. `docs/scrub.md` follows. 386n's claim row (a branch row) is split: rebuild keeps "run this again after", transfer back now refuses at any age.
- `resolve --adopted --reason` saves `settled`.
- `heldUnsent` is the one place for "unsent and not refundable".
- Halt rows for all three moves, timed-out-read rows for abort and transfer back. A move out reads nothing between its spend and its first request, so it has none.
- 108 mutants match, `src.patch` and `head.sum` renewed; `targeted4` now runs `scrub-gone-issue`, `scrub-root-record`, `scrub-abort-public`.
- Types, casts, lint, format clean. Existing lines against origin/next (now 338ad8df): the same as before, less `scrub-write-order`, whose change next now has.
- Left open: on a halted chain an unsent request keeps the op counted, a refused one gives it back; the review's low items.
