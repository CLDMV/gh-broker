# Parts B, C, D: second pass, onto 494

The five small PRs merge first: 505, 506, 396f, 487, 494. They fork at 396f: 487 and 494 both sit on it. New base for the chain: **494** 6ae8ecfcacf476056536e10db5a85258bf4f5ae3 (it holds 505, 506, 396f; 487 touches only `import`). Everything else as in BCD-rebase-brief.md: rules, checks, report form (BCD-rebase-report.md, new section "Pass 2"). Backups `backup/<name>-r2`.

Main line: 386d → 386e → 386f → 386g → 386h → 386i → 386j → 386k → 386l → 383b → 405 (on 386l) → 424 → 386m → 386n.
Then the side branches straight onto the new heads: 486 (on 386j); 483, 481 (on 386d); 482 (on 481); 495, 496 (on 482). If one of them is already on the old new head, move it again.

## On the way
From 386-chain-rebase-review.md (read it whole, above all "Meeting with 494"):
1. **494's rules must not get lost.** Four conflicts in src/scrub/service.ts: `savingAfter`, abort's last save, `settings_restore`, `secret_access`. The second try and the words on what GitHub did stay everywhere. For `settings_restore` the rule goes INTO `saveRestore`, for both of its saves (386d). A new row each for `settings_restore` and `secret_access`: another writer saves in between, the second try lands; and when it can't, the answer says what GitHub did. In a new test file, red on the version without it. A mutant each.
2. **M1 (386e):** tests/scrub-halt-text.test.vitest.mts:210–211 is an existing test and its lines wait for the user's yes. Write the change as the review says (the one output line starting with `still halted: `, checked with the same expectations) as a commit of its own at the end of 386e, titled "test: ...", so it can be taken out. Add this file to the green stage of 386e and of every branch above it.
3. **S1:** 386l's `inOldRepo` uses `chainOver`. (397e's `cameBackAs` is done by the other builder.)
4. **S2:** "the op is refunded" is compared in one place only.
5. **S3:** `retry`, `movedOut[].landedNode` name their place when malformed.
6. **383b, "lost a little":** a refused move that isn't refunded and whose entry or claim can't be saved must say so. #401 decided that a save that fails is always told. Bring it back, with a row and a mutant.
7. Search every branch's green stage for test files on next that use its stand-ins and aren't listed (scrub-halt-text was missed that way). List what you add.

## Pods
Each branch gets a run of its own; it may take 11 minutes at 4 CPU. Say per branch whether MUTANTS has to be split.
"NO TEST FAILED" counts as not killed, in every run.sh.

Report when 386d, 386e and 386f are through; I start their runs while you go on.
