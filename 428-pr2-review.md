# #428 PR 2, first look

`783b04e..f78453498c2c5c0fe13d15d2dd08f6d59c98de3c`, by reading only; nothing was run.

**Not accepted.** The structure is right: `credentialStates` is pure, the round asks, carries out or remembers, and reads again. Nine points have to change (M1 to M9), and 12 rows should be red.

## Must fix

**M1. The secrets file is deleted as a whole, also what the run just said stays.** Under systemd-creds `storeStep` still calls `removePlaintext`, which removes the complete file. In PR 1 that was harmless for the names the config uses, because their values were taken over first. PR 2 no longer takes them. So these are lost:

- `-y --secrets-provider systemd-creds` with `npm-token` only in the file: "going on without it", then the only copy is deleted.
- "leave both" (C8) and "leave it and go on without" (C7).
- C8m in a script: the run goes on with the older value, and the newer one is deleted.
- The note "nothing is removed from that file until then" (P9) isn't true, and the notes about copies in the file can never appear, since they are made after the deletion.

Step 10 is planned for PR 3 and both are merged together, but this head must not be installed or merged alone. Better: bring "delete only the equal copies" forward into PR 2, or at least take the call out here. The `store-step` rows that expect "remove plaintext" then change in this pull request.

**M2. A failure after `put` has stored is told as "not stored".** `storeSeed` throws `SeedStoredError` when the credential is stored and the drop-in fails. The read-back in `install.ts` also comes after the write. In both cases the round says "The key above is not in use", and with no earlier answer "Nothing was changed". The key is stored and counts from the next start. `otp rotate` tells the two cases apart (`otp-cli.ts:287`); the round has to as well, for "use the copy" too, and the name belongs in "Settled".

**M3. C8m names the wrong storage as the one in use.** `question()` prints `in use: <S>` and `copy: <O>`. In a move the service uses O. The first option then says "use the one in <O> (the one the service has now)", so the question contradicts itself, exactly where the older key could be chosen.

**M4. Printed commands that stop again.** `giving()` works out for itself what is missing, instead of taking the entries that stop.

| Case | Line printed | What happens |
| --- | --- | --- |
| C1n, `-y --npm` | `… -y --npm --secrets-provider <S>` without `--secrets-file` | C1n again |
| C5 for a key only the new config names, with an unusable `.cred` left over | `… --secrets-provider <S>` without `--secrets-file` | C5 again |
| C7 together with C3, C4 or C5 | "use <S>" | C3, C4 or C5 again |

One fix: the names to give are those of the entries that stop, plus today's; "use <S>" only if every stop is C7; "use <O>" only if no stop is C1n. The names given with `--secrets-file` in this run belong in the list too when S has another value, because the printed line replaces that option.

**M5. "To go on:" with nothing after it.** P4 without a printable way (O has nothing, or in a script not everything needed) prints the heading alone. Leave it out when there is no line.

**M6. `writes` counts a missing optional credential.** Its source is "to be typed", so `writes` is true. A script's upgrade with, say, an npm token that was never stored now tests the encryption, and stops with P5 if it fails, though nothing would be written. The design's list has only given, made, created, or needed and missing. Fix: `e.has && e.source !== "S"`, since `has` already leaves these out.

**M7. A script doesn't name an optional credential it goes on without** if there is no copy, or if its `.cred` can't be used. The design says "goes on without it and names it" (C7, F1). Until now `credentialPlan` said "skipped"; it no longer gets the name. The loop in `settle` only covers the case with a copy.

**M8. The question for all missing names in a move isn't there.** The owner's page says "copy the missing ones from the storage used until now?", one question. The code asks for each name. Build it, or put it on PR 3's list and say so to the owner.

**M9. After settled answers, a stop in the store step says "No credential and no config was written".** `install.ts` adds the settled names only for `checkPlaces`. The same suffix belongs to the `catch` around `storeStep`, with the sentence about a new key.

## Smaller

- **A menu choice at a new secrets path:** `--secrets-path <new>` with nothing there yet is P3 ("Is a disk not mounted?"), because S is C. The stop of #429 with the copy command is only reached later. P3 should hold for the path in force.
- **`put` writes every stored name into the drop-in,** as `otp rotate` does, also an unusable optional one that the installer had left out. After a cancel the service wouldn't start again. `otp rotate` warns about that, the round doesn't.
- "remove what is left of an earlier one" names only one storage. If both have something, C5 comes again. With an O that can't be read the line makes no sense.
- "changed meanwhile" stops the run; the design asks again. Stopping is simpler and safe. Change the design's sentence.
- The heads of `preflight.ts` ("read-only", "Nothing on the system is changed here") and of `preflight()` ("says that nothing was changed") aren't true any more.
- The comment "a folder that can't be listed stops a run that names no storage" in `install-checks` isn't true any more.

