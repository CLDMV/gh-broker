# Row 8a: what stops a delete, what stops an opening

Built on `fix/scrub-stops-list`, head 370af461. Nothing was run by the builder; the base run of the table at bbd17749 (old source) was green, 35 of 35.

## The shape

`src/scrub/stops.ts` holds `STOPS`: 41 facts, each with its question and the places that ask it (128 pairs). A place calls `stopOf(fact, place)(…)` and keeps its own ending and words. The compiler refuses a place that isn't listed; `scrub-stops-list.test.vitest.mts` counts the calls, so a listed one that isn't asked, or one of two calls taken out, fails. `confirmDelete` is in `unanswered.ts` and saves all four confirmed deletes (reserve, `sendDelete`, the draw/`repo_delete` crash path, `abort`); the phase check of the one after a sent DELETE stays at its place.

Source against be36fb85: stops.ts +292, service.ts +265 / -357, unanswered.ts +9, approval.ts +4 / -1. Tests: +695.

## Why there is no `deleteStop(place, facts)` for the three locked sections (S1)

It doesn't get shorter or easier to read:

- `draw cas` isn't one run of stops. Between "PC window" and "not in moved-out" stands a refusal for the lock that became free, and between "phase" and "open move" stand `checkInFlight`, `sameGround` and `requireSession`. One call would reorder them, and the order is pinned.
- `noChain` narrows the chain for every later question. In an object or list of facts built before the call that narrowing is lost, so each later entry needs its own guard (no `!` or cast is allowed here).
- The endings differ inside one place (`send save`: a session that ran out puts the item back first), and the texts need the halt's reason, the grant and holding's numbers, so each would be a closure.

The forgotten stop is caught by the list's test instead.

## Corrections for ORDER.md

- Places missing from ORDER's table: `batch_approve` (delete and opening), the batch reserve, the two `session_open` looks, the draw's marking section, `drawOpenStep`, and `abort`'s confirm.
- The owner's-list coverage is asked by both delete reserves (and the batch draw), not only one.
- "One call, the first stop that applies" (smaller.md A1) doesn't fit: reads stand between the stops and some save (`lookBeforeDelete`), so the call is per fact.
- Only about 50 lines moved unchanged, not 230: most stops were an inline `if` with its text.
- A later row adds an entry and a call, an ending and a text at each place.

## Cells that differed in the first run

| Cell | Expected | Code answers | Where (service.ts at head) | Wrong was |
| --- | --- | --- | --- | --- |
| `gone`, `renamed`, `otherid` at W | `…/dropped` | `…/dropped+h`: the item is dropped and the chain halted | the draw's ground check, `bucket4`, 3752 to 3781 | the table |
| `token` at A | `token` | `token/v`: the refusal ends the reservation | `keyTaken` at `batch approve`, 3373 | the table |
| `pulls` at A, D, L, S, V | | the column threw: the reserve wants the pull requests' word | | the test |
| `extra` at R, D, W | | "holding repo's name is not resolved" | | the test (no holding name) |
| `protected` | | only one of two ids was added, `otherid` hid it | | the test |
| `holdingzero` at P, W; `halted` at O | | the right text | | the test's patterns |
| order rows | | rows that hide each other (`nochain`, `otherid`), and rows with one answer | | the test |

No difference was a fault in the code.

## Delete stops

Columns: R reserve, BR batch reserve, A batch approve, D `repo_delete`, L under the lock, W batch draw, M its marking, S last looks, V the save before the DELETE, Sd and Vd the same in a draw. `answer/end`: k kept, v voided, vs voided and spent, +h chain halted.

