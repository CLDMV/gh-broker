# Review of ORDER row 7b: the scrub state's optional fields as tables

Worktree `/srv/repos/gh-broker/tmp/worktree/fields`, `c1a69d18` (rows) and `e738c0d7bc0a3699986d816e94dc8396399df099` (refactor) on `a700ce41`. By reading only; nothing was run, neither the tests nor the type check. Line numbers are of `src/scrub/types.ts` at `e738c0d7`.

**Accepted: `e738c0d7bc0a3699986d816e94dc8396399df099`. No must-fix.** What later rows have to watch is in part 3; two small wishes are in part 5.

## 1. The same files are accepted, with the same text and the same state

Compared field by field with `a700ce41`:

| Record | Fields | Result |
| --- | --- | --- |
| Chain | retry, npmProvenance, ownerType, pulls, words, search, switching, settingsDiff, deleteSent, deleteCleared, transfers, unlocked, locks, stranded, handedOver, lost, confirmed, haltMore | All 18 of the old return object are in the table. Same check, same copy or rebuild, same dropping of extra keys (`unlocked`, `locks`, `stranded`, `handedOver`, `switching`, `settingsDiff`, halts), same keeping of them (`pulls`, `words`, `search`, `lost`, `confirmed`) |
| null | `switching`, `settingsDiff` | Left out, as before. Null refuses the file for the other 16, as before |
| Second halts | haltMore | Still read after the dispatches; a first one is still moved up when `halt` is null, and an empty list stays an empty list |
| Reservation | spentAt, said; npm and pulls of a delete | Same. They are now read after `repoId` and `kind`, but every refusal there says only "reservation". `npm` and `pulls` on another kind are still not looked at |
| Reserved and granted item | budgets, sessionLengthSeconds, globalShare, issueCount, npmProvenance, npm, pulls, packages, said; `reason` for a granted one | Same. The order of the checks changed, the text names only the item's place. `reason` and `status` on a reserved item are still ignored |
| Session, open reservation | globalShare | `isShare` is the old condition |

**Key order.** Nothing compares the state's bytes or depends on the order of its keys across the update:

- The store's compare-and-swap uses the file's signature (`stat`), not its content.
- Root's comparison of two states (`cli/scrub.ts` 1761 to 1766) uses `isDeepStrictEqual`, which ignores key order.
- `import` parses, and export and the store write whatever order the object has. The archive is a file of its own.
- The fingerprint of the words is over the words, the token hash over the token. The marker's comparison (`marker.ts` 77, 78, 369) is over values picked by name, or over the marker's own content.
- **The one place where order counts is `sameGround` in the batch draw** (`service.ts` 3600): `JSON.stringify(now) !== JSON.stringify(chain)`. Both sides come from the same process, so the update can't make them differ. They can differ if the file is read again during the draw, because root wrote it, and the chain in memory had got a new key since it was last read. That was so before 7b too, and it fails safe: "nothing was drawn and nothing was saved", the item stays ready. Not for this row.

## 2. The five short calls and `UNNAMED`

**Right.** The groups stand where the old checks stood, the order inside each is the old one, and the seven names in `UNNAMED` are exactly the fields whose old refusal was a bare `return undefined`. The construction is also safe against a slip: the last call reads the whole table, so a field missing from the five lists is still read and still refused. A new field needs no place in them and is named in its refusal by itself.

**It could be simpler, at a price.** The five calls matter only for a file with two faults: they decide which one is named. One full call would do otherwise, and would remove `names`, `ChainField` as a parameter, and the 18 rows about two faults. `UNNAMED` keeps seven refusals less helpful than they could be. Both change a text, so they don't belong in a refactor that promises the same text. I would leave it.

## 3. Does a field without a line fail to compile, and where does it not?

**It holds** for optional fields directly on a chain, on what all reservations share, on each reservation kind (`open`, `npm_ack` and `batch` have an empty table now, and it stops being enough with the first optional field), on a reserved item and on a granted one. A new reservation kind (rows 29, 39, 43) needs its line in `KIND_FIELDS` too. Required fields are held by the return type, as before.

**It doesn't hold** in these places. In the first group a forgotten optional field is **dropped silently**; in the second it is **kept without a check**.

