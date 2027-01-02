# #385 pull request 3: second review

Head `1664a7d44c131bad7cfecb19d0f948ea22560586`, six signed commits since `d5779a7bc753a6a84ec6174a0356483f088f82f6`. By reading only; no test was run.

**Accepted. No must-fix.** Before the merge: green CI on this head, and the owner's yes to the two test lines.

## To do, small

1. **Together with `fix/scrub-texts`, fault 3 comes back for discussions.** There (`0bcbd54`) the highest number also counts the newest discussion. The retake here raises `maxNumber` only from issues and pull requests (`src/scrub/reservations.ts:463`). Case: a discussion gets 41 after the open, the retake keeps 40, and the delete is refused after the code is used, every time. In this branch alone it can't happen. Whichever merges second should have the retake also read `maxIssueNumber` and take the larger value.
2. **The pod run leaves out the suites closest to `sendDelete`,** which now also saves the list: `scrub-delete`, `scrub-delete-send`, `scrub-approval`, `scrub-action-table`, `scrub-advance-open`. Run them, or wait for CI.
3. **The time limit per page covers only the new list.** `allIssues` (`src/scrub/github.ts:478`) walks the same rows with one 10 s limit for all pages, at the reserve, before the code and once after it. With several thousand pull requests it can still refuse. It did so before this pull request, so it's an issue of its own.
4. `src/scrub/types.ts:135`: the comment on `PullState` stayed behind without its type. Move it to `src/core/verbs/scrub/snapshot.ts:50`.

## The seven questions

1. **Faults 1 to 3: closed.**
   - A new or adopted notice is closed by its own number, without the node read. An adoption keeps the node id its check read.
   - The list read just before the code (or the draw) is saved with `attempted`, so "merged" is current. A merge in the seconds after that read is still missed.
   - Every way of taking a snapshot goes through `withSnapshot`, which raises `maxNumber` and never lowers it. Raising it hides nothing: a number above it is still refused before the DELETE is sent, and a pull request below it that the snapshot lacks is refused by the list check. A number that is neither gets a plain placeholder, as before.
2. **One list: same answer.** The issues list contains every pull request, with `merged_at`, and the snapshot already read it. Hidden ones make the list shorter than GitHub's count, which refuses. Pull requests can't be transferred, and age plays no part. Many issues don't matter here: the reserve refuses while any issue is left, so the list then holds pull requests only.
3. **Refund: right.** Only an answer that proves nothing was written gives back the one operation this call spent. A lost answer, a server error and a plain 403 don't. Refused repeats can go on without end, but they write nothing, and each waits for its write slot. The create's operation is never given back for a refused close.
4. **Session length: matches the approval.** A single open stores the length it shows and uses that one. A batch shows an estimate and works it out again at the draw, with the same number of notices; only the share of the hourly cap can change it, as before.
5. **Gone: only on proof.** The node is in another repo, or the number answers 410 or holds another issue. A 404, or the same issue at the number, refuses and spends nothing.
6. **Folding: old behaviour unchanged** for `issueRows`, `pullsIn` and `standIn`. Plain placeholders keep their second read on purpose; `fix/scrub-texts` changes that, so expect a small conflict in the adoption.
7. **Checks.** `existing-lines.sh` lists exactly the two lines, both only add `optional`. `head.sum`, `src.patch` and `round.patch` match the commits, `casts.mjs` is clean, and each of the 23 mutants changes exactly one line. The second red stage names the five rows it wants to fail. The docs say what the code does.

---

# First review, `d5779a7bc753a6a84ec6174a0356483f088f82f6` (its faults are fixed)

Head `d5779a7bc753a6a84ec6174a0356483f088f82f6`, two signed commits on `d99bb05b9118e16d56eecdee241f60e26f98dc36`. Reviewed by reading only; no test was run.

**Not accepted yet: three faults to fix.** None deletes a notice or an issue. No hole in released code found.

## Must fix

### 1. A notice that can't be seen for a moment is recorded as closed, for good
`src/scrub/service.ts:9657-9689` (`noticeClose`), `9561` (adoption)

`noticeClose` reads the notice by node id and takes "no such node" as gone: it records `closed: true`. `readIssueNode` (`src/scrub/github.ts`, comment above it) says itself that this answer also means "the token can't see it".

- **Case A:** the notice for 12 is created, and the read right after it comes from a copy of GitHub's data that doesn't have it yet. The answer is `NOT_FOUND`. The broker writes `closed: true`, the walk completes, `finish` passes. The notice stays open and no call closes it any more.
- **Case B:** an adoption whose second `issueAt` finds nothing stores the node id `""`. If GitHub answers `NOT_FOUND` for that id, the result is the same, and the real node id is lost, so `placeholder_delete` and later parts don't know the notice either. If it answers with another error, every later call refuses and the walk is stuck.

**Fix:**
- In the call that made or adopted the notice, close it by the number just returned, without the node read.
- In an adoption, take the node id from the pre-check's own read; without one, refuse and record nothing.
- In a later call, "no such node" counts as gone only when the number confirms it (`issueAt` answers 410, or another issue is there, or the node is in another repo). Otherwise refuse, nothing spent. This needs the landed number stored with the notice.
- Rows: node read `undefined` right after the create; `undefined` later while the issue is still at its number; adoption with an empty second read.

