# Review: #495, a write scrub makes on its own has an audit row

## Round 2

Head `2271115afbd213990b87e3c6df61db1d175f45db`, one commit on `6b83d51287a9b304e9877f4ac41f24d462ffbfe3`. By reading, no tests run here, plus `casts.mjs` (exit 0).

**Verdict: accepted.** The row of a deleted marker takes its scrub id, names and phases from the state, through the same function that builds the wanted marker. The new row has a marker file that says something else, and the new mutant `delete-named-by-file` fails it. A request without a status has a row too. Nothing else changed. All eight mutants match their line, `head.sum` and `src.patch` match the head, the commit is signed and neutral, the tree is clean. A switch-off dropped by `still()` still has no row of its own; it is right by reading.

## Round 1

Head `6b83d51287a9b304e9877f4ac41f24d462ffbfe3`, one commit on #482 `d094207`. By reading, no tests run here, plus `casts.mjs` (exit 0). Lines are `src/scrub/service.ts` unless another file is named.

**Verdict: accepted.** No must-fix.

## 1. Is the list complete?

Yes. Writes to GitHub that no call asked for:

- **The marker:** create and update (`marker.ts` `put`) and delete (`marker.ts` 309). The timer, the start and the look after a call all end in these two places.
- **Actions off** when a switch on's result was never saved (`settleSwitch`, 887). It runs at the start of the daemon (`setup.ts` 258) and before the next call. Both take the same path.

Not on the list, and rightly so:

- A failed create isn't cleaned up on GitHub. The chain is halted, and the quieting belongs to the `repo_create` call.
- `switchActionsOff` at 7201 and 7764 runs inside `settings_restore`. That call has its own row.
- The retention sweep, the lapse of a reservation and the `manual.md` timer write nothing to GitHub.
- `lock-clear` is root's own command.

## 2. One function, one row per write

- `ownWrite` writes every row. It wraps only the request. The pacer's wait and the last `still()` check come before it, so a switch-off that is no longer wanted has no row.
- A refused write has a row with `ok: false` and the status. Without a status it says `no answer from GitHub`, which is right for a timeout or an aborted request: it may have landed.
- A second look after a 409 or 5xx that writes again has a second row, since that is a second request.
- The error is thrown on unchanged, so the marker's waiting and the settling behave as before.

## 3. What is in the row

- No token and no token hash. GitHub's error text isn't in it either, only the status.
- The delete's row takes the scrub id, repo names and phases from the marker file. `JSON.stringify` escapes line breaks and quotes, so one row stays one line. See the low.

## 4. An audit log that can't be written

It changes nothing. `audit` is one `console.log`, and Node's console ignores errors of its stream. The row comes after the request, so it can't hold a request back.

## 5. Rows, mutants, pod

- Seven rows: create, update and delete of the marker, nothing to write, Actions off, and a refusal of each kind. They compare the whole row.
- All seven mutants match their line, and by reading each fails a row.
- `head.sum` and `src.patch` match the head. The rows use the harnesses' own folders and fake GitHub calls.
- No existing test line changed. No existing row counts audit rows on these paths.
- The commit is signed and neutral, and the tree is clean.

## Low

1. Two cases have no row: a request without a status (`no answer from GitHub`), and a switch-off dropped by `still()`, which must leave none. Both are right by reading.
2. For the delete, take the scrub id and chain names from the state's own scrub (`owner`), not from the marker file. Whoever can write to the holding repo can put any text of any length there, and it lands in the audit log.