| Group | Where | Rows that may meet it |
| --- | --- | --- |
| Dropped | A restore failure (`parseRestoreFailures`) | **20: GitHub's reason for a refusal is a new field exactly here** |
| Dropped | A waived item | 23 (a new value of `by`, which is refused, not dropped; settle.md names it) |
| Dropped | A halt, a moved-out issue, a session | 23, 25, 42, 44 |
| Dropped | `create`, `delete`, the npm ack, a claim, a dispatch, a foreign number, the onboarding, the secret access | 29, 42, 44 |
| Dropped | The scrub, its holding lock, a grant itself, the top of the state, the destruction set | 11, 13, 51 |
| Dropped | The inside of fields the table rebuilds: `unlocked`, `locks`, `switching`, `settingsDiff`, `stranded`, `handedOver`, `npm` | any that adds to them |
| Kept unchecked | The snapshot (copied with `...v.snapshot`) | **8 (`snapshot.settings`), 26 (`snapshot.issues`)** |
| Kept unchecked | The inside of `pulls`, `words`, `search`, `lost`, `confirmed`, `said.stands` | 14, 25, 27, 44 |

**Do they belong in this row? No.** Nothing is wrong today, and each is a change to code that decides whether a running scrub can be read. But the tables make it cheap: `Fields<Optional<HaltRecord>>`, and the same for a moved-out issue, a session or a restore failure, is one line per field and removes the check and the copy. **The rule for the briefs: the first row that adds an optional field to one of these records gives that record a table first.** For row 20 that is the restore failure. Rows 8 and 26 each add a check to `isChainSnapshot`; a snapshot whose new part is malformed would otherwise be taken as good before a delete.

Two more things a later row has to know:

- **A field that the program saves as null needs a reader of its own,** like `switching`. The types take null out (`Exclude<..., null | undefined>`), so `when(isX)` compiles for such a field, and the broker then writes a file that it refuses at the next start. This is the worst case of the new shape. One sentence at `Fields` would do.
- **A digest or comparison over part of the state** (row 23's approval) picks its values by name, never `JSON.stringify` of a record.

`readFields<Record<string, unknown>>` in `parseReservation` (about 1470) loses the value types on the way into `common`. That is acceptable: each line is checked against its field in `COMMON_FIELDS` and `KIND_FIELDS`, and the rows read all four fields back.

## 4. The test's 362 lines

What can go without losing a rule, about 20 lines and 70 of the 171 runs:

| Lines | What | Why |
| --- | --- | --- |
| 189, 192, 193, 194, 197, 200, 201, 204, 205 | Nine of the 18 rows about two faults | They test the order inside one group, or repeat a boundary. The other nine hold the places of the five calls |
| 160 to 162, 292 to 294, 334 to 336 | "may be absent", once per field | One row per record does it: a record with no optional field has none of the names |
| 320 to 324 | spentAt and said for each of the four kinds | One table and one call for all kinds. `batch` and one other kind are enough |
| 285 to 299 for the second item | Reads and refusals of the granted item | Both items go through `parseBatchItemPayload` now. One field is enough for the granted one. Saves runs, hardly lines |

**Keep:** the wrong values per field, null included; the two nulls that are left out; the unknown field; the moving up of a halt; `reason` on both items; "of a delete is not looked at"; and the last block (348 to 361). That block is about required fields, but I found no other test that gives those a wrong value, and ORDER asks for it ("may be missing in a batch item, never in a delete's own reservation").

The planned 90 lines were too few for this. Cutting is a wish, not a condition.

**The design's promise doesn't quite hold:** A4 says that later rows need no test of their own for a wrong value. The rows are a list written by hand, and the type check covers only `src`, so a new field without a row goes unnoticed. Each later row adds one line to `CHAIN_ROWS`, `ITEM_ROWS` or `RESERVATION_ROWS`.

## 5. Small wishes, not conditions

1. **The row "locks and stranded" (202) doesn't hold what it seems to.** The check that stands between the two groups is the one of the create attempts. If the fourth call moved behind it, this row would still pass. Better: `["locks and the create attempts", { locks: 1, create }, ".locks"]`. It replaces the row.
2. The sentence about null at `Fields` (part 3).
