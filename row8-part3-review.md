# Row 8 part 3 (`unread`): review of `89aefe95..40ef4569`

From reading only. No tests, builds or mutants were run. Line numbers are of `40ef4569`.

**Verdict: not accepted yet.** M1 and M2 each let a delete go on over something the approval doesn't say. M3 should go into the same round.

## Musts

### M1. An open e-mail invitation counts as "nothing"

`holdsNothing` (`src/scrub/saved-settings.ts:216`) asks the inventory entry's `items` first. For `people.invitations`, `items` returns only the rows with a login. An invitation sent to an e-mail address has `login: null`, so the list comes back empty.

What goes wrong: the snapshot couldn't read the invitations, and the approval names them. Before the delete they become readable and hold one e-mail invitation. `settingsChanged` (line 110) calls that no change, because the setting was named and now "holds nothing". The delete goes on. The rule is that a named setting which turns out to hold something ends the approval.

Fix: for an array ask `value.length === 0`. Use `items` only for a value that isn't an array (topics).

Row: `people.invitations` named, then readable with only an e-mail invitation: the approval ends.

### M2. Naming a `{}` actor also covers losing the whole setting later

`said.unread` holds ids only, and `settingsStop` (`src/scrub/stops.ts:133`) filters the gaps by id. There are two kinds of gap under one id:

- the setting was read, but it names somebody GitHub doesn't name (`kinds`);
- the setting can't be read at all.

What goes wrong: the approval says "Branch protection names somebody GitHub doesn't name … Who it is will be lost". After that the token loses the right, and the read answers 403. The id is named, so the gap is let through. A rule changed since the reserve is then not seen, and the owner was never told that the whole setting can't be read. A batch grant lives long enough for this.

Fix: keep with each named id which kind of gap it was, and let a "who" gap cover only a "who" gap.

Rows: a single delete, and a draw from a batch grant.

### M3. `retire` never says what wasn't read (should be fixed)

`unreadAtDelete` is printed only by `finishedLine` (`src/scrub/service.ts:820`). `leftBehind` and `handSteps` in `src/cli/scrub.ts` don't use it. A chain that root ends with `retire` after the delete leaves no word of it in manual.md, and that's the case where somebody rebuilds by hand.

Simplest fix: queue the line for manual.md in the DELETE's own save.

## The eight questions

1. **Can a setting be lost unnamed?** Yes, through M1 and M2. The rest is fine:
   - Named, then readable with something in it, before the code or at the draw: the approval ends. Equal to the snapshot: it stays.
   - Another setting becomes unreadable: an approval that names others ends, one that names nothing is kept.
   - A rate limit, 401, 408, 5xx, no answer or a malformed answer throws and is never taken for "can't be read".
   - `{}` beside named actors, and two `{}` against one: seen, because the whole value is compared. One unnamed actor replaced by another can't be seen by anybody.
   - After the code (single delete) and at `batch_approve` no settings are read. That is so for every setting today, not only for the named ones.
2. **Naming a setting that was read:** fine. `namedRefusal` (line 251) judges the reading made in the same call. A real difference is still refused.
3. **`unread` against `accept`, `switches`, packages:** fine. None stands in for another, and naming `security.immutable-releases` doesn't replace its `accept`.
4. **Without `unread` exactly as before:** not quite. A repo with a `{}` actor passed before and is now refused until it's named; the approval is kept. That's what the design asks for, but it belongs in the changelog. Otherwise only refusal texts changed.
5. **`finish` and manual.md:** fine through `finish`. A repeated DELETE unites the lists (service 4310), and a start over keeps the field, as `restartedRecreate` doesn't drop it. Two gaps beside M3:
   - A DELETE that GitHub plainly refused leaves its ids behind. `finish` can then say "not read" of a setting that was read for the delete that counted.
   - `takenOverDeletes` (service ~6329) takes over the sent deletes of an earlier chain, but not its `unreadAtDelete`.