### 2. The notice leaves out "merged" for exactly the pull requests the approval tells the owner to merge
`src/scrub/reservations.ts:437-448` (`pullListRefusal`), `src/scrub/service.ts:9593`

The approval says "Do first: pull request 7 still open. Merge or close them first." The owner merges 7, and the delete is reserved again. The check compares numbers only, 7 is on the snapshot, so it passes. The notice is written from the snapshot, which still says `open`: "This number belonged to a pull request." The fact that it was merged is gone with the repo.

**Fix:** save the list read at the delete's last check over `snapshot.pulls`, in the same save that records `attempted`, single and batch. Keep numbers only the snapshot has. Row: open in the snapshot, merged at the delete, the notice says "merged".

### 3. A pull request opened after the session's open: the refusal's advice costs a code each time and never works
`src/scrub/reservations.ts:447`, `src/scrub/service.ts:3368` (`sendDelete`), `5574-5587` (`settings_snapshot`)

The new refusal says "take settings_snapshot again, then reserve again". The retake updates the list but not `chain.maxNumber`, which is set at the first open and otherwise only raised by a moved-out issue.

**Case:** highest number 40 at the open, then pull request 41 is opened. Reserve refuses, the agent retakes the snapshot, reserve passes, the owner gives the code. Then `sendDelete` finds 41 > 40 and refuses "highest number grew", after the code is used (or the batch item is drawn). A new try ends the same way, and a continuation doesn't read the number again. Only an abort helps.

The last check itself is right: it's what stops a number from being lost when a pull request is opened after the list was read.

**Fix:** the retake raises `maxNumber` to the highest number it listed, issues and pull requests, never lowers it. Row: 41 opened, retake, delete goes through, the walk makes a notice on 41.

## Should fix

4. **Time limit on long lists.** `src/scrub/github.ts:482-487`. There is no page cap, good. But one 10 s limit (`GH_BROKER_SCRUB_TIMEOUT_MS`) covers the whole list, read twice. 1,000 pull requests are at least 20 requests with large rows, so the delete may refuse every time (nothing is lost or spent). The snapshot already gets the same facts from `/issues`. Give each page its own limit, or use one shared read; that would also leave one place that lists pull requests, not two.
5. **Session length.** `src/scrub/reservations.ts:229` counts one write per operation; a notice makes two (create and close). With many pull requests the session is planned too short and needs a continuation. Count two, or say it in the docs. The comment at `service.ts:9527` ("one upstream write per call") is wrong too.
6. **`src/scrub/phases.ts:169`:** `placeholder_create` can now lead to `walked`; `leadsTo` is still empty.
7. **manual.md at `finish`** (`service.ts:8764`) counts notices that are gone as "hold a notice issue". Leave them out.
8. **A close GitHub plainly refused** isn't refunded, unlike other writes. Repeats use up `placeholders`.
9. **Misplaced comments:** the one for `oldSnapshot` now stands above `readPulls` (`service.ts:5018`), the one for `ChainSnapshot` above `PullState` (`types.ts:134`). The text above `walkComplete` doesn't mention notices.

## The seven questions

1. **Deleted, miscounted or mistaken?** No. `placeholder_delete` refuses a notice, abort never meets one, a restart drops them with the gone repo. Adoption needs the chain's own `pull` marker, the scrub login and the time, so neither a foreign issue nor a plain placeholder passes. Accept-shift puts it among the notices. A retry without `kind` is refused. Old chains past the delete go on with plain placeholders; at `moved-out` they need a new snapshot. Exception: the lost node id in fault 1.
2. **Numbers lost?** Not found. Failed, short and unknown lists refuse before the code. A number new to the list refuses before it too; one opened after the last list is caught after the code, with nothing deleted. See 3 and 4.
3. **Words of the old pull request?** None. Only number and state are stored, and the texts are fixed. "Merged" comes from `merged_at`, but can be out of date (fault 2).
4. **Deviations:** waiting for closed notices, and closing an open one first: right. Settling a gone one with a manual.md line is right only when it's proven gone (fault 1). A number whose notice was really deleted stays used, and manual.md says so.
5. **Budget:** one `placeholders` operation per notice, one per repeat, and a continuation can add more. The approval gives the count, says the texts don't come back, names the open ones, and says plainly "the broker can't check that".
6. **One decision each?** Yes for `numberKind`, `walkBound`, `openNotices` and `recordStandIn`. I compared the removed lines: plain placeholders behave as before.
7. **The two test lines:** needed. The suite wants every declared argument listed as sent, so `pulls` (line 85) and `kind` (line 177) must be added as `optional`. They are not in this commit, so that suite is expected to fail until the owner agrees.

## File checks

- `head.sum` and `src.patch` match the commit; `casts.mjs` clean; `existing-lines.sh` lists no changed line in an existing test.
- Each of the 13 mutants changes exactly one line. Whether they are killed is for the pod run to show.
- No camelCase in the new public names (`pulls`, `saved`, `kind`, `notice`, `closed`, `gone`, `next`). `src/core/verbs/scrub/snapshot.ts:48` imports a type from `src/scrub/types.ts`. The boundary suite ignores type imports, so it should pass, but no other core file does this; define `PullState` in core and import it from there.
