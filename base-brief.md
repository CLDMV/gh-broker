# Row 1: the shared functions

Goes with [ORDER.md](ORDER.md), part 2. By reading only; nothing was run. Places are named by function, because line numbers move with the rebase. Read at 517 `e352053f` (which holds 385c `48a5ac63`) and 536 `3f72a469`; 517 is at `a7578828` by now, which changes nothing named here. Corrected after [base-review.md](base-review.md).

**Base:** 517 with 536's pieces 1 and 2 rebased onto it. Don't start on 517 alone: 536 changes `service.ts` in the same places.

**Three commits, each green by itself, in this order:**

| | What | Source / test | Waits for |
| --- | --- | --- | --- |
| **(a)** | The functions below, and today's places call them. **No behavior, no text and no number of requests changes. No existing test line changes** | about 300 / 240 | nothing |
| **(b1)** | Everything an approval says is read again and compared before its code counts. Only stricter than today | about 170 / 270 | nothing; no existing test line was found that has to change. If one does, stop and report it |
| **(b2)** | 3.1 and 3.2: what can't be read no longer ends an approval | about 60 / 130 | (b1), the owner's yes to 3.1 and 3.2, and to the lines in [base-test-lines.md](base-test-lines.md) |

(b2) never goes in without (b1): an approval that waits longer has to be compared completely. If (b2) doesn't get a yes, (a) and (b1) stay as they are, and row 4 onward build on them.

**In every new file:** reads come in as an argument, never `this.gh` (row 50 has to change every place that names it). Nothing in `approval.ts`, `reads.ts` or `compare.ts` imports `service.ts`, and nothing there voids, halts or saves. They answer; the caller acts.

# Commit (a)

## 1. `whyUnread`, in `src/core/verbs/scrub/rest.ts`

```ts
export type Unread = { why: "limit" | "token" | "forbidden" | "missing" | "noanswer"; until?: number };
export function whyUnread(err: unknown): Unread;
```

Asked in this order:

1. `limit`: an error marked `rateLimited: true`, **also with a `FORBIDDEN` beside it** (the node read sets the mark as soon as one of its errors is a limit); 429; a 403 with `retry-after`, with `x-ratelimit-remaining: 0`, or with "rate limit" in its message; a GraphQL answer with a `RATE_LIMITED` error and no `FORBIDDEN` one. `until` in milliseconds from `retry-after`, else from `x-ratelimit-reset`, else absent. Header names in both spellings, as `isRefundable` has them.
2. `token`: 401. The token has ended or is wrong, so trying again never helps.
3. `forbidden`: any other 403, or a GraphQL `FORBIDDEN`.
4. `missing`: 404, or a GraphQL `NOT_FOUND`.
5. `noanswer`: everything else. Octokit gives a dropped connection the status 500 without a `response`, so a 500 is never read as an answer about the thing asked for.

**Replaces:** the header check inside `isRefundable` (moved out as a small function in `rest.ts` that both use), `isForbidden` (now `whyUnread(err).why === "forbidden"`), and 390's `rateLimited`, once 390 is rebased.

**Stays:** `isRefundable` answers another question, whether a **write** surely did nothing. `isRateLimit` keeps its second half for the same reason: `err.rateLimited === true || (whyUnread(err).why === "limit" && this.isRefundable(err))`. Without that half a GraphQL answer that did part of a mutation would count as refundable. `looksRateLimited` in `rest-client.ts` belongs to other verbs and isn't touched. Two places in the scrub sort errors their own way and stay in this row: `MarkerKeeper.fail` in `marker.ts` (401, 403 and 429 are all "blocked", a limit too) and `branchProtection` in `github.ts` (any 403 is "unknown", a limit too).

## 2. `readNow` and `whenUnread`, in `src/scrub/reads.ts` (new)

```ts
export type Read<T> = { read: T } | { unread: Unread; text: string; cause: unknown };
export async function readNow<T>(read: (signal: AbortSignal) => Promise<T>, limit?: number): Promise<Read<T>>;

export type Stage = "reserve" | "code" | "draw" | "sent" | "drawn";
export function whenUnread(stage: Stage): { stays: boolean; tail: string };
```

- **`readNow` never throws and never turns a failure into an empty answer.** `undefined` from a read that answers 404 that way is a value: `{ read: undefined }`. `text` is `errMessage(err)`. With `limit` (milliseconds) a read that takes longer is `noanswer`: the signal is aborted, and the late failure of the read that lost is caught, so it never becomes an unhandled rejection. In this row nobody passes a limit, and nobody prints `until`.
- `cause` is kept for a `ScrubRefusal` thrown inside a read. **Today's wrappers treat it in two ways, and both stay:** `readOrRefuse` and `lastRead` let it through unchanged; `readForOpen` and the two `catch` blocks beside it wrap it in their own sentence like any other error, and void.

