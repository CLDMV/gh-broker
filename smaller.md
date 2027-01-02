# What can be smaller in the plan

For the 50 rows and 71 pull requests still to do in [ORDER.md](ORDER.md) (about 18,480 source and 21,680 test lines). By reading and counting only: no test ran and nothing was changed. "The code" is the worktree `536s`, committed state. Rows 3b and 6a have no committed source yet, so they weren't looked at.

**Result**

| | Source | Tests |
| --- | --- | --- |
| Nothing lost (A) | about 800 | about 940 |
| Something small lost, no decision found (B) | about 115 | about 170 |
| One cut worth asking the owner about (C1) | about 90 | about 120 |
| **Together** | **about 1,000 (5 to 6 %)** | **about 1,230 (6 %)** |

The number of pull requests stays about the same: 28 and 49 go, one of 30's four may go, two shared pieces come. The plan has little fat. The larger blocks left are things the owner decided (C2 to C6).

All savings are estimates, already without the cost of the shared piece. The large ones may be off by a third.

## 1. How much is repetition, counted on three finished parts

Added source lines, sorted by hand, give or take a few.

| Branch | Added | State read back and copied | Approval text | Same refusal or refund wording at several entries | Root command frame | Together |
| --- | --- | --- | --- | --- | --- | --- |
| 517 | 479 | 22 | 12 | 15 | 20 | about 70 (15 %) |
| 385b | 426 | 0 | 0 | 40 to 45 | 0 | about 43 (10 %) |
| 390d, its own part | 126 | 0 | 0 | 45 | 0 | about 45 (35 %) |
| **Together** | **1,031** | **22** | **12** | **about 103** | **20** | **about 157 (15 %)** |

- **"130 to 180 lines a row for state" isn't parsing.** ORDER counts 165 for 517. Of these, 22 check and copy the fields. The rest are the rules about locks that are owed (`lockOf`, `owing`, `lockDue`, `landedDebts`), and no shared piece saves those.
- **390d's repetition is gone already.** It wrote the same comparison at five uses of an approval, and row 1's `setRefusal` then removed about 100 of its lines. That is the best proof that such a piece pays off.
- **What is still repeated is the refusal at every entry** (A1).

**The estimate may be too high. This isn't a saving.** ORDER adds 100 lines for "records of its own in the state" and 45 for each entry that refuses. Some rows need less: row 15 finds its packages in `chain.destructionSet.linked` already. But the rule gave the right sum on the fourteen built parts, so nothing is deducted here.

### Is it one function already?

| Repeated in nearly every row | Today | Still to do |
| --- | --- | --- |
| Comparing what was approved | **Yes:** `stillApproved`, `unsaid`, `setRefusal` | Nothing. A new fact costs about four lines |
| What a failed read means | **Yes:** `readNow`, `whenUnread` | Nothing |
| The approval's text | **Yes:** `reserveResult`, `blockLines` | Nothing |
| Root's commands: find the chain, save, log | **Yes:** `unfinishedChain`, `saveChain`, `saveRootRecord` | Nothing. The commands of 25, 27, 30 and 44 should use them |
| Saving and parsing state | **No.** Each field is checked by hand and copied by hand. The approval's fields stand three times (`parseReservation`, `parseBatchItemPayload`, `parseBatchItem`) | A4 |
| "May the delete go on?" | **No.** Written out in `reserveConsuming`, `repoDelete` and `batchDraw`, and in part once more in `sendDelete` | A1 |
| A new kind of approval | **No.** `reserveConsuming` has 449 lines, `reserve` 316, `reserveBatch` 493, with the same first and last steps | A2 |
| Writing a setting back | **No.** `restoreKind` is one chain of `if` with 418 lines. Each kind has its own loop, pacing and error record | A3 |

ORDER's part 2, "One function per question", has none of these last four.

## 2. The cuts

Sorted by lines saved within each mark.

### A. Nothing lost

