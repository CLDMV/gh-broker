# Review of 414.md: the fixed form of the scrub id

Verdict: **CHANGES NEEDED.** Read at ccfeb86 by reading; no test, type check or build was run. The pattern, the `__proto__` behaviour and git's branch-name rules were tried in a scratch script. **Not for publication:** part 2 describes open holes. Lines without a file are `src/scrub/service.ts`.

Must fix:

| # | What |
| --- | --- |
| H1 | Other values stand raw in commands to copy: a restore item (7143, 7150), a Claude config folder (`src/cli/reconnect.ts` 445), a branch name (`src/core/verbs/delete_branch.ts` 96). Part 2 |
| M1 | A third refusal prints `lock-clear <id>`: 9147. The design has "the two refusals" |
| M2 | A scrub with an unfit id can't always be ended. Part 3 |
| M3 | The 47 replaced reads aren't needed. Part 4 |
| M4 | The marker's id also stands raw in refusals without a command: 2432, 2605, 3444. Part 2 |

## 1. The form

- Everything in use fits: the CLI's form (25 characters), the 18 different ids in the tests of all worktrees, none in the docs (only the placeholder `<scrubId>`).
- Upper and lower case: two scrubs, and that is safe. Ids are compared exactly everywhere, #389's archive name is a hash, and the lock is recognised by the token hash.
- Options: a leading dash is refused, so root's parser can't take an id for a flag.
- Repo or chain names: no clash. Chains are named `owner/repo`, and an id has no slash. `claim` in `resolve <chain> claim` stands where a node id goes. The key `<scrubId>:<oldId>` (5622) stays unambiguous, since an id has no colon.
- A line break at the end is refused (tried).
- Reserved names: `__proto__` is refused by the form. `constructor`, `toString`, `valueOf`, `hasOwnProperty` and the like fit it. See part 4.

## 2. Where an id comes in, and every command to copy

### The id

| Source | State |
| --- | --- |
| The call (`reserve`, `open` and `batch`) | Checked in `checkCall`. No other argument carries it |
| State file | Read as is; spelled when printed. Covered at 3438, **missing at 9147** |
| `SCRUB-LOCK.json` | 3448 covered. **2432, 2605 and 3444 print it raw without a command.** Whoever can write to the holding repo can put a line break and a command of their own there. Spell it, or leave it out |
| Root's `lock-clear` | Looked up among the stored ids. Right |
| Issue and marker text | The id isn't in it; the HTML markers carry the chain name (7873, 7880) |

At 3448 the form alone isn't the right test. `lock-clear` only knows ids in the store, so a well-formed id that exists only in the marker gives a command that can't work. Print the command only if the id is in the store and holds a lock there, otherwise "root checks SCRUB-LOCK.json by hand". This would change an existing test (scrub-open 684, where the id is only in the marker), so it is a suggestion for the user to decide; the form alone closes the hole.

### All commands with something inserted

"Acts" means a shell would act on a character the value can hold today. The marker is harmless: a test looks for its text in the output, and if someone does paste it, it only prints a word.

