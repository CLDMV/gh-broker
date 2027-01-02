# Review of the 397c, 397c2 and 397c3 rebase

Read only, nothing was run. Compared with `git range-diff` against `backup/<name>-r2`; the base is 482 at 938e3178db83c54b5095c51273bc0c468eb1f31a. `origin/next` is still 1943ffc8, which that base contains.

| Branch | SHA | Verdict |
| --- | --- | --- |
| 397c | 64f46292d02050654a3f9afca2914c2d2689ba4d | accepted |
| 397c2 | c4d3257dafaed5bf9dc36fe8e9881238628bb3e8 | accepted |
| 397c3 | dd264f424bd5154ef1557f1cdb7882d1157ef0a2 | not accepted: one test row can't pass |

## Must fix (397c3, test only)

`tests/scrub-restore-given-back.test.vitest.mts`, row "says so in its answer when nothing could be read". It restores `variables` on the harness's plain `chain()`, which is `walked` with `onboarding: null`. `variables` is in `ACCESS_KINDS`, so `settingsRestore` (service.ts 7534) refuses with "the access-granting kinds restore only once the onboarding run concluded success …" before it reads anything. The row fails, and `tmp/pod/run.sh` then skips every mutant.

Fix: give the chain in `built` a finished onboarding run, as the sibling files do, and import `iso` and `T0` from the harness:

```ts
chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
```

The harness's `runState` answers success. The expected note then matches the code's text exactly. The source needs no change. The second row (`default_branch`) isn't an access kind and matches the code as it is.

## The base's rules

None is lost and none is decided a second time.

- **Second save (#494):** `settings_diff`, `finish` and `saveRestore` all save through `savingAnswer`. The line `finish` gives is set inside the section, so a second try can't answer with the first try's text.
- **Refund words (#401):** each give-back uses what `refundBudget` returns, `giveBack` included. No call refunds twice: `readFirst` gives back outside the later `try`.
- **Clean texts:** the parser refuses through `refuse(place, …)`, and GitHub's texts go through the base's cleaning.
- **Time limit:** `updateLabel` carries the per-request signal like its neighbours.
- **Actions after a waive (386d, 482):** `noteActionsSwitch`, `settled` and `switchActionsOff` are unchanged, and `saveRestore` still clears `switching`.
- `repoIdentity` returns both `hasIssues` and `private`.

## Test rows and stand-ins

- The other new rows (truth, public, compare) fit the texts in the code.
- Every mutant's `sed` in the three `run.sh` files changes a line. `head.sum` and `src.patch` match each worktree.
- The static look for casts finds nothing new in any of the three.
- `updateLabel` is missing from the stand-ins in scrub-actions, scrub-one-action, scrub-refund-words and the restore harness. That does no harm: their live labels are empty, or have the snapshot's name with no colour, and then nothing is updated.
- `tests/scrub-escape-text.test.vitest.mts` 117 still expects `-  ${REPO}: ` where 397c3 writes `- scrub-1 ${REPO}: `. It stays red until the owner agrees to that line; `PENDING` names it.

## Small, not blocking

- When nothing could be read and the save then fails twice, the message starts "the restore ran on …", though nothing was written, and doesn't say that the operation stays counted. The base has the same wording for failed reads. An own `did` for that case would settle it.
- The given-back file has a stray `/**` above its description, and `const h` in the second row has no type while its own initializer uses it.
- 483 extends the same refusal for protected environments. Whichever lands second must keep both sentences.