| Stage | Meaning | `stays` | `tail`, today's words |
| --- | --- | --- | --- |
| `reserve` | nothing exists yet | – | `Nothing was reserved.` |
| `code` | an approval waits, its code isn't checked | yes | `The reservation is still pending and nothing was spent; give the code again.` |
| `draw` | a batch item, before it is drawn | yes | `Nothing was drawn; the item stays ready, so draw it again.` |
| `sent` | after the code, before the DELETE | no | `Nothing was deleted and nothing is recorded as sent. The code was used; reserve the delete again.` |
| `drawn` | the same for a drawn item | no | `Nothing was deleted and nothing is recorded as sent. The batch item is used up; reserve the delete on its own.` |

**Replaces, by function:**

- `readOrRefuse`: its body becomes `readNow` plus a stage. The seven reads in `repoDelete` (identity, issue count, destruction set, pull requests, npm, identity again for the crash check, npm again) pass `code` instead of the sentence, and `drawRead` in `batchDraw` passes `draw`.
- `lastRead` in `sendDelete`: `readNow` plus `sent` or `drawn`; `fail` stays its caller.
- `readForOpen`, **which today has two kinds of callers.** Seven are approvals: one in `batchApprove`, four in `sessionOpen`, two in `npmAck`. They, and the two `catch` blocks beside them (`sessionOpen`'s identity, `batchApprove`'s destruction set), go through one private `approvalRead`. It wraps every error, a `ScrubRefusal` included, in today's sentence and voids: **that is the one place (b2) changes.**
- The other 30 or so callers pass an action's name where the reservation's id belongs (`"repo_create"`, `action`). The void never finds such a reservation, so they only refuse. They become a plain refusal with the same text (a `ScrubRefusal` is wrapped here too) and the same `otp` in the audit. What goes away is a state section that did nothing.

**Stays as it is, though it also says what a failed read means:** the `catch` around `destructionSet` in all three reserves (`reserve`, `reserveConsuming`, `reserveBatch`); the bare `github.identity` in the same three, which throws GitHub's own error without "Nothing was reserved"; `halt` and `once` in `abort`; the look after a failed DELETE in `sendDelete`.

## 3. `ownerList` and `whereIs`, in `reads.ts`

```ts
type OwnerReads = Pick<ScrubGithub, "ownerRepoList" | "authenticatedLogin">;
type RepoAt = { owner: string; id: number; name: string; ownerType?: ChainRecord["ownerType"] };

export async function ownerList(gh: OwnerReads, repo: Omit<RepoAt, "name">): Promise<Listed>;
export type Named = { name: "read"; identity: RepoIdentity } | { name: "free" } | { name: "notread" };
export type Where = { list?: Listed } & (
	| { is: "here" } | { is: "renamed"; name?: string } | { is: "gone" }
	| { is: "unread"; why: "failed" | "changed" | "toomany"; unread?: Unread; text?: string }
);
export async function whereIs(gh: OwnerReads, repo: RepoAt, named: Named): Promise<Where>;
```

`Listed` is what `ownerListHas` returns today, `{ present, complete, capHit?, currentFullName? }`, with the error's `text` and `unread` added for a failed page. `walkTwice` and `ownerListHas` move here with their bodies.

- **`named` is the caller's own read of the name.** `free` means GitHub answered 404, `notread` that nobody asked: after a DELETE that succeeded nobody has. If the name was read and has the id, the answer is `here` or `renamed` without a list. Otherwise the list is read twice, as today.
- Names are compared without regard to case, as everywhere today.
- `gone` only when the name isn't known to have the id **and** two complete, equal lists lack it. Another repo at the name isn't an answer about this one; the caller has it in `named`.
- `unread` when a page failed, when the two lists differ (also when one of them shows the id), or past 1,000 repos.

**Replaces:**

| Place | Asks |
| --- | --- |
| Crash check in `reserveConsuming`, in `repoDelete`, in `abort`; the look after the DELETE in `sendDelete` | `whereIs`. `unconfirmedDeleteWhy` needs the raw `Listed` for its sentences, so `whereIs` returns it as `list` whenever it was read |
| "The list shows the id", in `reserveConsuming`, `reserveBatch`, `batchDraw` | `ownerList`, because here the list itself is what's checked: the same list later has to say "gone" |
| `actionsOffById` | `ownerList`: it uses the name even if the two lists differ, and that stays |
| Root's `requireOffOwnerList` in `cli/scrub.ts` | The same answer over what `d.ownerListHas` returns. The name of that dependency stays, tests pass it; `real-deps.ts` imports `walkTwice` from `reads.ts` |

**Stays:** the callers of `goneByEarlierDelete` and `goneText` in `sendDelete` trust a 404 at the name alone. They only refuse, so nothing is recorded as gone by it.