## 1. The owner's page

| Sentence | |
| --- | --- |
| asks about each credential that needs a decision, one at a time | yes; the common question of a move is missing (M8) |
| no value is ever shown | yes, in questions, notes and errors; only a new key, by `showSeed` |
| Enter alone never deletes; in a move it cancels | yes. Exception C7 as designed: Enter leaves it |
| each answer is carried out at once and stays after a cancel | yes; the text is wrong after a failed `put` (M2) |
| in a move answers are only remembered | yes, `answers` and `values`, stored in `storeStep` |
| menu if the config or a storage is gone, or encrypting fails; Enter cancels | yes, P2 to P5, each once |
| stops with a text where the way out is outside | yes, with M5 |
| a script stops before the first change | yes |
| the commands go on | not all (M4) |
| naming a storage never fetches a value from the other one | yes |
| a leftover copy never stops a script; deleted at the end only if equal | the first yes, the second not yet (M1) |

## 2. The states, followed by hand

All of them, at a terminal and in a script.

| State | |
| --- | --- |
| P1, P6, P7 | unchanged; P6 is covered by P3 for a new path (Smaller) |
| P2 | right, also "systemd-creds chosen and empty" → C4, C5 |
| P3 | right, damaged file with the `mv` line |
| P4 | right except M5 |
| P5 | right except M6 |
| P8, P9 | noted once; P9's promise isn't kept (M1). P8 doesn't say if a needed name is missing |
| C1, C2, C4, C6, C9 | right |
| C1n | T right; U: M4 |
| C3 | right |
| C5 | right; M2 for the text, M4 for the line |
| C7 | T right; U: M4 with others, M7 |
| C8 | right in the round, M1 afterwards |
| C8m | M3; M1 in a move to systemd-creds |
| F1 | right; M7 for optional names |

No loop: every menu asks once, and every answer settles a name or cancels.

## 3. The writes

- `put` and `drop`: under the lock, both values compared again just before, whole files replaced by a rename. `put` is read back, outside the lock; `drop` isn't, and needs no more than its error.
- **Cancelled or killed between two steps:** before the rename the old value stays; after it the new one is there and the next run finds C2. A key shown and not stored isn't in use, and the sentence beside every key covers that. Killed between the `.cred` and the drop-in: the next install writes the drop-in.
- **Can the only readable copy be lost?** Not through `put` or `drop`. "Delete the copy" needs a readable value in S for every needed name, checked again under the lock; for an optional one it is the operator's own choice. **Yes through the store step (M1).**

## 4. One function per rule

`credentialStates` decides, and `preflight` derives what the store step gets from its answer. What still decides beside it:

- **What is missing:** `giving()` (M4).
- **"Is this a key that was in use":** `deployedKey` in `entry` and the same condition again in `needed`. Use one.
- **"May this be done at once":** `dropNow` in `stores.ts`, `atOnce` in `stores-flow.ts`, with different conditions. Make it one field of the answer.
- **"The same value apart from the line end":** `bare` in `stores.ts`, `trimEnd` in `store-step.ts`, and `.trimEnd()` in `install.ts`, which also cuts spaces. One function.

Superfluous now, for PR 3 as planned: `decrypt` and the file entry in `credentialPlan`. Its texts (`mintStop`, `missingStop`, `appKeyStop`) are shared properly.

## 5. Size

About 55 of the 1,038 lines are moved, not new: the body of `storeCredential` (33), `secretsEntries` (12), the stop texts and the check of `--secret` names. So about 980 are new, 265 over the plan. The two new files have 777 of them, about 110 of that types and heads.

| Cut | Lines |
| --- | --- |
| `SettleInput` repeats nine effects of `PreflightInput`, and `preflight` passes each one: `Pick` and a spread | 18 |
| `settle` calls `credentialPlan` with 13 options, most of them empty, to ask for a hidden value: a small `askHidden` in `credentials.ts` that `resolve` uses too | 10 |
| `Settled.values`, `copied` and `value` in a "use" answer: the entry already has the value | 6 |
| reading back in `install.ts`: `settle` reads the storages again anyway, and there it can be tested | 5 |
| `needed` from `deployedKey`; `atOnce` once | 4 |
| `if (!codeOf(err)) throw err;` can never throw, since `codeOf` always gives a text | 2 |
| **Together** | **45** |

