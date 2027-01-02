# Build brief: ORDER row 6, #385 no. 4, the list before the approval

**Two pull requests, one after the other.** Each makes sense alone and goes into `next` alone.

| | What | Source / test |
| --- | --- | --- |
| **6a** | The table `src/scrub/inventory.ts`, the test that nothing of GitHub is missing in it, the table in `docs/scrub.md`, `manual.md` from the table | 600 / 500 |
| **6b** | The list in the approval of a first open, a delete and both batches; a delete whose saved settings changed since is refused | 300 / 400 |

The sizes are estimates. The table alone is about 420 lines, so the planned 630 / 600 don't hold.

Base: worktree `390d`, `d5c43a04` or later (53d6f869 adds only tests and one docs line). Line numbers are of that state. **This brief wins over [385.md](385.md).** Read there only: part 1 (the 102 rows), part 3 "The reason for each entry" (the texts, word for word) and "Nothing may be left out silently", rules 1 to 3.

## Left out, on purpose
| What | Why | Where |
| --- | --- | --- |
| **The digest** | An approval already saves facts and compares them (`said`, `covers`, `unsaid`). One more line, `list`, does the rest | Nowhere. `digestOf` doesn't exist in the code; its first caller builds it, row 17 |
| **The argument `unread`** | It names settings that couldn't be read. This version doesn't try to read any, so no value would be allowed. What the destruction set can't read refuses every reserve today, and stays so | Row 8 |
| Reading settings, comparing them, "not on this plan" | | Row 8, all of them row 10 |
| `write` and `read` at an entry | Whoever builds a setting turns its entry | 18, 20, 22, 24, 26 |
| Saved copies; packages in `manual.md`; the switches GitHub shows nobody, asked once | | 30; 15; 19 |
| The list in a further session and in an `npm_ack` | Their texts stay as they are | – |

## 6a. The table
### Types, in `src/scrub/inventory.ts` (new)
```ts
/** What the entries look at. A source that wasn't read is absent, which never means "none". */
export interface Sources {
	set?: DestructionSet;
	private?: boolean;
	/** The saved settings' names, from `savedNames`. Absent before the first snapshot. */
	saved?: Record<string, string[]>;
	/** How many issues wait in the holding repo. */
	issues?: number;
}
/** Names, or a count. `[]` and 0: there is none. `undefined`: not looked, or not known. */
type Found = string[] | number | undefined;

interface Base {
	id: string;       // "secrets.actions": group and thing, lower case, unique
	row: number;      // of 385.md, part 1
	label: string;    // singular where `find` gives names
	page?: string;    // below the repo's address: "settings/rules"
	/** public, private: GitHub has it only there. plan: in a private repo only on some plans. */
	repo?: "public" | "private" | "plan";
	find?: (s: Sources) => Found;
}
export type Entry = Base &
	(
		| { result: "first" | "lost" | "hand" | "unknown"; reason: string }
		| { result: "back" }                    // this version puts it back
		| { result: "later"; reason: string }   // GitHub could, this version doesn't yet
		| { result: "look" }                    // this version doesn't read it: row 8 or 10 turns it
	);
export const INVENTORY: readonly Entry[] = [ … ];
export type Section = "first" | "lost" | "byHand" | "later" | "unknown" | "back" | "none";
```

- **A missing reason doesn't compile.** There is no default text. `look` is the one exception: these entries share one sentence, because all of them are gone before the release (rows 8 and 10).
- `find` is pure. **The file reads nothing and calls no GitHub.**
- `repo: "plan"` and `"public"` together are what row 12 calls "needs public". Set `"plan"` at rows 7, 67, 71, 72, 77, 85, 87 and 95, `"public"` at 11, 12, 76 (approval for forks), 88 (private reports only), 94 and "Public forks", `"private"` at "Private fork", 76 (access from other repos) and 101.

### Which entry gets which result
**The rule for every entry, since the owner decides by it:** `back` only what this version does by itself or `finish` insists on; what an agent may do optionally is `hand` or `later`; an answer that can also mean "not allowed to see" is never "none".

Take every line of 385.md's reason tables as one entry, label and reason word for word, with these changes:

| Table there | Here |
| --- | --- |
| Lost | `lost`, except the changes below |
| By hand | `hand`. The ten of row 14 are `unknown` |
| Needs a stronger token | `hand` |
| To be tried | See below; the tries answered most |
| Your choice | `first`, with the texts below: nothing is copied yet |
| Not done by this version yet | `look`, except the changes below. **Its texts say "this version saves it", which isn't true yet.** Row 8 puts them in |
| The 18 rows that "come back today" | `back`, one entry per thing, plus 32 (labels and milestone of a **moved** issue), 42 (numbers of pull requests), 38 (locks) and "Reactions on moved issues". Not "Branches, tags and commits", pins or secret scanning, see below |

**Changes, with their exact texts:**

| Row | Label | Result | Reason |
| --- | --- | --- | --- |
| 20 | Private fork | `first` | GitHub deletes it together with a private repo. Ask its owner to push open work elsewhere. |
| 22 | Old clones | `first` | One push from one brings the removed thing back. Ask everybody to push open work now and to delete the clone afterwards. |
| 23 | LFS files | `first` | GitHub deletes them with the repo, and this version doesn't copy them. Fetch all of them first. |
| 25, 43, 47 | Comments on commits; discussions; notes of releases | `first` | The delete takes them, and this version doesn't save them. Copy those that matter. |
| 42 | Texts, comments and reviews of pull requests | `first` | The delete takes them. This version puts only a short notice on each number, in a closed issue. Copy those that matter. |
| 46 | Wiki (no `find`: a switched-off wiki keeps its pages) | `first` | The delete takes it, and this version doesn't copy it. A wiki that is switched off keeps its pages: switch it on to look, and clone it if it has any. |
| 48 | Files attached to releases | `first` | The delete takes them, and this version doesn't save them. Download those that matter. |
| 41 | Pictures and files in texts | `first` | This version doesn't save them, and GitHub doesn't document what a delete does to them. They can show the removed thing. Save those that matter. |
| 83 | Artifacts | `first` | This version doesn't save them, and they can contain the removed thing. Download those that matter. |
| 93 | Dismissed alerts | `first` | A later scan makes new alerts, and GitHub doesn't say which old one each matches. Note down alert, reason and comment. |
| 94 | Security advisory | `first` | The delete takes its text, and this version doesn't save it. Copy it. |
| 94, 102 | Internal comments and private fork of an advisory; Codespaces | `first` | As in 385.md |
| 95 | The Pages domain | `first` | While the site is off, somebody else may be able to claim it. Verify it or take out its DNS entry. |
| 40 | Edit history of moved issues | `hand` | A move keeps it. An older text with the removed thing can still show there. |
| 40, 99 | Timeline of moved issues; artifact attached to an issue | `unknown` | As in 385.md |
| 51 | Packages | `hand` | What the delete does to each is in the approval of the delete. |
| 33, 36 to 39, 98 | Assignees, "blocked by", issue fields, pinned comment, place on a board, close reason, hidden comment | `later` | An issue that has to be written again loses it, and this version doesn't set it there yet. |
| 34 | Type, parent | `later` | An issue that has to be written again loses it, and this version doesn't save it. Note it down before the delete; it can be set again afterwards. |
| 35, 36, 39, 98 | Order of sub-issues; "relates to"; board linked to the repo; status of an issue | `later` | As in 385.md |
| 56 | Deploy key | `later` | This version saves only how many there are: deploy keys are not restored yet. Add them again by hand. |
| 57 | Webhook without a usable address | `hand` | This version can't create it again. |
| 67 | Part of an environment's protection | `hand` | GitHub or this version can't set it back. |
| 95 | Pages | `later` | This version doesn't switch Pages on yet. Do it once the repo is public. |
| 3 | Visibility | `hand` | The new repo is private. If the old one was public or internal, change it after looking at the result. |
| 22 | Branches, tags and commits | `hand` | The agent pushes the cleaned code, and nothing checks that every branch and tag is there. Look afterwards. |
| 22 | Commit ids and signatures | `lost` | The cleaned commits are new ones, and an old signature doesn't fit them. |
| 32 | Labels, milestone and closed state of an issue that is written again | `hand` | The agent sets each again with a call of its own, and nothing checks that it did. Look afterwards. |
| 38 | Pinned issues | `hand` | The agent sets each pin again with a call of its own, and nothing checks that it did. Look afterwards. |
| 40 | Author, dates, reactions, edit history and timeline of an issue that is written again | `lost` | The new issue is in your name and dated today. The old author and date stand there only as text, if they were written into it. |
| 58 | Secret of a webhook | `hand` | GitHub shows only `********`. The webhook stays switched off until it is entered and you switch it on. |
| 68 | App's rule on an environment (`saved["environments.apps"]`, page `settings/environments`) | `later` | This version reads the rule but doesn't add it yet. |
| 76 | Workflows from forks in a private repo (private repos only; not the same setting as access from other repos) | `look` | – |
| 84 | Dependabot alerts; Dependabot security updates (page `settings/security_analysis`) | `later` | Scrub switches them off for the move, and this version doesn't switch them on again yet. |
| 85 | Secret scanning, push protection, Advanced Security and Code Security (page `settings/security_analysis`) | `later` | This version sets it while the new repo is still private, where GitHub offers it only with a paid product. Check it once the repo is public. |
| 96, 97 | Archived mark; SHA-256 | `back`, `find: () => 0` | A repo with either is refused |
| 0 | Field (a key GitHub sends and nobody here knows; `find` comes with 6b) | `unknown` | This version doesn't know it, so it can't say what it is or bring it back. |