## 4. `stillApproved`, `approvedChange`, `digestOf`, in `src/scrub/approval.ts` (new)

```ts
export type Facts = {
	repo: { id: number; name?: string } | undefined;   // undefined: GitHub answered 404
	set: DestructionSet;
	provenance: { provenance: boolean; packages: string[] };
	said: Record<string, string>;                      // from (b1)
};
export type Approved = { kind: "open" | "further" | "delete" | "npm_ack"; facts: Partial<Facts> };
export function approvedOf(r: ScrubReservation): Approved;              // not for a batch
export function approvedItem(step: BatchStep, item: BatchItem): Approved;

export type Missing = { fact: keyof Facts; names: string[]; why?: Unread };
export type Change = { fact: keyof Facts; names: string[] };
export type Still =
	| { is: "same" }
	| { is: "changed"; changes: Change[]; unread: Missing[] }
	| { is: "unread"; unread: Missing[] };
export function stillApproved<K extends keyof Facts>(approved: Approved, now: { [P in K]: Facts[P] | { unread: Unread } }): Still;
```

Use the names the types already have for a batch step and item.

- **It says only whether what was approved is still so.** `useApproval` stays the one place for used, expired, kind, user, connection, session and token.
- **Every fact is optional in `Approved`,** and a later row adds a fact and one entry, without changing a signature: settle its cases, publish a digest (`equal`), private-first "public" (which (b1) already has).
- `names` says **which** field: `forks`, `packages`, `secrets.repo`. 390 needs it, because packages that grew drop an item without a halt. For `repo` it is `gone`, `id` or `name`.
- One entry per kind says which facts it has, and how each is compared:

| Kind | Fact | How |
| --- | --- | --- |
| all | `repo` | `equal`: the id, and the name (without regard to case) **if the caller passes one** |
| `open`, `delete` | `set` | `atMost`, through `grownFields` |
| `further` | `set` without `stops` | the same; the delete's own reserve judges the tags |
| `npm_ack`, alone | `set`, and `packages` | `atMost`; `packagesLeftOut` |
| `npm_ack` in a batch | `packages` | no set was read at the reserve, so none is compared |

- **A change that was seen always wins.** What could be read is compared first; any growth there is `changed`, whatever else is unknown. Only when nothing that was read has changed does an unknown field make it `unread`. A known field is never compared with an unknown one.
- `changed` carries the unknown fields beside it. **In (a) the caller prints today's sentence for them first,** because today "unknown" is asked before "grown"; both void, so (a) changes nothing.
- **A set without `stops` is `unread` for `open` and `delete`,** with `names: ["stops"]`, if the approved one has them. `readForUse` stays and throws before that, so nothing changes today; the entry is for a later caller that reads with `destructionSet`. An approved set without `stops` comes from an older version and isn't compared on them, as today.
- The caller names the facts it has read. **A fact passed as `undefined`, except `repo`, is `unread`, never `same`.** The reads stay in today's order, so a delete asks for `repo` first, then for `set`, and only then reads the pull requests and npm.
- The refusal's words stay with the caller; they differ by place today.

**`grownFields(before, after): { grew: string[]; unknown: string[] }`** in `reservations.ts` holds the comparison and skips fields that are unknown now. `destructionGrown` stays exported and answers as today, with "known before, unknown now" as growth: `grew.length > 0` or a field in `unknown` that was known before. About 25 test lines call it directly.

**`repo` is the one answer to "is it still the approved repo?"**, today given in five places:

| Place | Compares today, and in (a) |
| --- | --- |
| `batchApprove` | the id only, so it passes no name |
| `sessionOpen` and `openSection`'s `check` | id and name; a further session through `liveIsChains`, which says which ids are the chain's |
| `repoDelete` | id and name |
| `batchDraw` | id and name; another one revokes the grant, as today |
| `sendDelete`, after the code | the id only. **Stays so:** the DELETE goes to the name the id has now, on purpose |

`npmAck` alone doesn't ask at all; (b1) changes that.

**Replaces:** those five; the pair "unknown, then grown" in `batchApprove`, `openSection`'s `check`, `repoDelete`, `npmAck` and `batchDraw`; and `packagesLeftOut` at the use of an ack in `npmAck` and `batchDraw`.

**Stays:** `unknownDestructionText` for its words, and `refuseUnknownDestruction`, which asks something else (may this be reserved at all?). Not facts of the approval but the chain's readiness, and so untouched: `phaseRefusal`, `ackCovers`, `provenanceRefusal`, `pullListRefusal`, the issue counts, `holdingExtraText`, `lookBeforeDelete`.

