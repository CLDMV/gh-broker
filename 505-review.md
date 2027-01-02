# Review: #505, `holding_delete` gives its op back after a failed read

## Since `55d180f`

Head `3b63223538e918836e43ddeb42ef0e9e15976664`, two commits on `55d180fc42283f296f10772504d126dce0803656`, tree clean. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** Both lows are in, no must-fix.

- **Halted chain:** the refusal ends with "The op stays counted.", and only when the live chain of this call is halted. True: the refusal is passed on without a refund.
- **"; try again":** only after a read that failed just now and a refund that was saved. An unreadable file, a failed archive save and a refund that wasn't saved don't get it.
- **"nothing was changed on GitHub":** true, and more exact than "sent", since GitHub was read.
- The new row halts the chain after the original is read, and holds to its last line (4 left, no delete). All six mutants change one line each and are killed. `head.sum` and `src.patch` fit (base `360ce29`). No existing test line changed against `360ce29`.

## First review: `55d180f`

Head `55d180fc42283f296f10772504d126dce0803656` on `360ce29afaad9dafefc851352f0c2cd7b6418fa4`, tree clean. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** No must-fix here. One line is needed when #396c meets it, and `settings_snapshot` has the same fault (its own issue).

## 1. Is the text true?

- **A read that failed once:** yes. The section stops before `appendArchive`, so there is no archive entry and no delete. The refund reads again and says "the op is refunded" only after its write landed, otherwise why the op stays counted.
- **An unreadable file:** yes. The reset advice stays, and the refund can't be saved either, which the message says.
- **"gone" (#396c):** not yet. In #396c's `unusableState` the `gone` branch comes first and knows only "started" and "drawn", so "unsent" would give "… Nothing was run. — the original issue was not touched, and …". The types don't catch it. Whichever of the two lands second adds `if (at === "unsent") return `…: ${read.gone}, so nothing was sent to GitHub`;` in that branch, and a row. `savingAfter` needs its `gone` case at the same time.

## 2. Can the op come back although something was sent?

No. The catch covers only the section that saves the archive, and the delete comes after it. Inside the section only a failed read or a failed archive save is refunded, and neither has sent a write. The later refunds, after the delete, are unchanged: a proven refusal, or the original seen again on holding. The refund runs at most once per call.

## 3. `settings_snapshot`

**The same fault.** The call only reads from GitHub. When GitHub's read fails, the op is refunded; when the save after it fails, it stays counted, and the message says "if it had already sent something to GitHub", which it can't have. A write that fails there gives the raw store error, without a word about the op.

Not in this PR: #505 names `holding_delete` only. File it as its own issue. Smallest fix, one function for both:

- Move this PR's read and catch into one private method, for example `saveUnsent(scope, session, budget, untouched, section)`. It runs the section in `store.run`, throws `unusableState(read, "unsent")` for a bad read, passes a `ScrubRefusal` on, and otherwise refunds and ends the message with `untouched` and the refund's words.
- `holding_delete` calls it with "the original issue was not touched", `settings_snapshot` with "the snapshot was not replaced".

The refund is safe there: the state's write is the section's last step, and it throws only when the old file is still in place.

I looked at the other actions that count an op. After it is counted they go straight to a GitHub write, or to a read or write whose failure already has its refund. No third place found.

## 4. Halted or gone in the same step

Right as it is. With the chain or the session gone there is nothing to give back to. A halted chain runs no further step until root settles it, and the refusal already says that nothing was saved and nothing was deleted. It doesn't say that the op stays counted (low 1).

## 5. Rows, mutants, run.sh, commits

- The three rows hold to their last line: the failure starts only after the original is read, so the next read is the section's. The one-time failure ends at 5 left, the lasting one at 4, and `deleteIssue` is never called. All three fail on the old source.
- Each of the four mutants changes exactly one line and is killed. `save-refuses-through-mustread` dies in the first row too, because its second read works and the message is then another one.
- `head.sum` and `src.patch` fit the head and the base. `run.sh` also runs #499's `scrub-start-read` and `scrub-state-parser`.
- No existing test line changed. Two signed commits with neutral text; `Resolves #505` is on the fix.

## Low

1. The refusal for a halted chain could end with "the op stays counted".
2. The busy text no longer says "try again", as the other busy texts do. After a refund, that is the right next step.
