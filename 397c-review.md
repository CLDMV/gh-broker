# Review: #397 part C1, `0fc6ea8860fdde7eed51e606acd55e23ec3cc52b`

By reading only, on `d094207`; `casts.mjs` was run and finds nothing. No test was run here.

**The code is accepted. One sentence in `docs/scrub.md` has to change (1). 2 to 4 are small and optional.**

## 1. The docs promise more than the restore does

`docs/scrub.md` step 6: "An item counts as restored only when the repo has what the snapshot has". Not true for:

- **An environment with `can_admins_bypass: false` or a rule of another type** (an App's own). Neither can be recreated, and the environment counts as restored. The same page says so at line 36. #385 is to name them.
- **A webhook that exists with the same address, type and events but another `active`.** It is left as it is and counts as restored; `manual.md` says to check it. This also happens to a webhook without a secret that the restore itself made when switching it on failed: the first run records the failure, the second finds the webhook, still off, and counts it.
- **A milestone with the same title:** nothing else is compared. The design accepts this.
- **A label whose colour one side doesn't give**, see below.

Name the kinds the rule holds for and these exceptions, or drop the general sentence. The second half of the webhook case deserves its own issue: it is older than this branch.

## 2. The note about a missing reviewer leaves out the one trap

"Add the missing reviewer by hand … Then: waive". If `settings_restore` for environments runs between the two, the snapshot's shorter list replaces the reviewer just added, and the waiver then says "reviewer added by hand". The design knows this; the person isn't told. One more sentence: `Don't run settings_restore for environments in between: it would remove the reviewer again.` Only snapshots from before #382 get here.

## 3. A standing line that still isn't true

"webhook SECRETS are never restored … (the hooks themselves are recreated inactive)" is written for every chain, also with no webhook that had a secret. One without a secret comes back active. It can go under the same `hooks > 0`. No test holds that line.

## 4. The colour that isn't compared

**Counting it as restored is right, and it doesn't need the owner.** GitHub's schema requires a colour on every label, so it takes a damaged snapshot or a fake to get here. A recorded failure would block a chain over a colour, and the line in `manual.md` is honest.

One gap: when the snapshot has no colour and the description or the name differs, the label is changed without a colour, and nothing says that the colour wasn't compared. Writing the line before the choice between "equal" and "change" covers it.

## Each item

| Item | Means what the text says? |
|---|---|
| Description, homepage | Yes. `null` is sent as `""`; the two booleans are never `null` |
| Label | Yes: name with case, colour without, description with empty as missing. A refused change is recorded and not counted. The address uses the live name |
| Environment | Yes, except as in 1. A missing reviewer is a mapping failure, for root only |
| Its variables and policies | Yes. Not sent again once restored. A refused environment records those still open with its status, so the agent can waive after a 404 or 422. Should the environment succeed later, a waived one is still sent |
| Waived environment | Left alone, the rest is sent. If it was never created, each further run records a 404 for them, which does no harm |
| Webhook | Yes, except as in 1. Without a secret there is no line, with one there is |

A rate limit still stops the call before anything is recorded for that item. The waive command has one source, `waiveWords`, and it is quoted. `hasSecret` is asked in both places.

**#419** describes exactly the refused environment, so `Resolves` is right. The wait until the repo is public, which the design also files under #419, isn't in this part and needs an issue of its own, or it is lost when #419 closes.

## Existing test lines

All five places are the ones in `397-test-lines.md`, word for word, and each is needed:

- `scrub-restore` 639 and 660–662: they pin the fault. The new ones compare whole lists as before, so they are as strict.
- `scrub-restore` +212: the default label there has another colour and is now changed. Its assertions stay.
- `scrub-walk` +189 and +338: the new write is on the list of writes that need a slot, which makes that test stricter.

They need the owner's yes; I can't see from here whether it was given.

## Rows, mutants, pod files, commits

- **Rows:** read to the last line, green by hand. "A milestone that exists" is a guard and also passes on the old code.
- **Mutants:** all 16 change exactly one line, and each has a row that should fail.
- **Pod files:** sum and patch match.
- **Commits:** three, signed, conventional, neutral.

# Second look: `e8c284bca83943bc6b3b58115c453f716cca8f9b`

By reading only; `casts.mjs` finds nothing. One sentence in `docs/scrub.md` changed, no source.

**Accepted.** What the sentence says is true: all four exceptions are right. It reads as the whole list, though, and two are missing (optional):

- `can_admins_bypass: false` isn't a rule but a setting. "rules or settings GitHub can't recreate" covers it.
- **A collaborator from outside the organization** counts as restored once GitHub has taken the request, but gets an invitation and has no access until it is accepted. I hadn't named this one before.

**Correction to the first look, on #419:** the wait until the repo is public is now part C2 and refers to #397. No issue of its own is needed, and `Resolves #419` here is right.

Points 2 to 4 of the first look were optional and are still open. Sum and patch of the pod files still match.
