# #428 parts 2 and 3: existing test lines (needs the user's yes)

Compared with part 1 (9a20804); head of part 3: e2b2b8a. Only files that are on `next` today or come with #457. 74 lines out, 21 in (9 of those are a new row beside the old ones). Every line: `428-pr23-test-lines.diff`.

| File | Out / in | What and why |
| --- | --- | --- |
| `secret-store` | 25 / 2 | Six rows for `detectSecretsProvider` go with the function. It guessed the storage from what lay on disk. Now one function decides, and it asks or stops instead of guessing; its states have more than 90 rows of their own in `credential-states` and `install-asks`. The two lines in are formatting comments. |
| `secrets-advice` | 24 / 3 | Four rows go: the advice for a broken secrets file depended on which `.cred` files were there, and could point to older copies. The new question or stop names the ways out, tested in `install-asks`. The row for commands that don't know the stored names stays. |
| `credentials` | 9 / 4 | A missing value is no longer fetched from the other storage unasked (your rule), so the part of the row that expected that goes. The rest of the row stays. |
| `otp` | 5 / 0 | The row for `seedExists` goes with the function; whether a key is there is answered by the one function. |
| `secrets-path-install`, `secrets-path` | 8 / 1 | An argument that no longer exists (`readExisting`, `decrypt`) is left out of the calls. What they check stays. |
| `only-missing` | 2 / 2 | The list of files that may use `existsSync` or drop an error, brought up to date; the line that lists the `.cred` files is in another file now. |
| `replace-file-writes` | 1 / 9 | An import, and a new row: a failed folder sync is reported back. |

No line is weakened: what goes checks behaviour that you decided to change, and the new behaviour has its own rows.
