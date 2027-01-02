# Review: ORDER row 7a, the settings' table

Read: `92690952..53620d6a` on `804cafe3` (worktree `settings`, clean). By reading only, no test was run. **M** = must fix, **S** = should, **N** = note.

**The shape holds for the later rows, and nothing visible changes.** One must-fix: an item's name and a team's right are each decided twice inside the entries. Fixed later, it would touch both entries again, and six rows would have copied it by then.

## Must fix

**M1. `items`, `same` and `write` each work out the name and the right on their own, and they don't agree.**

- **Name.** `items` throws on a row without a login or slug. `write` skips the same row without a word (`if (!login) return []`, `if (!slug) return []`). Today the skip is never reached, because `settings_restore` calls `requireReadableSnapshot` first. But an entry whose `write` names an item differently from `items` leaves a chain that can never finish, and the later entries have harder names (a webhook's id and host, a rule's pattern).
- **A team's right.** `write` takes `permission ?? role_name`, `same` only `permission`. Two teams without `permission` and with different `role_name` are "match" to `settings_diff`, while the restore would write different rights. The old code did the same, and GitHub always sends `permission`, so nobody has seen it.
- **Fix:** `write` reads its rows with the name key (`snapshotRows(kind, saved, name)`), and both skips go. One small function gives a team's right, and `same` and `write` both use it.
- **Rows:**
  1. For every entry in `SETTINGS`: `write(...)` names the same items in the same order as `items(...)`, and a row without its name throws in both. Later entries add only their sample to it.
  2. `settings_diff`, teams saved as `[{ slug: "infra", role_name: "write" }]`, live `[{ slug: "infra", role_name: "admin" }]`: mismatch.

## 1. Do the later rows fit?

Yes. Each need below is met by something optional or added beside what is there. None changes the two entries.