```ts
export function approvedChange(
	r: ScrubReservation & { kind: "open" },
	chain: ChainRecord,
	at: { now: number; live: (session: SessionRecord) => boolean; recorded?: ChainSnapshot }
): ChainRecord;
```

- The whole chain as the code leaves it: sessions that were live are closed, the new one from `buildSession` is added, and with a snapshot it is recorded and the phase is `snapshotted`. Pure. `buildSession` moves here, `withSnapshot` is in `reservations.ts`; `advance` stays in `service.ts` and runs on the result.
- **Replaces** the middle of `openConsume`. **Its save then writes this chain whole.** Today it copies three things onto the saved chain (the snapshot, `sessions`, `phase`), so anything a later row adds would be lost without a word. Both start from the same state read in the same section, so the result is the same now.
- Leave the place open where `openConsume` has read the chain and hasn't changed it yet: settle asks `stillApproved` a second time there.
- `drawOpenStep` isn't changed. It saves the session before the snapshot, in a save of its own. Row 12 is the first that has something to add there and calls `approvedChange` then.

```ts
export function digestOf(value: unknown): string;   // SHA-256, hex, of JSON with keys sorted at every level
```

Lists keep their order: whoever builds the value sorts them. A field that is `undefined` counts as absent. A function, a `NaN` or an infinite number throws, so two different values never get one digest that way. **Nothing calls it in this row;** row 6 saves the first digest.

## 5. `differences`, in `src/scrub/compare.ts` (new)

```ts
export type Row<T> = { name: string; of: (side: T) => unknown | NotRead; same: (a: unknown, b: unknown) => boolean };
export type NotRead = { unread: Unread | undefined };
export function differences<T>(before: T, now: T, rows: Row<T>[]): { changed: string[]; unread: { name: string; why?: Unread }[] };
```

- `undefined` or a `NotRead` from `of` on either side is `unread`, with the reason if there is one, never `changed` and never left out. `null` is a value. So is "not available here", which a later row gives as a value of its own.
- `sameKind` and `projectKind` move here as they are, as functions.
- **Replaces** the loop over kinds in `settingsDiff`. A kind the live read lacks is a `mismatch` today, so `settingsDiff` maps both `changed` and `unread` to `mismatch`. Row 8 is where that becomes a third word.
- The labels GitHub adds by itself are taken out before the call, as today.

## 6. The order in `reserveResult`

```ts
export type Blocks = Partial<Record<"settled" | "words" | "lost" | "byHand" | "unknown", string[]>>;
```

A new optional input `blocks`. Each block's lines come in this order, after today's lines and before the end:

| | One repo | Further session | Batch |
| --- | --- | --- | --- |
| 1 | who and what, what is lost in short, `Give ONE code …` | who and what, where it stands, `Give ONE code …, and only after reading the lines below.`, the rest | title, `Give ONE code …`, the step's sentence |
| 2 | what is settled | the same | the numbered repos, each with its blocks in this order under its own line |
| 3 | words | | |
| 4 | lost: for a delete first today's npm, root package and Discussions lines | | lost: for a delete first today's root package and Discussions lines |
| 5 | by hand | | |
| 6 | not known | | |
| 7 | end: today's `Recorded by root in …` | | `END OF LIST (n repos)` |

- **In (a) every block is empty, so each text is what it is today, letter for letter.** The existing text tests show that.
- A small function `blockLines(blocks)` in `reservations.ts` builds them: it escapes each line with `escapeText`, and refuses above **40,000 characters for all blocks of one approval together**, the number 390 has: `The approval would need 52,000 characters, and 40,000 is the most that stays readable. Nothing was reserved.` Nothing is ever cut. Masking of found words comes with row 23.
- The signature stays compatible: two test files call `reserveResult` directly.

## Rows for (a)

New files `scrub-approval-facts`, `scrub-reads` and `scrub-compare` (`.test.vitest.mts`). The functions don't exist yet, so every row is red first. The proof that nothing changed is the existing suite, unedited.