| # | Place | Command | Inserted | Comes from | Form fixed? | Acts? | Marker for the test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | **7143, 7150** | `sudo gh-broker scrub waive <chain> <kind> <item> --reason <text>` | item | **GitHub, by way of the snapshot:** names of environments, labels, milestones, variables, branch patterns, webhook hosts. Set by whoever has the matching rights on the repo. The agent's text must equal it | No | **Yes:** `;`, `$`, backtick, quotes, space. A space alone already breaks the command | item `env;echo MARK-ITEM` and `good first MARK` |
| 1b | same | | kind | the agent; 13 names after #387 | After #387 | No | `labels;echo MARK-KIND` is refused by `checkCall` |
| **2** | **`src/cli/reconnect.ts` 445** | `sudo gh-broker agent sync <user> --claude-config <dir>` | folder | **The agent's own process** (`CLAUDE_CONFIG_DIR` from its environment, `src/cli/tmux.ts` 481). Only control characters are replaced, and it must start with `/` | No | **Yes**, and it is printed to root | `/home/a/x;echo MARK-DIR` |
| 2b | same | | user | `/etc/group`, checked by `isAgentUser` | Yes | No | none needed |
| **3** | **`src/core/verbs/delete_branch.ts` 96** | `git push origin <sha>:refs/heads/<branch>` | branch | Whoever created the branch, sent by the agent | Only git's rules. They forbid spaces but allow `;`, `$( )`, backtick, `\|`, `&` and quotes (tried) | **Yes** | `x;echo${IFS}MARK-BRANCH` |
| 3b | same | | sha | GitHub | Not checked, only that it is text | Not from GitHub | sha `0;echo MARK-SHA` from the mock |
| **4** | 3448 | `sudo gh-broker scrub lock-clear <id>` | id | `SCRUB-LOCK.json` | #414 | **Yes, today** | `x;echo MARK-LOCK` |
| 5 | 3438, **9147** | the same | id | the agent, by way of the state file | #414 for new ids; 9147 is missing | Yes, today | `x;echo MARK-ID` in the state file |
| 6 | 2749, 3720, 6087, 6088, 7809, 7937, 7984 | `scrub retire`, `resume` or `resolve … claim` with `<chain>` | chain name | GitHub's repo name, by way of the state file. The parser takes any text (`types.ts`, `parseChain`) | By GitHub, not by the broker | Only from an edited state file | `o/r;echo MARK-CHAIN` in the state file |
| 7 | 3787, 3797, 3807, 3816, 4835 | `scrub resolve <chain> <node id>` | chain and node id | GitHub, by way of the state file (`pending:<id>`, any key) | By GitHub, not by the broker | Only from an edited state file | `I_1;echo MARK-NODE` |
| 8 | `src/cli/scrub.ts` 837 | `sudo gh-broker scrub import <path>` | path | `otp.statePath` in root's config, plus a time | No | With a space or special character in root's own path | `/tmp/a b;echo MARK-PATH/…` |
| 9 | `src/scrub/setup.ts` 90 | `sudo gh-broker install --secret <name>=<PAT>` | name | `scrub.credential` in root's config; only `cred:` in front is checked (`config.ts`) | No | With such a name; shown to agents too | `cred:x;echo MARK-CRED` |
| 10 | `src/cli/upgrade.ts` 158, 162 | `sudo npm install … @<version>`, `agent reconnect --wait <time>` | version, time | root's argument or npm | Yes (`SEMVER`, `parseWait`) | No | none needed |
| 11 | `src/cli/upgrade.ts` 159 | `sudo gh-broker install <flags>` | flags | root's arguments | Quoted by `shellQuote` | No | `--x=a;echo MARK-FLAG` stays in quotes |
| 12 | `src/cli/agent-cli.ts` 93, 170, 204, 302; `src/otp/gate.ts` 94 (used at 147, 224, 575, 601, 671, 696); `src/cli/otp-cli.ts` 144; `src/otp/state.ts` 418 | `agent sync`, `install --agent-user`, `otp unlock` with `<user>` | user | `/etc/group`, the OTP state file, root | Yes, `isAgentUser` | No | none needed |
| 13 | `src/cli/system.ts` 301, 319, 325 | `sudo chown`, `chmod`, `rm -rf`, `mkdir` | path | a constant and its parent folders | Yes | No | none needed |
| 14 | `src/cli/agent-cli.ts` 88; `src/cli/cli.ts` 125; `src/cli/scrub.ts` 104, 126; `src/cli/install.ts` 121, 250, 302, 306; `src/cli/agent-cli.ts` 139; `src/cli/reconnect.ts` 522 | help, `npm install`, `journalctl` | command names, constants | the broker | Yes | No | none needed |
| 15 | `src/cli/mcp-config.ts` 163, printed by `agent-cli.ts` 180-210 as JSON to paste | `sg <group> -c "exec … connect <socket>"` | socket folder | `listen` in root's config; must be absolute | No | With such a path. `sg -c` runs a shell, as the agent | `agents:/run/x;echo MARK-SOCK` |
| 16 | `deploy/install.sh` 10 | `sudo $0 [agent-user]` | the script's own path | root's call | No | Only with such a path | leave as is |

Commands without anything inserted (`scrub reset`, `otp setup --scrub`, `otp unlock --all`, `chmod g+r` and others) need nothing. 6278 has placeholders in its command, but names the environments raw in the sentence before it. `docs/` and the READMEs aren't filled in at run time. `/mcp reconnect <key>` is typed by root into a session and isn't there to copy; its key has a fixed form (`safeKey`).

### What each needs

- **One helper** for all of them, `commandArg(value, form)`: the value if it fits its form, otherwise nothing, and the caller then prints the command with a placeholder. `shellQuote` in `upgrade.ts` is right for a shell, but it isn't enough here. It passes line breaks and bidirectional characters, and a person has to be able to read what they paste.
- **1:** print the command only for items of `[A-Za-z0-9._/@:-]`, not starting with a dash. Otherwise `<item>` as placeholder, with the item escaped in the sentence. Root then needs another way to name it. Accept the same JSON spelling as `lock-clear`. An item starting with `-` can't be waived by root at all today, because `parseArgs` takes it for a flag; the spelling fixes that too.
- **2:** the same for the folder, with `/`, letters, digits, `.`, `_` and `-`. Otherwise only "its config folder isn't one the broker manages".
- **3:** `restore` only with a branch of `[A-Za-z0-9._/-]` and a sha of hex characters only (no fixed length: write-verbs 146 uses `abc123`). Otherwise leave the command out; `deleted` and `sha` are in the answer anyway.
- **6, 7:** a form for the chain name and the node id at the place of printing, not in the parser.
- **8, 9, 15:** root's own values. `shellQuote` is enough for 8 and 9. For 15 refuse such a path in the config.