| | Cut | Rows | Source / tests | Confidence |
| --- | --- | --- | --- | --- |
| A1 | One list of what stops a delete, and one of what stops an opening, asked by every entry | 8, 11, 12, 13, 19, 27, 30, 40, 45, 52 | 170 / 240 | Medium. The endings differ per entry, and existing tests pin the wording |
| A2 | One path for approvals without batch or budgets | 29, 39, 43 | 150 / 170 | Medium |
| A4 | One table for the state's fields | 8, 11 to 15, 17, 19, 23, 25, 26, 29, 30, 39, 42 to 44, 51 | 140 / 120 | High that it works, medium on the number. It also removes about 130 lines that exist today, not counted here |
| A3 | Settings are written from the same table that reads them | 10, 18, 20, 22, 24 | 130 / 120 | Medium. Environments and webhooks keep code of their own |
| A5 | Row 49 (387 step 3) isn't built. It only rewrites handlers | 49 | 120 / 20 | High on behavior. **Unsure:** whether [#387](https://github.com/CLDMV/gh-broker/issues/387) counts as fixed without it |
| A6 | Tests as tables, see below | 8, 30 | 0 / 150 | Medium |
| A7 | Row 28 becomes part of 26: "open or closed, and why" is one more detail that `relink` compares and sets back. It has to look once more after the code is pushed | 26, 28 | 70 / 80 | High |
| A8 | The section "not done by this version yet" goes. With one release for everything it is always empty. Instead a test in the last row fails while an entry has no `write` | 6b | 20 / 40 | Medium. 6a is in work and may have part of it |

**A6, rows that prove the same thing** (numbers of the test table in [385.md](385.md)):

- **48, 70, 84 and 85** ask at four entries whether the copy is there, whole, fresh and equal. That is one table, entry by fault, and it is A1's table.
- **23 to 28, 92, 93 and 96** each give one answer of GitHub and expect "value", "none", "not available" or "unread". One table of answers, with the ones from [TRY-RESULTS.md](TRY-RESULTS.md) as data.
- **58, 72 and 80** each damage a copy on disk. One helper with the kinds of damage; 72 keeps its own case, because there the delete has happened.

### B. Something lost, no decision of the owner found

| | Cut | Row | Source / tests | What the owner would notice | Confidence |
| --- | --- | --- | --- | --- | --- |
| B1 | The repo is made public by somebody during the scrub: the broker refuses and says "make it private again, then go on", instead of switching a second time by itself. The first switch stays, and nothing moves while the repo is public | 12 | 60 / 90 | One click on GitHub, in a case only a second person causes. Rules lost by it on Free are compared and set again after `publish` anyway | Medium. It borders on "private from the start", so **better mention it** |
| B2 | Every public fork is refused at the reserve, also one without issues | 12 | 25 / 40 | He has to take a fork out of its network first. As far as known, none of the repos is one | High |
| B3 | The Pages address is tried once. If it is still taken, that is a recorded item, and `settings_restore` is called again | 22 | 15 / 20 | Nothing; the agent calls again. In the try the address was free after 18 seconds | High |
| B4 | A second search report for the same state replaces the first, instead of "the one with more places counts" | 17 | 15 / 20 | An agent could hide places by reporting twice. **Only acceptable if the approval says that there was an earlier report with more.** Otherwise keep it | Low |

### C. Touches a decision of the owner

Only C1 is worth asking about. The others are here so that the price is known.

| | Cut | Rows | Source / tests | What he would lose | Which decision |
| --- | --- | --- | --- | --- | --- |
| **C1** | The copies aren't compared again every 3 minutes while the approval waits. The full comparison stays at the reserve and before a draw. Right before the delete comes the short look that `publish` has | 30 | 90 / 120 | An edited **review**, or an edited comment on a commit, between the reserve and the delete goes unnoticed (an approval lives 15 minutes). New and edited comments, pushes and releases are seen until seconds before the delete, so better than today's plan | 385, decision 11: "the gap of about ten minutes for comments stays, and the approval names it". Its sentence changes |
| C2 | `settle` for records, `retire` as a call, the rare rest | 42, 43, 44 | 1,240 / 1,490 | After a rare fault he types a root command himself. Those commands exist or come with [by-hand-on-server.md](by-hand-on-server.md) | BY-HAND pieces 11, 12, 13 |
| C3 | Copies of release files, discussions and files in texts, artifacts | 34, 36, 38 | 850 / 1,030 | Nothing for the repos concerned, which have no releases and no discussions. A repo that has them stops before the delete until each kind is left out by name. **Pictures in issue texts belong to 36, and those repos may have some** | 385 version (c), BY-HAND piece 9 |
| C4 | Names of packages from workflow runs | 13 | 440 / 530 | A package that only a run names isn't found | 390, packages in full |
| C5 | Unarchive, discussions on and off | 40 | 220 / 260 | He unarchives by hand first | BY-HAND piece 10 |
| C6 | Deleting copies as a call | 39 | 200 / 240 | He deletes them with row 31's root command | BY-HAND piece 8 |