| # | Row |
| --- | --- |
| 1 | `whyUnread`: 429; 403 with each of the three signs; 403 without; 404; a 500 without a `response`; a timeout; 401 (token); GraphQL `RATE_LIMITED`, `FORBIDDEN`, both together (forbidden), both together with the mark `rateLimited` (limit), `NOT_FOUND`; header names in both spellings |
| 2 | `until` from `retry-after`, from `x-ratelimit-reset`, and absent |
| 3 | `isRateLimit` stays false for a mutation that did a part and reports `RATE_LIMITED` for the rest |
| 4 | `readNow`: a value; `undefined` as a value; a throw; a thrown non-error; a read past `limit`: the signal is aborted, and its failure afterwards raises no unhandled rejection |
| 5 | `whereIs`: here; renamed by the name; renamed by the list; gone; a failed page; two lists that differ, once with the id in one of them; 1,001 repos; the name not read, with the id in the list (renamed, or here if the list has the same name). With the id at the name the list isn't asked |
| 6 | `stillApproved`, for each kind: same; grown; less than approved (same); unknown field (unread); **unknown and grown at once (changed, with the unknown field beside it)**; a set without `stops` (unread for `open` and `delete`, same for `further`); a fact passed as `undefined` (unread). `repo`: another id, another name, another case (same), 404, no name passed |
| 7 | A further session with a new unchangeable tag: same. A first open and a delete: changed |
| 8 | A reservation as an older version saved it, without `stops`: same |
| 9 | `approvedChange`: a chain with a field the function doesn't know keeps it; two live sessions are closed; without a snapshot the phase stays. **And through `openConsume`: the saved chain has every field of the returned one** |
| 10 | `digestOf`: key order doesn't matter, also nested; list order does; `undefined` is absent; `NaN` throws |
| 11 | `differences`: changed; unread on each side; both in one call; `null` against a value is changed |
| 12 | `blockLines`: the order, whatever order they are given in; a line break or a bidirectional character in a name can't start a new line; 40,000 passes and 40,001 refuses |
| 13 | `destructionGrown` answers as before for known against unknown, each field once |
| 14 | **Green before and after:** a read that throws a `ScrubRefusal` in `session_open`, `npm_ack` and `batch_approve`: wrapped in today's sentence, and voided |
| 15 | The number of GitHub calls of `session_open`, `npm_ack`, `batch_approve`, `repo_delete` and a delete draw. **Green before and after:** written first, on the base |

# Commit (b1): everything the approval says is compared

**The rule:** what stands in an approval is saved with it, worked out again from fresh reads when the code is about to count, and compared. **What voids is what the approval doesn't cover: something new, something more, something different. What only became less keeps it,** because the approval covered the larger loss. Nothing here lets through what is refused today.

**How.** The set, the packages, the id and the name are compared already or through (a). For the sentences around them the **facts behind each sentence** are saved, not its words:

```ts
export type Said = {
	abort: string[];    // what the repo being public costs; [] when private
	npm: string[];      // "attested", and the note if there is one
	pulls: number[];    // the open pull requests
	waits: string[];    // the environments that wait
	locks: number[];    // the issues to be locked again
	stands: { state: string; can: string[]; holding: string[]; returned: string[]; rebuilt: string[]; notes: Record<string, number>; until: Record<string, number> };
};
export function saidOf(input: SaidInput): Partial<Said>;   // reservations.ts, pure
```

`reserveResult` builds its sentences from these facts, the three reserves save them as an optional `said` on the reservation or the batch item, and the use calls `saidOf` again. In (b1) this type takes the place of the map that part 4 shows for the fact `said`. The words stay what they are today.

**One function decides "covered or not", for the destruction set and for `said`:**

```ts
export function covers(approved: Value, now: Value, how: "atMost" | "equal"): "yes" | "no" | "unread";   // approval.ts
```

With `atMost` a number may not be higher, a flag may not have come on, and a list may have no member the approved one lacks; in a record each entry counts by itself. With `equal` any difference is "no". The comparing part of `grownFields` moves in here and `grownFields` calls it for each field; its answers stay the same. No line of `said` has a check of its own.

| Line | Facts | How | Keeps the approval | Voids |
| --- | --- | --- | --- | --- |
| `abort` | private: none. Public: `stars and watchers`, `public forks`, `by hand`. Public fork: `no way back` | `atMost` | Public or public fork, now private, also through private-first's own switch | Private, now public. Public, now a public fork, or the reverse: another loss than the one described |
| `npm` | `attested`; the note | `atMost` | Attested, now none | None, now attested; a new note |
| `pulls` | numbers of the open ones | `atMost` | Merged or closed, as the text asks | A newly opened or reopened one |
| `waits` | names of the environments | `atMost` | One fewer | A new one |
| `locks` | issue numbers | `atMost` | One fewer | A new one |
| `stands.state` | whether the original is there, its delete was sent, or it is gone; whether the recreate is proven; which repo is at the name | `equal` | – | Any difference: each is another situation, none is "less" |
| `stands.can` | each action the session can do; **where it needs no other code for that, a second entry,** `recreate without another code`; what it may delete with no further code; each workflow it can start; "switches Actions on". The greater right is always the extra entry, so less is always fewer entries | `atMost` | One fewer, also when the batch approval ends and only `recreate` is left. **Now instead of later:** the approval covered both | A new one, or one that no longer waits for the delete's own code |
| `stands.holding`, `stands.returned` | issues in the holding repo; issues that went back | `atMost` | – (an issue that leaves one list enters the other or the new repo) | One more moved out; one more gone back, because its number is new |
| `stands.rebuilt` | issues in holding that are rebuilt already | `atMost` | Fewer | One more |
| `stands.notes` | how many skipped, written off, matched by hand, not confirmed; by how much numbers shifted | `atMost` | Fewer | More |
| `stands.until` | end of a batch approval that covers the repo, per step | `atMost` | Ended or revoked: the session can do less | A new or a later one |