1 to 3 aren't about the scrub id. 2 and 3 aren't scrub at all. I'd give them their own issue and PR, private until released, and ahead of #414.

**`manual.md`** holds no ready-made commands, but root reads it as a list of things to do. `reason` (7170) is free text from the agent, and item names come from GitHub. A line break adds a line that looks like the broker's own. Escape control characters once, in both `manualLine` functions. Marker: reason `ok\n- MARK-LINE`.

**Another thing seen:** the steps `upgrade` prints after a failure (`finishLines`) repeat root's install flags, including the value of `--secret name=<token>`. That puts a token on the terminal and in logs.

## 3. An existing scrub whose id doesn't fit

- **The broker starts:** yes. The parser doesn't check the form, and a corrupt file would only stop scrub.
- **Nothing hidden:** right, once the maps use `Object.fromEntries`. Today `__proto__` disappears at the next save (tried).
- **Can always be ended: no.** Case: issues are in holding, the session has expired, the id doesn't fit.
  1. A continuation is refused by `checkCall`, so the issues can't be brought back.
  2. `retire` works. But the records stay "in-holding", and an aborted chain with such records is never pruned.
  3. `lock-clear` is refused for as long as those records exist (`src/cli/scrub.ts` 432-442), even after someone has emptied holding by hand.
  4. Until then the lock stops every other scrub (3438). The ways left are the agent's `lock_release` with the old token, once holding is empty, or root's `reset`, which drops everything.

  With an id that fits, a new session or a fresh open under the same id would go on. So the new check causes this.

**Fix:** check the form only for a new id. `checkCall` sees `continuation: true` in the same call and then takes any non-empty text. The handler finds the chain only if the id is stored exactly so and the token matches. No state is needed in `checkCall`, and `shown` covers the refusal. Test 6 turns around: the continuation passes. The docs should also name `lock_release` as the way out after `retire`.

"No scrub has run anywhere yet" would make all this moot, but I couldn't check it.

## 4. The helper for 47 reads

Not needed for this issue. The only way in for `constructor` is a new id, and one more condition in `checkCall` closes it:

```ts
SCRUB_ID_RE.test(id) && !(id in Object.prototype)
```

- No such id can be stored already: `reserve` refuses it today (808, 1424). In a file edited by hand it is an own key, and then the reads find the right record.
- `lock-clear` takes its id from root, so its two reads (`cli/scrub.ts` 429, 449) use `Object.hasOwn`. So do `waive` (518, 536) and `COMMAND_FORMS` (103, 123).
- With a continuation of any text (part 3) the read at 808 needs `Object.hasOwn` too. It comes after the chain was found by id, so it is only a precaution.
- `Object.fromEntries` is needed in three places: `scrubs` in the parser (1134), `movedOut` (848) and the prune. The others hold kinds, budget names or numbers.

That is about 10 changed lines instead of 140, and no conflicts with the other scrub PRs. Test 3 becomes "`constructor` and `toString` are refused as a new id".

**The source test** guards the spelling, not the behaviour. `const all = state.scrubs; all[id]` gets past it, and it also forbids reads by stored ids, which are safe. With the smaller fix it can go. A source test worth having is a different one: no template text that contains `sudo ` or `git push` may insert a value except through the helper from part 2. That would have found 1 to 9.

## 5. Existing tests

I found none that breaks. All ids fit, in every worktree. scrub-open 684 (`lock-clear other`) and scrub-unknown-refusals 380 (`lock-clear scrub-1`) keep their text. Tests that would change with my other suggestions, and so need the user's yes:

- scrub-open 684, if 3448 also asks for the id to be in the store: there `other` is only in the marker.
- The `reconnect` test at line 549 (`tests/*reconnect*`): it expects the command with `/tmp/evil?dir`, a folder whose control character was replaced. With a fixed form that command goes away. Lines 474, 504 and 507 use plain folders and stay.
- `delete_branch`: write-verbs 146 (`abc123`, `feat/x`) fits the form and stays.

---

# Second pass: the revised design

