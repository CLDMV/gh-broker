# Review: #505 and #506, rebased onto next `1943ffc8b`

Only what the rebase changed and how it fits the new next. By reading (`git range-diff`), no tests run here, plus `casts.mjs` (exit 0 in both).

## #505: `ba4bcd527eb86fcf59eca5ad36ccd97355d0887a`

**Verdict: accepted at exactly this SHA.** No must-fix.

- **Changed:** only the `gone` branch of `unusableState` got its "unsent" case, plus one row. The other commits are the same.
- **`gone`:** true. The section stops before the archive, and nothing was deleted. The refund reads again, finds the file gone too, and says that the op stays counted. No "try again", which is right: root has to act first. The reason stands in the message twice; harmless.
- **Lock refusal, `LockResult.error`:** they concern the OTP state only. The scrub store takes no such lock.
- **`syncDir`:** a scrub state write only warns, so a saved refund is never called unsaved.
- **Same decision twice:** no. `unusableState` words the refusal, `unreadReason` the reason inside a refund.
- `head.sum` and `src.patch` fit, all seven mutants change one line, no existing test line changed.

**Low (both `run.sh`):** red and green fail on 0 tests and on skipped ones. The mutant stage doesn't check that: any failing exit counts as killed, also a build that breaks or a run without tests. Add `ran tmp/pod/mutant.log failed` there.

## #506: `b8111f88e4256311c6f392e9597b327764197b4a`

**Verdict: accepted at exactly this SHA.** No must-fix.

- **Changed:** the comment on `saveOrRefund`, and its place next to `skipped`/`skip`. Those two are filled inside the section and used only after a save that worked, so a refused save leaves nothing behind.
- **Is the comment true?** Yes. A state write throws only before its rename. An archive write can throw after it: the folder sync, or the read-back that follows, which the comment doesn't name.
- **Is the refund right then?** Yes. One `holdingDeletes` op was used and comes back; the original is still on holding, since the delete comes after this method. A retry spends one op, reads the original again and replaces the entry by its node id, so there is no second entry. The archive counts as proof only once the original is gone from holding.
- **Same decision twice:** no. Both callers go through `saveOrRefund`, and #505's copy in `holding_delete` is gone.
- **Lock, `syncDir`, `gone`:** as for #505.
- `head.sum` and `src.patch` fit (base: the #505 head), all eight mutants change one line, no existing test line changed. The low on `run.sh` holds here too.