The fixes above add about 30. There is no large cut without dropping something the owner was promised: the texts, dates and notes are what the page describes. The plan was too low.

## 6. Tests

**The 136 lines:** all needed. `detectSecretsProvider`, `secretsAdvice`, `seedExists`, `cantStartNames`, `source` and `readExisting` go with their code. The rows off the design's list are explained correctly in `test-lines.md`.

**Still true and now unchecked:**

- An unusable *optional* `.cred` keeps the service from starting (`cantStartNames`, second row). The new rows only have a required one.
- What a broken secrets file says: no row for the P3 text with the `mv` line.
- `--secrets-provider` named and the value only in the other storage: nothing is taken (from the removed `install-checks` row).

**The list isn't complete:** the rows under 7 need changes in existing lines too, and they need the owner's yes.

**No row for:** C1n, C5 and C7 beside others in `ways`; C5 with a leftover of a new key; F1 for an optional name and a key; C8m at a terminal, with its question; an unreadable S with no way out; `put` that fails after storing, and its read-back; an optional name that is missing in a script; no terminal without `-y`; the `--config` file's line; the notes for C9 and an unusable copy; a stop in the store step after an answer.

The design's second test isn't there: `goesOn` says "every printed line is run again" but filters out all lines with `--secrets-file`. Those are the ones in M4.

## 7. Rows that should be red, and mutants

| Row | Why |
| --- | --- |
| `install-asks`, "'leave both' goes on …" | M1: the file is gone, `notes()[0]` is undefined |
| `store-commands`, "the last copy in the secrets file leaves the empty file" | `writeSecretsFile` sets the owner to uid 0, which fails without root; nothing is faked there |
| `install-checks`, "typed values are asked for here …" | the config is there and names no storage, so S is systemd-creds in use and empty: P3, not "choose" |
| `store-step`, nine rows that deploy `{ otp }` and run with `-y`: both under "the lock" with a key, "says what was stored …", "before the lock" (3), "after the key was shown" (3) | the deployed config names the key and it is missing: C5 stops. With `operatorFile: { otp }`, as in line 78, it is C6 |

As the green stage is red, the run stops there and no mutant says anything yet. After that:

- `app-key-not-stopped` survives: `credentialPlan` stops with the same text one step later. The row "stops before the first question" doesn't look at the questions; it should record `ask`.
- `unused-cred-decrypted` survives: the only unused `.cred` in the rows is a link to itself, which counts as unusable either way. It needs one that is readable.
- `config-link-replaced` needs `agent-config-place`, which comes with the rebase.

## 8. Wording

Neutral in commits, comments, titles and texts. Nothing a user types or reads is in camelCase; the ids of the states aren't printed. In the message after a failed move the storage is called "file"; elsewhere it is "the secrets file".


# Second look

`a7cb1b0c4decc3203796d736d728590b4f2fdfb8`, base `9a20804`. By reading only, nothing was run.

**Not accepted.** Five places are left, each a few lines. By reading, no row is red.

## Must-fix

**S1. The menu for "systemd-creds can't encrypt" (P5) is missing when a token or key has to come from an answer.** `stores.ts:369` counts only entries with `has`. An open C3 or C5 has source "none", so `has` is false. At a terminal, with a needed token missing here and a copy in the other storage, the question then offers only "cancel", and the way out (use the other storage) is never named. A script doesn't run the test at all and may print a `--secrets-file` line that stops at P5 on the next run. This comes from my own wording in M6: `e.has && e.source !== "S"` was wrong, and it was built as I wrote it. Right is: also count C3 and C5 that have no answer yet, and still not a missing optional one. `mutant writes-counted-early` stays as it is. Rows: C3 and C5, each with `testEncrypt` failing, at a terminal (menu) and with `-y` (P5 lines).

**S2. "There is no copy." is said when there is one.** `stores-flow.ts:210` takes it from `choices.includes("use")`, and that choice is also left out when encrypting fails. For C7 the text then says "There is no copy." right above "delete the copy". It has to ask `e.copy !== undefined`. This stays reachable for C7 after S1. Row: C7 with `testEncrypt` failing.

**S3. A copy that was deleted is told as "Nothing was changed".** `dropCredential` (`real-deps.ts:274`) removes the `.cred`, then throws if the folder sync fails. In the round `settled.push` comes after `drop`, so the stop ends with "Nothing was changed; the installed version keeps running." This is M2 for deleting. It was already so in the first round and I missed it then. Simplest: a failed sync is a printed line, as `renameSynced` does it, not an error. Row: a `drop` that deletes and whose sync fails.

