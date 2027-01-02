# Review of #381: halt reasons cleaned when recorded and when shown

Branch `fix/scrub-halt-text`, `dce45344d2c5417b53828fd8266722eca10a4c17` on `origin/next` dc339cc. By reading; no project code was run. The cut and the masks were tried on made-up strings with a copy of the function.

**Not accepted yet.** Two small must-fixes. The approach is right.

## Must-fix 1: the refusal that reports a new halt still carries the raw text

`applyHalt` cleans what is saved, but three functions then throw the same text uncleaned:

- `haltCreate`: `${why} (${label}). …`. `why` can hold GitHub's `created_at` as it came. Only the quieting error is cleaned by its caller.
- `bucket3`: `${why} The grant is revoked…`.
- `bucket4`: `${why} The item is dropped…`. `why` can hold the `scrubId` of `SCRUB-LOCK.json` (`markerRefusal`), which is outside text in front of a command to copy.

This is the first place the reason is shown, and the issue asks for cleaning where it is shown. The new row "a value from outside in the broker's own sentence" catches the refusal and throws it away, so it doesn't see this.

Smallest fix: `cleanHaltText(why, Infinity)` in those three throws. No limit there, because the list of packages an ack leaves out can be longer than 2000 characters, and this refusal is the one place that shows it whole. `applyHalt` still limits what is saved.

Rows: assert on the refusal too in the row named above, and add one for `batch_draw` with a marker whose `scrubId` holds a line break. Mutants: one per throw.

`haltChain` needs nothing: its texts hold only numbers, node ids and the chain's name.

## Must-fix 2: the cut can split an escape or a character

`cleanHaltText` cuts by position in the escaped text. It can leave `\u20` at the end of the first half or `2e` at the start of the second, and half of an emoji on either side (seen on made-up strings). Nothing breaks, but the text then shows something that was never there.

Smallest fix: after slicing, drop an unfinished escape or a lone surrogate at both edges of the cut. At the end of the head: `/(?:\\u?[0-9a-f]{0,3}|[\ud800-\udbff])$/`, only when the cut falls inside an escape; at the start of the tail: `/^[\udc00-\udfff]/` and the rest of a split escape. Simpler and equally good: choose the cut on whole units, by matching `/\\u[0-9a-f]{4}|[\s\S]/gu` and taking units from both ends until the limit. Row: a long run of `\u202e` and one of emoji, at two offsets each.

## 1. Where a halt is recorded and shown

- **Recorded:** every new halt goes through `applyHalt`: `bucket3`, `bucket4`, `haltCreate`, `haltChain`. Root's commands create no halt; they only lift one or move the next one up, unchanged.
- **Shown:** `haltReason` (all refusals), `chainOutcomes` (`session_status` and the locked `otp_status`), the PC halt text, root's `resume`. All cleaned. `manual.md` and the lock marker never contain a reason; `--after-batch` prints kinds only. What is missing is must-fix 1.
- One function does all of it.

## 2. What people act on

- The masks need `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_` or `npm_` and 20 more characters. Commit SHAs, node ids, issue numbers, scrub ids, URLs and commands don't match. A repo name matches only if it is itself such a string.
- The limits: every reason the broker writes has the name at the start and the command at the end, each well inside its half of about 1000 characters, also with names of GitHub's full length. Only a long package list in the middle is cut in the saved reason. The names appear whole in the first refusal, as long as must-fix 1 sets no limit there.
- The 300 for the upstream error is applied before the sentence is built, so the sentence around it stays whole.
- An HTML page with no closing tag takes everything after it, a command included. In new halts only the upstream error can hold a page, and that is cleaned on its own first. In an old saved quieting halt only the label `(create-quieting)` can be lost, and the refusal doesn't depend on it. Fine as it is.

## 3. What counts as a token

