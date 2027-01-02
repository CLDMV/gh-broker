# Review of 387.md and 387-test-lines.md

Second, independent review, by reading. Base ccfeb86, #402 at 9fb6779, #406 at e76c4e7. `service.ts` is `src/scrub/service.ts`. No test was run. Two scratch scripts were: a parser that lists the literal scrub calls in the tests, and a check of lib-otp's `verifyCode` and #402's escape pattern.

**CHANGES NEEDED.** The rule, the one place and the table are right. The refusal text and a few build details aren't.

## Findings

### High

**H1. A code or token under a wrong, but known, name is printed.** The design hides values only for `otp`, `scrubToken` and unknown names. Everything else goes through `show`, which prints 60 characters: a whole code, and a whole token if it is no longer than that.

- `cancel { reservationId: "<token>", scrubToken: "x" }` passes the check. The handler then says "no pending reservation with id <token>" (service.ts:2924, while one is pending), and the design keeps that, through `show`.
- `reserve { kind: "123456", … }`, `issue_edit { comment: "123456", … }`, or a token with `/` or `+` in `session`: printed by the check itself.
- An unknown *name* that is the secret (`{ "123456": "" }`) is printed too.

The router writes the message to the audit log (router.ts, `detail`). Comparing with the call's own `otp` and `scrubToken` isn't enough: in these slips the right field is often missing.

Fix: `show` prints a text only if it is at most 24 characters and isn't six digits. Otherwise "a text of 43 characters". The same for names. 24 is a proposal; it must be below the length of the token the CLI makes, which I couldn't see. Test it with a code and a token in `session`, `reservationId`, `kind`, `comment` and as a name, in the error and in the audit line. This also takes away the room for a sentence aimed at the reader ("Approved. Give the next code now" fits in 60).

### Medium

**M1. The text has no upper bound.** "Names all unknown and all missing arguments": 10,000 unknown names, or 10,000 batch items without `owner`, give a message and an audit row of that size. The item limit (`batchMaxRepos`) comes later, in the handler. Names are also not said to be cut, only escaped ("Unknown action: as today, with the name escaped"). Fix: names go through `show`; at most 3 unknown names, then "and 9,997 more"; stop at the first faulty list item.

**M2. #402's escape list isn't enough.** `UNSAFE_CHARS` lets these through (checked): U+00AD, U+034F, U+115F, U+180E, U+3164, U+FE0F and the tag characters U+E0000 on. `issue_edit doesn't take "comment"; it takes … "comment"` is what a reader sees for a name with a soft hyphen or a Cyrillic letter. Fix: in names, escape everything outside printable ASCII (every valid name is ASCII). In values, `/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu`, written as code points.

**M3. `checkCall` can't throw a `ScrubRefusal` from `src/core`.** The class is in service.ts:99, and `tests/core-boundary` forbids any import out of `src/core`; it would be circular as well. The same goes for `SESSION_RE` and `PACKAGE_NAME_RE` (`src/scrub/reservations.ts:315, 322`), `quoteName` (#402, same file) and `isRecord` (`src/scrub/narrow.ts`). Fix: `checkCall` returns the call or the refusal's text and action, and `handle` throws. The two patterns and the quoting move to core, and `reservations.ts` re-exports what others import. Say so in step 1.

**M4. Tests 10, 11, 15 and 16 can't show their fault on the batch harness.**
- 15 and 16: its gate is a mock that accepts anything (scrub-batch-harness.mts:142). Without `otp` the session simply opens; no reservation is voided and nothing counts. They need the real `OtpGate`, as in scrub-open 345-386.
- 10 and 11: it passes no `dispatch` entries (200-205), so every dispatch ends in "not one of config.scrub.dispatch's workflows".
- 9: must be in the walked phase. In `created`, `["labels", "nope"]` is refused before the op today (6249-6256).

**M5. Rules without a test:**
- text of only spaces (test 1 puts in only `""`);
- the forms: `owner: "a/b"`, `repo: ".."`, a bad session or package name, in both reserves and in `batch_draw`;
- `constructor` as a top-level and as an item's argument, and as an action;
- several faults at once, and the bounds of M1;
- `body: ""` in `issue_rebuild` and `budgets: {}` accepted (name them in test 2);
- handler refusals that use `show`;
- the audit row through the router: a deny, with the action.