The deploy key's words "deploy keys are not restored" stay, because two existing tests ask for them.

### What `find` looks at
| Entries | Source |
| --- | --- |
| Stars, watchers, public forks, artifacts, deploy keys; all about releases, their files, pull requests | The count in `set`; `null` is `undefined` |
| Security advisories, their comments and private forks | `set.identities?.securityAdvisories` (names); an empty list is `undefined`, because without the right drafts are missing from it |
| Discussions with categories, pins, polls, votes, history | `set.discussions`, but `undefined` when `set.hidden?.discussions` is set |
| Pages and its domain | flag `false`: 0. `true`: `undefined`, because the flag doesn't tell whether there is a site. The wiki has no `find` |
| Tags of immutable releases | `set.stops?.immutable` |
| Secrets, one entry each for repo, environment, Dependabot, Codespaces | `set.identities?.secrets` (names); the environment's is 0 when `saved.environments` is `[]`, as are pinned environments |
| Packages | `set.linked && set.linked.packages.length === 0 && !set.linked.gaps ? 0 : undefined` |
| Issues | `issues` |
| Collaborators, teams, webhooks, labels, milestones, variables, environments, custom properties | `saved[kind]` |
| Secret of a webhook; webhook without a usable address | `saved["webhooks.secret"]`, `saved["webhooks.unaddressed"]` (no host: `webhookHost` decides, for the restore too) |
| "Administrators may bypass" off; App's rule; part of an environment's protection | `saved["environments.bypass"]` (environment names), `saved["environments.apps"]` (environment and the App's slug or the rule's type), `saved["environments.unset"]` (only reviewers without an id). `notSetBack` is the one source of all three and of the printed sentence |

All others have no `find`. Private forks and "Field" get theirs in 6b.

### Functions
| Function | File | Answers | Uses |
| --- | --- | --- | --- |
| `sorted(sources: Sources): Record<Section, Line[]>` with `Line = { entry: Entry; found: Found }` | `inventory.ts` | In which **one** section each entry stands. **The only place that decides this** | `INVENTORY` |
| `handLines(sources: Sources): string[]` | `inventory.ts` | The lines for `manual.md` | `sorted`, `lineText` |
| `lineText(line: Line, repo?: string): string[]` | `inventory.ts` | An entry's text: one line per name, one for a count, one without either | – |
| `savedNames(snapshot: ChainSnapshot \| null): Record<string, string[]> \| undefined` | `service.ts`, next to `restoreItemsOf` | The names in the saved settings; `undefined` without a snapshot. Throws, as `restoreItemsOf` does, when a kind can't be read. A kind the snapshot lacks gets no key, nor do the names taken from it | `restoreItemsOf` for every kind but `actions`, `hasSecret`, `notSetBack`, `unaddressedHooks` |
| `unaddressedHooks(snapshot): string[]` | `service.ts` | The webhooks without a usable address (id, and whether there is no URL at all), for `urllessWebhooksLines`, which says "have no URL in the snapshot" or "have an address in the snapshot that can't be read"; the address is never printed | `snapshotRows` |