- **The phase in the first line isn't compared.** What follows from it is: what the session can do, what it deletes, where the original and the issues are. `open` and `snapshotted` differ only in that the opening takes a missing snapshot itself, and `furtherSessionText` treats them as one already. A phase that changes nothing of the rest voids nothing.
- **`furtherSessionText` returns `stands` beside its sentences,** from the same variables, so nothing is worked out twice. It is called with the same things as at the reserve: `advance(chain)`, the budgets of the reservation, and the identity and the grants as they are at the use. One function gathers them for `reserve` and for `openSection`'s `check`. Budgets come from the reservation, so they can't differ.
- **`said` is asked last,** after every check the call has today. So a refusal that is more exact keeps its words, and a delete that turns out to have landed is still confirmed.
- **Every fact is saved, an empty one as `[]`.** One that the saved `said` lacks was saved before that fact existed: not compared. One that can't be worked out now is `unread`, never "less".
- **`waitsFor` gets the chain the caller already has.** Today it reads the state again and says "none" when it can't.
- **An update that changes only wording ends no approval,** because no words are compared.
- **The refusal names what is new:** `The approval didn't say that the repo is public. The reservation is voided; reserve again and read the new text.` In the same form: `pulls` "that pull request 9 is open", `npm` "that the root package has npm provenance", `waits` "that environment production waits", `locks` "that issue 4 is locked again". For `stands`: `The scrub has moved on since the approval was asked for: 3 more issues are in the holding repo. Let the running session stop first, then reserve again.`
- **Saved by an older version, without `said`:** not compared on it, as today. Such an approval ends within 15 minutes, a batch approval within its own time. The parser takes a missing `said`, and refuses one of a wrong shape.

## What each approval says, and what happens to it

| Kind | It says | At the use |
| --- | --- | --- |
| **First open** | repo and id; what is lost; what `abort` costs if the repo is public | id, name and set as today. **New:** `abort` |
| **Further session** | repo and id; where the scrub stands, what the session can do now and later, what a batch approval covers and until when, what is in holding; what `abort` costs | id and set as today. **New:** `stands` and `abort`. While the chain's running session moves issues, this approval doesn't get through |
| **Delete** | repo and id; no issues left; what is lost; npm; pull requests; environments that wait; locks that are owed | id, name, issue count and set as today. **New:** `npm`, `pulls`, `waits`, `locks`. `repo_delete` reads all of it already, so no request more |
| **`npm_ack`, alone** | repo and id; the packages; what is lost | packages and set as today. **New:** id and name, one request more |
| **Batch open**, at `batch_approve` | per repo: name and id; budgets; what is lost; `abort` | id and set as today. **New:** the name and `abort` |
| **Batch delete**, at `batch_approve` | per repo: name and id; what is lost; npm; pull requests; environments; locks | id and set as today. **New:** the name, `npm`, `pulls`, `waits`, `locks`. That is a read of npm and one of the pull requests more per repo |
| **Batch `npm_ack`**, at `batch_approve` | per repo: name and id; the packages | the id as today. **New:** the name, and the packages through `packagesLeftOut` with a read of the registry. The read of the destruction set, of which nothing is used, goes |

**At a batch draw** the code has counted already. As today: id, name, set, packages, npm and pull requests through `provenanceRefusal` and `pullListRefusal`. **New:** `abort` for an open. If it isn't covered, the item is dropped without a halt, because the chain has done nothing yet; a repo made private in between is covered. The other lines aren't compared there: a batch delete may be approved before the issues are out, and until the draw they change because the scrub works as approved.

**What GitHub hides is compared too,** in `stillApproved`'s fact `set`, not in `destructionGrown`: more forks that are counted but not shown, and discussions **switched off** after the reserve (old ones may be there and are no longer counted). Both are more than the approval said, also at a draw. Only "off" counts: known at the reserve and "unknown" now is `unread`. Discussions switched on again keep the approval; if there are some, they are counted and count as growth.

**Not compared, on purpose:**

- **Stars and watchers,** by the owner's ruling.
- **Discussions, projects, release files and artifacts swapped at the same count** aren't noticed here, as today, because the set has only their number; before a delete the copies' comparison of [ORDER.md](ORDER.md)'s row 30 closes it for release files (with row 34), discussions (36) and artifacts (38, if it is built), rows 6 and 8 don't, and for projects no row does.
- **The phase's name** in a further session, see above.
- **What root recorded.** Root's command ends a waiting approval of a delete itself, and `sendDelete` refuses by time when a record is newer than the approval. Both stay; the test with "a delete by a record written …" needs that text.
- **`sendDelete`'s name,** see (a).
- Budgets, times, user, connection and session: `useApproval` binds them, nobody reads them anew.