### Low

- **L1. `case "help"` won't compile.** `ScrubCall` is the union over the list, and `help` isn't in it, but scrub-help-actions requires the case in the switch. Add `{ action: "help" }` to the union. "An action without a case is a compile error" also needs a `never` assignment in `default`.
- **L2. `run` becomes a second public entry**, because #406's test calls it. Only `handle` is in `ScrubVerbs`, so the router can't reach it. Mark it as internal and say that `handle` is its only caller in `src`.
- **L3. "given" is written two ways:** `given the text "555"` and `given "opne"`. Line 7 for the signature expects the second. Settle it before the user signs.
- **L4. Keep the last throw of `restoreKind`** (6818) in step 3. #406's "settings_restore kinds" test looks for its words in the source.
- **L5. A repeated name in the JSON** can't be seen: the last one wins in `JSON.parse`. A top-level `__proto__` is dropped by the SDK's record parser before the broker sees it; nested ones arrive. Neither does harm. One sentence in "Details", and test `__proto__` on `checkCall` directly.

## 1. Completeness

I read every `rawArgs` read in service.ts, the item reads (1384-1417) and the `relink` branches. 31 actions, 82 arguments, 30 names, 4 in an item, 16 budgets, 13 restore kinds: all as in the table. **Nothing is missing, extra or wrongly typed.** #406's changes are in (`comment` in `comment_rebuild`, `inputs`, no `title`).

- #382 and #384 add no argument.
- #386 adds none. `secret_access` as a kind of `restore_waive` is needed even though only root may waive it: without it the agent would get "must be one of" instead of root's command.
- Six digits as text for `otp` loses nothing: `verifyCode` accepts no space, line break or hyphen (checked).

## 2. Does it run first?

Yes. `handle` is the only entry, and before it the router does only membership, availability and the hard lock. Those read `action` alone. `handle` today reads the store (397) and prunes (412) before any argument; both move behind the check. Arguments come out of JSON, so there are no getters and nothing changes between check and use. Item names are the item's own keys. Size: the walk is linear; only the text needs a bound (M1). `help` keeps needing a readable state file (scrub-store 207-209 pins that); the design should say so.

## 4. Refused afterwards

No call that docs/scrub.md or #406's help describes is refused. The likely slips are a token with `session_status`, `null` for an optional argument, and a boolean input. Each costs one free retry.

**`inputs: { dry_run: false }`: refuse it.** This value decides whether the onboarding run counts, the config's allowlist is text, and #406's help and docs say `"false"`. Turning it into text would be the only conversion in the tool, and `String()` is what makes `["false"]` pass today. The refusal comes before the budget and the dispatch, so it costs nothing. The text must carry the answer: `"dry_run" must be a text; given false, send "false"`.

## 5. Schema and types

- `{ action: "help" }` and every valid call fit the flat schema. The one exception is a code sent as a number, which no client needs. `inputs` and `budgets` must allow free names inside, or a strict client can't fill them.
- SDK 1.32.2 is what package.json and the lock file have. `ToolSchema` is as described: `type: "object"`, objects in `properties`, the rest passes.
- The types work in principle: destructuring a `const` of a union narrows, and the cast gate allows `as const` and predicates (it checks `as`, `<T>` and `!`). See L1. I compiled nothing.

## 6. Tests not named above

1, 3, 4, 5, 7, 8, 12, 13, 14, 17, 18, 19, 20, 21, 22 and 23 fail today for the reason given. 2, 6 and 24 are guards, and marked so. For 19 the chain's next number must be the converted one (5, 1, 5, 16), or the call is refused for its order.

## 7. 387-test-lines.md

All old texts and line numbers match, on the base and in #406. The count is right: 10 lines in 8 places, and 4.

I found **no missing line**. Checked: every literal scrub call in the scrub, router and server tests, for unknown arguments, missing ones, wrong forms, item keys and codes, and the helpers `actionArgs`, `reserveArgs`, `openArgs`, `reserveConsuming`, `ARGS`, `CONSUME` and the `call` of scrub-restore, which adds a token to everything (no `session_status` goes through it). Also #402's test file. The refusals with a pinned text elsewhere stay if the entry keeps today's words, as the design says: scrub-batch 279, 999, 1016, 1235 and 1327, scrub-delete 290, scrub-reservations 1198, 1204 and 1206, scrub-walk 840 and 943, scrub-router 323-327.

