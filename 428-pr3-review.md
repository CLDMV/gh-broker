# Review of #428 PR 3

`a1bc1b13297a245606e1a43dc031123a102c6dd8` on `120f0bf`, and the three parts together from `056bfa1`. By reading only, nothing was run.

**Not accepted.** Three must-fixes, all small. By reading, no row is red.

## Must-fix

**M1. At a terminal there is no way back to a secrets file at its own path once anything is wrong with "empty".** `stores.ts:392` raises P3 for `leftover` whenever that file has none of the required tokens. The design says "and nothing is there". Two ordinary states run into it:

- After a move to systemd-creds, step 10 deletes the equal entries. An unused, differing or optional entry stays, so the file and `secrets.leftover` stay.
- Step 10 emptied the file and the run was cut off (or failed) before `forget`. The file is `{}` and the entry is still there.

Later, `--secrets-provider file` at a terminal shows "holds none of the tokens the config needs. Is a disk not mounted?" with only "use systemd-creds" and "cancel". The question that copies the missing ones is never reached, and `--secrets-path` is refused while the file holds something. The owner's page promises this move ("A terminal does it"), and the README says "a move back uses it again". With the default path the same move works.

Fix: `fromLeftover` counts only if the file isn't there (`S.state === "gone"`). Rows: a move back at a terminal with `{}` there, and with only an unused entry there. Both should reach the common question.

**M2. "From now on run the install without --secrets-file" is also said when nothing was stored.** `install.ts` adds it to every failure of the store step in a move. For a busy lock or "changed meanwhile" the text is then "run it again. No credential and no config was written … From now on run the install without --secrets-file: its values would replace the stored ones." Following it leads to a stop, because the values are still missing. The design wants the sentence from step 8 on. Until the config is written the same command is the right one, also when some values are stored.

Fix: on a failure, say it only if the config was written. `storeStep` already knows that (`configured`), so the sentence can go where "still uses" is decided. Rows: busy lock without it, `removeDropin` failing with it.

**M3. Where the secrets file is, is answered in two places, and they differ in one state.** The builder's claim holds for systemd-creds: `storeCredential` doesn't use the path there, and `cantStart` only looks at the storage in use. It doesn't hold for `{"provider": "file", "leftover": "/x.json"}` without a path. The installer never writes that, but someone who switches the provider by hand gets it.

| | reads |
| --- | --- |
| the service, `otp rotate`, `otp setup --scrub`, `cantStart` | the default path |
| the installer (`secretsPathInForce`) | `/x.json` |

If `/x.json` still holds older values, a script goes through, writes `path: /x.json`, and the service then runs with the older tokens and the older OTP key. The file in use until then isn't mentioned.

Fix: one function for rule 3, used by the installer and both calls in `real-deps.ts`. `leftover` counts only while the config names systemd-creds. `secretsBlock`, `fromLeftover` and the stop for another path follow from the same answer. With a path and a leftover both written by hand, that stop also names the wrong entry today. Row: this config, with different values in the two files.

## 1. The owner's page

Kept, apart from these:

| Sentence | Now |
| --- | --- |
| "A terminal does it" (systemd-creds to the file), "it is the same step, with the question …" | not in the states of M1 |
| "the end of the output names each difference" | the notes come before the check, the restart and the smoke test, as the design has it. Either print them last or change the sentence |
| Size: about 1,860 in, growing by about 1,250; tests 2,480 | 2,063 in and 451 out, so it grows by 1,612; tests 2,583 in and 133 out |
| The sample texts | same content, other words: ISO dates, "the secrets file <path>", the two lines for the script are called "keep the …" and "give the values to …" |
| Existing tests: 13 go, 5 change | right |

Everything else is there: one question at a time, no value shown, Enter never deletes, answers at once and in a move only remembered, the menu for a storage that is gone, the rules for scripts, equal copies after the service test, a differing one named on every run, "leave both" not remembered.

## 2. The common question

Right. It comes only at a terminal, only in a move with a deployed config, and only if a needed token or key can be copied. It lists every name with a readable copy here, optional ones included. Different values (C8m) are left out and asked one by one. Enter cancels, a no asks about each, and it comes once. A yes only remembers; nothing is written before the store step. No value is shown. A script stops before it. With only optional names missing it is skipped.

## 3. `secrets.leftover`

- **Written** in the config write that drops `secrets.path`. **Removed** by step 10 when the file is empty, by the config of a run whose answer deleted the last copy, or by a move back, where it is the path again.
- **Which place wins:** the run's path, `secrets.path`, `secrets.leftover`, the default. Right for systemd-creds; M3 for the file.
- **An old config without it:** the default, as before.
- **The service** ignores it, because `parseSecretsConfig` takes only two fields. A relative one stops, but the text calls it `secrets.path`.
- `forget` reads the config again and changes only this entry, under the lock. If it fails, the note says "not every equal copy was deleted", which isn't what happened. Small.

## 4. Cut off at each step

| After | To systemd-creds | To the file |
| --- | --- | --- |
| some values stored | the config still names the file; the same command finds them | the same |
| all stored, config not written | as above; the drop-in does no harm | the same command reads the file again |
| config written | systemd-creds with everything, `leftover` in the same write | the file; the drop-in goes with the next install |
| part of step 10 | each deleted entry is in the storage in use | the same |
| file empty, `forget` not run | the next install takes the entry out; a move back before that is M1 | – |

No credential is lost in any of them. A new key that was stored before the config was written is asked for as C5 or C8m, with the copy offered. Writing the config before removing the drop-in is right, and the text no longer says "still uses" after it.

