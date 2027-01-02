# #424 with #427: 9e2e92e91d0b89fbb756fdebe207d2cad72430b2 (on 0043fecf85f627cc9f9714487d8d51bae442ec5c)

By reading only. **Not accepted yet: M1 and M2.** No way past rule A or B.

## Must fix

**M1. An existing row fails, and its fix is a sixth existing line.** `tests/scrub-one-action.test.vitest.mts:859` says `abort: { from: "identity#1" }`: from the first identity read on, the transfer is under way and its result is saved. That read is now the new check, before anything is saved.
1. The row "X's session is closed and Y's made live at every wait" parks `abort` at `identity#1` and closes the session.
2. The section then refuses (no live session), which is right.
3. The row expects the issue to be `returned`.

It has to be `identity#2`, as it already is for `issue_transfer_back`. That line needs the owner's yes, and `existing-lines.txt` needs it too.

**M2. `run-all.sh` can't pass:** `src-7b.patch` is missing, as in 405.

## Should fix

- **S1. Compare `private` at the last read too.** Both calls read the repo again right before the transfer (`dest`) and compare only the id. The answer already has `private`. Refuse and give the budget back unless it is true. That closes the gap between check and transfer down to one request, without an extra read.
- **S2. The note can be about the wrong repo.** In a further session `publicNote(identity)` takes whatever is at the name. With another repo there (another id) the text says "This repo is public" about that one. Only when the id is the chain's old id.
- **S3.** With a batch approval covering the delete, or a delete that was sent, the text offers `abort` without the public note.
- **S4.** `386.md` says a missing `private` changes nothing. The code refuses, which is better. Correct the design.

## Can a private issue land in a public repo all the same?

By transfer: only if GitHub lets it. The broker relies on GitHub's documented refusal for the last moment, not tried live yet (#404).

| Way | Result |
|---|---|
| Made public between check and transfer | the broker sends it, GitHub refuses. S1 narrows it |
| Another repo, or none, at the first read, the original back and public at the second | same. `requireReturnable` lets this through on purpose. S1 closes it |
| New repo | created private, and one that isn't private is never adopted |
| Renamed | same id, and `private` comes from the same answer |
| Lost answer, resend | `abort` runs the check again before every transfer |
| Issue already back, adoption, `--accept-shift` | no transfer |

**Not a transfer:** `issue_rebuild` and `comment_rebuild` write text into the recreated repo and don't look at `private`. GitHub doesn't stop those. The text is the cleaned one, and a person has to have made the repo public. Neither issue asks for it, so it is its own issue.

## Is every way on really possible?

- **Public original:** yes. An organization can limit the change to its owners.
- **Public fork:** yes. The scrub can go on, since the recreated repo is a new private one, not a fork. `retire --strand <n>` counts with the same function, so the number fits. The printed steps name another private repo.
- **Recreated repo:** never a fork, so it can always be made private again.
- **After a sent delete:** the refusal saves nothing, and `abort` works again once the repo is private.

## `repoPrivacy` against 8f9da2e6217efca7c598f7456ce925ee4d77c309 (397 C2)

One function after the merge, yes. The third argument has a default, so the call in `src/cli/scrub.ts` stays as it is, and `RepoIdentity` only gains `fork`. When merging, keep C2's `isRecreated` and `notRecreated` and use them here. This version writes the comparison and its sentence out again, and `requireNewIdentity` has both as well.

## The five `private: true` lines

Needed: an answer that doesn't say is refused, and each of these mocks serves an `abort` or `issue_transfer_back` that goes through. Nothing else changed in them (one is only wrapped). They need the owner's yes. The changed lines in `scrub-abort-listing`, `scrub-abort-lookup` and `scrub-hand-steps` are in files not yet on `origin/next`.

## Complete enough for `Resolves`?

- **#427:** yes.
- **#424:** yes. The live try is its third point, and #404 has it in a comment. It should become a checkbox there before #424 closes.
- Step 12 also names a sentence in #383's count message. That message isn't on this base, so the sentence has to go in with #383.

## Files

The new rows fail on the old code apart from the three listed. 9 mutants, each old text once, titles exist. None for the id comparison in `requireReturnable`, and no row for it in the new file. `head.sum` and `src.patch` match. No new cast or `!` in the source by grep; `casts.mjs` not run. Three signed commits, proper subjects, no attribution, one keyword per issue.