Verdict: **CHANGES NEEDED**, small: the wording in 3 and one rule for `--hash`. By reading; nothing was run.

## 1. The earlier findings

All closed: H1 for the scrub commands (`reconnect` and `delete_branch` are the private fix), M1 (9147), M2, M3, M4.

**Always a way on or an end: yes.** I went through the rows of part 3. A continuation takes the stored id without a form check. `lock_release` needs only the token, no session and no id. With the token lost, `retire --strand`, emptying holding by hand and `lock-clear` remain. That last row depends on #386's change to `lock-clear` (386.md, line 189), as the design says. So the first PR must not be released before #386.

One rest, harmless: if an old id contains the scrub's own token, #387 refuses the continuation. `retire` and `lock_release` still work.

Not in the table of part 4: the commands #386 prints itself (`retire … --strand <n>`, the hand steps with `lock-clear <id>`). The source test (12) finds them, but the table should name them.

## 2. `--hash`

| Question | Answer |
| --- | --- |
| Hash of what | "The exact text" isn't enough. Add: **"of its UTF-8 bytes, unchanged: no trimming, no case or Unicode normalization"** |
| Unique | For all practical purposes. Exception: broken surrogates in an edited state file all become the same bytes. Add: **"If two different texts match, it is refused."** The same id in the state and on the marker is one text |
| Can an outsider influence it | They choose the name, not what the hash points to. It is looked up only among the recorded failures of this chain and kind, or the known ids. For `lock-clear` all conditions stay |
| Does the person see which item it is | **Only afterwards, and that is the gap.** The refusal reaches root through the agent. With a plain name root reads the item in the command itself. With a hash root has only the agent's word for it, and the item is printed once the waive is saved |

**Must fix, for `waive` only:** with `--hash`, print the escaped kind and item first and ask before writing. Without a terminal, refuse. The CLI already has `confirm` (`src/cli/prompt.ts`). Exact wording for part 4, in place of "Both print what they found, escaped.":

> Both print what they found, escaped. `waive --hash` prints it before it writes anything and asks `Waive this item? [y/N]`: a hash doesn't show what it stands for, and the command may have come through an agent. Anything but yes changes nothing, and without a terminal it is refused.

Test 6 then answers yes. Test 8 gets "answered no" and "no terminal": nothing is written.

It is the smallest way I see. A number can shift, as the design says. The JSON spelling I suggested earlier needs quoting and is hard to read. A hash needs neither.

## 3. The split, and which function escapes

The split is right, and the first PR works as written: it needs only the "is it plain" helper from the earlier change and #387's escaping.

**The second PR doesn't work as written.** It calls `clean` the shared function from the earlier change and then demands `\uXXXX` from it. That function writes `?` and will stay so. With it, tests 15 and 17 could pass, but `show-archive` would no longer print the archive's content (test 16).

#402's `UNSAFE_CHARS` and its replacement (`src/scrub/reservations.ts` 397-401) do fit. Two things to know:

- The list has no C0 characters, because `JSON.stringify` handles them in `quoteName`. For plain lines they must be added (`\u0000-\u001f`). `quoteName`'s output doesn't change by that, since `JSON.stringify` has already replaced them.
- Both are private to the file. They need to be exported or moved.

Exact wording. In the introduction, replace "Two helpers come with an earlier change and are only used here: one says whether a text is plain, one (`clean` below) makes outside text safe to print." with:

> The first PR uses a helper from an earlier change that says whether a text is plain. The second PR builds on the escaping of [#402](https://github.com/CLDMV/gh-broker/pull/402).

In part 6, replace "**`clean(text)`** is the shared function. This design needs three things of it:" with:

> **`escapeText(text)`** is new here. It is the replacement step of #402's `quoteName` as a function of its own, with #402's list of characters plus the C0 controls. `quoteName` then calls it after `JSON.stringify`, and its output stays the same. It isn't the function that writes `?` for the agent commands: that one keeps its output, and nothing here uses it. Three things hold:

In "What isn't done here", replace the last two sentences of the #402 point ("No place here prints those. Its own list of characters can later be replaced by `clean`.") with:

> No place here prints those. Both use the same list of characters, in `escapeText`.

Everywhere else in part 6 and in test 17's neighbours: `clean` becomes `escapeText`, "`- <clean line>`" becomes "`- <escaped line>`", "cleaned" becomes "escaped". The #381 point then reads "It should use `escapeText` for the characters."

In the build steps, replace "after #384's queue" with:

> after #384's queue and #402

Existing tests: I found none that changes. The two that read 6278 (scrub-restore 1109, 1190) and the two on "not root-waivable" (1134, 1230) check only those words. No test uses `--hash`, so the question before writing touches none.
