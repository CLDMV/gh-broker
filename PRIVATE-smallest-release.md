> **DROPPED 2026-12-23.** The user: "B, one big release. Stop asking." No hotfix, no other order. Case B and `agent remove` stay in the private part.

# Private: the smallest safe release that closes the holes in the live broker

Local only. By reading code; nothing built, pushed or filed for this. Live: 0.19.0. Released: 0.21.1.

## What matters most

1. **Without `install`, `upgrade` or `agent …` as root, none of the known holes does anything by itself.** Most of them wait for a root command.
2. **The most serious one in everyday use is the restore line of `delete_branch`.** It holds the branch name as it is. Anyone who can push a branch can choose a name that acts in a shell. It only works if a person or an agent runs that line, and then with that user's rights, not as root.
3. **One thing can already have happened:** an earlier `agent remove` may have said it was done although the agent kept its access. `getent group gh-broker-agent-<user>` shows it: the agent's name must not be in there. Printing it changes nothing.
4. **The worst holes overall** are `agent reconnect` (also part of `upgrade`): the printed sudo line and the terminal handed to a program the agent chose. Both rest as long as nobody runs those commands.

**An obstacle for every way based on a published version:** v0.20.0 to v0.21.1 don't start without a `scrub` block (#421, public). The live config has none. So #421 has to be in it.

## The ways

| | X: from `next`, scrub refused | Y: on 0.19.0 | **Z: hotfix on 0.21.1 (recommended)** |
|---|---|---|---|
| Contents | everything on `next`, private part, scrub refused with a message | private part only | private part (small form) and #421 |
| Can it be released the usual way? | yes, as v0.21.2 | **no.** The release flow starts from 0.21.1. It would be a hand-made 0.19.1 or a package only for this machine | yes, through the hotfix lane, as v0.21.2 |
| New for the live broker | 0.20 to 0.21.1 and all the unreleased work, the rewritten installer writes among it | almost nothing | 0.20 to 0.21.1, all of it already released |
| Still to build | move the large private branch to the current `next`; refusal for scrub; case B and `agent remove` | case B and `agent remove` | case B and `agent remove`; bring in #421 (applies without a conflict) |
| Has to be merged first | #444 and #447 (faults that came in on `next` with #433), #448, #429 if possible | nothing | nothing |
| Helps other users of the package | yes | no | yes |

**The small form** is `hotfix/plain-commands`, d487f285: 3 commits, 595 lines with tests, based on 0.21.1. Reviewed, passed in the pod, and it also applies to 0.19.0 without a conflict. The reviewer accepted it with a few places left that are only cosmetic risks (padding in names). The large form (`local/agent-output`, about 3,300 lines) closes those by construction and comes with the scrub release.

## What's closed by Z and what isn't

| Hole | Z |
|---|---|
| sudo line with a folder the agent chose | closed |
| the agent's tmux keeps root's terminal | closed |
| agent-written names printed raw | closed, apart from the few padding places |
| restore line of `delete_branch` | closed |
| case B (old secrets file stays with its content) | closed, to be built |
| `agent remove` says done although the access stays; stops when the config can't be read | closed, to be built |
| a secret typed on the command line of `install`/`upgrade` is printed in an error | open; avoided by not typing it there (`--secrets-file` or the hidden prompt instead) |
| a new OTP key printed wherever the output goes | open; only on a first install, or when no key is stored |
| control characters in the journal, token start in one startup error | open, low |

## Known bugs that would ship (only the user can waive them)

All of these are in 0.19.0 already, so an update makes none of them worse:

- With the secrets FILE only: a full disk or crash while writing can lose all stored tokens (#400, fixed on `next`).
- When switching between the two stores: #428. With `--secrets-path`: #429.
- `otp rotate` after a read error leaves out credentials (#439); an `otp unlock` can get lost (#418, fixed on `next`).
- Low: #416, #417, #437, #443, #445.

New compared with 0.19.0: the scrub bugs. They're already in the published 0.21.1, and scrub stays off without its config block. The notes would say plainly: scrub isn't ready yet, don't set it up.

## What changes for the user's installation (Z)

- One update to the new version, with the three known lines. No change to the config is needed: the notes of v0.20.0 and v0.21.0 ask for none.
- New in daily use, from v0.21.0: merges to the same owner are spaced out, a cancelled call really stops, a merge GitHub confirms late is recognised.
- The update runs the NEW version's `install`, so the fixes are active during it. `gh-broker upgrade` of the old version must not be used for it.
- Afterwards `agent reconnect` and `upgrade` are safe to use again, and `agent remove` can be trusted.

## What it takes

1. Case B and `agent remove` on the hotfix branch: two functions, with tests. The one changed test line for case B is already approved; `agent remove` may need another.
2. #421's fix brought over with its test.
3. A fresh independent review of the whole, then a full test run in a pod (CI runs only after the push).
4. Short release notes in neutral words.
5. With the user there: push, approve, merge, approve the release, update. The changes are public from the push on, so all of this happens on the same day.
6. Then on `next`: merge the release in, rename the scrub notes to v0.21.3, rebase the open branches. That costs one round of CI for everything open.

## Recommendation

**Z.** It closes all serious holes with the least new code, goes the normal way and doesn't wait for 42 open issues. The scrub release then follows without time pressure, as v0.21.3, and the large private part goes with it.

**Against X:** its installer is much changed and still has open points of its own. It would tie the urgent part to exactly the work that keeps growing.
**Against Y:** leaves the normal way, and the live broker would be a version nobody else has.
**Against Z:** the fixes become public while the scrub work is still going on, so anyone still on an old version could see from them what was wrong. That's true for every variant, and for the present plan as well.