- Masked: the GitHub and npm forms above, as before.
- Not masked: a bearer header with another kind of token, a login in a URL, an old 40-hex GitHub token (which can't be told from a commit SHA), and a known form followed directly by `_`. I found no path that puts one of the first two into a halt: the only upstream text in a new halt is the quieting error, and GitHub's client doesn't put its headers into messages.
- `maskTokens` is gone, so there is no second masking function for halts. The same shapes do stand in two older places: `clean` in `src/verbs/ghcr/registry.ts` (which also masks `Bearer` and `Basic`) and `TOKEN_SHAPE` in `src/cli/config-merge.ts` (a check, with npm at 30). They predate this PR. One shared list, with the bearer form in it, is an issue of its own.

## 4. Twice, old halts, comparisons

- Applying it twice changes nothing for any text the broker writes. In theory a cut can put a token-like piece at a word boundary that it didn't have before; the second pass then masks it. Harmless.
- Old halts are cleaned wherever they are shown; the file keeps them.
- Nothing compares reason texts. The batch draw compares whole chains, but both sides come from the state.

## 5. Where upstream text stays raw

None of these is part of #381 as filed; it is about halt reasons.

- **Refusals with `errMessage`, and the audit log:** fine as it is. Each is shown once, to the caller who got the error, and is never saved in the state. The audit line is JSON, so a control character can't break it. An HTML page would only make it long.
- **A failed batch item's reason** (`service.ts` 2882): a real gap of the same kind, low risk. It is saved and repeated by `session_status` and later draws, with no masking and no escaping, and cut at 200 before anything is masked. `cleanHaltText(errMessage(err), 200)` would do. Own issue.
- **`manual.md` unmasked:** fine as it is. The file is 0600, belongs to the service, and its lines are escaped since #415. An HTML page would be one long line.

## 6. Rows, mutants, files

- Rows: by hand all are green, and red on the old source as AssertionErrors (the function's rows check `typeof` first). I followed the two `repo_create` fixtures through the phase check, the adoption and the state parser; both reach their halt. The old reason is longer than 2000 after the page is dropped, so the cut is really reached.
- Mutants: all eleven apply, and each has a row that fails. `raw-pc` is caught only by the row that searches the source text; a `batch_draw` row over a chain with a PC halt would be better, but isn't required.
- No existing test line changes. The existing rows that compare reasons use short plain texts, which come out unchanged.
- The pod's `head.sum` and `src.patch` match this SHA. `RELATED` leaves out the other `scrub-batch-*` files, which reach `bucket4`; add them with must-fix 1.
- Docs are right. Commits are signed and conventional; the wording is neutral.

---

# Round 2: `85e9e78c1845aa7e15f25b8daa77f6fd21473ef9`

**Accepted for this exact SHA. No must-fix.** By reading, plus a copy of the cut function run on made-up texts; no project tests were run.

1. **Both must-fixes are solved.**
   - *Refusals:* `haltCreate` and both batch refusals clean `why` as a whole.
   - *Cut:* on 60,000 random texts at 200, 300 and 2000 the cut was never longer than the limit, and a second cut changed nothing. Both loops end, because the text is longer than the room for the two halves. Hostile texts of up to a million characters took under 50 ms.
   - *Commands:* `resume`, `retire`, `lock-clear` and `resolve <chain> <record>` stay whole or go whole, also with the longest chain name (140 characters). With a real id, `--adopted <id>` does too.
   - *Minor, no change needed:* a command with a quoted part, or with more than four words after the subcommand (`waive ... --reason <text>`), can still be cut near its end. Those stand in refusals, which have no limit, and I found none in a halt. A long command can be dropped whole from an item's 200 characters; the caller already got the full error.
   - *Minor, no change needed:* cleaning twice can differ if the cut falls right after `<html` in a longer word such as `<htmlx`. The second pass then takes it for a page and drops the rest. Contrived, and only the shown text is affected.
2. **Item reasons: none left out.** Saved cleaned in the draw's catch; the drops save fixed words. Shown cleaned in `pending` and `session_status` (one shared `itemView`) and in the second draw's refusal, which is also what the audit log gets. Root's commands don't print item reasons.
3. **`Infinity` in the refusals:** nothing useful is lost. Only token-like text and HTML pages go; long package lists stay whole.
4. **Existing tests:** none expects the raw text or the old cut at 200. The ones on item reasons use short plain texts.
5. **Rows and mutants:** by hand every new row is green, and each of the nine new mutants has a row that fails. The batch fixtures pass the state parser and reach the refusal they check. `head.sum` and `src.patch` match the tree. The pod run still has to confirm this.

Commits are signed and conventional, the wording is neutral, and the added sentence in `docs/scrub.md` is right.

# After the acceptance: `419f0e00c3e89e8cb8f988ea6af1f02e7a529889`

**Accepted.** One row of the branch's own tests no longer looks at the sentence after the marker's id. It still asks for the escaped id and for no line break, so `raw-drop-refusal` still fails it. No source changed.
