# #387 steps 2 and 4: size of the build

Read: the uncommitted diff in worktree `387b` on `49b1d2c4`, by reading only. Nothing was run. The builder was still working, so line numbers may move.

**My estimate was too low.** Built: +628 −248. The smallest form I can see that keeps every row of the design is about **+565 −250**, not +290 −95. About 60 lines can go. Roughly 75 of the added lines are moved or rewrapped, not new. The estimate left out the wording that existing tests pin, the place of a fault inside a batch item, and the handler refusals.

## Settle first

1. **Naming one of our own inputs: no reason against it,** and the design's table asks for it (`"inputs": "dry_run" must be a text, for example "false"`). Two conditions: look for our name in the call and print our own constant, never the key that came; and never the value. `checkCall` doesn't know the config, so the only name it can give is `dry_run`, which the broker itself uses (`sent.dry_run`). For any other input the general words stay. About 3 lines in `inputTexts`. The handler may name an input once it is found in the config's allowlist, as it does now.
2. **`nowhere/repo`: the line can't stay.** `session_close.repo` is plain `text()` in the list, so its form is not checked. Checking it wouldn't help either: 64 hex characters or `123456` are a valid repo name, and `session_close` takes no `otp`, so a code sent there by mistake isn't caught by the check for the call's own secrets. `escapeText` only escapes. The design names `session_close.repo` as a value that isn't repeated.

   **Three more lines are missing from my list, for the same reason.** `relink`'s `value` still comes back in three refusals (`service.ts` 11677, 11690, 11701), and scrub-walk pins them. Keeping any of the four lines means an exception to the rule, which is the owner's decision too. So one question with four lines:

   | Place | Old | New |
   | --- | --- | --- |
   | scrub-actions 3193 | `/no live session of yours in a chain at nowhere\/repo/` | `/no live session of yours in a chain at the "repo" given/` |
   | scrub-walk 924 | `/the org has no issue type "mystery"/` | `/the org has no issue type of the name in "value"/` |
   | scrub-walk 928 | `/the repo has no label\(s\) gone/` | `/"value" entry 1 is not a label of the repo/` |
   | scrub-walk 932 | `/the repo has no milestone "v9"/` | `/the repo has no milestone of the title in "value"/` |

   The new `scrub-call-check` test for `session_close` expects the repeated repo as well and changes with it.

## Piece by piece

| Piece | Added | Needed for | Can go |
| --- | --- | --- | --- |
| `check.ts`: the call's own secrets | 57 | "The call's own secrets", tests 20 and 23 | About 17. The place is carried through every depth of the walk. Enough: a flat `secretIn(value)` with its own list for any depth, and one loop outside it over arguments, entries and item fields that knows the place |
| `check.ts`: `taken`, `refusal`, `itemFault` | 110 | Refusals table, tests 3, 13, 14, 21, 24 | About 15. **Same rule twice:** `refusal` and `itemFault` each turn missing / unknown / not for this step / wrong form into words, and each work out required and allowed names. One function for both, given the label and the names |
| `check.ts`: the rest | 57 | Header, `checkCall`, constants | – |
| `arguments.ts`: forms, `code`, `faultIn` | about 120 | Tests 15, 17, 18, 24; `faultIn` is shared by call, item and `objectOf`, which is right | About 12. `packageNames` needs no words of its own: `listOf` of one package name, with "npm's package-name grammar and be at most 214 characters" in `expected`, keeps the tested words and also names the entry. Its `hint` isn't needed by a test |
| `arguments.ts`: advertised schema | 33 | Step 4, test 30 | About 9. Only `kind` and `items` have several forms. `anyOf` of the distinct forms serves both; joining enums and lists isn't needed. The rule against `anyOf` is only for the top level |
| `actions.ts` | 99 | Forms, reasons for `refuses`, 14th kind of `restore_waive`. `otp` last is needed: scrub-router 323-325 read the order | – |
| `service.ts`: `handle`, `run`, texts | about 90 | "The one place", "never repeats a value" | – |
| `service.ts`: `dispatch` inputs | about 28 | Test 11. Mostly moved up | – |
| `service.ts`: `repoRef`, `hasIssue`, `issueRef`, `notInHolding` | 21, and the calls | `repoRef` is needed: scrub-reservations 900 and scrub-one-action 2007 expect the held name. `notInHolding` too: scrub-walk 1225 expects "original number 1" | About 10. `issueRef` with its five calls: no test I found needs the number there. `the issue in "original"` always |
| `docs/scrub.md` | 4 | Step 4 | – |

The −173 in `service.ts` is right, though the design left it to step 3. The old checks of session, packages and budgets would be a second copy of the rule, and they printed the value. Row 49 gets smaller by the same lines.

## To fix, whatever the size

- **A test of row 2 will fail:** `scrub-argument-list` 45 lists `"012 345"` as a good code, and `code()` now takes six digits only. The new `code()` is right, since `verifyCode` takes exactly six digits too. Move that value to the wrong ones.
- `repoFullName` writes the owner and repo forms a second time. Put both forms into `names.ts`, beside `SESSION_RE`, and build the full name from them.
- After a match the held name is due, not the call's spelling: `batch_draw` says `the item ${fullName} is …` (3361, 3394, 3656 and on). `item.name` instead. It can differ only in upper and lower case, so it is small.
- "the batch lists more repos than scrub.batchMaxRepos allows: it is over scrub.batchMaxRepos (…)" says it twice. `the batch is over scrub.batchMaxRepos (…)` keeps the test.

## Leave as it is

- The `item` argument of the `fault` functions. Existing tests want `items[0]: ` for `accept` and `item 1: ` for `repo`, so a common prefix would need its own exception.
- The comment number in `github.ts` 740 and 742. My design listed it, but GitHub has answered for that comment by then, so the value matched.
- `needs …` checks in the handlers that can't fire any more. They repeat nothing and go in step 3.