**S4. With the secrets file as storage, a failed folder sync doesn't hold step 10 back.** `writeFileAtomic` only prints that failure to stderr, and `storeStep` returns `synced = true` for this storage in every case. A power cut can then bring back the old secrets file, without a value that came from a `.cred`, after that `.cred` was deleted. `writeSecrets` can hand the sentence back (through `warn`) as `syncCreds` does. Row: the "a failed sync is told to the caller" row for the file as well.

**S5. One printed line still stops.** `otherFile` (`stores.ts:361`) doesn't look at entries that aren't a text. Example: systemd-creds in use lacks `acme-read`, the file has `{"acme-read": "R", "acme-write": 5}`. The line `--secrets-file <that file>` is printed, and `preflight.ts:185` stops it. `otherFile` needs "no used name in that file is a non-text". Row: this state through `goesOn`.

## 1. The points of the first look

| Point | State |
| --- | --- |
| M1 whole file removed | done; see the table below |
| M2 stored but told as not stored | done for `put`, with the read-back; S3 is the same for `drop` |
| M3 labels in a move | done |
| M4 lines that stop again | done through `goes` and `look`, except S5 |
| M5 empty "To go on:" | done |
| M6 `writes` | the optional case is done, but see S1 |
| M7 optional names in a script | done |
| M8 one question for all | on PR 3's list |
| M9 settled names in later stops | done, both places in `install.ts` |
| "Smaller", sections 4 to 7 | done |

**Every place that takes something away in an install:**

| Place | Condition | Can the last readable copy go? |
| --- | --- | --- |
| "delete the copy" in the round | chosen; the run's storage is the one in use and is there; a needed name has a readable value there; no non-text entry in the other one; both values and the config compared under the lock | No. For an optional name (C7) it is the only one, and that is what was asked and chosen |
| `dropEqualCopies` | after the smoke test, `synced`, both values readable and equal, no non-text entry; compared again under the lock | No, except S4 |
| `put` and `replaceCred` | a given, typed or chosen value replaces the one in the run's storage; synced and read back | The old value goes, as meant |
| `writeSecrets` | the whole file is written from all readable entries, used and unused | No. An entry that isn't a text stops earlier (P4) |
| `removeCredsDropin` | the file is the storage | It holds no credential |
| `removeLeftoverTemps`, `.cred.new` | side files of a write only | No |

- **Killed in between:** one name at a time, and each is a rename or an unlink. Before the smoke test nothing equal is gone; after it the rest stays and the next install goes on.
- **Linked secrets file:** the target is read and written, the link stays. A link in a folder others can write to is refused. If a `.cred` is a link, only the link goes.
- **A copy that changes meanwhile:** `Changed`, and that name stays. The names after it stay too, until the next install.
- **Service test fails:** `die` comes before step 10. Nothing is deleted.

## 2. Step 10

- The order holds: store, read back, config, `--check`, restart, smoke test, then the copies. So does the comparison, which reads both values again under the lock.
- A script does the same without a question, and each deletion is a printed line. Differing, unusable, unused and optional-only entries stay.
- The notes come before step 10 and leave equal copies out, so they are right afterwards too. If step 10 stops, its own note says so.
- Without a registered agent there is no smoke test, and `serviceActive()` is only printed. "With the service seen to work" isn't true then. No value is lost, because both were read back. Either check `active` there or change the comment.

Small, no must-fix:

- `removeLeftoverTemps` in `install.ts:481` is outside a `try`. A folder that can't be read there ends a finished install with an error, and step 10 is skipped.
- `dropSecretsEntry` reads with `readSecretsFile`, which leaves out what isn't a text. "No non-text entry" is only checked before the lock. An entry like that, added in between, would go with the write. Reading with `secretsEntries` avoids it.
- No row holds the order in `install.ts`: `dropCopies` after the smoke stop and only with `synced`. A source row like the one for `settledNote` is enough.

## 3. `removeSecretsFile`

True: only its definition (`secret-store.ts:116`) and its own rows in `secret-store.test` are left. The file at the old place is treated right without it. Equal entries go one by one, the last one leaves `{}`, and everything else stays with a note on how to remove it. After a move to another `--secrets-path` the old file isn't touched, and `oldFileNote` names it. The function and its rows can go in PR 3.

## 4. Size

Source is +1159/-377. `stores.ts` and `stores-flow.ts` are 859 of it, 82 more than in the first round. That came from `look`/`goes`/`giving` (M4), `dropEqualCopies` and `unchangedCheck` (step 10), the read-back and `SeedStoredError` (M2), and the lines for optional names (M7). All of it is needed, and the cuts from the first look were made. What can still go: `storedAnyway` in `otp.ts` (a wrapper around `instanceof SeedStoredError`), which also takes back the change in `otp-cli.ts`. That is about 6 lines. In `settle` a second `why` (line 296) hides the outer one; rename it.