**Why C1 is sound.** The repeated comparison was designed before "private from the start". Since row 12 the old repo is private when its copies are made, so only people with access can still write there. The short look fails closed: different or unread means no delete, no code used, and the reservation stays. It needs `publish`'s look, so that function has to exist before the third part of 30. In the table 29 already stands before 30.

**It isn't quite free:** the short look's list of edits was tried on issues, pull requests and comments on lines, not on comments on commits. Row 30 copies those, so one request for the newest of them should join the look.

## 3. The shared pieces

### A1. What stops a delete, what stops an opening

```ts
// src/scrub/stops.ts
type Stop = { text: string; ends: "keeps" | "voids" | "halts" };
interface DeleteFacts { chain: ChainRecord; identity: RepoIdentity; issues: number; holding: number; recorded: number; npm: Provenance; /* 30: */ copies?: CopiesState }
const DELETE_STOPS: ReadonlyArray<(f: DeleteFacts) => Stop | undefined>;
export function deleteStop(f: DeleteFacts): Stop | undefined; // the first that applies
export function openStop(f: OpenFacts): Stop | undefined;
```

- **Used by** `reserveConsuming`, `repoDelete`, `batchDraw` and the look under the lock. Each entry keeps only its own ending: refuse, void the reservation, drop the item, leave it ready.
- **A row then adds one entry to the list,** not a check at two to four places: 8 and 30 (settings, copies), 11 (packages), 19 (questions not answered), 27 (another list), 45, 52. For the opening: 12, 13, 19, 40.
- **Cost** about 100 / 110 new, and about 200 lines moved. **When:** before the second part of 8. It touches `reserveConsuming`, `repoDelete` and `batchDraw`, so nothing else may change those meanwhile.
- **Bring `confirmDelete` along.** Row 15 plans it for the four places that confirm a delete. `reserveConsuming` and `repoDelete` have about 35 nearly equal lines for it.
- **Watch out:** an entry must not lose a check it has today. First a test that lists, for each entry, which stops it asks; then the move.

### A2. An approval without batch or budgets

```ts
interface SimpleKind<F> {
	needs: readonly ArgName[];
	facts(at: Subject, reads: Reads): Promise<F | Stop>; // compared by stillApproved
	lines(f: F): Blocks[];
	act(at: Subject, f: F): Promise<Result>;
}
const SIMPLE: { publish: SimpleKind<PublishFacts>; copies_delete: SimpleKind<CopyFacts>; retire: SimpleKind<RetireFacts> };
```

- **Used by** 29 (`publish`, also after an abort), 39 and 43. `open`, `delete`, `npm_ack` and `batch` stay as they are.
- **Shared:** token, connection, slot, clock, claim under the lock, waiting for the code's time, `pending`, `cancel`, using the code.
- **Cost** about 90 / 100, inside the first part of 29. Saves about 80 in each of the three rows.
- **`Subject` isn't always a chain:** 39 deletes a folder whose scrub may be over.

### A3. One entry per setting, for both directions

```ts
// src/core/verbs/scrub/settings.ts, as built (row 7a)
interface Reads { list(route, params, spec): Promise<{ rows }> }       // row 8 adds more
interface SettingWriter { addCollaborator(…): Promise<void>; addTeam(…): Promise<void> } // ScrubGithub extends it
type Write =
	| { item: string; send: (gh: SettingWriter) => Promise<unknown> }
	| { item: string; refused: string };                               // the reason isn't saved yet
interface Setting {
	read(at: { owner; repo }, reads: Reads): Promise<unknown>;
	items(saved: unknown): string[];                                   // names
	same(saved: unknown, now: unknown): boolean;                       // the whole kind
	write(at: { fullName }, saved: unknown): Write[];                  // names the same items as `items`
}
const SETTINGS = { collaborators, teams };                             // the key is the snapshot kind
const settingOf: (kind: string) => Setting | undefined;
```

- **Used by** 8 (reads), then 10, 18, 20, 22 and 24, mostly as entries. One loop does pacing, sending, reading back and recording the failure.
- **Cost** about 70 / 60, in the first part of 8. A setting is spread over five places today: `readSnapshot`, `restoreItemsOf`, `restoreKind`, `projectKind` and the client in `github.ts`.
- **Old kinds move only when a row touches them.** Moving all of them at once would cost more than it saves.
- **Shape and row 50:** As built, an entry writes through named client methods (items are names, `same` takes the whole kind, a write can be refused with a reason, no `when` until a row uses it; table in `src/core`, loop in the service), so for row 50 each client method checks its owner, not the table.

