# Review of base-brief.md (row 1, the shared functions)

By reading only, against 517 `e352053f` (line numbers are its `service.ts` unless named) and 536 `3f72a469`. Nothing was run.

**Verdict: the split is right, but don't start yet.** M1 to M3 change (b), M4 and M5 keep (a) from changing behavior. M3 needs an answer from the owner, because their condition isn't fully met by today's code either.

## Must fix

**M1. A real change hides behind an unreadable field (b).** `stillApproved` looks at "unknown" before "grown", and row 6 of (a) fixes "unknown and grown at once" as `unread`. Today both void, so the order is only a matter of words. With (b) it decides: a secret was added, the packages can't be read, and the approval or the item **stays although the broker has seen a change**. If the secret is gone at the second try, the approval is used as if nothing had happened. That breaks "any change voids it as today". It also contradicts 390, whose row 49 halts for "unknown packages and a new secret together".
- Fix: growth in the fields that were read is decided first and wins. `destructionGrown` can't do it as it is, because it calls "known before, null now" growth. It needs a form that skips fields unread now.
- So that (a) keeps its text, the answer carries both: `{ is: "changed", what, unread? }`. In (a) the caller prints the unknown sentence if `unread` is there. In (b) `changed` voids.
- Rows: known growth plus an unknown field, for all four calls, voids; for a draw, drops and halts. Change row 6.

**M2. One failed read before the code still voids: the look for open moves in `repo_delete` (7977).** `lookBeforeDelete` turns "GitHub couldn't be reached" into an open move (`settleMoves`, `unreachable`), and `if (looked.waits) return refuse(...)` voids. The draw (3649) already leaves its item ready for the same thing. The brief says `repo_delete` does it right for failed reads and doesn't name this place. Either a look that couldn't be made keeps the approval, or the brief lists it under "as today" with the reason. An open move that was really found is a different answer and may void.

**M3. "Everything the approval says is read again" isn't true for every kind.** None of this is new, but (b) rests on it, and the brief says nothing about it:

| Kind | What the approval says | At the use |
| --- | --- | --- |
| First open, further session, batch open | `publicNote`: public, or a public fork, and what `abort` costs then | Never compared. The reservation doesn't save it. A repo made public in between is opened under a text that didn't say so |
| Further session | Phase, what the session can do, what a batch approval covers and until when | Only halts and the set are compared. The chain's running session, or root, can move the phase while the approval waits |
| Batch `npm_ack` | The packages it covers | `batch_approve` never reads the registry. A newly attested package is found at the draw, **after** the code was used. It reads the destruction set instead and uses nothing of it (3104) |
| Batch, all steps | The repo's name | `batch_approve` compares only the id (3091). A renamed repo passes, and the draw then revokes the whole grant |
| Single `npm_ack` | The repo and its id | The identity is never read. The registry and the set are read by name |
| Delete | Which pull requests are still open; environments that wait; locks that are owed (517) | Not compared. The list of numbers is, against the snapshot |
| Delete | What root recorded | Compared by time in `sendDelete`, after the code; root's own command clears the pending approval first, so this is a second net |

Stars and watchers are left out by the owner's own ruling. Counts that fall pass, as today.
- Fix: a table in the brief, one line per kind: said, compared, or not compared and why. Then the owner decides which lines (b) closes. I would close the first four; each is a fact in the kind's entry. For `publicNote` the reservation needs an optional field, so "no new field" has to go. Private-first needs the same fact anyway ("the repo is public now, and the approval didn't say what that costs").

**M4. "Is it still the approved repo?" has no function.** It is the first thing every approval says, and it is answered in five places, in different ways: `batchApprove` 3091 (id), `sessionOpen` 4728 and `openSection`'s `check` (name and id, a further session by `liveIsChains`), `repoDelete` 7953 (name and id), `batchDraw` 3511 (id, name; revokes), `sendDelete` 4072 (id only). Single `npm_ack` doesn't ask. `Facts` has only `set` and `provenance`, and the brief doesn't list these places as staying.
- Fix: a fact `repo: { id, name }`. In (a) each kind's entry says what it compares today, so nothing changes. M3's gaps are then one word in the table.

