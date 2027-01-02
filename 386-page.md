# #386 (first part) and #383 (second part): both stopped, one question

Heads: #386 af3b5eec, #383 d5d1be29. Neither is pushed. Both reviews were by reading; no test has run on either. Full reviews: `386-final-review.md`, `383b-build-review.md`.

## What was found

**A. Two actions on the same repo at once.** An action reads the saved state, waits for GitHub, then saves. If another one finished meanwhile, old data is put back.
- The same "move back" step runs twice, for example repeated after a timeout. The slow one turns the counter back. The move back is stuck, with the remaining issues in the holding repo and the original deleted.
- A lost transfer is looked up while `abort` already returned that issue. It's recorded as "in holding" again, and `abort` fails on it every time.
- `abort` can forget a delete that was just sent.

One function that checks every save was built for this. It fixes the first known case, but needed many exceptions, and these cases sit inside them.

**B. GitHub answers late, after the action has ended.** #383's second part writes unanswered requests down, but two places don't look at that note.
- A move back gets no answer. The number is then rebuilt with the cleaned text. If the first move arrives after all, the original with the text to be removed is in the new repo as well.
- A delete was sent by an earlier scrub of the repo that was given up, and lands during the next scrub. The commands then send people round in a circle; only `retire` gets out, and nothing says so.

## Recommendation

1. **Only one action at a time per repo.** The daemon already remembers a running action for four actions; use it for the others that change a repo's scrub. A second one is refused: "already in flight, retry when it finishes, nothing was run". This closes A.
   - Closing a session and cancelling always stay possible, so there's always a way out. Status and other repos aren't affected. A crash leaves nothing locked.
   - A long restore can keep a repo busy for some minutes; the text says since when.
   - The function stays as a small second check, because root's commands run outside the daemon.
2. **An open note blocks everything that depends on it.** While a move of an issue has no answer, nothing may use its number, and root's `resolve … claim` refuses too. A delete taken over from an earlier scrub is handled like the scrub's own, and every text names the way out. This closes B.
3. **One test over all actions for each of the two rules,** so that a new action without them fails.
4. Three smaller fixes with it: a root command can't be undone by a running code check (our own new mistake, not on next); releasing the holding lock checks again before it saves; a result GitHub already gave is saved even if the session ran out meanwhile.

**Order:** 1 as a small PR of its own, then #386's first part, then #383's second part with 2.

**One existing test line changes,** `tests/scrub-walk.test.vitest.mts` line 1642, in "a transfer and a rebuild of the same number run in parallel". Still exactly one of the two runs; the other is refused earlier, with another text:
- now: `message: expect.stringMatching(/already claimed by a/)`
- new: `message: expect.stringMatching(/a issue_transfer_back is already in flight/)`

**Alternative:** repair each case by itself. More code, and the next review may find the next one. Not recommended.
