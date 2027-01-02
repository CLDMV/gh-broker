# Ways out by hand on the server

The rule: whatever an agent can do to get a stuck scrub going again must also be possible by hand on the server, for oddly named items too. The normal walk stays the agent's. Design only, by reading only. Line numbers are da6a95db (383b), without a file `src/scrub/service.ts`. Commands are `sudo gh-broker scrub …`. Each uses the function the call uses; none has a rule of its own.

| | Way out only the agent has | From | Smallest root command | Same function | Source / test |
| --- | --- | --- | --- | --- | --- |
| 1 | None: the agent is gone or its key is lost | code | `hand-over <scrub id or repo> --agent <user> --key <sha256>` | part 1 | 398 / 644 |
| 2 | See what is stuck | code | `status [<chain>]` | the builder of `session_status`, for all agents, showing nothing more. `docs/scrub.md` 375 changes | 311 / 316 |
| 3 | Write an issue again whose move back is stuck | 536 part 5 | `resolve <chain> <record> --rebuild` | `settleAll`, `factsFor`; refuses within the hour like the call | 25 / 50 |
| 4 | Send the word list again, or approve words added later | 536 part 1 | `words <chain> --file <path>` | the function that takes a list from `issue_search`, so an approved list never gets shorter | 65 / 90 |
| 5 | `accept` and `unread` for a delete that would refuse without them | 385 | `accept <chain> <name>`, or `--unread <row>` | the check of the argument. Ends with the delete, so a second try doesn't inherit it | 45 / 70 |
| 6 | Record that the repo was deleted, but not by the broker | settle 3, row 39 | `resolve <chain> delete --elsewhere` | `settleAll` | 20 / 40 |
| 7 | Record an issue moved by hand with "Transfer issue" | settle 3, row 40 | `resolve <chain> <record> --moved` | `settleAll`; the place comes from GitHub, not from the command | 25 / 45 |
| 8 | Tick off a switch that was put back | [asked-once](asked-once.md) | `switch-done <chain> <name>` | `tickSwitch` | in asked-once |

**New: 425 source and 675 test lines,** without row 8, with one addition of 5 / 15 named in part 2. Rows 3, 6 and 7 are one pull request with settle 3; row 5 comes with or after 385's argument.

- **Rows 3 to 7 save through `saveRootRecord`** (cli 627), extended from delete approvals to every approval of the chain: a waiting one is void, a used one refuses. The next approval prints what root did, with the date, inside its digest.
- **Row 4 reads a file an agent wrote:** `O_NOFOLLOW`, a regular file only, a size limit. It prints the words and asks before it saves; otherwise a link would make root read any file. Words added this way are marked as root's in the next approval.

## 1. `hand-over`

A scrub is tied to the agent's user name, on every chain, and to the key, of which the broker keeps only the hash.

| What is gone | Who can go on today |
| --- | --- |
| The session only | Another session of the same user, with a continuation and one code |
| The user, key still there | **No other user.** A step answers `no live session in any of your chains`, a continuation `the chain belongs to agent …`. Root can add a user of the same name again (`agent add`), who then goes on with the key |
| The key | **No agent can take a step;** the same user still sees `session_status` and `pending`. First look for the key in the old `lock.json`. Without it root can only give up: `retire`, move the issues back by hand, `lock-clear` |

**The key never leaves the agent.** The new agent makes it and passes on its hash, which is no secret. So there is no key file, and nothing to print, own or delete. It learns this from the help, in the description of `session_status`:

```
To take over a scrub whose agent or key is gone, make a key of your own, in a file only you can read: (umask 077; set -C; head -c 32 /dev/urandom | base64 | tr -d '\n' > ~/.scrub-key). "sha256sum ~/.scrub-key" gives its hash. Give the owner this one line to run, and never the key: sudo gh-broker scrub hand-over OWNER/REPO --agent YOUR-USER --key HASH. Then session_status shows the scrub, and a continuation (reserve, kind "open", continuation: true) goes on with one code. The key is your scrubToken from then on.
```

**What it refuses:**