**`sorted`, first match wins:**

1. `repo` is `"public"` and `sources.private` is `true`, or `"private"` and it is `false`: `none`, with `(public repos only)` or `(private repos only)` behind the label. `"plan"` decides nothing here.
2. `found` is `[]` or 0: `none`.
3. Otherwise the section of its `result`.

**`lineText`:** `<label> <name> — <reason>` per name; `<label>: <count> — <reason>`; `<label> — <reason>`. With a `page`, ` https://github.com/<repo>/<page>` at the end: `lineText(line, repo)`. A batch passes the text `<repo>`. `handLines` passes none, and the line ends with ` (<page>)`: each line of `manual.md` starts with the repo's name already.

**`handLines`:** the lines of `hand`, `later` and `unknown` (the unnamed "Field" entry only when `find` names one), then one for all of `look`: `This version doesn't read these, so look at the old repo's settings before the delete: <labels, separated by ", ">.` `first`, `lost`, `back` and `none` aren't written: they are nothing to do afterwards.

### `manual.md`
`manualItemsLines` (`service.ts` 6568) keeps its three arguments, because tests call it, one of them without the chain. **The eight fixed lines go**, `handLines` takes their place, with `private` from `snapshot.kinds.meta` and `savedNames(snapshot)`. All other lines stay: "the snapshot holds N webhook(s)" (an existing test wants it), npm, `urllessWebhooksLine`, `waitingLine`. So that no webhook is named twice, pass `webhooks.secret` and `webhooks.unaddressed` as `[]` here. `recordSnapshot` queues the table's lines with `once = true`, because `settings_snapshot` would write them all again. **It must not throw here,** the code is used by then: when `savedNames` throws, pass no `saved`.

### `docs/scrub.md`
A new section `### What comes back, and what doesn't` before "### The manual.md items", with one table: thing, result, reason. The test builds the same table from `INVENTORY` and compares; `look` prints `Not read by this version`. Shorten the bullet list of the manual items to one sentence that points there, and keep the paragraph about the queue. Correct "Values are never restored" only where it says deploy keys are never moved: they aren't **yet**.

### Rows that fail first, 6a
New files `tests/scrub-inventory.test.vitest.mts` and `tests/helpers/inventory-map.mts`.

| # | Test | Before |
| --- | --- | --- |
| 1 | Every GET route below `/repos/{owner}/{repo}` in `@octokit/openapi` (274, in 68 groups), every `/orgs/{org}/…` GET route with `repositor` in it (18), every field of `Repository` (149) and `Issue` (84) in `@octokit/graphql-schema`, every argument of the PATCH of a repo (27) and every key of `full-repository` without `_url` (63) is in the map: an entry's `id`, or a reason why the repo doesn't hold it | No map |
| 2 | A route, a field and a key made up in the test are reported by name; an `id` in the map that no entry has, too | – |
| 3 | Ids are unique; every one of the 102 rows has an entry; a reason is one to four sentences, none is empty, none says "not built" | No table |
| 4 | The table in `docs/scrub.md` is the one from `INVENTORY` | Written by hand |
| 5 | `sorted` puts every entry into exactly one section: all sources empty, all read and none there, all read and one of each, public and private | – |
| 6 | Not read is never "none": without `saved`, with a `null` count, with discussions switched off, with an empty advisory list. The wiki is always "do first" | – |
| 7 | `manual.md` has "Social preview picture" and "Listing on the Marketplace", nothing twice about a webhook or about one environment's part, and nothing about environments for a repo with none | Fixed lines |
| 8 | `settings_snapshot` a second time adds no line twice | Written again |
| 9 | A batch open's draw writes the same lines as a single open | Green before for the old lines |

In the map, name a **group** of routes where all of it belongs together (`"/actions/secrets"`), so a new route in a known group passes and a new group fails. That is a limit; say so in the helper's comment. **Where each route is a setting of its own** (`/actions/permissions`, `/actions/cache`, `/code-scanning`, `/secret-scanning`, `/environments/{environment_name}`, `/issues/{issue_number}`, `/interaction-limits`) a token covers a longer route only by `{parameter}`s. The keys inside `security_and_analysis` are placed too.

