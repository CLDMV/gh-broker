# Review of root-output.md

Read against `fcdaa1c` and `origin/next`. **CHANGES NEEDED.** The mechanism is right; no HIGH finding. I searched for printing places before opening the design. The types were tried with the repo's `tsc`; nothing else was built and no test was run.

## Findings

### MEDIUM 1: a value of type `any` becomes a `Line` without a cast

The compiler accepts all of these, and source rule 3 looks only at the arguments of `log` and `error`, whose type is `Line` by then:

```ts
const l: Line = JSON.parse(text).key; log(l);
const r: { reason: Line } = { reason: parsed.reason }; log(r.reason);
const f = (): Line => parsed; log(f());
const m = new Map<string, Line>(parsed); log(m.get("a")!);
log(line(parsed, 1));
```

The second is the likely one, because the design adds `Line` fields such as `reason`. Today the four files have one `JSON.parse` (`mcp-config.ts` 210), narrowed at once by `isObject`, so nothing is open now.

Fix: rule 3 refuses an `any` expression wherever the expected type is or contains `Line` (assignment, field, return, argument), and every `any` argument of `line`. A simpler rule with the same effect is to allow no expression of type `any` in the four files outside `parse()`.

### MEDIUM 2: the daemon's log does hold an agent's text

"Not covered" lists it under "Not an agent's text". `router.ts` 175 writes the tool name of a refused call to the journal exactly as the agent sent it. `JSON.stringify` escapes C0 characters, but not C1, bidirectional characters or runs of spaces. The failed smoke test (`agent-cli.ts` 232) tells root to run `journalctl -u gh-broker -n 30 --no-pager`, which shows those lines. How journalctl treats each character was not tested; spaces pass.

Fix: correct the sentence, and give it an issue of its own, private until fixed. It needn't be in this PR. Other audit fields and `console.error` lines of the daemon should be checked there.

### MEDIUM 3: the fixes shouldn't wait for the refactor

Three of the five open places are in released code and were asked for in the hotfix. Each is a line or two: `shown(pane)`, no message after `send failed`, code plus `shown(folder)` at `mcp-config.ts` 435. They belong in the hotfix. `system.ts` 391, `agent-cli.ts` 129 and the message at `reconnect.ts` 526 are as small and can go there or in a first `fix:` PR. This design then changes little output and is easier to review.

### LOW

1. **`why` prints the call as it stands.** For a failed start, Node's `syscall` is `spawnSync <path>`, with the path in it (checked). No such error reaches `why` today, since `run()` wraps it. Print the call only when it is a single plain word.
2. **`why` has no row for a thrown value that isn't an `Error`.** Say "unknown error".
3. **Errors in our own code become invisible.** `asTold` turns every `TypeError` into "details not shown" and no handler prints the `cause`. Root then can't report a bug. Only `SyntaxError` quotes a file's content. Printing the first stack line's file and position of our own code would do, or an environment switch.
4. **A tmux timeout becomes "tmux could not be run".** `run()` throws first, as the design notes, so the new text would be wrong. Either fix the timeout in the same step, or say "did not run or did not answer".
5. **Rule 1 is by text.** `type L = Line; x as L`, a predicate `x is Line` and a generic `as T` pass. Ask the checker for the type of the cast instead of searching for the words. Otherwise this is deliberate evasion.
6. **Files that keep `string`.** `cli.ts`, `install.ts` and `real-deps.ts` can reach the agents' readers and still have a free `log`. Nothing prints there now. Rule 6 freezes the import names, not what is done with them. Say so in "Not covered".
7. **Types that lie.** `JSON.parse(x) as { status: "ok" | "bad"; n: number }` is accepted. Covered if MEDIUM 1 is done by allowing no parse outside `parse()`.

## The questions

**1. The table.** Complete for `src/cli`, `src/bin` and `deploy`: my own search found no printing place that is missing. It includes the pane id, `send failed`, the open at 435, `system.ts` 391 and `agent-cli.ts` 129. For 391 the unresolved name is also open: the version folders below `NVM_DIR` are listed and printed (380, 391). The design's `shown` covers both. Outside the table is the journal, MEDIUM 2. The scrub lines are rightly left to #415.

**2. The rule.** Refused by the compiler: strings, unions with a string, templates with a string, `join`, `concat`, `+`, `+=`, arrays, object keys, a generic `T extends string`, and `any` inside the tag. Rethrown errors are closed by `asTold`, and the background wait's journal lines by the same sink. Open: MEDIUM 1, LOW 1 and 5 to 7. `deploy/install.sh` prints constants only.

**3. Size.** Marking the finished text is the smallest way that also catches the next forgotten place; a filter at `log` alone can't tell our words from an agent's. More than needed: rules 5 and 7, and the argument lists in rule 4 (a count is enough). Keep rules 1, 2, 3 and 6 and tests 1 to 7.

**4. The command: keep the plain folder, and leave `mcp-config.ts` as it is.** My earlier concern was too strong. `--claude-config` exists for folders outside the home, so skipping that check is its purpose, and pasting the line is root's consent. What remains holds for saved folders too: `pinFolder` opens the folder without following a final symlink, requires that the agent owns it before the home check, and all reads and writes go through that descriptor; a file must be the agent's, regular, with one link. Root therefore writes only the broker entry and a backup, in a folder where the agent could write them itself. Taking the command away costs the person the one useful step and gains almost nothing. The skipped check is not a gap.

**5. tmux's own text:** fine to lose. The program is the agent's choice, the pane was captured just before, and the subcommand and exit status remain. See LOW 4.

**6. Test lines.** The four lines quote the current tests correctly, and are not needed with the answer to 4. If they are ever used, `<dir>` is read by a shell as a redirection when pasted, so a word such as `DIR` is better. "None change" agrees with my reading: the smoke test and the stand-ins throw plain `Error`s. Shown differently in normal use: errors of several lines become one line and stop at 500 characters, a `TypeError` loses its text, tmux loses its own, and a plain folder over 200 characters gets no command. The document should list these.