If the same command with `--secrets-file` is run again after a cut-off, it is no move any more, so the sentence of M2 isn't printed. The README covers it.

## 5. Code without a caller

- `removeSecretsFile` only, as known.
- Not without a caller, but never reached by the installer: in `credentialPlan`, everything for a value that isn't there (the prompt, the stop with `-y`, the App key, "skipped", the stop for the npm token). The names handed to it all have a value by then. Only `credentials.test` still gets there. Taking it out changes existing lines, so it is a follow-up, not part of this.
- `changedSince`, `Settled`, `Need` and `StorePaths` are exported for nobody.

## 6. Documents

Right and generic: only default paths, nothing about a particular host. "So a move back uses it again" in the README is true only after M1. In `scrub.md`, "the installer asks to make it" fits a key the deployed config already names; one that is new in this run is made without a question.

## 7. Tests

- **Existing lines:** 42 out and 17 in, complete and needed. The empty heading for `install-world.mts` can go.
- **Red by reading:** none. I followed all new rows and the changed ones.
- **Mutants:** `secrets-sync-not-handed-on` and `no-word-on-secrets-file` are only caught by a comparison of source text. They prove that the text is there, not that it works. The others hit a row that sets up the state.
- **Not covered:** the rows named under M1 to M3.

## 8. Wording and one function per rule

Neutral in both commits, comments, titles and texts. `leftover` is one word, and there is no camelCase for users. One function per rule: M3.

# Second look

At `e44e7fd7f0bb1c5a1b77ac4123f328e063387ef7`, against `120f0bf`. By reading, nothing run.

**Verdict: not accepted.** One must-fix (R1), and one missing line in `test-lines.md` (R2). The behaviour is right.

## R1 (must-fix): an existing row goes red

`tests/secrets-path-install.test.vitest.mts:370`, "prints the notes about the old file last, after the restart and the smoke tests, and never after a failed run", looks in `install.ts` for this exact text:

```ts
for (const note of oldFileNotes()) log(`  ${note}`);
```

`install.ts:504` now reads `for (const note of [...ready.notes(), ...oldFileNotes()]) log(...)`. `indexOf` gives -1, so the second line of the row fails.

Fix in the source, with no test line changed and the same output: two loops at the end.

```ts
for (const note of ready.notes()) log(`  ${note}`);
for (const note of oldFileNotes()) log(`  ${note}`);
```

This comes from the point in my first look about printing the notes last; I didn't name this row there.

## R2: `test-lines.md` lacks one line

In `tests/install-asks.test.vitest.mts` the import `import { existsSync, readFileSync, writeFileSync } from "node:fs";` is changed (`symlinkSync` added) and isn't listed. With it, 44 lines go out. It needs the owner's yes like the others. A separate import line for `symlinkSync` would avoid the change.

## 1. M1 to M3

- **M1 right.** Two rows (`{}` there, and only an unused entry) fail without it.
- **M2 right.** The line is made once in `preflight.ts`, and a failure says it only once the config is written. Rows: "not after a busy lock" and "after a failure that follows the config write".
- **M3 right.** `namedSecretsFile` answers it for the installer and both `otp` calls. The service reads `secrets.path` or the default, which agrees for the file storage. The direct reads of `leftover` in `stores-flow.ts` ask what is at that place, a different question. The row "a leftover path doesn't count" fails without it.

## 2. Notes printed last

The order is step 10 with `forget`, the "installed" line, the notes, then #429's notes. Every sentence is still true when printed.

A failed `--check` or smoke test leaves the notes out. Differing copies are named again by the next run. "The codes now come from the older key" isn't: by then the config names the new storage. Small, not a must-fix, and it too comes from my first look. Printing `ready.notes()` before the smoke stop as well would close it.

## 3. The other points

Names in texts, exports and `scrub.md` are right. Cosmetic:

- `store-step.ts`: the comment "Whether a `.cred` of this name is there." now stands above `again` instead of `credExists`.
- `secrets-path.ts`: two imports from `../secrets.ts`.
- `scrub.md`: "It prints the entry once" no longer says what "it" is.

The mutant `otp-ignores-leftover` is caught only by a source-text row; it changes no behaviour, because systemd-creds doesn't use that path.

## 4. The printing in `install.ts`

A small source row is possible (`ready.notes()` after `ready.dropCopies()`, `ready.run.again` after the store step), but going without it is acceptable.

## 5. Red rows

R1 is the only one found. The new rows were followed through the code, and the other rows that read `install.ts`, `preflight.ts` or `real-deps.ts` as text still match.

## 6. The three parts together

Apart from R1 and R2, nothing found that should stop the merge.

# Third look

At `e2b2b8a49147defb6a24c0e2d19d79160cde4c95`, read against `e44e7fd`. By reading, nothing run.

**Verdict: accepted for exactly this SHA.**

- **R1 fixed.** The two loops at the end of `install.ts` hold the exact text the row at `secrets-path-install.test.vitest.mts:370` looks for, once, after the smoke stop and the "installed" line, with no `die(` after it.
- **R2 fixed.** `symlinkSync` has its own import line, so the old one is unchanged. The removed lines in the list and in the diff are the same: 43 out, 18 in. Only the "Head" line in `test-lines.md` still names the old SHA.
- **The older-key note is right in both cases.** `keyNotes` is the one place that makes it. A failed smoke test prints only that note before the stop; a successful install prints it once, through `storeNotes`. The service has been restarted on the new storage by then, so the sentence is true.
- **Left, small:** a failed `--check` still loses the note. It stops before the restart. Not a must-fix.
- The three cosmetic points are fixed, and nothing new is broken.
