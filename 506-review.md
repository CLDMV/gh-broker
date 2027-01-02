# Review: #506, `settings_snapshot` gives its op back when its save fails

Head `922f8007d1bd7f2550d97a2e1a6f9a8dbed21df0` on `3b63223538e918836e43ddeb42ef0e9e15976664` (#505), two signed commits, tree clean. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** No must-fix.

## 1. `saveOrRefund` for both callers

Right. For `holding_delete` it is #505's code moved, with the same order, texts and session. For `settings_snapshot` the section is unchanged; it only gets the state and the scope handed in. Its refund finds the session by its opening time, so passing the scope's session instead of the spent one makes no difference. The snapshot's queued `manual.md` lines go with the failed save, as before.

## 2. Refunded only when nothing was changed on GitHub

Yes. `settings_snapshot` only reads. In `holding_delete` the delete comes after the method has returned. A `ScrubRefusal` (halted, chain or session gone) is passed on without a refund. The refund runs at most once.

## 3. A second place that decides the same

None left. `"unsent"`, "; try again" and "The op stays counted." each have one place that uses them, in this method. The other refunds follow a GitHub call that failed, which is another question, and they share `refundBudget`.

## 4. The texts, with and without an earlier snapshot

True in both. The phase allows a chain without a snapshot only in "open", and there the text says that it still has none. The chain's in-flight entry keeps a second retake out, so what the call saw at its start still holds. A failed state write leaves the old file, so the earlier snapshot does still count.

## 5. Rows, mutants, run.sh

- The six rows hold to their last line. The faults start only after the settings are read, so the first read or write that fails is the section's own. All six fail on the old source.
- Each of the seven mutants changes one line and is killed; the holding rows run with them.
- `head.sum` and `src.patch` fit (base: the #505 head). No existing test line changed. The files closest to the change are in the green stage, `scrub-actions` and `scrub-one-action` included.

## Low

1. The method's comment says that nothing of the section is saved when it throws. That holds for the state, not always for the archive: when its folder can't be synced, or the read after the rename fails, the new entry is already in the file. The message is right (the original was not touched), and a retry replaces the entry. Say "nothing was changed on GitHub" there instead.
2. The snapshot's text says it twice: "so nothing was changed on GitHub — GitHub was only read and the earlier snapshot still counts". "the earlier snapshot still counts" is enough for a failed read, but a failed write needs the first half, so it can stay.

## For #396c

The `gone` branch of `unusableState` needs the "unsent" case, and `savingAfter` its `gone` text (see `505-review.md`). One row per caller is not needed: both go through this method.