# Second round: c8d19e899116c35d33f93f708d15812ec122e9be (on 405 1a933140c106bfccf56ccef08017e060392022fe)

**No must-fix. M1, M2 and S1 to S3 are done, S4 in part.** Nothing gets past rule A or B.

## The public note

- **One place?** The sentence, and whether it applies to this repo, are decided only in `publicNote`. The single open, the batch lines and the further session all call it. When a further session shows it is decided once, in `original()`: issues in holding, or the session can move some out.
- **About another repo?** No. A further session compares with the chain's original id. An open compares the repo with itself, which is right: that repo is the one being opened.
- **Missing anywhere?** One case: nothing in holding, no `transfersOut`, but an `abortTransfers` budget. The text then offers "bring up to N back with abort" without the note. The note is right to be absent, the offer is wrong. The change proposed in 405-review.md (fourth round) removes it.

## The two transfer paths

| Case | `abort` | `issue_transfer_back` |
|---|---|---|
| Public or not said, first read | refused before the save | refused before the claim |
| Public or not said, last read | refused before the request, budget back, `retry` as before | refused before the request, claim and budget back |
| Earlier answer lost, issue landed | recorded, no privacy needed | adopted, no privacy needed |
| Earlier answer lost, still in holding | both reads run again | both reads run again |
| Another repo or none at the first read, original back and public at the second | stopped by the last read | refused at the first read |

After a sent delete the last read stops `abort` too. The cleared attempt stays cleared, which is right: the original was just seen.

**Way out:** issues are never stranded. The first-read refusals name one: make it private, for a fork `retire --strand`, for an unclear answer read again.

## Should fix, none blocks the merge

- **S1. The last-read refusal names no way out.** It says only that the repo doesn't read as private and the op is refunded. The next call names the steps, so add `Run <action> again: it says what to do.`
- **S2. 386.md.** The sentence about a missing `private` is right now. Three others aren't:
  - "Left out, each to be filed" still lists the check in `issue_transfer_back`. It is built here (#427).
  - "so there is no extra request" and "The check in `abort`" don't know the two reads. `abort` now reads the repo once more before the save, and checks again at the last read.
  - The `retire --strand` paragraph quotes two openings. The code prints one line that covers both cases.
- **S3. Two strings in `src/scrub/session-text.ts`** (" Abort would bring the rest back …" and " The first issue this session moves out …") went from plain quotes to backticks with nothing inserted. Put them back.

## The six existing lines

**Complete:** the diff from 405 changes exactly these six in files that exist on origin/next. The lower branches change other existing test lines, which belong to their own PRs.

**Unavoidable:** yes, as long as an unclear answer is refused.

- Five add `private: true` to mocks that serve a transfer that goes through.
- `tests/scrub-one-action.test.vitest.mts:859` moves from `identity#1` to `identity#2`, because the first read now comes before the save.

They need the owner's own yes. For `tests/scrub-actions.test.vitest.mts:202` the file shows one line, while the commit wraps it over three. Same content, but show the owner the real lines.

I found no further existing row that needs a change, by reading only.

## Files

16 mutants, each old text once, titles exist. The id comparison in `publicNote` has one now; the one in `requireReturnable` still has none. `red-pass-ok.txt`: all four rows pass on the old code for a good reason. `head.sum` and `src.patch` match, and every file the pod script needs is there. No new cast or `!` in the source by grep; `casts.mjs` not run. Nine signed commits, proper subjects, no attribution, one keyword per issue. Nothing was run by me.

# Final head: 61e51807ee982fe360db4481c6e94b42b444327b (on 405 903370722c4856bee14c6b5c3a88336b2049907e)

**Confirmed.** The first nine commits are the same as at c8d19e899116c35d33f93f708d15812ec122e9be; the tenth is new.

- The last-read refusal names the way out through `wayOn`, which the first look uses too. True for a public repo and for an answer that doesn't say.
- One inexact case: `abort` always says "make the repo private again" there, also for a fork. It needs the first read to say private, or to find another repo or none at the name, and the last read to find the public fork. The next `abort` gives the fork's own way, so nothing is stranded. No change needed.
- The three passages in 386.md are right now.
- 17 mutants, each old text once, titles exist. The two changed ones still fit, and the new one has a row. The six existing lines are the same. `head.sum` and `src.patch` match. Nothing was run by me.