6. **One function per question:** `gapOf` replaces `settingsUnread` and `whyNotRead`. Two places still ask the same beside it: `notRead` (line 58), and `savedSettingNames` (line 64) with words of its own. `notRead` can be "a gap without `kinds`", and `savedSettingNames` can take its words from `gapOf`.
7. **Do the rows prove 1 and 2?** Not fully. The diff shows no mutants, so I can't say which were tried. Missing rows:
   - M1, and M2 at both places;
   - at the draw: a named setting readable with something in it, and another one unreadable;
   - a 5xx or rate limit while a setting is named: the approval stays;
   - naming a setting that is readable and differs: refused;
   - two `{}` against one;
   - `unread` together with `accept`;
   - a repeated DELETE, and a start over;
   - the line in manual.md itself (the `finish` row looks only at the answer), and `retire`.
8. **What can go:**
   - `said.unread` is compared with itself at every use, because `deleteSaid` gets it from the approval (service 8057, 4480). Keep it on the reservation beside `pulls`, and drop the parameter from `deleteSaid`, `reserveDeleteSaid`, `SaidInput` and `saidOf`.
   - `gapOf`'s table has the same text twice, for `unsure` and `refused`, and `??` fallbacks that can't be reached.
   - `ALLOWED` and `EXCEPTED` are two tables with the same keys: make them one.
   - `linkOf`'s special case for `code.refs` (line 225) can be a `page` in the inventory.

## Small things

- **The text understates two "unsure" cases.** It says "It is lost if there is any" although GitHub showed that there is one: a ruleset whose `bypass_actors` is missing, and a default branch that answers as protected. Say that there is one.
- The refusal no longer says that the bypass list needs "Administration: read **and write**".
- `unread[1]` (line 253) counts from 1, while `items[0]` elsewhere counts from 0. Say "number 1".
- At use, "can't be read any more" is also said of a `{}` gap, which was read.
- Most settings have no `page`, so their link goes to the general settings page. `actions.*` could go to `settings/actions`.
- When the snapshot lacks the setting too, the approval holds both the named line and the list's own "(couldn't be read)".
- The new `page` on rulesets and branch protection also adds links to other lists. Check the pinned texts.
- `tests/scrub-settings-compare.test.vitest.mts` isn't on the local `origin/next`, so its changed lines aren't changes to a released test.

# Settle-waive at `f40f1c2c`: follow-up on `25b0d837..f40f1c2c`

Also from reading only. Line numbers are of `f40f1c2c`.

**Verdict: the source is accepted. Two rows can't be green as written.**

## The two rows (`tests/scrub-settle-waive.test.vitest.mts`)

- **Line 273** expects `listed: true` on the stored waive. The source has no such field any more; `holdsListed` works it out. Drop `listed: true`.
- **Line 128:** `line` ends with a space after "not worth it". Line 129 then expects two spaces before "(settled by", and line 130 a trailing space in the audit detail. The source writes neither (settle.ts 932, service 6795 and 6825). Drop the space.

If a run of this file at this exact commit was green, I've misread something, and I'd like to see that run.

## Your points

- A1 to A5: as meant.
- Point 2 (one rule for the name): as meant.
- Point 3 (`listed` dropped and worked out): as meant in the source; line 273 is its leftover.

## The builder's two choices

1. **Phase left out with a `waive`: fine.** I found no phase move that should end the approval and isn't caught another way: a create changes `newId` and `claim`, the walk changes `nextNumber`, and a sent or confirmed delete changes `stands` (session-text.ts, the `state` text). Tighter, and without a condition on `waive`: count `walked`, `restored` and `actions-on` as one value, and go on comparing every other phase.
2. **The lock's text: fine.** Clearer, if you want it: "Issue #12 of <repo> (originally #7) stays open for comments. Its lock isn't put back."

## The two uncovered things

- The way added to `finish`'s owed-locks refusal: needed, but one more line in the existing `it.each` is enough.
- The table comparing root with the owner: it's in the diff, with 8 rows. Add `phase` to what it compares.
- Also missing: A2's main case, an environment of an always private repo that failed with 403 (today's row is the "stays private" case), and the text for a reviewer who couldn't be matched.

## Small things

- `settledAlready` (settle.ts 720) doesn't look at `secretAccess.done`. A `secret_access` granted since the reserve isn't left out like other restored items, so it still ends the approval.
- `waiveSentences` (settle.ts 744) splits an environment item at the first "/". An environment with a "/" in its own name gets the wrong text. Split at `/var/` or `/policy/`, or take the names from the snapshot.
- Once a chain ends, its word files are gone, and `session_status` then masks every given-up name. Harmless.