```
stop        R           BR          A          D          L          W              M             S            V            Sd             Vd
gone gone gone gone/v notread/v gone/vs gone/dropped+h gone/drawn gone/vs - gone/drawn -
renamed renamed renamed renamed/v notread/v - renamed/dropped+h - - - - -
otherid otherid otherid otherid/v otherid/v otherid/vs otherid/dropped+h otherid/drawn otherid/vs - otherid/drawn -
protected   protected   protected   protected/v protected/v -        -              -             -            -            -              -
nochain     nochain     -           -          nochain/v  phase/k    nochain/dropped phase/ready  phase/vs     phase/vs     phase/drawn    phase/drawn
replaced    -           -           -          -          phase/k    -              changed/ready phase/vs     phase/vs     phase/drawn    phase/drawn
snapshotted phase       -           -          phase/v    phase/k    phase/dropped+h phase/ready  phase/vs     phase/vs     phase/drawn    phase/drawn
halted      halted      halted      halted/v   halted/v   halted/v   halted/dropped+h halted/ready halted/vs   halted/vs    halted/drawn   halted/drawn
creating    -           pc          -          -          -          pc/dropped     changed/ready -            -            -              -
pcwindow    phase       pc          pc/v       phase/v    phase/k    pc/dropped     pc/ready      phase/vs     phase/vs     phase/drawn    phase/drawn
closed      session     -           -          session/k  session/v  session/dropped+h session/ready session/vs session/vs   session/ready  session/ready
expired     -           -           -          -          -          session/dropped+h session/ready -          -            session/ready  session/ready
nosnapshot  -           -           -          nosnapshot/v -        nosnapshot/dropped+h changed/ready -       -            -              -
oldsnapshot oldsnapshot oldsnapshot -          -          -          -              changed/ready -            -            -              -
confirmed   confirmed   attempted   -          confirmed/v attempted/v attempted/dropped+h changed/ready attempted/vs attempted/vs attempted/drawn attempted/drawn
attempted   -           attempted   -          -          attempted/v attempted/dropped+h changed/ready attempted/vs attempted/vs attempted/drawn attempted/drawn
move        move        -           -          move/v     move/vs    move/ready     changed/ready move/vs      move/vs      move/drawn     move/drawn
issues      issues      -           -          issues/v   issues/vs  issues/dropped+h issues/drawn issues/vs   -            issues/drawn   -
issuesoff issuesoff - - issuesoff/k issuesoff/vs issuesoff/ready issuesoff/drawn issuesoff/vs - issuesoff/drawn -
extra       extra       -           -          extra/vs   extra/vs   extra/ready    extra/drawn   extra/vs     -            extra/drawn    -
highest     -           -           -          highest/vs highest/vs highest/drawn  highest/drawn highest/vs   -            highest/drawn  -
coverage    coverage    coverage    -          -          -          coverage/dropped+h -         -            -            -              -
archived    -           -           -          -          -          -              -             -            -            -              -
sha256      sha256      sha256      -          -          -          -              -             -            -            -              -
immutable   immutable   immutable   grew/v     grew/v     -          grew/dropped+h -             -            -            -              -
unknown     unknown     unknown     unknown/k  unknown/k  -          unknown/ready  -             -            -            -              -
grew        -           -           grew/v     grew/v     -          grew/dropped+h -             -            -            -              -
package     -           -           -          package/vs package/vs package/drawn  package/drawn package/vs   -            package/drawn  -
pulls       pulls       pulls       -          pulls/v    -          pulls/dropped+h -            -            -            -              -
npm         -           -           unsaid/v   npm/v      -          npm/dropped+h  -             -            -            -              -
rootrecord  -           -           -          root/vs    root/vs    root/drawn     changed/ready root/vs      root/vs      root/drawn     root/drawn
held        held        held        -          -          -          -              -             -            -            -              -
revoked     -           -           -          -          -          grant/ready    grant/ready   -            -            grant/drawn    grant/drawn
```

## Opening stops

Columns: O reserve, BO batch reserve, A batch approve, P `session_open`, Q under its lock, W batch draw, M its marking, N `drawOpenStep`.

```
stop        O           BO          A           P           Q           W                M              N
gone        gone        gone        gone/v      reread/v    -           gone/dropped     -              -
renamed     renamed     renamed     renamed/v   reread/v    -           renamed/dropped  -              -
otherid     -           -           otherid/v   otherid/v   -           otherid/dropped  -              -
protected   protected   protected   protected/v -           -           -                -              -
personal    personal    personal    -           -           -           -                -              -
issuesoff   issuesoff   issuesoff   -           -           -           -                -              -
archived    archived    archived    -           -           -           -                -              -
sha256      sha256      sha256      -           -           -           -                -              -
immutable   immutable   immutable   grew/v      grew/v      -           grew/dropped     -              -
unknown     unknown     unknown     unknown/k   unknown/k   -           unknown/ready    -              -
grew        -           -           grew/v      grew/v      -           grew/dropped     -              -
onechain    onechain    onechain    -           onechain/v  onechain/v  onechain/dropped+h changed/ready onechain/drawn
halted      halted      onechain    halted/v    halted/v    halted/v    halted/dropped+h halted/ready   onechain/drawn
pcwindow    onechain    onechain    pc/v        onechain/v  onechain/v  pc/dropped       pc/ready       onechain/drawn
held        held        held        held/v      -           -           held/dropped     -              -
token token token token/v token/v token/v - - -
lock        -           -           -           lock/v      lock/v      lock/dropped     lock/drawn     lock/drawn
holdingzero -           -           -           holdingzero/v -         holdingzero/dropped -           -
marker      -           -           -           marker/v    -           marker/dropped   -              -
```

## Empty cells where a sister entry asks

- **`renamed` at the last looks (S, V, Sd, Vd) and under the lock (L).** The last looks compare the id only and send the DELETE to the name just read, so a repo renamed after `repo_delete`'s checks is still deleted under its new name. It is the repo the owner approved, by id; only the name in the approval no longer holds. Unchanged from before.
- `protected` at the draw, the send and `session_open`: the list comes from the config, which only a restart reads. Fine as ruled; commented at the row.
- `held` at `session_open`: by reading, a grant can't be made while the open reservation holds the one slot. Not run.
- `coverage` at D: asked at the reserves and the draw. It protects the recovery of a lost answer, not the choice of what is deleted.
- The others are findings F1, F3, F4, F5 and F6 of [8a-review.md](8a-review.md).

## Second copies left

- `delete.attempted` compared directly where it picks the path after a crash (it stops nothing).
- Phase, halt and session in the ack's three places.
- `checkGrantHolds` filters grants for its own question (it includes the same scrub).