**M5. `approvalRead` would change (a) if built on the wrappers' rule.** The brief says today's wrappers let a `ScrubRefusal` through unchanged. `readOrRefuse` and `lastRead` do. **`readForOpen` doesn't** (6853): it wraps every error in its own sentence and voids. `approvalRead`, the plain refusal for the other callers, and the two `catch` blocks have to keep that. One row: a read that throws a `ScrubRefusal` in `session_open`.

## Should fix

**S1. Missing stops count as "same".** `destructionGrown` skips the immutable tags when the new set has no `stops`; only `readForUse` (1030) catches it, by throwing. A later caller that reads with `destructionSet` gets `same` for a delete whose tags nobody read. In `stillApproved`, a set without `stops` is `unread` for `open` and `delete`. `readForUse` stays, so nothing changes today. Name it among the places that answer the question, with `refuseUnknownDestruction` (2049), which stays because it asks something else.

**S2. `whyUnread` puts 401 under `noanswer`.** That reads as "try again", but a token that ended never answers. 420's `lock-clear --unchecked` and the token end date (row 41) need the difference. Add `"token"`. Also say:
- the mark `rateLimited: true` wins over a `FORBIDDEN` beside it. The node read sets the mark when any error is `RATE_LIMITED` (`github.ts` 1388), and today `isRateLimit` is then true. "Both together (forbidden)" holds only without the mark;
- header names in both spellings, as `isRefundable` has them.

**S3. Places the brief doesn't name:**
- **What a failed read means:** the `catch` around `destructionSet` in all three reserves (single open, `reserveConsuming`, `reserveBatch`); the bare `github.identity` in the same three (1761, 2134, 2680), which throws GitHub's own error without "Nothing was reserved"; `abort`'s `halt` and `once` (6035); the look after a failed DELETE (4222). With (a) they stay as they are, but the list should say so.
- **Why it failed:** `MarkerKeeper.fail` (`marker.ts` 248: 401, 403 or 429 is "blocked", so a rate limit counts as blocked); `branchProtection` (`github.ts` 1203: any 403 is "unknown", a limit too).
- **Is it gone:** three places trust a 404 by name alone: `goneByEarlierDelete`'s callers (2151, 7568) and `goneText` in `sendDelete` (4070, 4087). They only refuse, so no harm; name them as staying.
- `repoDelete` has **seven** `readOrRefuse` calls, not six: 7946, 7980, 7989, 8003, 8015, 8038, 8054.

Complete by my count: the seven approval callers of `readForOpen`, the eight of `ownerListHas`, the five of `destructionGrown`, `packagesLeftOut` at both uses.

**S4. `whereIs`.**
- The text says it also returns the raw `list`; the type doesn't have it.
- "Every caller has read the name already" isn't true after a DELETE that succeeded (4242): there nobody has. `undefined` then means both "404" and "not read". Give it `{ name: "free" }` or `"notread"`, or let that place use `ownerList`, which is what it asks.
- Say whether names are compared without regard to case. Today they are, everywhere.

**S5. `readNow` with a limit.** The read gets no signal, so after the limit the request goes on, and its late failure is an unhandled rejection. Use `read: (signal: AbortSignal) => Promise<T>` from the start, and catch the loser. publish's ten seconds and 385's copies need it, and changing the signature later touches every caller.

**S6. A waiting approval keeps the session alive.** `sessionLiveUntil` counts a pending delete or ack. With (b) that also holds after failed reads. It ends with the reservation, so I would accept it, but the brief should say it, with a row.

## Will the later rows fit?

| Row | Fits? |
| --- | --- |
| settle | `stillApproved`: yes, with a fact of its own. It is also asked in `openConsume`, on the chain read there; the brief should leave that place open. `approvedChange`: yes for halts and waives |
| publish | Needs S5, and `equal` for a digest. `Approved.set` is required and publish has none: make every fact optional |
| private-first | Needs M3's fact on public. `approvedChange`: yes |
| 390 | Needs M1. Also: `changed` has to say **which** field grew, as packages alone drop the item without a halt. `what: "set"` isn't enough; `names` is only optional |
| 385 no. 4 | `digestOf`, blocks: yes. `unread` needs the reason (`limit` until when, `forbidden`), and `Still` carries only a text |
| 385 no. 5 | `differences` returns names only. It needs the reason for each unread row, and "not available here" as a value of its own, not as `undefined` |