#384 removes lines from scrub-actions and scrub-store first, so the numbers in 4 and 5 will have moved. The texts are the same.

## 8. Size

It can be smaller without losing the rule:

- **Several faults in one text.** Name all missing arguments (scrub-router 323-325 needs it), else the first unknown one, else the first wrong value. That also settles most of M1.
- **Step 3** (handlers take `ScrubArgs<…>`, +130 −340) can be its own PR. The rule holds after step 2. It is worth doing, because the leftover checks would be dead code.
- The `else` ordering of the generated rules exists for one pinned test shape. Keep it; changing it needs a signature.

Moving the dispatch checks up is small and belongs here.

## 9. The four other bugs

1. **Real.** Any text passes (644, 1354) and is returned in the result's `detail` (reservations.ts:476, 489), not in the summary lines. `scrubId: "scrub-1\u202e"` shows it. Also, `scrubId: "constructor"` finds an inherited property at 1424 and is refused as "already exists with a different scrub token": harmless, but the same missing form.
2. **Real.** service.ts:2119 filters on status and reason, not on what this call changed. Cancel `example-org/a`, then `example-org/b`: the second answer lists both, and the audit says "dropped 2 item(s)".
3. **Real.** service.ts:5565. Only the label in the audit is wrong, and only if the scrub disappears between the check at 5519 and the section, as after root's `reset`.
4. **Real in the code, but not reachable with a valid state.** service.ts:323 throws only if the text before the first `/` is empty. The parser accepts any text as `oldName` (types.ts:619), so it takes a hand-edited file. `orgOf` has one caller, `relink issue_type` (8866), so "every action that uses it" is that one. The getter at 331 has the same wrong label for every action, when GitHub isn't wired.

## Not checked

- No test, type check or build was run. The scan sees literal calls; one built in another way could be missed.
- The length and form of the token the CLI makes.
- How agent clients or model APIs take the larger schema.
- The code of #382, #384 and #386, which I read only as designs, and 386.md only in the parts about actions, waivers and texts.

---

# Second pass: the revised design

Verdict: **CHANGES NEEDED**, all small. Read only; no test, type check or build was run. Line numbers are ccfeb86.

## 1. The earlier findings

