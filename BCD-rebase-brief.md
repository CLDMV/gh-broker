# Moving parts B, C and D onto the current next

All of these stand on the old next dc339cc and are reviewed. They go, in one go, onto **506** (`fix/scrub-snapshot-refund`, b8111f88e4256311c6f392e9597b327764197b4a, itself on origin/next 1943ffc8b). Worktrees: /srv/repos/gh-broker/tmp/worktree/<name>.

## Order (each one onto the NEW head of the one named)
Main line, first: 386d (on 506) → 386e → 386f → 386g → 386h → 386i → 386j → 386k → 386l → 383b → 405 (on 386l) → 424 → 386m → 386n.
Side branches, afterwards: 486 (on 386j); 483 and 481 (on 386d); 482 (on 481); 495 (on 482); 496 (on 482; see below).
Per branch: `git branch backup/<name>-r1 <old head>`, then `git rebase --onto <new head of the base> <old head of the base> <branch>` in its own worktree.

## Changes on the way
- 587bab0 and 625c2d1 (fix the five resume-kinds rows) move from 383b to the end of 386e. They are then dropped from 383b.
- cb0d72e (wording lines of the retire-strand test) goes to the end of 386f. Drop it later where it would come twice.
- 496 has three merge commits and holds parts of #396 that are in next now. Don't replay the merges: take only its own commits (what is not in next and not in 482). Read 482-396c-merge.md first.

## Known conflicts
Read first: 383-rebase-later.md, 482-396c-merge.md, 401-396b-merge.md, 386.md (search "limitedClient").
- `shellQuote` exists once, in src/shell-quote.ts (#513). 386d uses that and brings no copy of its own.
- 386d with #381: keep `cleanHaltText`. 386e with #381: keep 386e's side, with `cleanHaltText`.
- #449 at the draw's mark: keep `requireSession` AND the move check.
- #401's `savingAfter` / `unreadReason`, #494-type answers, `saveOrRefund` (506), `unusableState` with `gone` and "unsent" (505): use them, bring no second one.
- `parseRestoreFailures` accepts `"read"`.
- The scrub state's lock: #513's refusal (`heldText`, `LockResult.error`).

## Rules
- One function per decision: when both sides decide the same thing, one stays and both callers use it. Say which.
- A conflict that needs a decision on behaviour: stop, write it down, go on with a branch that doesn't depend on it.
- src/scrub and src/core/verbs/scrub: no `!`, no `as X` (check: `node /srv/repos/gh-broker/tmp/agents/fix-0212/casts.mjs <worktree>`, exit 0).
- No existing test line of origin/next changes beyond what the branch changed before: compare `bash /srv/repos/gh-broker/tmp/agents/fix-0212/existing-lines.sh <old base> <old head>` with the same call on the new pair, and list every difference.
- No tests here, no pods, no push. Types, lint and format on changed files only. Install, build and commit one at a time: `flock -w 1800 /srv/repos/gh-broker/tmp/agents/fix-0212/heavy.lock <command>`. Never `--no-verify`, never bare `git stash`, no change to git or gpg config. Commits signed, no trailers, no "feat:" subject.
- Commit messages, comments and test names are public later: neutral, no private repo names, nothing about how the live broker behaves.
- Delete only with literal absolute paths, never from inside the folder.

## Per branch, at the end
types:check, casts, `git range-diff <old base>..<old head> <new base>..<new head>` read in full, src.patch and the pod script's checksum regenerated with that script's own function where the worktree has tmp/pod. One line per branch in BCD-rebase-report.md: old head, new full head, what differs from before and why.