### A4. One table for the state's fields

```ts
type Field<T> = (value: unknown, place: string) => T;       // throws, as today
const CHAIN_FIELDS: { [K in keyof OptionalChain]-?: Field<NonNullable<OptionalChain[K]>> };
export function optional<T>(value: Record<string, unknown>, place: string, fields: FieldsOf<T>): Partial<T>;
export function approvalPayload(value: Record<string, unknown>, place: string): ApprovalPayload; // reservation, batch and item
```

- **`SAID` in `types.ts` already works this way.** A field without an entry doesn't compile, so none can be saved and then dropped on reading.
- **Used by** every row that saves something. A field is one line instead of a check and a copy.
- **Cost** about 60 / 60. One test gives every field a wrong value, so later rows need no test of their own for that.
- **When:** after 3b and 6a are in, because both may change `types.ts`. Rows don't have to wait for it, but each one before it is written the old way.

### Already in the plan, only to be kept to

Row 30's brief should fix one interface for a kind of copy (list, total, key, what counts as changed, how it is stored), so that 32 to 38 bring entries. The sizes seem to assume it, so nothing is counted here.

## 4. Looked at, and not to be cut

**Guards that look like too much**
- **Before a delete:** the completeness test of the inventory, the full comparison at the reserve, reading copies back from disk, opening the git bundle again (35, 37), the search for LFS in all of the old code.
- **Around `publish`:** the short look before and right after the switch, and once more 10 seconds later. The first two catch a push in between; the third is there because GitHub can show an old state for some seconds.
- **Around the switch to private (12):** reading branch protection again right before it. On Free the rules are gone afterwards. The check whether the token may change the visibility was asked for by the owner.
- **The search (9, 14, 16, 17, 25, 27):** each covers another way for a name to come back, and they are safe only together. The late original in 25 stays for the same reason.
- **The look at a half-done public switch when the daemon starts (29).** `settleSwitches` runs there already for Actions, so the second case costs little.
- **Settle's three comparisons** are one function called three times. Hand-over's marks of running calls are what makes hand-over safe.

**Rows that look as if they could go**
- **26 saves links and fields for every issue,** although every try showed that they survive a move. Not tried on Team or into a third repo. If Run A shows the same there, saving could shrink to written-again issues. The comparison before the delete stays until then.
- **45, 46 and 47** are open bugs (#479, #485, #394, #398), and every open scrub bug is to be fixed.
- **48 with `--hash`:** oddly named items must be possible by hand too.
- **50 changes about 125 calls by one word each.** The wrapper could pick the client by the repo's name instead, but then a wrong token is no longer a compile error, and calls by node id name no owner. Not worth it for a tool that deletes repos.
- **51 to 55:** personal repos in full. The checks of the account and of the client's name are the protection there.
- **41, `site` and 19** are decided as they stand.

## 5. What can be built now

**Nothing here changes these, and their "Needs" are met:** 21, 41, 46.

**Nothing here changes these, once the part in work is in:** 3c (after 3b), 9b (after 9a). 6b (after 6a) too, apart from the small A8.

**Unchanged, but waiting for other rows:** 14, 16, 23, 25, 31, 32, 33, 34, 35, 36, 37, 38, 42, 44, 47, 48, 50, 51, 53, 54, 55 (34, 36, 38, 42 and 44 unless the owner takes C2 or C3). 17 changes only if B4 is taken. With A4 their state fields become shorter; nobody has to wait for that.

**Decide first:**

| Row | On what |
| --- | --- |
| 8 | A3 in its first part, A1 before its second |
| 12 | B1, B2 and A1 |
| 10, 18, 20, 22, 24 | A3, through 8 |
| 11, 13, 19, 27, 40, 45, 52 | A1 |
| 26, 28 | A7 |
| 29, 39, 43 | A2 |
| 30 | C1 and A1 |
| 22 | B3 as well |
| 49 | A5 |

## 6. Not checked

- [386.md](386.md) only its beginning; [390.md](390.md), [420.md](420.md) and [385-no4-brief.md](385-no4-brief.md) not to the end. Cuts may be missing there, and A8 rests on 385's test table.
- Whether A1 and A3 need changes to existing test lines. Probably some, because tests pin refusal texts; those need a sign-off.
- "None of the repos has it" comes from the task and ORDER, not from a look at the repos.