So `Approved` should be `{ kind, facts: Partial<Facts> }`, and `Still` should carry `Unread` and the names that changed. Then later rows add an entry and don't change a signature.

## Checked and fine

- **`approvedChange` saving the whole chain:** the same result today. `advance` changes only the phase, and both chains come from the same state in the same section.
- **`isRateLimit` and `isForbidden`:** equal to today in the cases I went through, given S2's first point.
- **The other callers of `readForOpen`:** all pass an action's name, never a reservation's id, so their void does nothing today.
- **`check` running twice:** the reads are the same values both times, so `unread` can't appear for the first time after the code.
- **Second try:** each call reads everything again from the start, in all four calls and at a draw. Nothing from the failed try is kept. The approval's own time, connection, session name and token are checked each time, so apart from M1 and M3 it can't be used for more than it said.
- **3.2:** more than 1,000 repos, and a complete list without the id, still drop and halt.
- **base-test-lines.md:** the six tests fit (b). M1 may touch none of them, as none has growth and an unknown field together; I looked only at the lines shown there.

# Second look: the corrected base-brief.md (above all b1)

By reading only, against 517 `e352053f`. Only the changes were checked.

**Verdict:** M1 to M5 and S1 to S6 are taken in, and `said` is the right idea: one function prints and compares. Two must-fixes in it, both small.

## Must fix

**N1. "A seen change always wins over unread" doesn't hold for `said`.** It holds inside `stillApproved` and for facts asked one by one. But `said` is asked last, "after every check", and a failed read ends the call before that. *Example:* a first open, private at the reserve. At the code the broker reads "public", then the destruction set fails with 502. With (b2) the approval stays, although the change was seen. If the repo is private again at the next try, the code counts.
- Nothing is approved wrongly, because the text is true again by then. But the brief promises the opposite, and M1 was decided by the same rule.
- Fix: before a call ends as `unread`, ask `said` for the lines whose inputs are already there (`abort` needs only the identity; `locks` and `waits` only the chain). A difference there voids. The better-worded refusals still come first when everything could be read. If that isn't wanted, the brief has to say that `said` is the exception, and why.
- Row for (b2): public in between and a failed destruction set, in `session_open` and `batch_approve`: voids.

**N2. `equal` voids when a person does what the text tells them.** `pullsLine` says "Merge or close them first", and `publicNote` says "only after you make it private". Whoever does that while the approval waits gets it voided, with a pause and a new text. At a batch's opening draw it is worse: a repo made private in between is dropped from the list. After private-first (row 12) the broker makes that switch itself. A draw that is repeated after it, or a further session on the now private repo, must not trip over our own step.
- The brief already lets a count that falls pass. These are the same case.
- Fix: `pulls` and `abort` are `atMost`: fewer open pull requests passes, and public to private passes. A newly open one, private to public, and "public" to "public fork" void. So `said` needs the few facts behind those two lines (the open numbers; private, fork), not only the sentence. Row 4 ("opened or closed") changes with it.

## Should fix

- **N3. Lines that only one side has.** The brief doesn't say what happens. Save every line, an empty one as `""`. Not in the saved `said`: not compared (saved before that line existed). Not there now: `unread`.
- **N4. New wording in an update.** `said` holds sentences, so an update that changes a word voids a waiting approval (harmless, once), but also **drops the ready items of a running batch approval**, which can be hours old. Compare the facts behind a line, or say in the brief that an update ends them. N2's fix solves it for `abort`, the only line compared at a draw.
- **N5. The phase in the first line of a further session** (`now at "…"`) is printed by `reserveResult`, not by `furtherSessionText`. `open` and `snapshotted` can give the same sentences, so "any change of phase voids" isn't quite true. Put the phase into `stands`.
- **N6. `waitsFor` answers "none" when the state can't be read** (5199). With `said`, that looks like a change or, at the reserve, hides the line. It should take the chain the caller already has.
- **N7. The reason for not comparing "Discussions is off" covers one direction.** Switched **off** after the reserve, old discussions stop being counted, and the approval never said they may be hidden. `hidden.discussions` new since the approval should count as growth, like the hidden forks.