**Existing test lines that change in 6a: none.**

## 6b. The list in the approval
### What the person sees
Lines 1 to 3 stay as they are, `destructionSummary` in line 2 too: it says what the delete destroys, the list what becomes of it. For a delete the npm line, `ROOT_ONLY` and the line about discussions follow, as today. Then the list, then what root recorded, then `END OF LIST`.

```text
The list. DO FIRST: 14. LOST: 33. BY HAND: 41. NOT DONE BY THIS VERSION YET: 16. GITHUB DOESN'T SAY: 12. What couldn't be looked at is listed too, whether the repo has it or not.
DO FIRST, before you give the code. Afterwards it is too late
- Private fork example-user/repo — GitHub deletes it together with a private repo. Ask its owner to push open work elsewhere.
- This version doesn't read these. Look, and note down what is there: Topics, Ruleset, Branch protection, …
LOST, and why
- Stars: 34 — Only the person who gave a star can give it again.
BY HAND afterwards, and why
- Secret of the repo NPM_TOKEN — GitHub never gives its value out.
NOT DONE BY THIS VERSION YET. Do it by hand
- Deploy key: 1 — This version saves only how many there are: deploy keys are not restored yet. Add them again by hand. https://github.com/example-org/repo/settings/keys
GITHUB DOESN'T SAY. Look yourself: https://github.com/example-org/repo/settings
- Field example_setting — This version doesn't know it, so it can't say what it is or bring it back.
COMES BACK: Issues: 12. Label bug, docs. Collaborator octo-example. …
CHECKED, AND THERE IS NONE: Custom property, Tags of immutable releases, …
END OF LIST
```

The numbers in the first line count lines. A section without a line is left out. **Without a snapshot** (a first open) the first line ends with ` The settings are saved when the session opens, so their names aren't here yet.`

**In a batch** a list per repo would be about 12,000 characters each, and four repos would pass the limit. So:

- **Directly below a repo's line** only what has names in this repo, one line per entry, without the reason: `- Secret of the repo: NPM_TOKEN, DEPLOY_KEY`. Counts aren't repeated, they are in the repo's line. The repo's full name isn't repeated either: existing tests look for lines by it.
- **Once, after the last repo and before `ROOT_ONLY`:** `For every repo above:` and the sections with the reasons, each entry once, without names or counts, page addresses with `<repo>`. "COMES BACK" and "CHECKED" have only labels there; an entry is under "CHECKED" only when that holds for all repos.
- The last lines stay: `ROOT_ONLY`, the notes, `END OF LIST (n repos)`.