## 5. The rows

I followed each new or changed row in `credential-states`, `install-asks`, `store-step`, `store-commands`, `install-checks` and `only-missing` from its state through the code. **None should be red.** The rows I named red in the first look now set up the state they name.

Mutants:

- `dropin-after-removal` calls `io.removePlaintext`, which no longer exists. It dies of a TypeError and proves nothing. Take it out.
- `key-not-shown` leaves `if (made)` in front of a `const`, which is a syntax error, so every row goes red. Replace the call with `;` instead of nothing.
- `app-key-not-stopped` and `unused-cred-decrypted` are now caught.

## 6. Wording and one function per rule

Neutral in commits, comments, titles and texts. Nothing a user types or reads is in camelCase. Where a credential lives, what stops and which line is printed all come from `look`. S2 is the one place that works out an answer a second time (whether there is a copy, from the choices).


# Third look

`a189db0389066136fdd6a42b5a3b6dc58099b9a0`, by reading only: `a7cb1b0..a189db0` and what it touches.

**Accepted.** No must-fix. By reading, no row is red.

## 1. The points of the second look

| Point | Right? | Row that fails without it |
| --- | --- | --- |
| S1 P5 menu | yes: an open C3 or C5 counts, a missing optional one still doesn't | four rows: token and key, at a terminal and with `-y` |
| S2 "There is no copy." | yes, from `e.copy` | "a copy that is there is still named" |
| S3 failed sync after a removal | yes: printed, no stop, and the name is in "Settled" | "is printed, not thrown" |
| S4 the file's folder sync | yes, see 2 | the store step has one, the effect in `install.ts` doesn't |
| S5 `otherFile` | yes | "a file with an entry that isn't a text isn't named in a line" |
| `dropSecretsEntry` reads every entry | yes: it throws before it writes | "is left as it is" |
| order in `install.ts` | yes | the source row |
| leftover look in a `try` | yes, and the copies still follow | none; it doesn't need one |
| `storedAnyway` gone, second `why` renamed | yes | not needed |

## 2. Step 10

- **Both storages:** `synced` now comes from the folder sync in either branch. For the file, `writeFileAtomic` reports through `warn`, `writeSecrets` returns it, and `storeStep` returns false. The file is always written in that branch, so there is no path around it. With a linked file the folder synced is the one of the real file. A failed sync in the question round only prints, but the store step syncs the same folder again.
- **Not covered, and no value is lost by it:** the sync after the config's own write only goes to stderr. After a power cut the old config could name the storage whose equal copies are gone. The values are then in the other one, and the installer's P3 menu finds them.
- **No agent:** step 10 runs only if the service is `active`, otherwise there is a note. The unit is `Type=simple`, so `active` right after a restart means started, not working. Both values were read back before, so this is enough.

## 3. New rows

I followed all ten new cases. They pass, and each one that belongs to a fix is red without it. The older rows with an open C3 or C5 now run the encryption test too; none of them compares the events in a way that this changes.

Small, can wait for PR 3:

- `writeSecrets` is typed `string | undefined | void`. Because of `void`, an `install.ts` that drops the returned sentence still compiles, and no row would notice. With `string | undefined` the compiler holds S4. The fake in `install-world` then returns `undefined`.
- After a removal the printed sentence is "the file is written but may not survive a power cut". For a removal that isn't the right text.
- If the sync failed, nothing says that the equal copies stay.

## 4. test-lines.md

Complete for this head. Its blocks match every hunk of `9a20804..a189db0` that takes a line out, 159 out and 31 in. This round only adds rows.

## 5. Wording

Neutral in both commits, the comments, the titles and the texts. Nothing public points at the function without a caller. No camelCase for users.


# Fourth look

`120f0bf22d55fff7194c0e927ad4698b04ffcd63`, `a189db0..120f0bf`, by reading only. **Accepted.**

- The three rows are right. In each, `atOnce` is false and the other storage has a copy, so `delete` isn't offered. With `delete-while-moving` it is, so each row kills the mutant by itself.
- True: a switch of storage can't reach C8. `look` gives C8 only when the run's storage is the one in use, and C8m otherwise. A new secrets path is the only way to C8 without `atOnce`.
- `writeSecrets` returns `string | undefined`, so an `install.ts` that drops the result no longer compiles.
- Small: the heading "in a move the copy is the one the service uses" doesn't fit the third row. There the service uses the old path of the file, and the copy is the `.cred`.