## Rows for (b1)

New file `scrub-approval-said`. Each is red on (a), except where it says so.

| # | Row |
| --- | --- |
| 1 | Every reserve saves `said`, every fact of its kind in it, empty ones too: first open, further session, delete, batch open, batch delete |
| 2 | `covers`: a number, a flag, a list and a record, each less, same, more, unread; `equal` for each |
| 3 | First open: private at the reserve, public at the code: void, no code checked, no chain. Public, now a public fork, and the reverse: void. **Public, now private: goes through** |
| 4 | Further session, void: an issue moved out; an issue went back; the original's delete was sent; a repo appeared at the name; a new batch approval covers the delete. **Goes through:** the batch approval ended; the phase went from `open` to `snapshotted`; an action that was "later" runs now |
| 5 | **For each pair of chains in the existing text tests of a further session:** if their texts differ in more than the phase's name, their `stands` differ. So no sentence can change without a fact |
| 6 | Delete, void before the code: a pull request was opened; an npm attestation landed that the ack covers; an environment got a protection rule in the chain; a lock is owed now. **Goes through:** the open pull request was merged, or closed; an environment or a lock fewer |
| 7 | `npm_ack` alone: another id, another name, 404 |
| 8 | `batch_approve`, void, no grant: a renamed repo in each step; public in between (open); npm and pull requests of the **second** item (delete); a new attested package (`npm_ack`). **Goes through:** private in between; a pull request closed |
| 9 | Batch open at a draw: public in between, item dropped, no halt, the next item can be drawn. **Private in between: drawn** |
| 10 | More hidden forks than approved, and discussions switched off since: void. Fewer, and switched on without any: go through |
| 11 | A `said` that lacks one fact: the rest is compared. A chain whose environments can't be read: `unread`, not "none" |
| 12 | **Green before and after:** nothing changed: each kind goes through with one code |
| 13 | **Green before and after:** a reservation and a batch item without `said`, as an older version saved them |
| 14 | **Green before and after:** a delete that has landed is confirmed even if npm answers something else now |
| 15 | A state file with a `said` of a wrong shape doesn't load, like any other wrong field |

**Existing test lines:** none found. Looked at: every test that changes identity, npm, pull requests, phase or grants between a reserve and its use. They are refused by an earlier check with the text they expect, or they write the reservation by hand, without `said`. By reading only.

**Docs, in `docs/scrub.md`:** in "What happens to the code": `Before a code counts, everything its text said is read again and compared: the repo, what would be lost, whether it is public, where the scrub stands. If something is new, more or different, the approval is void and you get a new text. If there is only less to lose, for example because you merged a pull request or made the repo private, it stays.`

# Commit (b2): what can't be read

**3.1, before the code:** a read that fails, or an answer with an unknown field, refuses and leaves the approval waiting, for every kind. `repo_delete` already does that for most failed reads. **3.2, at a draw:** the item stays ready and nothing is halted.

**A change that was seen always wins.** Only `{ is: "unread" }` keeps an approval or an item. `changed` voids, or drops and halts, even if something else couldn't be read. (`changed` is what isn't covered; what only became less is `same`.)

| Place | Before | Then |
| --- | --- | --- |
| `approvalRead` (the seven reads and two `catch` blocks of `sessionOpen`, `npmAck`, `batchApprove`, and the reads (b1) adds) | voids | refuses, with `whenUnread("code")` |
| `unread` from `stillApproved` in `openSection`'s `check`, `npmAck`, `batchApprove`, `repoDelete` | voids | the same. In `check` it throws a plain `ScrubRefusal` instead of calling `refuse`; the code hasn't been looked at |
| **`lookBeforeDelete` in `repoDelete`,** when GitHub couldn't be asked about an open move | voids | the same. `lookBeforeDelete` also returns `unread` when `settleMoves` ends as `open` with the outcome `unreachable`, or when the search in holding failed: `searchHolding` turns that into `unknown` today, so its `catch` around the read adds the reason. A move that was found open voids, as today, and so does a search that answered but can't tell |
| `unread` from `stillApproved` in `batchDraw` | `bucket4`: item dropped, chain halted | refuses, with `whenUnread("draw")` |
| `ownerList` in `batchDraw`: a page failed, or the lists differ | `bucket4` | the same |
| `batchDraw`'s read of the identity | throws GitHub's bare error; the item stays ready | through `drawRead`, so it says so too |