### Functions
| Function | File | What changes |
| --- | --- | --- |
| `listBlocks(repo: string, sources: Sources): Blocks` | `inventory.ts`, new | The blocks of one approval, with the headings above. Uses `sorted`, `lineText` |
| `batchList(all: Sources[]): { under: string[][]; common: string[] }` | `inventory.ts`, new | Both parts of a batch. An entry's section is the first that any repo gives it, in the order of `BLOCKS`. Uses `sorted`, `lineText` |
| `BLOCKS`, `Blocks` | `reservations.ts` 1123 | The order becomes `settled, words, head, first, lost, byHand, later, unknown, back, none`. The two that exist before `lost` stay in front, so `lead` in `reserveResult` needs no change |
| `reserveResult` | `reservations.ts` | New input `common?: string[]` for a batch, escaped with `escapeText`, handed on to `batchResultLines`, which prints it after the repos and before `ROOT_ONLY`. A single approval **with** `blocks` ends with `END OF LIST`; one without them (further session, `npm_ack`) doesn't |
| `readDestructionSet`, `DestructionSet` | `core/verbs/scrub/destruction.ts` | New field `seen?: { forks?: string[]; fields?: string[] }`, treated like `gap`: never read back from the store, never compared. `forks`: `full_name` of each fork, only when `d.private === true`. `fields`: the keys of the repo's answer that `REPO_FIELDS` doesn't have and that aren't `url` or end in `_url`. Left out when both are empty |
| `REPO_FIELDS: readonly string[]` | `core/verbs/scrub/destruction.ts`, new | The keys this version knows. Test 1 of 6a gets one more line: every one of them is in the map, and the map has no other. It can't live in `inventory.ts`: `core` imports nothing from `src/scrub` |
| `Said`, `SAID` | `types.ts` 167, 187 | One more line, `list: string[]`, with `isTexts` |
| `saidOf` | `reservations.ts` 1096 | `delete` takes `list: string[] \| undefined` and saves it when it is there, as `waits` |
| `UNSAID`, `UNREAD` | `approval.ts` | `list`: ``these saved settings: ${added(approved.list, now.list).join(", ")}``; unread: `The saved settings can't be read` |
| `listNow(chain): string[] \| undefined` | `service.ts`, new, next to `waitsFor` | The saved names as `<kind>:<name>`, sorted. `[]` without a chain or snapshot, `undefined` when `savedNames` throws |
| `deleteSaid` | `service.ts` 5311 | Passes `listNow(chain)`. With that `batchApprove` (both looks) and `repoDelete` (both looks) compare it, **with no change of their own** |
| `reserveDeleteSaid` | `service.ts` 5316 | Refuses when `listNow` is `undefined`, with today's sentence and `way`: `the saved settings can't be read (<reason>)`. Today such a delete goes through, and the restore afterwards can't finish |
| `refuseTooLong` | `service.ts` 2024 | Takes the blocks as well, see "The limit" |

**The drawn delete** doesn't look at `said` today. In `batchDraw`, right after `pullListRefusal` for a delete (about 3790):

```ts
const list = item.said?.list;
const other = list && unsaid({ ...approved, facts: { said: { list } } }, { list: listNow(chain) });
if (other?.keeps) return stays(`${item.name}: ${other.text}`);
if (other) return await bucket4(`${item.name}: ${other.text}`, false);
```

The item is dropped and no chain halts: nothing was sent. An `undefined` from `listNow` counts as unread in `covers`, so the item stays ready.

**What this compares, and what not.** A `settings_snapshot` taken while the code waits, with a new name in it: the approval is void. The same names again, or fewer: it stays. **Stars, watchers, runs, artifacts and fields never void it.** What the destruction set holds is compared by `setRefusal` already, and gets no second check. Values, such as another rule in the same environment, are row 8's, by `differences`. An approval saved by an older version has no `list` and isn't compared on it.

### Where it is called
The blocks need the chain as it is when the reservation is saved. **So they are built inside the store section, right before `store.write`,** and the same value goes to `reserveResult`:

- `reserve`: only when `!continuation`. Sources `{ set: destruction, private: identity.private }`.
- `reserveConsuming`: only `kind === "delete"`. Also `saved: savedNames(chain2.snapshot)`; `issues: Object.keys(chain2.movedOut).length`.
- `reserveBatch`: per payload, for `open` and `delete`; the chain from `chainOf(p)`.

The three calls of `refuseTooLong` move there too, before the write. In `reserveBatch` the owner types are saved before the section and then stay after a refusal: they are what GitHub said, so that is harmless. Change the comment there.

### The limit
One limit, `BLOCK_CHARS`, counted by `blockLines`, asked once by `refuseTooLong(blocks, sets, batch, context)`:

- **Single:** all lines of the list and the packages text. With no names the list is about 14,000 characters.
- **Batch:** the lines below the repos and the packages texts. **`common` isn't counted:** it is the same for one repo and for 25, and splitting the batch makes it no shorter. A test holds it below 16,000. With this the existing test that sets the limit to the exact character stays as it is.

Nothing is ever cut. The refusal's words stay; `Split the batch.` only for a batch.

### What can't be read, and what stops
| What | What happens |
| --- | --- |
| A field of the destruction set; archived, format, immutable releases; an environment's protection in the snapshot | Refused, as today (`refuseUnknownDestruction`, `refuseRepoKind`, `environmentsUnread`). No list is built |
| Another kind in the snapshot | **New:** refused at the reserve of a delete, `reserveDeleteSaid` |
| The same, when the code is used | The approval stays, and the call refuses |
| No snapshot | No stop. The entries stand without names |
| Settings this version never reads | No stop. One line under "do first" |
| A field of GitHub's answer nobody knows | No stop. One line under "GitHub doesn't say" |

### Rows that fail first, 6b
New file `tests/scrub-list.test.vitest.mts`.

| # | Test | Before |
| --- | --- | --- |
| 1 | A delete of a repo with something in every source gives exactly the expected text, first line to `END OF LIST` | Three lines and two |
| 2 | Every entry of `INVENTORY` is in that text in one section, or in the shared `look` line | – |
| 3 | A first open has the list without saved names, and says why | No list |
| 4 | Two secrets give two lines, each with the whole reason; in a batch one line below the repo, and the reason once below | A count |
| 5 | Two private forks stand first, with their owners; those of a public repo are a number | A number |
| 6 | A new key in GitHub's answer is named; `example_url` isn't | Ignored |
| 7 | A label `a\nEND OF LIST` stays on one line; so does a fork's name in a batch | No such line |
| 8 | A batch of three: each repo's names stand below its own line and nowhere else; `ROOT_ONLY`, the notes and the end keep their places | – |
| 9 | 25 repos with everything on: accepted, and `common` is below 16,000 characters | – |
| 10 | Single: names that make 40,001 characters: refused, nothing reserved | Reserved |
| 11 | `settings_snapshot` finds a new label while the code waits: `repo_delete` sends no DELETE and the approval is void. The same names again: it goes on | Sent |
| 12 | The same for `batch_approve`, and for a draw: item dropped, no halt | Goes through |
| 13 | More stars, runs and artifacts, and a new field, between approval and use: the DELETE is sent | Green before |
| 14 | A snapshot whose labels can't be read: the reserve of the delete refuses, single and batch | Reserved |
| 15 | A saved `said` without `list` is used as before; with a `list` of a wrong shape the file doesn't load | Second half red |
| 16 | A further session and an `npm_ack` have no list and no `END OF LIST` | Green before |

385.md's test 14 asked for a missing npm acknowledgement in the text too. A delete without it is refused already, so there is nothing to print.

### Existing test lines that change in 6b
Three, and each needs the owner's yes **before** it is changed; the rule for harmless additions in [TEST-LINES-3.md](TEST-LINES-3.md) doesn't cover them. Until then build the rest and leave these red.

| Line | Now | Then |
| --- | --- | --- |
| `scrub-e2e` 195 | `expect(summary).toHaveLength(3)` | `expect(summary.at(-1)).toBe("END OF LIST")` (as in group 4 there) |
| `scrub-texts` 71 | `summary.slice(3)` | `summary.slice(3, 5)` |
| `scrub-root-record` 286 | `summary.slice(-2)` | `summary.slice(-3, -1)` |

**The other four places of group 4** (`scrub-approval-text` 43 to 50, `scrub-reservations` 756 to 760 and 803 to 806) **aren't needed any more:** `destructionSummary` stays. If any further existing line goes red, stop and report it; don't change it.

## For the builder
- 6a first, 6b stacked on its branch. Conventional commit subjects, signed, `Refs #385`, no closing keyword.
- `npm ci` in a new worktree, then the red rows, then the code. Never `--no-verify`. Tests only through `k3s-test`, the repo's script and the files below; the full suite is CI's.
- **6a:** the new file, `scrub-advance-open`, `scrub-advance-batch-open`, `scrub-snapshot-service`, `scrub-identity`, `scrub-actions`, `scrub-manual-queue`, `scrub-restore-truth`, `scrub-rest-routes`, `scrub-graphql-schema`.
- **6b:** the new file, `scrub-texts`, `scrub-root-record`, `scrub-e2e`, `scrub-reservations`, `scrub-approval-text`, `scrub-approval-facts`, `scrub-packages-look`, `scrub-batch`, `scrub-batch-open-list`, `scrub-discussions-off`, `scrub-session-text`, `scrub-abort-public`, `scrub-verbs`, `scrub-delete`, `scrub-store`.
- In tests and docs only `example-org`, `example-user`, `example.com`. No real account, no real address.
- `npm run fix:headers`, prettier with the repo's config on your own files, then `npm run build:ci`.

**Changed after this ([smaller.md](smaller.md), A8), for 6b only:** the approval has no section "not done by this version yet"; `later` and `look` stand under "by hand", and a test in the last row of [ORDER.md](ORDER.md) fails while an entry still has either.