- `--key` that isn't 64 lowercase hex digits, or that a scrub has, or had before its first hand-over: `heldBy(scrubs, hash)`, below.
- A user who isn't both in `config.scrub.agents` and a registered agent (`registeredAgents`). The running broker read that list at its start, so the command adds: `If you added <user> just now, restart the broker first.`
- **A running call.** Today only the daemon's memory knows them (`createInFlight`, 1279). `src/lock.ts` has what is needed: a link whose target is `<process id>:<start time>:<random>`, and `gone()`, which tells whether that process still runs. `withLock` itself holds only while its work runs without a pause, so `lock.ts` gets two small functions over the same parts: `mark(folder, name)`, which gives back its own removal, and `marks(folder)`.
  - **One place, no check per action:** `enterInFlight` makes the mark in `running/` beside the state file, under a random name, while it holds the state's lock (`lockedState`). `hand-over` looks and saves under one hold of the same lock. So either root sees the mark, or root has saved and the action's first look, which comes after the mark, refuses. No mark, no call. Removing it needs no lock; one that can't be removed is tried again with the next mark.
  - **Mark first, then look or save.** Two places do it the other way round and change: the last section of `batchDraw` (3671, after the save of `drawn`) and `openSection` (4889, after the save of the chain). Both take the lock once, make the mark and save inside it; a save that fails removes the mark.
  - **`marks` refuses when it can't be sure:** no folder, a folder that can't be listed, an entry that can't be read. The daemon makes the folder at its start, so a missing one means an older broker is still running, with calls nobody sees: `Restart the broker, then run this again.` The same for a call that hangs. `asideOf` takes a missing folder as empty and isn't used here.
  - **A dead daemon's marks count for nothing,** also when its number is in use again, because the start time differs. A mark without a start time counts as long as its number is in use; the refusal then names the file and the process, as `heldText` does. At its start the daemon removes dead marks, and those with its own number that it didn't make (the rule in `stale`).
- **A used approval that hasn't expired.** The body of `withoutDeleteApprovals` (`reservations.ts` 211) becomes `withoutApprovals(state, covers, …)`. The delete form calls it with its own condition, `hand-over` with "carries this scrub's key", for every kind. It also keeps the wait for the slot, and drops only this scrub's ready batch items; drawn ones stay drawn. **A delete younger than 10 minutes:** `openDeletes(chain, now).recent`, as `retire` does.

**The marker on the holding repo stays as it is.** The scrub gets an optional `markerHash`, set at the first hand-over to the key's hash until then and never again. `markerHashOf(scrub)` gives `markerHash ?? tokenHash`, for everything that compares the marker: `wantedMarker` and `markerSignature`, both comparisons in `MarkerKeeper.look`, `markerRefusal` (both comparisons), `requireOurMarker` (11609), and `lock-clear` (cli 1155). **The old key opens nothing new.** `heldBy(scrubs, hash)` finds a scrub by its key or its `markerHash`. It replaces the three copies of `tokenClash` (1833, 2530, 3058), for single and batch, with `This key belonged to scrub <id> before it was handed over. Make a new one.`

**The lock, checked in the code.** No deadlock: taking it, marking and letting go run without a pause, never across a wait for GitHub, and `lockedState` lets a section that already holds it through. Calls in the one daemon therefore never meet each other at it, however many run. Only another process can hold it, in practice a root command that is saving. Then the daemon waits up to half a second, during which all its calls stand still, as for every save today; after one vain wait, later calls try once without waiting. The caller sees `Nothing was run: another gh-broker process (<id>) holds the lock on …`, with `heldText`'s way out. No operation is counted and an item that was to be drawn stays ready. No code is used either, except in `session_open`, where the save after the code can fail in the same way today. `hand-over` must not hold the lock while its question waits: it looks again after the answer, and asks anew if something changed. **`lock_release` has no mark,** so its section (11663) compares the key again. Otherwise an old key's call that was reading while root saved would still release the lock.

**What it does,** in one save: all chains of the scrub get the new user, finished ones too, so that open switches can still be ticked and `publish` still works. The scrub gets the new key, sessions end, approvals are void, `holdingLock.user` changes. Halts stay. It asks first, and without a terminal it refuses:

```
Hand scrub 7c1e… over to user agent-b, with a new key?
 example-org/repo: created, 12 of 40 issues back. Agent agent-a, session sess-1 LIVE until Dec 27, 2026, 5:10:00 PM PST. Last action: issue_transfer_back, 4:02:11 PM PST
 example-org/other: finished. Agent agent-c, no session
A delete of example-org/repo is waiting for a code. It will be void.
agent-a and agent-c lose access to every repo above. The old key stops working.
[y/N]
```

