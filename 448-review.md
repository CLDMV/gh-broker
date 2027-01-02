# Review of #448: a write target that isn't a regular file

Commit `a196f17cfa9fb0eb6a64f0b4ccfa087329610f92`, on #445 (`f7af36b`). By reading only; no test was run. "Installer branch" is `120f0bf` (#428). #445 isn't in it.

## Verdict

**Accepted for that SHA against today's `next`.** I'd merge it after the installer branch instead, and then it needs the changes under 2 and 3 first, so the rebased SHA needs another look.

Must-fix in the SHA as it stands: none. Must-fix on top of the installer branch: point 2 (with its row) and the two config callers in point 3.

## 1. Is every write covered?

- Every write through `writeFileFollowingLink` is refused before a temp file is made. A `place` that is handed in was checked when it was worked out.
- `beforeRename` works the place out again with the same rule. A target that becomes a folder, fifo or device in between is refused, and the temp file goes. The gap between that check and the rename itself is the same as before, and the comment there still describes it.
- It is the only check of this kind for write targets, so the one-function rule holds; `writeCredsDropin` dropped its own. The other `isFile()` calls are about files being read.
- Direct callers of `writeFileAtomic` (OTP state, MCP config, version file) don't pass through it. They don't follow links, and the issue doesn't ask for them.

## 2. A folder or device at the secrets path under systemd-creds

| | without #448 | with #448 |
|---|---|---|
| `next` today | stops: `readExistingSecrets` can't use the file (EISDIR, or not valid JSON) | stops a little earlier, with a clearer text |
| installer branch | goes on, with the note of P8 ("can't be read") | **stops** in `checkPlaces`, whatever the storage, after the questions were answered |

The last cell contradicts the design: P8 says the other storage "doesn't decide anything". The answers given may already be carried out by then.

Smallest right answer: treat it like the missing secrets folder.

- `write-all.ts`: throw a `PlaceRuleError` subclass for "isn't a file", as `MissingFolderError` is one.
- `installPlaces`: for the secrets file only, return either of the two as the put-off refusal (one field; `secretsFolderMissing` then needs a wider name). For the config both still throw.
- `checkPlaces`: the existing last check stays the only decision: throw it only when `provider === "file"`. An undefined `secretsPlace` is already handled there.

The link refusals (a link to nowhere, a link in a folder others can write to) stay as they are.

The new row "stops the installer's look at its two files" pins the opposite. Change it before #448 merges; afterwards it is an existing test line that needs a yes. It becomes two rows: put off under systemd-creds, refused under `file`.

This belongs on top of the installer branch. On `next` alone nothing would be gained, because the read stops anyway.

A fifo at the secrets path is a separate matter: the read comes before this check and waits on it, with or without #448.

## 3. Order

**After the installer branch.** Lines (numbers from `120f0bf`):

- `src/cli/store-lock.ts:45`: `configPlaceOf` becomes `resolveWriteTarget(path, undefined, "GH_BROKER_CONFIG")`.
- `src/cli/real-deps.ts:322`: add `setting: "GH_BROKER_CONFIG"` beside `place` (used by the check before the rename).
- `src/cli/places.ts:31-38` and `src/cli/preflight.ts:280-298`: point 2.
- `src/cli/system.ts`, `writeCredsDropin`: the only merge conflict. Keep `credFile(credsDir, n)` from the installer branch and the `writeFileFollowingLink` call from this one.
- `src/cli/secrets-path.ts:75`, `src/cli/secret-store.ts:42` and `src/cli/real-deps.ts:228` keep the default; they are about the secrets file.

The config's setting name is then written in four places. One small function or constant for "the config's place" would keep them together.

Merged before, `agent add` and `agent sync` (`src/cli/real-deps.ts:264` here) still tell the user to set `secrets.path` for a refused config link, so the second half of the issue stays open.

## 4. Texts

Right for each caller, `""` for the drop-in included. Neutral, no camelCase for users. Two small things, neither blocking:

- The comment says a rename "would replace" the place. That is true for a device, fifo or socket; renaming a file over a folder fails.
- The mount-point text still names `secrets.path (or GH_BROKER_CONFIG)`, for the drop-in too. The new `setting` could choose it.

## 5. Rows

- By hand all look green, also as non-root: `mkfifo` and a listening socket need no root, `/dev/null` is only looked at, and no mknod is used.
- Without the fix all fail for the right reason, except "the secrets file: secrets.path", which passes both ways and is a guard.
- No existing row looks red. The existing "a folder" row reads the file and doesn't write it, and the `/dev/null` row of `creds-dropin` still matches the new text.
- `id -gn` runs when the file loads. If the pod's group has no name it exits 1 and the whole file fails; worth a look at the first run.

Changes to the code that no row notices:

- leaving `setting` out of the `resolveWriteTarget` call in `beforeRename`;
- a target that turns into a non-file between the look and the rename: the code is right, but nothing shows it. One row with `beforeRename` making the folder would do.
