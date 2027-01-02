# Review: #396 step 9, the scrub state uses the lock

Head `08ef9655691e55665684523e3a76891af1e287e4`, rows `8ea3376`, on merge `9fcc2c2`. By reading, no tests run here. One made-up file was used to see whether Node takes a flag.

**Verdict: not accepted.** The lock itself is right. Two things to fix, and one question to decide.

## Must-fix

1. **"nothing was changed" can be false.** The daemon saves most results after GitHub answered. If the lock is busy then, the call ends with `another gh-broker process (…) is writing the state (…); nothing was changed`, although the transfer, new issue or delete is done. The agent then believes it isn't. Most of these saves pass the text on as it is, `issue_transfer_out` for one. Say only what is known: `the scrub state could not be saved: another gh-broker process (<pid>) is writing it (<lock file>)`. A root command can add that nothing was changed. The lost-lock text has the same words. 400.md gives the old wording, so change it there too.
2. **The row with two processes can't run on Node 26.** It starts the helper with `--experimental-transform-types`. Node 26.4 answers `bad option`, so the row fails there. `--experimental-strip-types`, which the other child-process tests use, isn't enough alone: `store.ts` loads `src/core/config.ts`, and through it `src/core/verbs/content_edit_history.ts`, whose error class has a `readonly` constructor parameter (line 308). Node can't strip that. Either write that field out and use the strip flag, or start the helper from code esbuild has compiled.

## To decide: a result can still be lost after GitHub's answer

This is the worst case you asked about, and the answer is yes.

- **How:** the daemon reads the state, then waits for the lock, then compares the file. If root's write landed during the wait, the comparison refuses the daemon's write. So the wait only helps when the other side gives up. After a success it always ends in "changed since it was last read".
- **Is it new?** Mostly not. Without the lock the later of the two was refused as well. New is a holder that hangs: for up to a minute, saves are refused that would have landed before.
- **What it costs:** usually only another call. A transfer out has its record from before, a create its attempt, a rebuild, placeholder, comment and transfer back their marker, a delete its attempt, a holding delete its archive. **A dispatch has nothing:** the workflow ran, its run id is lost, and it has to be sent again.
- **Way out:** after GitHub's answer, a refused save reads the state again and tries once more. Those sections already work on a freshly read state. That is more than this step's design, so it can be its own issue.

## 1. What is under the lock

- The daemon has one write, `ScrubStore.write`, and it takes the lock. All root commands write through `writeScrubFile`. `reset` and `import` hold one lock over the move, the write and the move back. None is left out.
- Neither side reads under the lock. Both decide on an earlier read and compare the file under the lock before the rename, as the design says. A write based on an old state can't land.
- No lock inside a lock: a nested step finds the one already held. The work is synchronous, so no other call can slip into it.
- No deadlock with the OTP lock. The approval is saved and the lock released before the code is checked. `--clock` reads the OTP state before it takes this lock, and without a lock.

## 2. Busy, per caller

- **Before GitHub** (budget, claim, attempt): refused, nothing sent.
- **`reset`, `import`:** refused before the old file is moved.
- **Approval:** if the "used" mark can't be saved, the code isn't checked or spent. The reservation is then voided, or stays if that save is busy too. The text says "Reserve again" in both cases, but in the second one the slot is still taken (low 1).
- **After an accepted code:** if the lock turns busy between the mark and the chain's write, the code is used and nothing is opened. The text says so. It takes a root command that starts in those milliseconds.
- **Refund, claim release, manual lines, retention:** none throws. The text or the log says what wasn't saved.

## 3. The wait of 500 ms

Once per holder. The lock remembers the holder it waited for in vain, and later calls try once without waiting. Another holder can cost another half second.

## 4. A lock left behind, or none possible

- A lock whose process is gone is taken over at once, any other after a minute. The daemon owns the folder, so it can remove root's.
- If it can't be created, the write runs without it, as before. On a first `reset` the folder isn't there yet, so there is no lock and nobody to collide with.

## 5. Reuse and size

It uses `withLock` from `src/lock.ts`. There is no second copy of the rule.

Most of the extra lines are needed: the map for a step inside a held lock, the shared move and write, the check before the rename, and the changed order in `reset`. `writeScrubFile` and `replaceScrubFile` could be one function, about eight lines less.

## 6. Rows, mutants, pod files

- **Rows:** the first five are green by hand to their last line. The sixth is green on Node 22 and 24. Its helper counts every error as "refused", so it would also pass if nothing landed. Expect that both landed at least once.
- **Mutants:** all five match and die on an `expect`. The daemon's own check for a lost lock has no row and no mutant; only root's has.
- **Pod files:** `head.sum` and `src.patch` (base `9fcc2c2`) match. No `dist/`.
- The merge commit is exactly what git makes of its parents. No existing test line changed. Commits signed and neutral.

## Low

1. When the approval's mark is refused because of the lock and the reservation stays, say to send the code again, as for a busy OTP state.
2. A read while `reset` has the old file moved aside says the file is gone and names `import`. It passes with the next call. It was so before.
3. A row and a mutant for the daemon's lost lock.

---

# Second round: head `04e3a2f1cc3cf6eb38950ad3b7dc7685022db164`, accepted

By reading, plus `casts.mjs` (finds nothing).

- **Must-fix 1, done.** The refusal says only that the state could not be saved, by whom and which lock. Root's commands add `; nothing was changed`, and there it is true. 400.md has the same text.
- **Must-fix 2, done.** The constructor field is written out and the helper starts with `--experimental-strip-types`. Nothing else it loads needs more than stripping. Node 22, 24 and 26 take the flag.
- **Low 1, done.** All four callers that mark an approval as used go through `voidIfUnsaved`, so the ending is always there.
- **Low 3, done.** The daemon's lost lock has a row and a mutant. The helper now fails on any error but the two refusals, and both processes must have landed a write.

**Is "send the code again" true?** Yes when the void can't be written (lock busy, disk full): the mark never reached the file and the code was not checked. When a `reset` or `import` landed, the void reads the new file, finds no reservation and says "Reserve again". One case is not known: the void can't read the state (corrupt, or gone). Then it still says the reservation stays. The next call refuses with the real reason and spends nothing, so this is harmless.

**Rows, mutants, pod files:** every changed row is green by hand to its last line; all eight mutants match their line and die. `head.sum` and `src.patch` match (base: `6962fb2` merged with `a07dcf9`). Commits signed and neutral. No line of a test that is on `next` changed.

## Low

`docs/scrub.md` line 235 still says that the reservation is always voided and always ends in "Reserve again". Add: if that can't be saved either, the reservation stays and the code can be sent again.

---

# Third round: head `74a91a06ff3744a9b15546430150494da4f2c762`, accepted

Only `docs/scrub.md` line 235 changed. It now says that a reservation which can't be voided stays, with the message's own words. `src` is the same as at `04e3a2f`, and the pod files still match.
