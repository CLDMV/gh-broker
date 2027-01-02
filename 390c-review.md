# Review of #390 step 3 (packages reader)

Commit `4487a0a5b30276977aa786433b00c0fde1f1b570`, on `4358079e5e119f3f524dab5707e99c1b53f2ad8f`. By reading only. No test, build or mutant was run, so "green", "red" and "killed" below are worked out by hand.

**Not accepted yet.** The reader itself is sound. A small round is needed: M1 to M3.

## To fix

**M1. An existing test line needs the owner's yes.** `tests/scrub-environment-secret-identities.test.vitest.mts:89` reads without a packages reader. Packages come before the secrets in `unknownDestructionKey`, so the assertions at 147 and 162 (`toBe("secrets.environment")`) now get `"packages"`. Both tests fail, and CI is red until the line changes. The change is the same as in `scrub-unknown-reads:75`: pass a reader that answers `{ known: true, items: [] }`. All assertions stay. The line isn't in `390-test-lines.md`; add it there.

**M2. One path to a count that is too low.** `readDestructionSet` passes the owner's name from the request, but the owner type from the answer. GitHub redirects a transferred repo, so the answer can belong to a new owner while the lists are read for the old one. The result is a known 0.
- Where it can happen: `batch_approve` compares only the id, not the name (`service.ts`, about 1939–1950). In the other steps it needs a transfer between the identity read and this read.
- What limits it: the draw does check the name (2376), so `batch_approve` alone never leads to a delete. The gap between two reads remains at `repo_delete` and at the draw.
- Fix: in `destruction.ts`, when `d.owner.login` is there and isn't `owner` (ignoring case), packages are unknown. Add a row for it.

**M3. Two texts are now false.** "Nothing reads it yet" in `docs/scrub.md:75` and `src/core/types.ts:159`. The comment in `tests/scrub-packages-credential.test.vitest.mts:16` says the same; it is an existing test file, so put it on the list with M1.

## 1. Can a count be 0 or too low without being unknown?

Only through M2. The rest:

| Case | Result |
|---|---|
| No reader, no token, fine-grained token | unknown |
| Token expired or wrong | unknown (401) |
| More scopes, other scopes, no scope header | unknown, checked on every answer |
| SSO header, on a 200 or an error | unknown |
| Error or timeout in one type | all of it unknown |
| Body cut off or not a list | unknown |
| Malformed row, wrong type | unknown |
| List changes between pages | read again, up to three tries, then unknown |
| Row without `repository` or its id | unknown, names the package |
| Repo renamed under the same owner | right, compared by id |
| Token's account not an active owner | unknown |
| More than 10,000 of a type | unknown |

- **Low:** with exactly 10,000 entries and a `Link` header without `next` on page 100, the list counts as complete. If GitHub stops there without saying so, entries are missing. Not checked against GitHub.
- Packages owned by another owner but linked here aren't seen. The design accepts this and says so in the approval, but only from step 4.

## 2. The token

- It goes to `GET /user` and the two list routes only. The membership call uses the scrub credential.
- Reasons use fixed text, the owner, the package name and the status. GitHub's message, the headers and the error object are dropped, and the client's log is silent.
- Redirects: `fetch` follows them. By the fetch standard it drops `Authorization` for another host, and an answer without the scope header is unknown anyway.
- Another base address works only with the test hooks on.
- **Low:** if the stored credential can't be read, the reason says "got no answer reading the packages". Safe, but misleading.

## 3. The builder's points

- **Line 89:** right, see M1. The other callers without a reader (`scrub-secret-identities`, `scrub-private-advisories`, `scrub-reader-routes`, `scrub-rest-routes`, `scrub-verbs` 123, 185 and 192) don't assert on packages. By reading they stay green.
- **No owner check existed:** right. `src/` had no membership or role check, neither in `setup.ts` nor in `status`. `setup.ts` only resolves the scrub credential's login. `service.ts:3874` compares a login with the owner, but to choose the create route, which is another question.
- **Lists read twice:** needed, because these lists carry no total. It applies only to a type with more than one page. The usual cost is 7 requests per read; 101 to 200 packages of one type add 3.
- **A single `npm_ack` needs the token:** right. It now refuses without the token, at the reserve (1310–1317) and at the ack (5605–5615). It never uses the package list itself, only the general rule that every consuming call compares the destruction set. That rule isn't new, and it blocks nothing that could finish: the delete would refuse too. Keep it in this PR.
- A **batch** `npm_ack` doesn't compare the set. That difference is older than this PR; file it as its own issue.

## 4. One function per rule