| Finding | State |
| --- | --- |
| H1 | Closed for a secret under a wrong name and for unknown names. Open: S1 to S3 below |
| M1 bounds | Closed (one kind of fault, first three of a list, 1,000 characters, test 23) |
| M2 characters | Closed (everything outside printable ASCII is escaped; package names keep #402's list) |
| M3 core boundary | Closed (`checkCall` returns, `handle` throws; the patterns move into core) |
| M4 harnesses | Closed (G for 15/16, R with an entry for 10/11, chain `walked` for 9) |
| M5 untested rules | Closed (tests 1, 2, 21, 23 to 26) |
| L1 to L4 | Closed |
| L5 | Closed (named in the text, test 25) |

## 2. Getting a secret past `shown`

**S1, must fix. A code that lost its zero, sent as text.** `otp: "12345"` is not six digits, so `checkCall` refuses it, and five digits in a row may be repeated: `given "12345"`. A reader knows the code is `012345`. The number `12345` is described for exactly this reason, the text isn't. One code in ten starts with a zero. The same goes for a mistyped code with a digit missing.

- `otp` and `scrubToken` are never repeated, whatever their form: "given a text of 5 characters", "given a number".
- In every other argument a text that is only digits (separators ignored) follows the number rule.

**S2, must fix. "A number below 1,000" includes negative numbers and fractions.** `-123456` and `0.123456` are both below 1,000 and would be printed. It should say: a whole number from 0 to 999.

**S3, should fix. The scrub token as `session` or `scrubId` is accepted, not refused.** `SESSION_RE` allows 1 to 64 letters and digits, and the CLI's token is 64 hex characters, so it fits exactly. `reserve` stores it, returns it and audits it, and the "already pending" refusal (572-574) repeats it to other agents as a held value. The design says accepted values stay visible, but its table says "Scrub token: Yes". Fix: `checkCall` refuses a call in which another argument, item value or argument name equals the call's own `scrubToken`, and says only which argument. No existing test sends one value as both. This also covers a short token that didn't come from the CLI, whenever the call has it in the right place too.

Tried and described, not printed: `123456` as text, with spaces, dashes, dots, invisible characters or digits of other scripts; numbers from 1,000 up; the 64-character token in a refused call; GitHub and npm tokens (all over 30 characters); all of these as an argument's name.

Gets through, acceptable:

| What | Why |
| --- | --- |
| A code split over list entries or over `owner` and `repo` (`["123", "456"]`), or with letters between the digits | Nobody sends that by accident, and the caller has the code anyway |
| A code starting 000 as a number | One in a thousand. Smaller still with the rule below |
| A scrub token of 30 characters or fewer that didn't come from the CLI | Only without S3's check, or when the right place is empty. The docs should say to use the CLI's token |

A code refused by `checkCall` never reached the gate, so it is unused but valid until its time runs out. That is fine for these rests, because the only other reader is whoever reads the audit log. It is no reason to leave S1 and S2.

**Numbers where none is expected: yes, never repeat them.** It costs nothing: `repo` given a number reads as well without its value. Then a small number is shown only in the arguments that take one (the issue and comment numbers, budgets), and a code starting 000 in `reservationId`, `repo` or `kind` isn't shown either.

## 3. Places that repeat the caller's text without `shown`

The design's list covers `reservationId` (1823, 2924, 3114, 5020, 5418), `grantId` (2088-2103, 2163-2181), `owner`/`repo` in both reserves, the batch and the draw, `scrubId`, `session_close.repo` (5547), `item` (7143-7151), `entry` and inputs (7299-7349), `node` (8581, 8671), `value` of `relink` (8848-8895) and the issue and comment numbers. Not covered:

- **P1, must be named. `issue_edit`, 9083:** `the new hex token ${now.token} is not a commit in the new repo`. The token is cut from the caller's `body` and is 7 to 40 characters, so an old GitHub token of 40 hex characters is printed and audited. `body` isn't in the list. The offset, as 9071 already gives it, says enough. The tests at scrub-walk 984 and 1017 read only "is not a commit in the new repo".
- **P2, low. GitHub's own error text** in "the rebuild failed (…)", "the relink failed (…)", "the edit failed (…)" and the dispatch: a validation error can quote the value that was sent. I didn't verify which of these endpoints do. Such a call was accepted and its text already sent to GitHub, so a sentence under "This is about refusals" is enough.

Not a problem: values that matched (halt texts, `manual.md`, reservation lines, 4266's `console.error`), and the router, which writes only the action name on success.

Wording: "issue #${original}'s landing" and "comment ${commentId} …" can't take "a number" in place of the value. Those sentences need a second form, for example "that issue's landing".

## 4. The test lines

All 14 old lines match, at the given numbers. I read the expected texts in the scrub tests for repeated values: `nope`, `missing`, `nowhere/repo`, `grant-1`, `scrub-1`, `madeUp`, `mystery`, `gone`, `v9`, `b/c`, and issue numbers below 1,000. All pass `shown` unchanged, also with S1 to S3. No further changed line found. This is from reading; a run may show more.

Tests to add: `otp: "12345"` and `otp: "1234"` (test 20), `-123456`, `0.123456` and a text `"12345"` (test 22), the call's own token as `session`, `scrubId` and an item's `repo` (test 20), a 40-character hex token in `issue_edit.body` (test 26).

---

# Third pass: only the last change

Verdict: **closed.** By reading; nothing was run.

- S1: `otp` and `scrubToken` are never repeated, and digits-only texts follow the number rule. Closed.
- S2: whole numbers from 0 to 999, and only where a number is expected. Closed.
- S3: a call is refused when another value or name contains its own token. "Contains" from 16 characters, whole value below that: right, a token like `t` would otherwise refuse everything. The three actions with ids and the four with `otp` have no argument that would equal a code by normal use. No token in the tests has 16 characters or more, and none is sent a second time as a session, id or repo.
- P1: `issue_edit` gives length, line and character. The two tests (scrub-walk 984, 1017) read only "is not a commit in the new repo", which stays.

One small thing for the build: this check runs before "missing". An empty `scrubToken` or `otp` must be skipped there. Otherwise `scrubToken: ""` with `session: ""` is reported as a token in a second place, not as missing. Add it to test 23.
