# #536 pieces 1 and 2: review of the build

`1a7ddb7a..cd531dc377f500ab7acd36a50f1b286ce79bff03`, by reading only. No test was run. Lines are of that commit.

## Must

**M1. A word written plainly can be missed** (`words.ts` 124–131, 176–188). The forms exist only for the decoded and normalised text, so both steps can spoil a hit:
- **Decoding eats the word's start.** In `%10.0.0.5`, `%10` is read as a control character and `.0.0.5` is left. The same with a word that starts with `5e…` after a `%`.
- **NFKD makes a digit.** `10.0.0.5²` (a footnote sign) becomes `10.0.0.52`, and the digit rule then refuses the hit. The design says "in the original text", where `²` is no digit.

Fix: also search the text before decoding, and mark a digit that NFKD made out of something else as "cut" (full-width digits stay digits). Rows: `%10.0.0.5`, `10.0.0.5²`.

**M2. The form without markup loses whatever stands between a `<` and the next `>`** (102–122). Case: `if a <b then ask ex**am**ple` and later a quote line with `>`. `withoutTags` drops the whole stretch, and the plain form still has the stars. With 8 or more letters and digits the third form finds it; a shorter word such as `example` is missed. The same inside `<!-- … -->`. Fix: one more form, without markup and line breaks but with the tags left in. Rows: both cases.

**M3. A comment or version can be skipped with the counts still right** (`history.ts` 194–218). Only the last page's count is compared, and ids are read but not used. If an entry of page 1 is deleted while page 2 is read and GitHub's cursor counts positions, one live entry is skipped: 99 read, 99 counted. Whether the cursors work like that isn't known. `rest.ts` already guards its lists against it: the same total on every page (`walkList`), no id twice (`judge`). Do both here: a total that changes between pages, or a repeated id, is `Incomplete`. Rows: both.

## Should

- **S1. `filteredCount` is the wrong number from page 2 on.** GitHub's schema, in `node_modules/@octokit/graphql-schema/schema.graphql` 23131: "the count of items after applying `before` and `after` filters". So it counts only what is left after the cursor. With more than 50 renames, a short list can look complete (50 read, 50 left, none delivered), and a complete one can look short if `totalCount` includes other events. Take `filteredCount` from the first page only. No row has renames on two pages.
- **S2. An outage looks like a bad issue.** "No answer" is split down to the end, and each issue ends as `smallest: true`. Two such calls make it `unreadable` (536 part 3), and it is written again for nothing. It also takes about 39 requests for ten issues, each up to the time limit. Before giving `smallest: true` after no answer or a 5xx, ask for `rateLimit` alone; if that fails too, stop with `smallest: false`.
- **S3. An address listed in another spelling** (160). `10[.]0[.]0[.]5` or `10-0-0-5` in the list doesn't find `10.0.0.5`, because `ADDRESS` tests the plain form. Test and search `forms.address.text`.
- **S4. A link inside a word:** `[exam](https://10.0.0.10)ple` shows as one word and is missed in every form. `exa[mple](…)` is found only from 8 letters and digits on. Drop `[`, `]` and `](…)` in the form without markup, or name it under "Not found" in the approval.
- **S5. Three rows don't hold their rule.** "An edit without a list", "an edit without versions" and the one for a comment have `includesCreatedEdit: false`, so line 185 refuses them. Without line 184 all three stay green. Set it to `true` there.

## Low

- **L1.** Unicode dashes: `ab‑cd` with U+2011 or an en dash isn't found for `ab-cd` under 8 letters and digits, nor `10‑0‑0‑5`. Turn `\p{Pd}` into `-` in both.
- **L2.** For the docs' "not found" list: `ß` against `SS`, `ø`, `ł` and `đ` against the plain letter, and names under 8 letters with another sign between (`John Doe` against `john.doe`). A line break followed by `> ` or spaces inside a short word belongs there too.
- **L3.** The rows for long texts may pass without the `none` set: `indexOf` over 65,536 characters is fast even when repeated for each `<`, and the limit is 5 seconds. The 20 MiB size with openings only would hold it.
- **L4.** Without a row: an empty entry in a list, a repeated cursor, an error in a follow-up page, `why` for an error beside the data, and the page sizes other than `versions`.
- **L5.** `node` gives back the id that was asked for. If GitHub ever answers an old id with the moved issue, nobody sees it. Give back `node.id`.

