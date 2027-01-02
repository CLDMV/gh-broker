# #397 part D, last two points: review of b36e5751785a279699d59557d3c3700be8f81cef

Base f05c48e337f140af77915bf8082c43e32e749482, rows 36571f2. By reading only; nothing was run.

**Verdict: not accepted yet, three must-fixes.** Nothing gets past owner rule A or B. No foreign issue is adopted in any ordinary case (S1, S2 are the far-fetched ones).

## Must-fix

**M1. One failed read halts the walk for good, although the issue is ours.** `cameBackAs` turns every error into "no", and "no" becomes a `foreign` halt. So a 502, a rate limit, a timeout or a holding id that isn't resolved yet, in the one call after a lost answer, needs root. Root's only way for that halt is `resume --accept-shift`, and that makes it worse:

1. #1 is home at number 1 under a new id. The lookup gets a 502, and the chain halts.
2. `--accept-shift` records our own issue as foreign, with offset 1 and next number 2. Its record stays `in-holding`.
3. `issue_transfer_back` for #1 finds number 2 empty and the old node gone, sends the transfer, gets "not found" and a refund, on every further call.
4. What is left is `issue_rebuild` (a second copy beside the first), or `retire`.

Before this change a new id always halted, so it isn't worse than today, but it is the case this part is for. Fix: a read that fails refuses, saves nothing and says to run the action again. Only a complete lookup that says no halts. The same goes for an unsettled `pending:` record of another chain, which can be settled: refuse and name it. The row "can't be listed" then expects a refusal without a halt. The older foreign-halt rows have records without a creation time, so they never reach the lookup and stay as they are.

**M2. The number of requests isn't bounded.** The listing is (20 pages). The loop over `heldAt` is not: one unpaced node read for every issue in holding of that second, over all chains. A repo whose issues were imported in bulk can have hundreds, and it hits the rate limit in just that case, which with M1 means a halt. Fix: list the holding repo once for that second (`issuesAt` with the holding id, 20 pages at most) and require the records' nodes in it. Records without a time that aren't in it: read by node, up to a small fixed number; more than that is unclear.

**M3. The builder's point is true, and it belongs here.** After a transfer lands on another number, the halt keeps the old id (`nodeId: sourceNodeId`), the answer's new id is dropped, and `resume --accept-shift` writes the record without `landedNode`. Then:

- `relink pin` uses the old id and fails. That is so today.
- New with this change: the issue's present id is on no record, so for the next lost answer of the same second it is a second candidate, and the walk halts wrongly.

It is the same promise as the commit's first half ("record the id an issue came back under"), so not its own issue. Fix: a `landedNode` on the `shift` halt, parser and writer in one commit, and `resume` copies it into the record. One row: shift, resume, then `pin` uses the new id.

## Small, none blocks

- **S1. The history isn't checked for a third repo,** as 7B does. An issue that shows a known repo other than the chain's old one, its new one and holding isn't ours. A hidden source is normal here, because the old repo is deleted, so 7B's refusal for a hidden source can't be taken over as it is.
- **S2. Records without a time are missed by `heldAt`,** so such an issue, moved into the new repo by hand, could be taken for the lost one. See the rebase note.
- **S3. An issue transferred back by an earlier version under a new id** has no `landedNode` and is a second candidate for its second. It halts, which is the safe side, and only for a scrub that was in its walk during the upgrade.
- **S4. The red stage in `run.sh` only wants a non-zero exit.** It doesn't check that the failures are assertions or how many rows pass on the old code. The halting rows pass there as guards, and nothing lists them.
- **S5.** Outside this change: a lost answer whose issue landed on another number has no lookup at all, as the expected number is empty. The next call then meets step 3 above. Its own issue.

## The questions

1. **Readers.** Only `relink pin` uses the id; the other `relink` fields, comments and `issue_edit` use the landed number. `resolve`, `retire` and `holding_delete` work on records that are still in holding, keyed by the holding id, which is right. Rebuilt issues still come from `rebuilt`.
2. **Adoption.** Needs the old id not leading to another issue, exactly one unrecorded issue of the second from holding, no unsettled record of the second, and all other recorded ones still in holding. Ours can be missed: M1, M2, M3, S3.
3. See M3.
4. **Shared.** `theTransferred`, `recordedNodes` and `pendingAt` are used, no second copy of "ours". `heldAt` is a second place that counts by second.
5. See M1 and M2. A failed or incomplete read never adopts.
6. **Files.** The nine mutants' expressions each match their line and hit a row. `head.sum` (over `src`) and `src.patch` match. No new cast or `!` in `src`. No existing test changed, and I found none that should go red. Both commits signed and neutral.

## For the rebase onto 7B

In `recordsAt`, replace the creation-time filter with `mayBeOf(m, second)`, and drop `landedNodes`, because 7B's `recordedNodes` already contains every `landedNode`.

---

# Second round, 274f70811f135a2350c7a75c824ab5522fd35c5c (rows 00a46b1, base a0a2119)

**Verdict: not accepted yet, two must-fixes.** By reading only. The first round's three are done as asked: a failed read refuses without a halt and the next call looks again, one listing of holding replaces the reads, and the shift halt carries the new id. Nothing gets past owner rule A or B.

## Must-fix

**M1. Records of an earlier scrub count as rivals, so a second scrub of the same repo halts wrongly on every lost answer.** `pendingAt` and `heldAt` look at every chain of every scrub. Sequence, all with this version:

1. Scrub A of `example-org/repo` is retired with `--strand`. The issues are moved back by hand, as `retire` prints. A's records stay `in-holding`, or `pending:`, under the old ids.
2. Scrub B on the same repo moves the same issues out. They keep their creation time, so A's record of an issue is always of the same second as B's.
3. B's transfer back of #1 lands without an answer, under a new id. The listing finds exactly that issue.
4. A's record of the same issue isn't in the holding listing, and its node is gone. The lookup says no, and the walk halts as `foreign`. `--accept-shift` then leads into the loop described in the first round.

With more than ten such records it refuses at the cap instead, on every call. So ordinary records do reach the cap, not only an old state file.

Fix: count only the chains of this chain's own scrub. A scrub can take the lock only while the holding repo has no issue (checked in the open, `src/scrub/service.ts:3196` and `4180`), so nothing an earlier scrub had there can have come out of holding into this repo. In code: hand both functions a state that has only this scrub. `recordedNodes` stays over all scrubs. One row: the sequence above.

**M2. An unclear result has no named way on.** Once the listing has shown the issue came from holding and is the only one that fits, it is one of the scrub's issues, never a squatter. So none of what follows should halt as `foreign`, because the command that halt names (`--accept-shift`) books our own issue as foreign, and every later `issue_transfer_back` ends in "not found", refunded. Three places:

- an unsettled record on an ended chain of this scrub (`return false` after the loop): `resolve` doesn't take it, and nothing says so;
- a record whose issue is no longer in holding;
- more than ten reads: refuses, names nothing, and gives the same answer each time.

Fix: all three refuse, record nothing and end with `retireWay(chain)`, which exists. The two rows that expect a halt there change with it; both are this PR's own.

## The cap

Keep it at ten and add no batched query. With M1, a record that holds a time and isn't listed needs no read: its issue isn't in holding, which is M2's second case. Only records without a time are left to read. This version never writes one: the transfer out always records the time, the adoption keeps it, and `resolve --adopted` refuses without it. So only a state file from an earlier version in the middle of a scrub can pass ten, and a new reader isn't worth it for that. M2's command is enough.

## The other questions

- **Unsettled record of an ended chain:** no named way out today, see M2. Of an earlier scrub: doesn't count any more with M1.
- **S1, a third repo in the history: take it.** It is one line on the issue found (every known id must be the old repo, the new one or holding, else `false`), and with M1 it is what keeps out an issue of an earlier scrub that a person moved here from another repo. Without it "never a foreign issue" isn't strictly true. A hidden source stays allowed, since the old repo is deleted.
- **`--accept-shift`:** the new id comes only from the halt, and the halt only from the transfer's own answer. The command takes no id. The parser refuses one that isn't a string, and older files load.
- **Rows and files:** 12 mutants, each matches its line and hits a row. `head.sum` and `src.patch` (from a0a2119) match. No new cast or `!` in `src`. No existing test changed, and I found none that should go red. The foreign-halt rows in `scrub-walk` have no creation time and don't reach the lookup. Commits signed and neutral.

## Small

- GitHub's error text in "couldn't be read (…)" is raw; `escapeText` as in 7A.
- `holdingName()` throws a refusal labelled `holding_delete` when the name isn't resolved, so the log would name the wrong action.

---

# Third round, a881e52588d12ba523d96765946f0b484efa1704 (rows e01bdac8650f5cff82f9820df4671cb33baae0b8, on d99bb05b9118e16d56eecdee241f60e26f98dc36)

**Verdict: accepted, no must-fix.** By reading only. Nothing gets past owner rule A or B. M1, M2 and S1 are done as asked: the counts go through `rivalChains`, the three unclear results refuse without a halt and name `retire`, and an issue with a third repo in its history isn't taken. GitHub's error text is escaped now.

## "Has a time, isn't listed: refused without a read"

**Right.** The listing is complete for that second or it throws, and it is read again on every call. So a record that isn't in it isn't in holding, and a read can't say otherwise.

One case remains where a read could settle it: a person moved that other issue out of holding into another repo, and GitHub still finds it under the recorded id. Then it can't be the one at our number. The code refuses there, also for records without a time. That is the safe side, and little is lost: the walk needs that other issue back in holding anyway when its number comes. No change needed.

An issue that was deleted, or moved and given a new id, can't be told apart from ours by any read. Refusing for good is right there.

A repo retired and started again **in the same scrub** also ends here when its issues were moved by hand in between. That follows from the rule and is the safe side.

## Do the named ways work?

- `retire`: yes. It takes a chain at `created`, first prints the `--strand` number, and its steps list the issue without an answer among those that may be back already. It is a heavy way out, but the only one that needs no guess.
- `resolve <repo> <node>`: named only for a record of a chain that hasn't ended, which is what `resolve` takes. If it can't settle the record, it names `retire` itself.
- A failed read says to run it again, and the next call does look again.

## `holdingName()` and its label

**Leave it.** The lookup asks for the holding id first, and that id comes from the same config entry as the name. So the refusal can't be reached from here.

## Small, none blocks

- `run.sh`: the related files lack `tests/scrub-earlier-scrub.test.vitest.mts`, although this commit rewrites `pendingAt`, which it covers. Add it before the pod run.
- `run.sh`: the pattern of the mutant `failed-read-halts` matches three lines of `service.ts` and changes all three. A row hits the right one, but the pattern should match only that.

## Rows and files

18 mutants; apart from that one, each matches one line and hits a row. `head.sum` (over `src`) and `src.patch` (from d99bb05b) match. By grep there is no new cast or non-null assertion in `src`; `casts.mjs` and `existing-lines.sh` weren't run. No existing test file changed. Commits signed and neutral.