| Need | Row | How it fits | What changes |
|---|---|---|---|
| A read that fails or isn't allowed | 8 | `read` answers `unknown`, and `{ unread }` exists already (`isUnread`, `whyUnread` in `rest.ts`; `differences` understands it). `Reads.list` throws with GitHub's status, so **one** wrapper around `entry.read` makes it `unread`. Collaborators and teams stay outside the wrapper, called by name as now, and still refuse the snapshot | New code around the entries |
| "None" and "not available here" | 8 | A value the entry returns, from the status and text of the error | The entry itself |
| GraphQL and single requests | 8, 10 | More members in `Reads` | `Reads`, its one maker in `snapshot.ts` |
| Two entries from one read | 10, 24 | A member of `Reads` that hands out the repo's answer read once. `readSnapshot` has it already | Same |
| Organization lists, the repo's id | 10 | One more field in `at` | The call |
| Read, but not written yet | 8 | `write` becomes optional, as in smaller.md | One line in `restoreKind` |
| Looking before writing (a rule with the same name, a workflow's id) | 18, 20 | Inside `send`, with a read added to the client interface | `SettingWriter` |
| A second request in one write | 22 | Inside `send`. **It needs a slot of its own**, as a webhook's create and activation have today: `send: (gh, slot) => …`. A function with one parameter still fits | One line in the loop |
| Only once public, before or after Actions | 18, 20, 22 | Optional `when` on the entry. Where it depends on the item: a third form of `Write`, `{ item, waits }`, and `private` in `at` | Loop and call |
| Reading back | 18–24 | `same` over a whole kind also takes a list of one: `same([saved], [now])`. So the loop or `send` can compare one item | Loop |

Three things those rows have to do **outside** the table. They belong in their briefs:

- **Row 8: a setting that is read but can't be written yet must not count as "to be restored".** `restoreItemsOf` now asks every entry. If row 8 saves its kinds in `snapshot.kinds`, `unrestoredItems` counts them, and no chain can finish until rows 18 to 24 are in. Count only entries with `write`, and look at `unread` and "not available" before `items` is asked, in one place.
- **Row 20: GitHub's reason isn't kept today.** `recordItemFailure` saves item and status only. The 422 for an App in the exceptions needs a field in the state.
- **Every new kind** also has to go into `RESTORE_KINDS` (`actions.ts`) and `ACCESS_KINDS` (`service.ts`). Writing goes by the order of the call's kinds; the order in 385.md is enforced nowhere.

## 2. Does anything visible change?

No.

- **Requests:** same five lists, same order, same parameters. The entries send their first request at once, so `Promise.all` starts them as before.
- **Writes and pacing:** one slot before each write, none for a refused one, one at a time, in the snapshot's order. A rate limit ends the call; everything else is recorded with its item.
- **Texts and state:** a wrong `oldName` was passed on as an `Error` and is now a plain object. Both are saved as `{ item: "teams", status: 0 }`.
- **`snapshotRows`:** `recordsOf` and `isRecordArray` accept the same rows (a list inside a list too), so it throws in the same cases with the same words. It now returns a new list with the same rows; no caller depends on that.
- **`compare.ts`:** the two branches that went only served these two kinds.

**The case the builder names can't hide a difference.** Before, a list with a nameless row was compared raw, in every field and in order; now only name and right count. For that to hide something, **both** sides need a nameless row:

- Live: `walkList` refuses a list with a row without login or slug, so the read fails and the diff refuses.
- Saved: `items` throws on it, so the chain never reaches `restored`, and `settings_diff` runs only from there on.
- On one side only: the name becomes `null`, which equals no real name. That is a mismatch.

A row that is no row at all is left out of the comparison, before and now. The same two checks keep it away.

## 3. One function per question, and what can go

- **S1. The reason of a refused write reaches nobody.** `refused: "missing role_name"` goes into `recordFailure`, which keeps only the status. `manual.md` says "failed without an HTTP status from GitHub — retry settings_restore", though a retry can't help. That is as before, but the interface now promises a reason. Leave the words as they are in this row, and say at `Write` that the reason isn't saved yet. Row 20 saves it, together with GitHub's.
- **S2. The two client methods are declared twice,** in `ScrubGithub` and in `SettingWriter`. `ScrubGithub extends SettingWriter`, and the two declarations in `github.ts` go, with their three comments, one of which names a route that isn't used. Every later row then declares a method once.
- **S3. `id` says what the key in `SETTINGS` says already.** `new Map<string, Setting>(Object.entries(SETTINGS))` does the same without `id`. Doing it later touches both entries.
- **S4. `LADDER`:** the `.map(([role, permission]) => [role, permission])` does nothing. `new Map<string, string>([...])` is enough.
- **N1. `customRolesLine` in `service.ts` has its own list of the usual roles.** It lacks `triage_plus` and ignores upper and lower case, `LADDER` doesn't. Older than this row, and one function would change a text: an issue of its own.

Together about 15 to 20 lines less in `settings.ts` and `github.ts`. The rest is needed; about 45 lines are moved.

**Tests, 262 lines.** About 25 can go:

- **"records %s with its item":** three statuses through one loop and the unchanged `recordFailure`. One is enough; `scrub-restore.test` has 403 for a collaborator and 404 for a team.
- **"sees %s":** "another name" is "added" and "gone" together, and "none at all" takes the same path as "gone" since the shape guessing went. Three of five are enough.
- **"the names", third throwing row** (`"docs"` among the teams): `scrub-snapshot-service.test` proves it for labels, through the same `snapshotRows`.
- **"does not take something that is no list":** builds the harness of `diffOf` a second time. Give `diffOf` the saved kinds as an argument.

Keep the rest. The order with slots, the item sent again, the rate limit, the order of the reads and `affiliation: "direct"` stand nowhere else in this form.

# Second look: `626ae7b9`, `1be76525`, `6bf79b13`

Read against `53620d6a`, worktree clean. No test was run here. **Accepted: `6bf79b13`.**

**M1 is fixed.** The name comes from one key and the right from one function, and `items`, `same` and `write` all get them from there. Both silent skips are gone. Both rows are there: the one over every entry, and the team whose right stands in `role_name`. S1 to S4 and the test cuts are in too. `customRolesLine` is #557.

**Is `listEntry` the smallest honest form?** Yes, for these two. Two loose helpers would be about as long, and an entry could forget one of them. What is left in each entry is really its own: the route, the call, and what a missing or unknown right means.

**Does an entry that isn't a plain list fit?** Yes. `listEntry` is only one way to make a `Setting`; the table, `settingOf` and the loop know nothing of it. Rulesets, Pages and topics are written as plain objects with `read`, `items`, `same` and `write`, and neither the factory nor the two entries change.

**What changed besides:** in a chain whose name isn't owner/repo, unreadable team rows now throw before the name is refused. `requireReadableSnapshot` comes before both, so nobody sees it.

Two suggestions, neither holds the row up:

- **S5. The name promises more than it does.** `listEntry` compares a name and a right, nothing else. Deploy keys, automatic links or rulesets are lists too; put through it, every other field that differs would be "match". Call it `accessEntry`, or say in its comment: only for lists where a name and a right are the whole setting.
- **S6. The test over every entry takes only lists with a `write`.** It spreads the sample and adds `{}` as the bad row. Pages is no list, and row 8's entries have no `write` yet, so row 8 would have to change the loop. With a sample of `{ good, bad }` for each entry, and entries without `write` left out of that half, later rows only add a line. A plain `import { SETTINGS }` does as well as the import through a variable, which makes everything `any`.
