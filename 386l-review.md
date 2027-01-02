# #386 step 7B review, 8b2879cbd21fbb1a9e4880ae2fb37edc4987785e

Base 8bb3dc0a1945a416f5fb590f3fc672736bf71413, rows d1a12eb. By reading only; nothing was run.

**Verdict: not accepted yet, one must-fix (M1).** Nothing gets past owner rule A or B, and nothing is sent or deleted wrongly. M1 records a missing issue as returned and can end the chain too early.

## Must-fix

**M1. A record without a creation time counts for every second in only one of three places.** The commit says "one without a time counts for every second". That holds for this chain's `returned` records (`may`), but not for:

- **the records of ended chains:** `ended.some(… same(m) && unplaced(m))`, and `same` is false without a time. Every chain aborted by an earlier version has exactly such records: `returned`, no time, no node;
- **this chain's own lost records:** one without a time is skipped, and isn't added to `records` for the others.

Sequence for the first:

1. An earlier version aborts chain A of `example-org/repo`. #5 and #6, created in the same second, come back as #31 and #32. Their records keep no time and no node.
2. After the upgrade, a new chain B on the same repo moves #31 out. #32 is still in the repo.
3. `abort` of B sends #31's issue back and gets no answer, and the issue is deleted (or it was deleted in holding).
4. The next `abort` doesn't find its node and lists the old repo. #32 is of that second, came from holding, shows no third repo, and is on no record.
5. A's record of #32 isn't counted, so it is one issue for one record. #31 is recorded as returned as #32, with #32's node, `manual.md` says so, and the chain ends `aborted`.

With a time on A's record the same case is refused correctly.

Fix: one function "may be of that second" (no time, or the same second), used in all three places. For ended chains, `c.oldId === chain.oldId` is enough and keeps an old file from blocking every other repo: an issue another repo's chain moved shows that repo in its history and is filtered out already. Two rows: an ended chain of this repo with a `returned` record without time and node; two lost records, one without a time, and one issue found.

