# Two credential stores: existing test lines that change

Goes with `400-stores.md`. Checked by reading at 1fec893 and at its base ed8e304. Nothing has been run.

## PR A (#400 proper)

Only the 34 lines in `400-test-lines.md`, already in commit 3714eec. No others.

## PR B (the stores)

**None**, for #429 as well. Tests that come close, and why they stay:

| Test | Why it stays |
| --- | --- |
| `credentials.test.vitest.mts` 77-86, "resolves explicit → stored file → decrypt → prompt" | `credentialPlan` is unchanged. The installer only hands it one store |
| `credentials.test.vitest.mts` 130-143, "rotates on an explicit value or a plaintext entry …" | the same |
| `secret-store.test.vitest.mts` 142-170, `detectSecretsProvider` | it still picks the backend to write to. Which store counts is a new function |
| `otp.test.vitest.mts` 105-107, `seedExists` | unchanged. The installer passes only the store in force |
| `otp.test.vitest.mts` 110 onwards, `storeSeed` | unchanged |
| `config-merge.test.vitest.mts` 443-451, `secretsBlock` | it still refuses a path with systemd-creds. The installer drops an inherited path before the call |
| `install-args.test.vitest.mts` 21-31 and 62-78, `toEqual` on all fields | the three new fields are set only when their flag is given |
| `credentials-switch-as-released.test.vitest.mts` (new in A) | it tests `credentialPlan` alone, which is unchanged. Its comment "Which store counts on a switch of backend is as released" is no longer true for the installer. Changing the comment is possible, not needed |
| `system.test.vitest.mts` 268-292, the drop-in | unchanged |
| `secrets-advice.test.vitest.mts` (new in A) | the function stays as it is. The installer always passes `file` and all needed names, so it only reaches the last case. The other texts would be wrong now: a file that was moved away no longer makes the encrypted copies count |

## Tests on the branch that never reach `next`

They aren't existing lines, but they were written for the version this design replaces:

| File | Lines | Instead |
| --- | --- | --- |
| `tests/store-secrets.test.vitest.mts` | 255 | `tests/stores.test.vitest.mts`, tests 2, 5, 8 and 9. The disk model is reused |
| `tests/credentials-cred-wins.test.vitest.mts` | 172 | tests 1, 4, 5, 6, 11 and 12 |

## Possible, not suggested

Removing the two unreached branches in `credentialPlan` would change `credentials.test.vitest.mts` 77-86 and 130-143. It saves about 8 lines of code.