**The first failed read ends the call** (the small core; reading on past a failure is left out). It refuses and says what couldn't be read, and the approval or the item stays. A change that was already read voids, or drops and halts, as today. Before any code counts, everything has been read and compared in that same call, so a change behind a failed read is found on the next try. Within one read, a known growth beside an unknown field voids. In `openSection` the order is: an answer that voids, then an incomplete set, then an incomplete `said`. `repo_delete` and `batch_approve` ask `said` again over the chain as it is in the section.

**Texts.** Today's sentence stays and only the tail is added: `the destruction read hit the walk cap — pullRequests is unknown, so the set cannot be compared. The reservation is still pending and nothing was spent; give the code again.` For the move the same: today's sentence from `deleteWaits`, which existing tests look for, then `GitHub couldn't be asked where it is (502). The reservation is still pending and nothing was spent; give the code again.` For a list at a draw: `example-org/repo: the owner's repo list could not be read (502). Nothing was drawn; the item stays ready, so draw it again.`, or `… changed between two reads.`

**As today, so not part of it:**

- **An answer is an answer.** The repo is gone (404), has another id or another name, lost more than was approved, is in the wrong phase, is halted, has issues left: voided, or dropped and halted.
- The crash check in `repoDelete` when the owner's list can't be read. The name already answers 404 there, so this approval has nothing left to delete, and a repeated call would end at its first read. A new reserve confirms the delete, as the text says.
- Two complete, equal lists without the id: dropped and halted. More than 1,000 repos: the same, because no later read is any better.
- **Everything after the code.** The code is used, and `sendDelete` says so.
- A reserve: nothing exists yet, so nothing is kept or lost.
- A reservation still ends at its time (15 minutes unless set otherwise), and `cancel` still works.
- **A waiting approval of a delete or an ack keeps its session alive** (`sessionLiveUntil`), now also after a failed read. It ends with the approval, so at most 15 minutes later.

## Rows for (b2)

New file `scrub-unread-keeps`. Each is red on (b1), except where it says so.

| # | Row |
| --- | --- |
| 1 | `session_open`, one row per read (identity, destruction set, holding's issues, marker, highest number): fails with 502. The reservation is the same, `spentAt` absent, no code checked, no cooldown, no chain, no marker |
| 2 | The same for `npm_ack` (identity, registry, destruction set) and `batch_approve` (identity, destruction set, npm and pull requests of the second item) |
| 3 | After each of those, the same call goes through with one code |
| 4 | An unknown field in `session_open`, `npm_ack`, `batch_approve`, `repo_delete`: as 1 |
| 5 | **A change behind a failed read** (`session_open`, `npm_ack`, `batch_approve`): the identity read fails and the set has grown. The reservation stays; the next call voids, and no code was checked |
| 5b | **Green before and after:** a known growth **and** an unknown field in the same set, in all four calls: voided |
| 6 | `repo_delete` with an open move GitHub can't be asked about: as 1. **Green before and after:** the same with a move that was found open: voided |
| 7 | **Green before and after:** `repo_delete` whose repo disappears before the crash check, with a list that can't be read: voided, and a new reserve confirms the delete |
| 8 | A delete draw and an open draw with an unknown field: item `ready`, no halt, nothing drawn; the next draw goes through |
| 9 | A delete draw with a failed page of the owner's list, and with two lists that differ: as 8. Its second item can still be drawn |
| 10 | **Green before and after:** a grown set, another id, 404, a halted chain void or halt as today; so does a complete list without the id |
| 11 | **Green before and after:** a failed read in `sendDelete` voids and says the code was used |
| 12 | A read that fails until the reservation's time is over: the next call says it expired, the slot is free, and the session it kept alive ends with it |

**Docs with (b2), in `docs/scrub.md`:** the paragraph on whether a repo is archived, its object format and unchangeable releases ends with "while `session_open` and `batch_approve` void the reservation": that half goes. In "What happens to the code", after "the reservation stays unless the refusal voids it": `A read that fails or comes back incomplete never voids it; a real difference does.` In the passage on "Nothing grew": an unreadable list leaves a batch item ready instead of having the draw "refused with the walk-cap message".

# Before handing over

- Targeted runs of the files that name `session_open`, `npm_ack`, `batch_approve`, `repo_delete`, `batch_draw`, `settings_diff`, `resume` and `reserveResult`, plus the new ones; lint, types, build.
- After (a) and after (b1): `git diff --stat` shows no existing test file. If one has to change, stop and report it.
- `git grep` finds `destructionGrown(` in the source only in `reservations.ts`, and `readForOpen(` nowhere.
- Row 4 rebases onto (b1), not onto (b2).

**Not certain, to check while building:** the sizes; that no test counts state sections (the plain refusals save one each); that no fake in a batch test lacks the registry read or the pull request read that (b1) adds; that no existing test counts reads after a failed one, which (b2) goes on making.