An empty time belongs to the same fix. An earlier `resolve --adopted` wrote `createdAt: ""` for a record without one (`src/cli/scrub.ts:398` still can't tell the two apart). `secondOf("")` throws in the `while` loop outside the `try`, so `abort` ends in a raw "is not a time" on every call, with no reason per issue and no retire command. Treat it as no time.

## Small, none blocks

- **S1. The history isn't asked to name the old repo.** An issue filed directly in holding and moved into the old repo by hand has only holding in its history and counts as ours. Every one of ours went old repo to holding to old repo. Requiring `from` to include `chain.oldId` as well closes it, and if GitHub ever dropped the older event, the result would be "nothing recorded". Holding has to be empty at the start, so this is very unlikely.
- **S2. "so N is missing" can be untrue** when the count includes records without a time, which may be of another second. Say "may be missing" there. "2 is missing" is also wrong grammar.
- **S3.** In the new test file the comment "Records of an ended chain that only fill the list…" sits on `listing`, which it doesn't describe.

## The questions

1. **Foreign, recorded, twice, too early.** An issue on any chain's record, by key or `landedNode`, is left out. One that shows a third repo is left out. A hidden source refuses. Recording several together is right when all possible owners are counted: then equal numbers mean all are there. M1 is where they aren't. A key leaves `in-holding` and `retry` in the same save, so no issue is recorded twice; the ones recorded without a node are counted in the next listing of their second.
2. **Old files.** In this chain, records without a time only raise the count, so the result is "nothing recorded" plus the retire command. Exceptions: M1, and the empty time. The adoption (8B) and `resolve` (8C) search the holding repo, and an issue returned without a node is in the old repo, so these records change nothing there. `recordedNodes` now also has `landedNode`; both leave those out, which is right, since an issue that goes out again under its old id is found by its node first.
3. **Incomplete, failed, cut off:** the page cap, a missing cursor, a full transfer list, a GraphQL error and another repo at the name all throw, and nothing is recorded. If any other issue of the chain couldn't be read, the listing isn't asked at all.
4. **Decided once.** `couldBeFrom` is shared with `theTransferred`. The third-repo filter and the count belong only to this case. "Which second" uses `secondOf`; "may be of that second" is what M1 asks to put in one place.
5. **manual.md.** "issues back: #1, #2, now among #31, #32; which is which can't be told" is true, also when an earlier return without a node is among the numbers.
6. **Files.** 7 mutants, each old text once, titles match rows. One row passes on the old code and one is listed. `head.sum` and `src.patch` (from 8bb3dc0) match. No new cast or `!` in `src`. No existing test changed, and I found none that should go red. Both commits signed and neutral.

---

# Second round, a0a2119c57a7d4657816ed0c4a17e3fba236ecf1 (since 8b2879c)

**Verdict: accepted, no must-fix.** By reading only.

- **M1 is fixed.** `mayBeOf` is asked for the lost records, this chain's returned ones, ended chains of the same repo, and `pendingAt`. The only other comparison by second is in `resolve`, between a node and the record being resolved, and that is another question. An own lost record without a time is counted and recorded together with the others of the second when all fit.
- **Rows:** the upgrade case (a returned record without time or node on an ended chain), the same with an empty time, one of two lost without a time, an empty and an unreadable time of its own, another repo's ended chain.
- **`pendingAt`, new dead ends: none.** The search in the adoption asks every chain, so one pending record without a time, on any chain and ended ones too, now stops every adoption that needs the search. The way on:
  - `sudo gh-broker scrub resolve <chain> <record> --adopted <node>`. It counts only the repos in the issue's history, so another repo's record doesn't stop it.
  - If the record is of the same repo, `resolve` refuses and names `sudo gh-broker scrub retire <chain>`.
  - A pending record that has no time itself: `resolve --adopted` refuses and names `retire`, as before.
- **S1 (first round) not taken:** not needed. It takes an issue filed by hand in a holding repo that starts empty, moved by hand, in the same second.
- **Small:** the adoption's refusal "the issue found would fit … as well" doesn't name the node it found, and `--adopted` needs it. Naming it would save root the search. From 8B, can be its own issue.
- **Files:** 9 mutants, each old text once, titles match rows. Two rows pass on the old code and two are listed. `head.sum` and `src.patch` (from 8bb3dc0) match. No new cast. The changed lines are in this PR's own test file. Commits signed and neutral.
- **For 397e's builder:** in `recordsAt`, replace the creation-time filter with `mayBeOf(m, second)`, and drop `landedNodes`, because `recordedNodes` already contains them.

---

# Do an earlier scrub's records count wrongly here too? (7B a0a2119, 8B 6dd4819, 8C 5b14454)

**Yes, in `pendingAt` (8B, 8C) and in `abort`'s check of ended chains (7B). I missed it when I accepted them.** Always on the safe side: nothing wrong is recorded, and `retire` is named. But the lost answer can then never be settled, although it is clear. `recordedNodes` doesn't have the fault. By reading only.

An issue keeps its creation time, so the earlier scrub's record of an issue is always of the same second as the new record of the same issue. All of this needs a node id that changed in the transfer; an issue found by its old id never gets this far.

| Where | Repo retired once, scrubbed again, one lost answer |
|---|---|
| 7B `abort` | An earlier record without a known place (`in-holding` or `pending:` after `retire --strand`, or `returned` without a node): the listing isn't even asked. Refuses on every call, names `retire` |
| 8B adoption | Only an earlier `pending:` record is a rival. Refuses on every call, names `resolve` |
| 8C `resolve --adopted` | The same record. The issue's history names the repo, so it stays a rival. Refuses, names `retire` |
| `recordedNodes` | No fault. It only leaves out ids that are on record, and the old ids aren't in the listing. Stays over all scrubs |

## The rule

**A record counts only if its issue can have come out of holding, or gone into it, under this scrub's lock.** A scrub takes the lock only while holding has no issue (`service.ts:3196`, `4180`), so:

1. **Chains of the same scrub always count,** ended ones too: aborted, retired and started again. Their issues may still be in holding, or a person may have moved them since. `lock-clear` followed by a new open under the same scrub id is covered as well, on the safe side.
2. **Chains of an earlier scrub don't count,** with one exception.
3. **The exception is `abort`, while the chain is still `snapshotted`.** It searches the old repo, and an issue an earlier scrub returned there can still be lying in it, not yet moved out. That is the case behind my M1 (#32 returned by A, B has moved only #31), so those records have to count there. At `moved-out` the repo had no issue left (the phase is set only at a count of zero, `service.ts:5650`, `5742`), so nothing from an earlier scrub can be among the candidates, and they stop counting.

So `mayBeOf` stays as it is. It answers "which second". What is missing is "whose records".

In case 3 only `retire` leads on, as today. Moving the rest out first and then aborting again is no way on: `issue_transfer_out` would take the lost issue out again too, if it had landed in the old repo, and its first record would then never find it.

## Where it belongs

One function in `src/scrub/reservations.ts`, for example `rivalChains(state, chain, searched: "holding" | "old" | "new")`, returning the chains whose records count. Callers:

- `pendingAt`, and with it the adoption and `resolve`: `holding`;
- `abort`'s check of ended chains: `old`, still narrowed to `c.oldId === chain.oldId`;
- 397e's `heldAt` and `pendingAt`: `new`. This is the fix for its M1, so it doesn't need one of its own.

Best as its own commit on top of 386l, before 397e is rebased, since all three already use `pendingAt` there. `resolve` keeps its narrowing by the issue's history on top of it.

## Rows

- An earlier scrub, retired, with the same issue as `in-holding`, and `moved-out` now: `abort` records the lost one as returned.
- The same while `snapshotted`: refuses and names `retire`.
- An earlier scrub with a `pending:` record of that second: the adoption and `resolve --adopted` go through.
- The same record on a retired chain of the same scrub: both still refuse.

The existing row "an ended chain has such a record too" puts the ended chain into the same scrub, so it stays as it is.

---

# `rivalChains`: review of d99bb05b9118e16d56eecdee241f60e26f98dc36 (rows 853ef00, fix e637da0, on a0a2119)

**Verdict: accepted, no must-fix.** By reading only. Nothing gets past owner rule A or B.

1. **Does every count go through it?** Yes. `abort`'s check of ended chains asks with `old`. `pendingAt` asks with `holding`, and the adoption and `resolve --adopted` both use `pendingAt`. What is left counts only the chain's own records (`nextToReturn`, the count at the end of `inOldRepo`) or only leaves out ids that are on record (`recordedNodes`), which rightly stays over all scrubs.
2. **"The same scrub" in old files.** The id can't be missing. The parser refuses a scrub without a `scrubId`, and one whose id differs from the key it is stored under (`types.ts:984`, `1218`). Such a file doesn't load at all, before and after this change. Opening again under an id used before counts its old chains too, which is the safe side.
3. **The exception.** Right, and none is missing:
   - `open`: `abort` doesn't run there.
   - Halted before the first transfer: there are no records, and a halted chain runs no action.
   - Aborted or retired and started again in the same scrub: its chains count in both searches, in every phase.
   - `moved-out`: the old repo was empty once under this lock, and holding was empty at the start. So an earlier scrub's issue can only come back by way of a third repo, and the history filter keeps that one out.
4. **A foreign issue?** Not by any path of the broker's own. The search takes only an unrecorded issue in holding, of the record's second, whose history names this repo, and only if it is the single one. For an issue of an earlier scrub to be that one, a person has to move it into holding by hand during this scrub, and the chain's own issue has to be gone from holding as well. The earlier record used to block that by luck; without a record it was always open.

**Rows and files.** The rows reach the code, the real search included. Each of the 13 mutants' old texts occurs once and hits a row. `src.patch` (from a0a2119) and `head.sum` match. The five lines in `red-pass-ok.txt` are the five guards. By grep there is no new cast or non-null assertion. I didn't run `casts.mjs` or `existing-lines.sh`; what the second reports I checked with git: the only changed test file, `scrub-abort-listing`, isn't on `origin/next` as this checkout has it, so no existing line needs a yes. Commits signed and neutral.
