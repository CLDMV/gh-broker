# Review 3, final head: `7cdac01effef5b17c6b810ff58e58d53ce7c4044` (one commit since `263bce4`)

**Accepted, nothing open that blocks.** By reading; no test was run.

- **The sentence is right in every phase.** Before the delete it shows when the stops couldn't be read. After the delete nothing is read, so there is no `gap` and no sentence. After the recreate the repo at the name has another id, so there is none either, and none is needed. A first open and a delete never get that far, because they refuse.
- It names all three things even when only one couldn't be read. The exact reason is in `detail.destructionSet.gap`. Fine as it is.
- **The row** reaches the sentence and fails by assertion without it. No row holds "not after the recreate"; optional.
- **Docs** are true. The commit is signed, `fix:`, without attribution.
- **Pod files:** `head.sum` and both patches match, all six mutants still change exactly one line each, and the second red stage now looks only at `FAIL` lines.
- **The two reads** from review 2 were done meanwhile on ordinary public repos, with the expected answers, as the coordinator reports (I haven't seen the output). Still to try, if that wasn't part of it: an empty repo, a private one, and a draft release, with the scrub token.

---

# Review 2: `263bce49b35600fe3bd9dcc848de58ef8916bf54` (since `9adfc9a`)

**Accepted, no must-fix.** By reading; no test was run. The first review follows below, for `9adfc9a`.

## Before the release: two reads to try

If GitHub answers differently from what the code assumes, **every repo it does that for is refused for good**, at the first open and at the delete. A chain already under way can still get a session and abort. The user would see one of these:

- `The object format of example-org/repo could not be read (404). Nothing was reserved.`
- `Release v1.0.0 of example-org/repo has no immutable mark. Nothing was reserved.`

Both reads only read. Use the scrub token, and no `X-GitHub-Api-Version` header, because the broker sends none.

**Read 1, the object format:** once for an empty private repo (no commit) and once for an old, ordinary repo.

```bash
curl -sS -w '\n%{http_code}\n' -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/OWNER/REPO/hash-algorithm
```

Expected for both: status `200` and `{"hash_algorithm":"sha1"}`. Anything else (403, 404, 409, another word) refuses that repo.

**Read 2, the release list:** for an old repo with releases from before immutable releases existed (before 2025), if possible also with a draft; and for the empty repo.

```bash
curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/OWNER/REPO/releases?per_page=100" \
  | jq -c '.[] | {tag_name, draft, immutable, has: has("immutable")}'
```

Expected: every line has `"has":true` and `"immutable":false`, the draft too. The empty repo prints nothing, because its list is `[]`. A line with `"has":false` or `"immutable":null` refuses that repo.

If one of them comes out differently, don't quietly read it as "none". That answer needs its own rule, with GitHub's documentation or the try as the reason.

**Read on 2026-12-25, anonymously, two ordinary public repos:** `hash-algorithm` gives 200 and `sha1`; 200 releases, some from 2018, all have `immutable: false`. Still open: an empty repo, and a draft.

## The questions

1. **Both must-fixes are gone.**

   | Use | Stops can't be read | Code spent |
   | --- | --- | --- |
   | `repo_delete` | Refused, the reservation stays pending | No |
   | Delete draw and open draw | Refused, the item stays ready, no halt | No code in a draw |
   | `session_open` (first), `batch_approve` | Refused, the reservation is void | No |
   | Reserve of a first open or a delete, single or batch | Refused, with the reason | – |

   - The third row still voids. That is what every failed read does there, and the docs say it. No code is used, but the reservation must be made again.
   - **No delete with unreadable stops:** `readForUse` throws when the stops are missing. Its one exception is a set in which something else is unknown too (the release list, say), and each caller refuses that right after. As before, such a set halts at a draw; that isn't new.
   - **SHA-256 with an old chain** is refused at the delete's reserve, single and batch. There is no way around it: the continuation doesn't write to the chain's record, so the chain stays "not looked at". A batch delete for a repo without a chain isn't judged for the format, but it can't run before a first open, and that refuses.
2. **A delete in a continued session always has its own reading.** It needs either a delete reservation or a ready batch item. Both were judged when they were reserved, and the use compares the live tags with the ones in that approval. A batch item from before the continuation is dropped and its chain halted when a new tag has appeared since. That is right, because it is real growth. Items approved under the old version end with the restart.
3. **The right set each time.** The delete's text lists all live tags from its own reading. Its reserve asks for `accept` only for tags the chain's open didn't have. The use compares with the delete's own reservation, which holds the accepted ones.
4. **Rows:** they reach the code. On `9adfc9a` the rows for both must-fixes fail by assertion. "Still gets the further session" passes there too, for SHA-256, and is meant as a guard.
5. **Mutants:** six, each changes exactly one line, and I expect each to be caught.
6. **Pod files:** `head.sum`, `src.patch` and `round.patch` match the commits. The list is the 20 files proposed.
7. **Existing lines:** the same 14 added, none changed. `casts.mjs` is clean.
8. **Docs and commits:** true and plain. Signed, `test:` and `fix:`, `Refs #385`, no attribution, no private names.

## Small points, none blocks

- **A continuation with unreadable stops says nothing about it in its text.** `destructionSummary` (`reservations.ts` 452) prints tags or nothing, so "couldn't be read" looks like "none". Only `detail` has the reason (`gap`). Nothing can be deleted by it. One more entry in its "Not yet read" list settles it: `tags of immutable releases`, when the repo was read and `stops` is missing. If that touches existing lines, leave it for the pull request with the list.
- **`run.sh`, second red stage:** it looks for the two group names anywhere in the log. The log also names tests that pass, whenever they print a warning. Look only at lines with `FAIL`: `grep -a FAIL tmp/pod/red2.log | grep -qF "$row"`.
- **A release without a tag and without the mark** gives "Release  of …", with a gap. Cosmetic.

---

# Review: #385 pull request 1, "Part 0, stops"

Commit `9adfc9aa5ace59a75b78eed761fe149f4267e680` on `93daa390de0c478cde0311b6e31e1e5b40942a98`. By reading only; nothing was run except the two check scripts and the six mutants' `sed` lines on a scratch copy.

**Not accepted yet: two must-fixes.** The base idea holds: every new reserve, single and batch, reads the stops, names the tags in the approval text, and every use of a code compares them again.

## Must fix

### 1. One failed `hash-algorithm` request ends an approval, and in a batch halts the chain

- `src/core/verbs/scrub/destruction.ts`, `readStops`, the `catch { return undefined; }`; `src/scrub/reservations.ts` line 311; used in `src/scrub/service.ts` 2231, 2820, 3910, 5855, 6092.
- **What happens:** every other failed request in the destruction read throws. The callers turn that into "nothing was spent, the reservation is still pending" (`repo_delete`) or "the item stays ready, so draw it again" (`batch_draw`). This one is swallowed, so the set comes back without `stops`, and `destructionGrown` calls that growth.
- **Case A, batch delete:** 10 repos approved with one code. At the draw of repo 4, GitHub answers 502 to `GET …/hash-algorithm`. The draw goes to `bucket4`: "destruction set has grown since the reserve", the item is dropped, and the chain is halted `batch-refused`. Its issues are in the holding repo, and going on needs root. Nothing had grown.
- **Case B, `repo_delete`:** same 502. The reservation is voided with "the destruction set grew since the reserve — reserve again so the user sees the new set". The new set looks exactly like the old one. The user gives another code for nothing.
- **Case C:** `batch_approve` voids the whole list, `session_open` and `npm_ack` void their reservation, for the same reason.
- This also breaks a rule the existing tests hold for this very read: `tests/scrub-unknown-refusals.test.vitest.mts` 360, "a failed destructionSet read before the code keeps the reservation".
- So yes, the text the builder describes is misleading. The caller is told to look for a change that isn't there.
- **Fix:** keep "unreadable" apart from "grown".
  1. `readStops` returns the reason instead of nothing (`the object format could not be read (502)`, `release v1.0.0 has no immutable mark`), kept beside `stops` on the set and never stored, like `unread`.
  2. One function wraps `github.destructionSet` for the five uses of a code: when the stops are missing it throws with that reason. The callers' existing `readOrRefuse`, `readForOpen` and `drawRead` then give the right answer by themselves. (`batch_approve` has its own `catch` and does too.) An ack deletes nothing, so `npm_ack` can leave this out.
  3. `destructionGrown` then only compares tags.
  4. Letting `readStops` throw is shorter, but the stand-ins of six existing test files have no such route, so it would change more existing lines.
- **Tests to change or add:** the row "repo_delete is refused when the stops can't be read" must expect the reservation to be still pending. New rows: a delete draw and an open draw with unreadable stops leave the item `ready` and the chain without a halt.

### 2. A SHA-256 repo whose chain was opened by an older version is deleted without a word

- `src/scrub/service.ts` 1543–1550 and 1952–1957 (`first: false` for every delete); `src/core/verbs/scrub/repo-id.ts` 64.
- **Case:** a chain opened with v0.21.1, which didn't look at the format. The broker is updated, and the agent reserves the delete, single or batch. The new code reads `format: "sha256"` and ignores it, because only a first open judges it. The approval text doesn't mention it either. After the delete, `repo_create` makes a SHA-1 repo and the code can't be pushed.
- For tags this case is handled ("a chain opened by an older version has approved no tag"). For the format it isn't, though the read has the answer in hand.
- **Fix:** at a delete, refuse SHA-256 when the chain's own set has no `stops`. A chain opened by this version can't reach that point with SHA-256, because its open refused and a repo's format never changes. Text for this place: "…uses SHA-256. Scrub can only recreate a SHA-1 repo, so its code could not be pushed back. Abort this chain." Don't refuse a continuation: the abort needs one.
- Archived needs nothing here. A delete needs zero issues in the repo, so the issues have already moved.
- **Test:** old chain without `stops`, live set SHA-256, single and batch delete refused, continuation allowed. The existing row "whatever else the repo is now" stays right for a chain that recorded its stops.

## Should be fixed in the same round

### 3. The refusal never says what failed

- `repo-id.ts` 63. "…could not all be read. Reserve again." is the same for a 502, a 403, a missing `immutable` mark and an unknown format. For a lasting cause, "Reserve again" leads in a circle, and nobody can tell which of three things is missing.
- With the reason from point 1: `The object format of example-org/repo could not be read (403). Nothing was reserved.` Say "reserve again" only as "If it fails again, …" or leave it out.

### 4. A continuation is stopped although it deletes nothing

- `service.ts` 1072–1082. The design has the read "at the reserve of a first open and at the reserve of a delete". The comment at the first-open check says "a chain under way needs its further sessions whatever the repo is now".
- **Case:** the issues are in the holding repo and the session ran out. Meanwhile somebody published an immutable release, or the format read keeps failing. The continuation that would bring the issues back (`abort`) is refused. With a new tag, the agent must accept a loss that an abort doesn't cause. The accept isn't kept with the chain, so the delete asks for it again.
- **Proposal:** don't refuse a continuation. The delete's reserve still catches both, and the text of the continuation lists the tags anyway. If the tag stop for continuations was the owner's wish, keep it, but let unreadable stops through. The paragraph in `docs/scrub.md` and the "a further session" rows change with it.

### 5. A batch ignores a top-level `accept` in silence

- `service.ts`, `reserveBatch`. It is safe: the refusal follows and does lead to the item ("in a batch, on this repo's item"). But a batch refuses `continuation` at the top level out loud, and here even `accept: ["anything"]` passes unseen. When only some repos have immutable tags, the caller learns it one refusal at a time.
- **Fix:** refuse a top-level `accept` in a batch with one sentence: `"accept" belongs on each item in "items".` One line and one row.
- `npm_ack` checks `accept` and then ignores it. Harmless; the description says it is for "open" and "delete".

## Small points

6. **Same lookup three times.** `chain?.destructionSet?.stops?.immutable ?? []` is in `service.ts` 1079, 1548 and 1907. Hand the chain's set to `refuseRepoKind` and let it look. Point 2 needs that set too.
7. **`refuseRepoKind` is two functions behind one name.** With `read` it judges only the stops, without it only #391's two reasons, and a first open calls it twice. No rule is decided twice, so this isn't a fault. The comment says it honestly.
8. **Docs, one gap.** GitHub also retires a tag when only its immutable release was deleted: "you can delete the tag, but you cannot reuse the same tag name" ([page](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases)). Such a release isn't in the list any more, so scrub can't see it. If its tag still exists in the repo, it can't be pushed after the recreate. One sentence in `docs/scrub.md` under "Immutable releases".
9. **Docs, after point 1:** "A release that turns immutable … counts as the destruction set having grown" is right. Add what an unreadable answer does at the use of the code.
10. **Long lists.** Up to 5,000 releases are read, and both texts print every tag in one line. In the approval that is right: what is approved must be shown. The refusal could show the first 20 and the number.
11. **A missing row:** a continuation after the recreate, where the new repo has an immutable release. The guard `chain.oldId === identity.id` has no test and no mutant.

## Answers to the nine questions

1. **Can a delete slip through?** Only case 2 above. The rest holds:
   - New reserves, single and batch, first and continued, and the one retry after a crashed delete: all read the stops and compare with the chain's recorded tags.
   - **A tag between reserve, code and delete:** compared at `session_open`, `batch_approve`, `batch_draw` and `repo_delete`. What remains is the moment between the last read and the DELETE, as for every other field.
   - **Reservations and grants saved by the old version** have no `stops`, and `destructionGrown` then skips the tags. They can't be used after the update: each is bound to a random connection id, and an update restarts the broker. Worth one line in the comment there.
   - **A batch delete reserved before its chain exists:** compares with no approved tag, so it needs `accept`. The later open judges archived and SHA-256.
   - **Pages:** up to 50 pages, following `Link`. More than one page is read twice and must match. Past the cap the list is unknown and refuses.
   - **Drafts:** listed only for a token with push access. A draft isn't published, so it isn't immutable, and publishing one before the delete is caught by the comparison.
2. **GitHub's side.**
   - [`GET /repos/{owner}/{repo}/hash-algorithm`](https://docs.github.com/en/rest/repos/repos#get-the-hash-algorithm-for-a-repository) exists, answers `hash_algorithm: "sha1" | "sha256"`, and documents 403 and 404 without saying when. It is listed [under Metadata](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), which every fine-grained token with access has. The scrub token needs nothing new.
   - `immutable` is in the [release list](https://docs.github.com/en/rest/releases/releases#list-releases) (Contents), but the schema marks it optional. `archived` is always in the full repo answer.
   - **Not proven:** that an ordinary repo, and an empty one, always gets a 200 from `hash-algorithm`, and that GitHub sends `immutable: false` for old releases. If not, that repo is refused for good, at the open and at the delete. One read-only try with the scrub token on an old repo with releases and on an empty repo settles it. Add it to the list of tries, before the release.
3. **Texts:** points 1, 3 and 5. Tag names go through `escapeText`. A name can contain a comma, which reads like two tags; not worth a change.
4. **One function per rule:** yes for the refusals. `destructionGrown` answers another question (what changed since this approval), so its comparison may stay.
5. **State:** parser, type and writer are in one commit. A file without `stops` loads, and malformed `stops` refuse the file, like the other fields.
6. **Names:** `accept`, `release.tags` and `stops` with `archived`, `format`, `immutable`. No camelCase.
7. **New rows:** each reaches the code, and on the base each fails by assertion, since the call goes through where a refusal is expected or the text lacks the sentence. All six mutants apply to exactly one place, and I expect each to be caught. `head.sum` and `src.patch` match the commit.
   - No row covers `batch_approve`, `batch_draw` or `session_open` with a new tag. They share `destructionGrown`, but point 1 needs the draw rows anyway.
   - **More mutants after the fix:** the draw treats unreadable as grown; SHA-256 at an old chain's delete is allowed; the batch loses `approved`.
8. **The 14 added existing lines:** needed, harmless and complete as far as reading shows. 11 are `stops` or `archived` answers that stop nothing, one is the release's `immutable: false`, one the new route, and one lets the help test send `accept`. Other test files with their own stand-in never reserve an open or a delete. No existing line is changed or removed. `casts.mjs` reports nothing.
9. **Docs and commits:** true except points 8 and 9, and in plain words. Both commits are signed, `test:` and `fix:`, `Refs #385`, no attribution, no private names or local paths.

## The list for the pod run

An older log of a pod run has 24 of these scrub files done in about 20 seconds, so the 46 files aren't what takes the time. Still, these 20 are enough, and CI runs the rest:

- **Changed by this pull request (or using a changed helper):** `scrub-actions`, `scrub-batch`, `scrub-delete`, `scrub-open`, `scrub-reservations`, `scrub-one-action`, `scrub-otp-busy`, `scrub-otp-busy-delete`, `scrub-help-arguments`, `scrub-advance-open`
- **The refusals and the texts:** `scrub-repo-kind`, `scrub-approval-text`, `scrub-continuation-texts`, `scrub-batch-open-list`, `scrub-unknown-refusals`
- **The read and the store:** `scrub-unknown-reads`, `scrub-reader-routes`, `scrub-rest-routes`, `scrub-verbs`, `scrub-store`

Left to CI: the npm files, marker, manual queue, lock clear, router, approval, packages query, private advisories, both secret files, phases, snapshot service, `scrub-e2e`, `scrub-crash` and `start-without-scrub`. The last three are the only ones that use the changed `fake-github.mts`, so look at them first when CI is done.

## Released code

No security hole found. Released versions don't look for these three things at all; that is what #385 is about.