## Checked and fine

- **No word gets out:** every `why` is fixed text or a status; GitHub's messages are never passed on; `wordFaults` gives positions only; `shown` gives the value or the replacement.
- **Nothing else is left out silently:** a null list, a null entry, a version without text, a missing first version and a missing field all end as `unreadable`. Hidden comments are read, because `isMinimized` isn't asked for or filtered. A deleted version that still has text is read. All lists are followed, those of late comments too.
- **"Any 4xx stops" is right,** also for 403 and 429. An answer 200 with `RATE_LIMITED` stops too.
- **One function per rule:** `lockIn` was moved, not copied, and `formsOf` is the only place for spelling. The repeated selections in the queries are needed, because the schema test wants whole literals. Page checks are the exception, see M3.
- Counting from 0 in `Hit.words` and from 1 in `wordFaults` is fine if piece 4 adds one in a single place.

**Not ready to merge: M1 to M3 first.** S1, S3 and S5 are a few lines each and belong in the same round.

---

# Round two: `865c64678d6057b1b33de21fe6b17af2f5995a6b`

By reading only, `cd531dc3..865c6467`; no test was run and CI wasn't looked at. The numbers for time and memory are estimates.

**Accepted. No must-fix.** M1–M3 and S1–S5 are solved.

- **M1:** the text before each decoding round is searched too, and signs of the kind `²` are cut off from the digits beside them. `10.0.0.50²` still isn't a hit for `10.0.0.5`.
- **M2, S4:** one form keeps the tags; link targets and brackets are dropped.
- **M3, S1:** the counts of the first page decide, the total has to stay the same, and no id may come twice, renames included.
- **S2:** an outage now stops after about 8 requests instead of going through every issue, with `smallest: false`.
- **S3, S5:** done as described.

## The questions

- **`repeated()` changes nothing for existing listings.** `judge` had the same comparison written out; it was only given a name. No listing refuses more than before.
- **False hits: rare.** The new forms join only across brackets, link targets and what decoding would have removed. The digit rule gets looser in one place: `[1234]5` now hits the listed number `1234`. That matters only for words made of digits.
- **20 MiB: fine for issues, heavy for files.** All forms of all rounds are held at once: about 0.5 GB for a text with nothing encoded (0.3 GB before), up to about 1.8 GB when all three rounds change something. The 20 MiB row has no encoded text, so it doesn't show this. Issue texts are far too small for it to matter.

## Should, not in the way of the merge

- **T1. Before [publish.md](publish.md) uses this for files:** search the forms of one round, drop them, then take the next. The peak stays at about 0.5 GB. Add a 20 MiB row with encoded text.
- **T2. A listed word with an address behind it,** such as `John <john@example.com>` from a mail map, is also searched as `john`, because the tag is removed and four letters are left. That hits `Johnson` too. It was so in round one already. Search a form of the word only if no letters or digits were lost in it.

## Low

- **The row "the total changes between pages" doesn't hold its rule.** It changes the first page's total, so the final count refuses anyway. Change the second page's total instead.
- `github.ts` 1628 has the comparison of `repeated()` written out once more. Use the function there.
- **Of L1–L5, only L1 is worth doing:** one replacement of `\p{Pd}` by `-`. Editors and web pages put such dashes in by themselves, and `ab‑cd` or `10‑0‑0‑5` is missed today. L2 is a line for the docs. The rows for long texts (L3) are fixed.
