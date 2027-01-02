# Moving part E and the first two of #385 onto the current code

Same way of working and same rules as in BCD-rebase-brief.md ("Known conflicts", "Rules", "Per branch, at the end"), and the same report form in E-rebase-report.md. Old base: dc339cc unless said otherwise.

## Now
1. **397f** `fix/scrub-texts` 6c41e14ffbeb onto 494 (6ae8ecfcacf476056536e10db5a85258bf4f5ae3). It has a `sentence` helper and changes texts that #401, #494 and #396 changed, too: one helper, no text said twice.
2. **disc** `fix/scrub-discussions-off` f6c8636437e4 onto the new 397f (old base 6c41e14).
3. **385a** `fix/scrub-stops` 7cdac01effef onto 494.
4. **385b** (labels and milestones) 2c280a54e7f8 onto the new 385a (find its old base with git merge-base).
5. **397e** `fix/scrub-landed-back` a881e52588d1 onto the NEW 386l 7041920b0c60426e2d7d2daae619858c6cde0dae (old base d99bb05b9). Only its own two commits.

## Once BCD-rebase-report.md has the new 482
6. **397c** onto the new 482 → **397c2** → **397c3**. Read 397-test-lines.md first.

## Test runs
For each branch a finished, self-contained pod script as 396f/487/494 have (tmp/pod/run.sh): red, green, one mutant per rule, "NO TEST FAILED" counts as not killed, each run under 11 minutes at 4 CPU. The green stage must not list scrub-crash or scrub-e2e.
For each branch, `existing-lines.sh origin/next HEAD` into tmp/pod/existing-lines.txt, with the test each line belongs to. Prefer a new test file over changing an existing line; the approved rule for harmless additions covers only #385, #390 and #420.