- T2's point is decided only in `linkOf`. The error text beside it follows from its answer.
- Packages are compared only in `linkedGrown`; the old name comparison is gone.
- **Low:** `index.ts` now has the expression for `GH_BROKER_SCRUB_TIMEOUT_MS` three times (it had two). One constant would do.

## 5. Existing lines

Every changed existing line is in `390-test-lines.md`. Nothing extra was changed. Line 89 is open and rightly left alone.

## 6. Rows, mutants, pod files

- **Green:** no row found that would fail. No undefined names found.
- **Red:** the import of the missing module is caught, so the rows fail on their own assertions. "A rename and fewer versions are not growth" passes on the old code too; it is a guard. The table in `390.md` (row 23) says it fails there.
- **Mutants:** all eight expressions match the source, and each has a row that should fail. Missing: the personal-account check, the SSO header, and M2 once fixed.
- **Pod files:** `head.sum` and `src.patch` match this commit. Line 89's file runs as "pending" and doesn't count towards the result. After the yes, move it to the related tests.
- **Rows thinner than the table:** 17 checks the returned reason, not the log or audit. 18 checks one read, not a whole open and delete. 21 is shown on a delete reserve, not on an open. 22 tests the comparison, not the delete and the draw. Add 21 for the open; the others can come with step 4.
- Docs are otherwise true, neutral, and without camelCase in what users type.

## 7. Between step 3 and step 4

- Without the token, everything that reads the set refuses. Safe.
- With the token, the approval shows a bare `0 packages`. It doesn't say that Maven and Gradle weren't read, or that only this owner's packages were. A person could approve a delete on that.
- So don't use it on a real repo, and don't merge step 3 without step 4, as the design says.
- A reservation or batch grant saved before this step counts as grown and has to be made again.

---

# Second look: `adad01a4ca96f77f3677b9ff24af1ddd2d4684ec`

Compared with `4487a0a` by tree. By reading only; nothing was run.

**Not accepted yet.** The source is right. Two new rows fail.

## To fix

**M4. A new row is red on the fixed code.** `tests/scrub-packages-read.test.vitest.mts`, "an open over unknown packages is refused, and no issue moves": `expect(h.readState().reservation).toBeUndefined()`. The harness writes `reservation: null`, and `parseReservation` gives `null` back, so this fails. It has to be `toBeNull()`, as `scrub-approval.test.vitest.mts:140` has it with the same harness.

**M5. A second new row is red on the fixed code.** Same file, "the refusal's log and audit lines carry the reason and never the token". Its router config has no `otp`, so `unavailableReason` (`src/core/availability.ts:111`) refuses first with "scrub shares the OTP gate's hard lock", and `/status 403/` never matches. Add `otp: { seed: "cred:otp-seed" }`, as `scrub-router.test.vitest.mts` has it. Until then the row says nothing about the token.

While either row is red, the pod script skips every mutant.

**Low.** In `src/index.ts` the new `scrubTimeoutMs` sits between the comment on the test-only API base and the line it explains (`scrubApiBaseUrl`). Move the constant above that comment.

## Checked

- **M1:** line 89 has the reader, and the text matches `390-test-lines.md`. **M3:** all three texts are corrected, and the test comment is on the list.
- **M2:** another `owner.login` leaves the packages unknown and no list is read. Case is ignored. Without a `login` the read goes on; GitHub always sends one, and the older fixtures don't have it.
- **Unreadable credential:** has its own reason, and the thrown error is dropped.
- **Exactly 10,000 entries:** unknown, with a row that answers a `Link` header without `next` on page 100.
- **Timeout:** one constant, used three times.
- **Existing lines:** every changed line is on the list. The other listed files are the same as at `4487a0a`. The summary at the top of `390-test-lines.md` doesn't mention the two added lines yet. All of them still wait for the owner's yes.
- **Rows:** apart from M4 and M5, the new rows should be green, and red on the old code through their own assertions. With M5 fixed, the log and audit row goes through the real router and would show the token if it got through.
- **Mutants:** all 12 expressions match the source, and each has a row that should fail.
- **Pod files:** `head.sum` and `src.patch` match this commit; line 89's file is now among the related tests. They have to be made again after the fix if `src` changes.
- The batch `npm_ack` difference is filed as #465, outside this PR.

---

# Third look: `cab90bbb04ea045de7a713b79ec7b98dca5ff7fa`

**Accepted**, by reading only. M4, M5 and the comment in `index.ts` are fixed and nothing else changed. `head.sum` and `src.patch` match. Still open: the pod run, the owner's yes to the listed lines, and merging only together with step 4.
