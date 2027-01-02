# Review of #481 at `72822368dc8423257f0d979e302217fd7497f42a`

By reading only, nothing of the project was run. Read: `bb4e359..7282236`.

**Not accepted.** The source is right. One existing row was missed.

## Must-fix

**A second existing row fails.** `scrub-restore-failures.test.vitest.mts:351`, in "by root during a call that then fails: Actions is switched off again", reads the default branch with `failing(500)` and expects the call to be refused. The 500 is now recorded and the call succeeds. The file is in `RELATED`, so the pod run would fail there.

- Change it to `failing(429)`, like the row in `scrub-manual-queue`. The call then still fails after the switch on, and the row checks what its title says.
- It is an existing line, so it needs the owner's yes too. Until then the file belongs in `PENDING`.

## The row at `scrub-manual-queue:608`

With `failing(429)` it still checks the same thing: a 422 recorded earlier in the call is in `manual.md` although a later read stops the call. The refusal still matches `/failed/`. But the title says "before the 500 comes back", so the title has to change to 429 in the same commit.

## Behaviour

- **Wrong or missing branch:** no. After a failed read nothing is written for this kind, and the new repository keeps the default it has. The write happens only after a good read, with the snapshot's name.
- **What still throws:** a 429, and a 403 that is a rate limit. Both stop the call and give the op back, which is right, since the next reads would fail too.
- **What is recorded:** a 401, any other 403, a 404, a 5xx, and no answer (as status 0). This is the same as for lists.
- **An empty repository** (no default branch yet) still refuses the call and asks for the push. That isn't a failed read, so it is right to leave it.
- **Trying again:** a later call that reads the branch applies it and clears the failure. If that call's write fails, the real failure replaces the read failure.
- **Waiving:** root only, whatever the status, a 404 included.
- **`finish`:** it waits. The chain leaves `walked` only when `default_branch` is applied or waived, and `finish` needs a later phase.
- **One function:** the read goes through `listRead`, and both texts come from `unreadWhy`.

## Rows, mutants, docs, files

- **Rows:** green by hand. The first three are red on the old source, and the rate limit row guards what stays.
- **Mutants:** all three change one line each, and each has a row that fails.
- **Docs:** both sentences are true.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral. `Resolves #481` is right.

## Small, not required

- No row shows that the chain stays in `walked` after the failed read. One `expect` on the phase in the first row would do.
- "its branch could not be read" could be taken for the branch `main` itself. "the current default branch could not be read" is exact.
- The docs could add that `settings_restore` can be run again, not only waived.

---

# Second look: `6bcae40e77d07f0efe67bdcbe33358ad5a438bc2` and `4108186be9b030a21932aa84facbb52b6d758323`

By reading only, nothing of the project was run.

## `6bcae40e77d07f0efe67bdcbe33358ad5a438bc2`: accepted

- **Only three test lines change:** the title and the status of row 22, and the status in "by root during a call that then fails".
- **Both titles are true,** on this source and on #481's. A 429 stops the call in either. The 422 is in `manual.md` by then, and Actions is switched off again.
- **No other existing row** fails the default branch's read with a 500.
- **The owner's yes:** still needed for the two lines of row 22, as `386-test-lines.md` says. The line in `scrub-restore-failures` needs none: that file is new on this branch and isn't on `next`. The first look said otherwise, wrongly.
- **Commit:** signed, conventional, neutral.

## `4108186be9b030a21932aa84facbb52b6d758323`: accepted

- **The rebase:** both commits are the same as before, patch for patch.
- **Must-fix:** done, by the commit below it.
- **Pod files:** the sum and the patch match, `scrub-manual-queue` is now in `RELATED`, and nothing is pending.