## The questions

| Question | Answer |
| --- | --- |
| Does the approval say anything else that isn't compared, without a reason? | Only N5 and N7. The rest is compared or listed with a reason |
| Can something harmless void it again and again? | No counter or clock that moves by itself found. The only time in the texts is the fixed end of a batch approval, and that changes a text once. The npm note is a fixed sentence. `stands` changes with every issue the running session moves, so an approval for a further session never gets through while that session works. The agent controls that; the refusal should say "let the running session stop first" |
| Our own step | The reserve's own save (npm, the open move it looked up) comes before the text or doesn't touch a line. After row 12: N2 |
| Does a void use up the one retry of a delete? | No. It is counted when the DELETE is recorded (4148), not at the reserve. The comment in `repo_delete` that says otherwise is out of date |
| Saved by an older version, without `said` | Fine: not compared, as today, and the rest still is. Row 1 of (b1) guards against a reserve that forgets it. See N3 for a `said` that has only some lines |

# Third look: `covers`, "less keeps it", reading on

By reading only. **Verdict: the rule is accepted, N1 and N2 are solved. Two corrections before it is built.**

## Must fix

**C1. `stands.can`, as a plain list, contradicts its own row.** If the batch approval that covers the delete ends, "recreate" becomes "recreate, after the delete's own code". In a list compared with `atMost` that is a member the approved list lacks, so it voids. Row 4 says it goes through. The other way round ("no longer waits") must void.
- Fix: write the greater right as the extra member. `recreate` is always there, and `recreate without another code` is added only where that is so. Then less is always fewer members, and `covers` needs no exception.

**C2. Reading on has no limit for a GitHub that doesn't answer.** It stops after `limit` and `token`, but not after `noanswer`. A read may take 10 seconds (`request-limit.ts`), a destruction set is many reads, and a batch has 25 repos by default, up to 50. A `batch_approve` during an outage could run longer than the approval lives, and the caller gives up long before.
- Fix: after two reads in a row with `noanswer`, no more requests with that credential, as after `limit`. Also a time limit for all reading after the first failure, for example 20 seconds. What was read by then is compared. A row for it.
- Say also that **`lookBeforeDelete` isn't called after a failed read.** It isn't only a read: it settles moves and saves the chain. "Records nothing" means that, but the call is in the middle of the reads.

## Should fix

- **"All already rebuilt" / "3 of them already rebuilt" has no fact.** Add the rebuilt issues to `stands` as a list, `atMost`. Row 5 of (b1) would find it only if a test has such a pair.
- **`hidden.discussions` "unknown" isn't "off".** Known at the reserve and unknown now is `unread`, not a change; otherwise one incomplete answer voids. Only "off" voids.

## Every line's direction

| Line | Right? |
| --- | --- |
| `abort`, `npm`, `pulls`, `waits`, `locks` | Yes. Public to public fork and back void, because the members differ |
| `stands.state` (`equal`), `holding`, `returned`, `until` | Yes |
| `stands.can` | With C1 |
| `stands.notes` | Yes. They are counts, and the text gives only the counts |

## Can "less" hide something different?

- **Another pull request at the same count: no.** The open ones are compared by number.
- **Another secret, fork, release, deploy key, package or advisory at the same count: no.** They are compared by name or id, as today.
- **Discussions, projects, release files and artifacts: yes, as today.** They have only a count, so one deleted and one new pass. The text gives only the count too. Name it under "not compared, on purpose".
- **A merged pull request** changes the code of the old repo. The approval stays, as the text asks; that the agent's copy of the code may then be old isn't this row's question, but row 37's.