"Last action" is the newest time the state has for the chain; where it has none, it says so. Afterwards it lists halts, which the new agent's first call will name, and switches still open, which hold nothing. The journal and `manual.md` name the scrub and both users, never the key or its hash. Every later approval of a chain has one line: `Handed over from agent-a to agent-b by root on Dec 27, 2026.`

**A mistyped hash, or a second loss:** run it again with a new key. `import` of an older state brings the old user and key back; run it again then too. **What the new agent has to do without the old one's files:** clone the code again and clean it again, before the delete from the repo, after it from 385's saved copy; read `session_status` for where the scrub stands; send the word list again only if the broker asks. The old agent keeps what it had on its disk. **Size.** `hand-over` 398 / 644 as built, the approval's line included. `status` is a pull request of its own on top of it (row 3c), 311 / 316 as built, about 150 of the source moved. The marks are about 60 / 100. Build them first, as a pull request of their own right after ORDER row 3, so that rows 4, 12, 27, 30, 40 and 47 build on the new order in `batchDraw` and `openSection`. Files: `lock.ts`, `store.ts` (the folder), `service.ts` (`enterInFlight`, `batchDraw`, `openSection`, `lockRelease`).

**Rows that fail first,** `tests/scrub-hand-over.test.vitest.mts`: the walk goes on under another user, and under the same one with a new key; a running call, then a killed daemon; root's save held between look and save, for an open move in `issue_transfer_out`, `abort` and `issue_transfer_back`, for `finish` with a lock owed, and for a draw of an opening: nothing is sent and no chain is added; a marks folder that is missing or can't be read; a failed save leaves no mark; the old key's `lock_release` during the save; each refusal changes nothing; two hand-overs in a row with the marker unwritable, then a move and a delete go through; the old key with a new scrub id, single and batch, with the marker still there; finished chains and a chain of a third agent; a halted chain; the slot's wait; `lock-clear` afterwards; the question and the approval's line exactly.

## 2. Already possible by hand

| Way out of the agent | By hand |
| --- | --- |
| `settle.halts`, `settle.lost` | `resume <chain> --accept-shift`, `--after-squat`, `--after-batch`. `lost` without a halt is new: `--after-squat` takes it too, 5 / 15, in 536 piece 7 |
| `settle.waive`, `restore_waive`, a lock that can't be set (517) | `waive <chain> <kind> <item>`, with `--hash` for an odd name ([414.md](414.md), ORDER row 48) |
| settle 2: records, a late delete | `resolve … --adopted`, `--gone`, `--not-transferred`, `claim`, `delete` |
| settle 3: comments that don't add up (42), third delete (43), a placeholder with comments (44) | Delete it on GitHub's page. Then `resolve … --gone` for 42, `resolve … delete` for 43; for 44 `placeholder_delete` records it. Read in 386's design, not run |
| `retire`, deleting copies, `lock_release`, `batch_cancel` as calls | `retire`, `scrub copies delete`, `lock-clear` (also with `--hash`), `batch-revoke` |
| `publish`, `site`, unarchive, discussions, artifacts | GitHub's settings page, or a download; the next `session_status` looks |

**Nothing needed:** `accept` at the opening (private-first), `pulls`, `cancel`, `session_close`: nothing is stuck, or it ends by itself. A draw refused for a new package (390) halts nothing: the item is reserved again. `finish`, also with `private: true`, is the normal walk; without an agent it follows `hand-over`. Rows 3, 6 and 7 take a node id, rows 5 and 8 a fixed name, and `hand-over` takes the repo's name where the scrub's id is odd, so none needs `--hash`.

**Accepted (third look). Two notes for the builder:** a save that fails after the mark also frees the running call's entry in memory, not only the mark; `session_open` keeps its text that the code was used.

**For the builder of `hand-over` (row 3b):** reserve looks once before its mark.

**For 3b, from the review of 3a** ([555-marks-review.md](555-marks-review.md)):
- `reserve` looks once before its mark: after the mark it reads the state again and compares the key, otherwise the call goes on with the old key and could take the slot.
- `hand-over` refuses while `versionWarning` reports another version running: after an update, a downgrade and another update the folder exists although the old broker makes no marks.
- `batch_approve`, `batch_cancel`, `cancel` and `session_close` have no mark: voiding the reservation, revoking the grants and closing the sessions with `closedAt` go into one save.
