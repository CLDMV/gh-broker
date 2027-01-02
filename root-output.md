# One place for what root prints about agents

**Final.** Reviewed in `root-output-review.md`; the decisions and findings are worked in.

Builds on `hotfix/plain-commands` (`fcdaa1c`: `clean`, `shown`, `isPlain`) and goes into `origin/next` after it, for v0.21.2. The hotfix isn't extended: the seven places it leaves open are fixed here and are the first failing tests. Line numbers are from `fcdaa1c`, those for the daemon from `origin/next`. Only `cli.ts`, `otp.ts`, `real-deps.ts`, `scrub.ts` and the hotfix's own files differ in next; [Merging](#merging-into-next) lists what that means.

Nothing is built and no test was run. The types and the error function below were type-checked and tried in a scratch file with the repo's TypeScript 6.0.3 on Node 26.4.0.

## The rule

> The agent commands print only a `Line`, and a value gets into a `Line` only as a number, as a constant, or through a function in `clean.ts` that decides how it is shown. An error is printed from its known fields or not at all.

The compiler enforces the first sentence: a `string` passed to `log` or `error`, or inserted into a `Line`, is a type error. A source test covers what the compiler can't see, and a test in which every effect fails covers errors.

The daemon's journal gets a smaller rule of its own: everything the process writes is escaped where it leaves the process. See [The daemon's journal](#the-daemons-journal).

## Ways compared

| Way | A forgotten place | Cost | Verdict |
| --- | --- | --- | --- |
| **A. Mark the outside value** (a type or class for text read from `/proc`, tmux, `.claude.json`) | A branded string is still a `string`, so it is accepted everywhere. A class with its own `toString` prints safely, but loses that when it is joined to a path, and a system error holds the raw path anyway | The values are also map keys, paths and arguments: about 40 places unwrap them, and the tests' stand-ins change | No |
| **B. Mark the finished text** (`log` takes only a `Line`; the tag `` line`…` `` makes one and refuses a `string`) | Doesn't compile, whatever the value is and wherever it came from | Every printing place of the agent commands gets the tag. Nothing changes at run time, so tests stay | **Yes** |
| **C. A sink with fixed text and values apart** (`log("… {0}", value)`) | Compiles if someone puts the value into the text: `` log(`… ${x}`) `` | Every place and all stand-ins in the tests change | No |
| **D. Clean everything in `log` itself** | Control characters are caught, padding isn't: at that point the text no longer says which part is a value | 2 lines | Not enough alone |

B also needs no list of untrusted sources. A value nobody has thought about is refused because it is a `string`.

## The parts

All in `src/cli/clean.ts`, which stays the only file that can make a `Line`.

```ts
declare const checked: unique symbol;
export type Line = string & { readonly [checked]: true };
/** A string known at compile time; never `string`, nor a template with a `string` in it. */
type Fixed<S extends string> = {} extends Record<S, 1> ? never : S;
type Part<V> = 0 extends 1 & V ? never : V extends Line | number ? V : V extends string ? Fixed<V> : never;

export const line = <const V extends readonly unknown[]>(
	text: TemplateStringsArray,
	...values: V & { [K in keyof V]: Part<V[K]> }
): Line => text.reduce((all, part, i) => all + String(values[i - 1]) + part) as Line;
```

| Function | For | Result |
| --- | --- | --- |
| `shown(text)` | Every name, path, key, socket, pane id and user | As in the hotfix, but typed `Line`: the text itself when it is plain and at most 200 characters, otherwise `(name not shown)` |
| `list(lines)` | Folder lists | Joined with `, ` |
| `why(err)` | Every error | See below |
| `snippet(entry)` | The JSON to add by hand | Takes only an `McpEntry`, which root builds from the user name and its own config |
| `typed(text)` | What the operator typed on this command line | `clean`, as today. Three uses |
| `class Told extends Error` | Errors the agent files make | Its message must be a `Line`. `UnsafeFile`, `SkippedFolder` and `TmuxTimeout` extend it |
| `asTold(err)` | Errors that leave the agent files | A `Told` with `why(err)` as message and the original as `cause` |
| `renamed(err, from, to)` | `pinFolder`, which shows the folder instead of `/proc/self/fd/<n>` | Changes `path` and `dest` as well as the message |

Accepted and refused, all checked with `tsc`:

```ts
log(line`${shown(user)}: ${n} panes${more ? line` (${shown(name)})` : ""}`); // fine
log("service restarted");            // refused: not made by line
log(line`${name}`);                  // refused: string
log(line`${cond ? name : "none"}`);  // refused: one branch is a string
log(line`${`in ${name}`}`);          // refused: a template with a string in it
log(line`${(err as Error).message}`); // refused: string
log(line`${JSON.parse(text).key}`);  // refused: any
```

**What the types can't refuse: `any`.** A value of type `any` fits every type, so `const l: Line = JSON.parse(text).key` compiles, and so does a `Line` field filled from it. No type can stop that. [Source rule 3](#failing-tests-first) does: the agent files hold no expression of type `any` outside `parse()` in `mcp-config.ts`. That is already the case today; its one `JSON.parse` (210) is narrowed on the next line.

`Line` is a string at run time. The real `log: (m: string) => void` and the tests' stand-ins therefore fit the narrower type unchanged.

### Where the sinks are narrowed

- `AgentDeps` and `ReconnectDeps`: `log` and `error` take a `Line`. That covers `agent add/sync/remove/list/reconnect`, the installer's agent step (it calls `configureMcp` and `smokeAgent`), and the background wait, which is the same code run by systemd. So the journal lines need nothing of their own.
- `NodeSourceDeps.log` in `system.ts`, see [What the table adds](#what-the-table-adds).
- `CliDeps` and `UpgradeDeps` keep `(m: string) => void`, stated explicitly, because the `otp`, `scrub` and `upgrade` commands read nothing an agent chooses.

### Errors

`why(err)` never searches a message for something to remove. It goes by the kind of error:

| Error | Printed |
| --- | --- |
| `Told` | Its text, which is a `Line` already |
| System error (`errno` and `syscall`) | Put together again from the fields: code, the fixed description from `util.getSystemErrorMap()`, the first word of the call (for a failed start, Node puts the program's path behind it), and `shown(path)`, `shown(dest)`. For plain paths this is Node's own text, character for character (compared for `open`, `rename`, `fchown`, `lstat`, `readlink` and `read`) |
| Plain `Error` without a `code` | Its message, cleaned, as today. The four agent files can't make one (source test), so this is text from root's own code, such as `gpasswd … exited 3` |
| Any other error (`SyntaxError`, `TypeError`, a `code` without a call) | Its code or name and where it was thrown: `SyntaxError at mcp-config.mjs:210, details not shown`. The message is left out because V8 quotes the parsed text, which would be part of the agent's file. File and line come from the first frame in our own code, read behind the message, so a message can't imitate them |
| Something thrown that isn't an `Error` | `unknown error` |

An open that fails with `ENAMETOOLONG` thus prints `ENAMETOOLONG: name too long, open '(name not shown)'`, wherever it is caught.

**Rethrown errors.** `agentCommand`, `configureMcp` and `reconnect` end in one `catch` that throws `asTold(err)`. For root's own plain errors it keeps line breaks, so a failed `gpasswd` reads as today. Everything that leaves them is printable, so the top-level handlers (`cli.ts` 128, `install.ts` 212) stay as they are and can't be forgotten.

**The agent's tmux.** `tmux()` (`tmux.ts` 153) turns every failure into a `Told`: `tmux send-keys exited 1`, or `tmux send-keys did not run or did not answer` (`run()` doesn't tell those two apart, see [Not covered](#not-covered)). Neither the binary's path nor its output is in it. The subcommand is a type with three constants. `startBackground` does the same for `systemd-run`, whose error today repeats its arguments, and those hold the socket paths.

### Commands to copy

A command holds constants, the agent's user name, which has a strict form (`agents.ts` 30), and in one place a folder: `--claude-config <folder>` in `reconnect.ts` 444. That stays. A plain folder can't change what the shell does, and pasting the line is root's consent to manage it. Root then writes only the broker's entry and a backup, through a descriptor of a folder the agent's user owns. `mcp-config.ts` keeps its checks as they are.

For a folder that isn't shown there is no command, as in the hotfix.

### Reading instead of printing?

Values stay raw where they are read. They are needed raw: the folder is opened, the socket is passed to tmux, the session name is compared with `--session`, the key is looked up. Hiding them there would break the agent's own setup. The pane id and the key keep their stricter checks before they are used (`reconnect.ts` 421, 451).

### What a person still sees

| Line | To find it |
| --- | --- |
| A pane | User, pane id and key are still shown. `--session %N` selects it |
| A folder or file | The user is shown, and what is wrong. `sudo ls -Ab ~<user>` lists the names with everything unusual escaped. One line in `docs/agent-user-model.md` says so |
| A failed tmux call | Subcommand and exit status, no longer tmux's own words |

### Normal output that changes

Everything else reads as today.

| Output | Now | Reason |
| --- | --- | --- |
| `send failed: …` | Subcommand and exit status | The text comes from a program the agent chose |
| `couldn't start the background wait (…)` | `systemd-run exited 1`, without arguments and its text | The arguments hold socket paths. `journalctl` has the rest |
| A `TypeError`, `SyntaxError` or similar | Name, file and line | The message may quote the agent's file |
| A plain folder or name over 200 characters | `(name not shown)`, and no command for it | The hotfix's limit, now the same everywhere. Keeping it would need a second way to show a value |

## The daemon's journal

A failed smoke test tells root to read `journalctl -u gh-broker`. `router.ts` 175 writes the name of a refused tool there as the agent sent it. `JSON.stringify` escapes C0 characters only.

**`Line` doesn't serve here; escaping is enough.** The journal must keep the value: a refused name or a GitHub error is what root looks for. Hiding it would lose that, and the daemon has about 35 `console` calls and nearly 30 places that write an audit row to convert. Every audit row is already JSON, where the quotes show where a value ends.

So one function at the way out, in `src/output.ts`, called once in `index.ts` before `main()`:

```ts
/** From here on, every text this process writes to stdout or stderr is one escaped line. */
export function guardOutput(streams = [process.stdout, process.stderr]): void
```

It wraps `write` of the two streams and passes each text through `escapeText` (#415: control, zero-width and bidirectional characters as `\uXXXX`, line breaks included), leaving the final line break. In a run of spaces, every one after the first becomes `\u0020`.

| Written | In the journal |
| --- | --- |
| `{"tool":"x` + U+202E + five spaces + `==> run"}` | `{"tool":"x\u202e \u0020\u0020\u0020\u0020==> run"}` |
| `gh-broker: … failed (a` + line break + `b)` | `gh-broker: … failed (a\u000ab)` |
| A normal row | Unchanged |

An audit row still parses to exactly the same values. This was tried in a scratch file, and so was the reason for wrapping the streams and not `console`: Octokit binds `console.warn` when it is loaded, before any code of ours runs, and still ends in the stream.

Because it sits at the way out, no place can be forgotten, libraries included. The one row root's own commands write goes past it, through `systemd-cat` (`real-deps.ts` 393 at `fcdaa1c`), and gets the same function directly.

**Places where the daemon logs text from an agent or GitHub** (`origin/next`), all covered by the one call:

| Place | Text |
| --- | --- |
| `router.ts` 175 | The refused tool name |
| `router.ts` 258, 294, 302, 326, 332 | Owner, repo and fork source from the arguments; GitHub's error text |
| `router.ts` 383, 401 | The `scrub` action as sent, the refusal's text, its context (session, item, repo) |
| `router.ts` 429, 432 | The image name, the registry's error text |
| `ghcr_push.ts` 182 (through `index.ts` 114), 199 | Tag, archive path, the registry's error text |
| `scrub/service.ts` 509, 529 | Repo names, the session name |
| `scrub/service.ts` 505, 2014, 3882, 3923, 3932, 3935, 4179, 4601, 9037, 9042 | Errors of the store or of GitHub |
| `scrub/store.ts` 399 | The archive's path, with the repo's name in it |
| `core/catalog.ts` 99, through `server.ts` 98 | GitHub's error text |
| `server.ts` 131, 140 | Errors on an agent's connection |
| Octokit's own warning about an outdated call | The address and three of GitHub's response headers |

The remaining ones hold no such text: `router.ts` 187, 207, 216, 222, 247, 274, 364, 369, 373 and `otp/gate.ts` 388, 553 (a known tool name, the user, our reasons), `otp/gate.ts` 311, 366, 395, 453, 517, 569, `otp/state.ts` 473 and `scrub/store.ts` 198 (the state files), `index.ts`, `server.ts` 154, 158, 183, 217, `core/catalog.ts` 107, 126, `scrub/setup.ts` 256 (root's config and `/etc/group`), `scrub/service.ts` 2010, 3136 (ids the broker makes).

The step stands alone and can ship before the others. If it comes before #415, it brings `escapeText` along and #415 uses it.

## Together with #415?

**Two functions, one character list.** The journal shares #415's function. #415 (`414.md`, part 6) and this have opposite needs:

| | Agent commands | `manual.md` and the scrub commands |
| --- | --- | --- |
| Odd value | Hidden. The person needs the user and pane, not the name | Must be readable: root compares it with GitHub, and `show-archive` must still parse to the same content. So it is escaped |
| Values | Names without spaces | Sentences, reasons, JSON with line breaks and tabs. `shown` would hide nearly all of them |
| Where | At each value, because padding has to be caught | Once around the whole output, and once in `manualEntry` |

Escaping the whole output can't serve the agent commands, since it keeps spaces and so padding. Hiding can't serve #415.

What they share is which characters are unsafe. There are three lists: `UNSAFE` in `clean.ts`, `UNSAFE_CHARS` in #402 (`reservations.ts`), and #402's plus C0 in #415. They differ in U+180E, U+206A to U+206F and C0. Put one list, the widest, next to `isPlain` in `src/core/plain.ts`. Whichever PR comes second takes it over. #402's output changes only for U+180E and U+206A to U+206F in a package name, which is refused anyway.

If the scrub commands should get the compile-time check later, `escapeText` can return a `Line`. It isn't needed now: #415 wraps `log` where the commands are dispatched, which is one place too.

## Every printing place

**How the list was made.** A script over the TypeScript syntax tree of each file in `src/cli` and `src/bin` listed (1) every call named `log`, `error`, `warn`, `info`, `write`, `writeSync`, `die`, `step`, `ask`, `confirm`, `choose`, `promptLine`, `promptHidden`, `confirmEnable` or `audit`, (2) every `throw`, since errors are printed at the top, (3) every `stdio` setting, and (4) every mention of `console`, `stdout` and `stderr`. The third and fourth list found no printing place the first had missed. A second script compared the result with the tables here; every line number is in them. `deploy/` was read whole: `install.sh`, `gh-broker.service`, `README.md`.

"Agent" in the last columns means text an agent's user can choose.

### Agent commands: `agent-cli.ts`

`user` is always a registered name with the strict form. It goes through `shown`, which never changes it.

| Line | Values | From | Agent? | Under the design |
| --- | --- | --- | --- | --- |
| 129 | Saved folders | `--claude-config`, root's config | No, but may be pasted from 444 of `reconnect.ts` | `list` of `shown`. Raw today |
| 155, 170, 244, 256, 258, 291, 315 | User, group | `/etc/group`, argument | No | `line`, `shown(user)` |
| 158, 201, 209, 214 | The entry as JSON | Built by root | No | `snippet` |
| 193, 278 | Folder in a `SkippedFolder` | `/proc`, home folder | **Yes** | `why` |
| 198, 281 | Folder, path, system error | The same, file system | **Yes** | `shown`, `why` |
| 206 | Path in an `UnsafeFile` | The same | **Yes** | The reason is a `Line` |
| 213 | Path | The same | **Yes** | `shown` |
| 217 | Path, entry key | The same, `.claude.json` | **Yes** | `shown` |
| 228 | Socket, number of tools | Root's config, the broker | No | `shown`, number |
| 231 | Socket, error text | Root's config, the broker's answer | No | `shown`, `why` |
| 275 | Path or `UnsafeFile` reason | As 206 | **Yes** | The five texts are `Line`s |
| 293, 307 | Error on root's config or the state file | File system | No | `why` |
| 301, 303 | State file path | Root's config | No | `shown` |
| 339 | Socket, folders, status, errors | As 193 to 217 | **Yes** | `mcpFileStatus` returns a `Line`; `shown`, `why`, `list` |
| 344 | Two versions | Package, root's version file | No | `versionWarning` returns a `Line` |

### Agent commands: `reconnect.ts`

| Line | Values | From | Agent? | Under the design |
| --- | --- | --- | --- | --- |
| 297 | Help | Constant | No | `RECONNECT_HELP` is made with `line` |
| 330, 356, 403, 474, 500, 556 | Socket, pane id, session, folder, key, reason (all through `line()` at 327, renamed `row`) | `/proc`, `/tmp`, tmux, `.claude.json` | **Yes** | Each `shown`; the reason must be a `Line`. **The pane id is only cleaned today** |
| 330, for 438-447 | `CLAUDE_CONFIG_DIR`, also in a command | `/proc/<pid>/environ` | **Yes** | See [Commands to copy](#commands-to-copy) |
| 330, for 497 and 553 | Error of the agent's tmux | Binary path and its output | **Yes** | `why` of a `Told`. **Only cleaned today** |
| 366, 509 | User | `/etc/group` | No | `shown` |
| 378, 530, 568 | Counts, the operator's time | - | No | Numbers, `shown` |
| 388 | Socket | `/proc/net/unix`, `/tmp` | **Yes** | `shown` |
| 521 | Counts, unit name | - | No | Numbers, constant |
| 526 | Error of `systemd-run`, with its arguments | Socket paths | **Yes** | `Told` from `startBackground`. **Only cleaned today** |
| 564 | `--session` | The operator | No | `typed` |

### Node for the broker: `system.ts`

| Line | Values | From | Agent? | Under the design |
| --- | --- | --- | --- | --- |
| 347 | Version, path or download address | Checked version; root's `PATH`; nodejs.org | No: only a candidate with root-owned folders gets here | `shown` |
| 391 | Candidate, reason with a folder (262, 263) or a system error | The **resolved** path of a `node` on root's `PATH` or in `NVM_DIR` | **Possible** | `shown`, `why`; the five reasons in `vetNodePath` are `Told`. **Raw today** |
| 414 | Version | Checked | No | `shown` |

### The rest

These keep `string`. None has a value an agent chooses.

| File | Lines | Values and where they come from |
| --- | --- | --- |
| `cli.ts` | 77, 84, 97, 101 | Help, constant |
| `cli.ts` | 91, 106 | The operator's arguments |
| `cli.ts` | 113 | Error on reading root's config |
| `cli.ts` | 128 | Any error of a command. From the agent commands always a `Told` |
| `install.ts` | 100, 101, 103 | The three functions the others call |
| `install.ts` | 203, 212 | Any error. From `configureMcp` always a `Told` |
| `install.ts` | 226, 234, 238, 240, 244, 250, 265, 267, 273, 279, 311, 334, 342, 368, 417, 519, 547 | `die`: constants, the operator's flags and files, root's config |
| `install.ts` | 243, 257, 320, 332, 354, 373, 438, 455, 524, 531, 542 | `step`: constants |
| `install.ts` | 219, 245, 301, 306, 398, 413, 440, 457, 512, 539, 549 | Constants, the provider, the service state |
| `install.ts` | 262, 281, 288, 293, 346 | User names from `/etc/group` or the operator, root's `dropDir` |
| `install.ts` | 316, 317, 340, 365, 488 | Paths and notes from root's config, a token's expiry from npm |
| `install.ts` | 328 | Passes on the three lines of `system.ts`; its parameter becomes `Line` |
| `install.ts` | 266, 278, 362, 404 | Questions: constants, the operator's user name |
| `install.ts` | 527 (`stdio`) | `index.mjs --check` on root's config: `src/index.ts` 62, 80, 103, 184, 207, 221 |
| `config-merge.ts` | 319, 399, 420 | Questions, constants |
| `credentials.ts` | 86, 91, 100, 106, 109, 125, 138 | Credential names from root's config |
| `npm-setup.ts` | 119, 125, 143, 152, 168, 169, 200, 202, 203 | HTTP status, root's scopes, the registry's login address (143) and error text |
| `otp-cli.ts` | 105, 113, 115, 120, 147, 150, 159, 175, 191, 201, 207, 211, 227, 247, 281 | User names, counts, root's paths, dates from the state file, which belongs to the service user (105, 113, 115, 147, 159) |
| `otp.ts` | 137, 138, 139, 140, 141, 142, 143, 144 | The new seed and its QR code |
| `prompt.ts` | 33, 41, 46, 52, 57, 83, 92, 93, 94 | The questions above, and the operator's own typing |
| `upgrade.ts` | 184, 229, 233, 242, 253, 257, 261 | Versions, the operator's flags, exit codes |
| `scrub.ts` | 98, 201, 247, 262, 270, 290, 338, 375, 437, 467, 473, 593, 594, 599, 614, 619, 656 | GitHub's names, reasons, scrub ids, the archive: #415. An agent in `config.scrub.agents` chooses some of them; they go through #415's wrapper |
| `real-deps.ts` | 235, 236 | The real `log` and `error` |
| `real-deps.ts` | 372, 381 (`stdio`) | npm's own output; the new `install` and `agent reconnect`, which are in these tables |
| `connect.ts` | 98, 142, 183, 260, 331, 351, 378; `real-deps.ts` 83 | Runs as the agent, not as root |
| `deploy/install.sh` | All `echo` | Constants and `$0`. It also runs git, nvm and npm with the terminal, see [Not covered](#not-covered) |
| `deploy/gh-broker.service`, `src/bin/gh-broker.ts` | - | Print nothing |

Found by the script, but not printing: `mcp-config.ts` 291, 293, 315, 316, 458, `otp.ts` 275 and `real-deps.ts` 264 write files; `connect.ts` 200, 243, 244 and `smoke.ts` 88, 90 write to sockets; `otp-cli.ts` 167 and `scrub.ts` 431 write one JSON entry to the journal.

### Errors made in `src/cli`

"r" is a rethrow.

| File | Lines | Under the design |
| --- | --- | --- |
| `agent-cli.ts` | 77, 81, 84, 89, 93, 117, 119, 139, 252, 352 | `Told`; 119 uses `typed` |
| `reconnect.ts` | 234, 240, 245, 248, 251, 252, 253, 256, 257, 304 | `Told`; 248 uses `typed` |
| `reconnect.ts` | 392r, 482r, 540r | Unchanged, converted by the outer `catch` |
| `mcp-config.ts` | 130, 135, 136, 137, 142, 296, 434, 440 | `Told` or a subclass |
| `mcp-config.ts` | 131r, 155r, 435r, 454r | Unchanged; 435 is the open that names the folder, 454 uses `renamed` |
| `tmux.ts` | 168, 169, 406r | `Told` without path and output |
| `system.ts` | 249, 250, 251, 256, 262, 263 | `Told` (`vetNodePath`) |
| `system.ts` | 48, 50, 88, 93, 210, 217, 223, 296r, 300, 309r, 318, 324, 342, 343, 345, 350r, 364, 472, 473 | Unchanged: constants, root's paths, output of root's programs. 48 and 50 hold the arguments; the two callers with an agent's value (`tmux()`, `startBackground`) convert them |
| `real-deps.ts` | 65r, 109, 111, 121, 123, 173, 174, 226, 374, 375, 382, 384 | Unchanged: addresses, constants, the operator's flags |
| `agents.ts` | 43 | Unchanged: the operator's argument |
| `config-merge.ts` | 105, 107, 205, 209, 248, 250, 251, 253, 257, 317, 320, 325, 348, 414, 426 | Unchanged: root's config and files |
| `credentials.ts` | 59, 77, 94, 96, 101 | Unchanged: credential names |
| `install-args.ts` | 91, 106, 111, 116, 122, 126, 131, 139, 143, 147, 151, 155, 160, 164, 168, 172, 177, 181, 186, 192, 196, 200, 202, 204, 205, 207, 210 | Unchanged: the operator's flags |
| `install.ts` | 492 | Unchanged: npm's text |
| `node-dist.ts` | 26, 28, 31, 37, 46, 56, 66, 77 | Unchanged: nodejs.org |
| `npm-setup.ts` | 138, 151, 155, 156, 195, 198, 205 | Unchanged: npm's text |
| `otp-cli.ts` | 186, 197, 233, 241, 264, 267, 275 | Unchanged: constants, root's paths |
| `otp.ts` | 230r, 285r, 315r, 352 | Unchanged. 285 also carries errors for files in the agent's folders: system errors, which `why` handles |
| `runtime-deps.ts` | 65 | Unchanged: package names |
| `secret-store.ts` | 79 | Unchanged: credential names |
| `upgrade.ts` | 96, 100, 102, 105, 206, 209, 211, 218 | Unchanged: the operator's flags |
| `scrub.ts` | 54, 58, 63, 64, 66, 79, 86, 106, 108, 118, 122, 129, 131, 224, 227, 231, 236, 237, 243, 252, 269, 278, 281, 286, 287, 289, 310, 313, 315, 316, 325, 330, 333, 335, 348, 352, 357, 358, 389, 394, 399, 400, 418, 450, 455, 481r, 549, 579, 606, 610, 612, 628, 636, 638, 688 | #415 |

### What the table adds

Open at `fcdaa1c` and closed here: the pane id (`reconnect.ts` 328), `send failed` (497, 553), the background wait's error (526), the open in `pinFolder` (`mcp-config.ts` 435), and two the table brought up:

1. **`system.ts` 391.** `install` resolves each `node` on root's `PATH` and prints why it skipped one, with the folder that isn't root's. If `/usr/local/bin/node` leads into a folder that an agent's user owns, that user chooses the rest of the path. The names of the version folders in `NVM_DIR` are printed on the same line.
2. **`agent-cli.ts` 129.** Saved folders are printed raw. The operator typed them, but may have pasted them.

## Failing tests first

Tests 1, 3, 4, 5 and 7 are the seven open places and come first. New file `tests/agent-output.test.vitest.mts`. "Padded" is a name with 60 spaces and then text; no printed line may contain that text, a control character, or two spaces in a row that aren't in today's fixed text.

| # | Test | At `fcdaa1c` |
| --- | --- | --- |
| 1 | `reconnect`: the pane id is padded, for each outcome before the id check (on the bridge, timed out, copy mode, synchronized, unsafe id) | Printed |
| 2 | The same run with session, folder, socket, key and `CLAUDE_CONFIG_DIR` padded, for every outcome, with `--dry-run`, `--wait` and `--wait --foreground` | Passes (guard) |
| 3 | `tmuxSend` with a stand-in that exits 1 with padded output, and one that can't be started and has a padded path: `tmux send-keys exited 1`, `tmux send-keys did not run or did not answer` (497 and 553) | Printed |
| 4 | `realDeps().startBackground` with a failing `systemd-run` and a padded socket | Printed |
| 5 | `agent add`, `sync`, `remove`, `list` with a real folder whose name is padded, one whose last part is over 255 characters (435), and a padded saved folder (129) | Printed |
| 6 | Through `runCli`: **each effect in turn** throws a system error with a padded path, then a `SyntaxError` with padded text. Loops over the keys of the stand-in effects, so a new effect is included by itself | Printed for several |
| 7 | `install`'s search with a `node` below a padded folder of another user | Printed |
| 8 | `why` gives Node's own text for real errors of `open`, `rename`, `fchown`, `lstat`, `readlink`, `read` with plain paths; a failed start doesn't show the program's path; a `SyntaxError` with a padded text and a fake frame in it gives name, file and line; a thrown string gives `unknown error` | No such function |
| 9 | Type samples, compiled in the test with the TypeScript API: the seven kinds above plus `unknown`, objects, arrays, `Line` + `string` and `.trim()` are each refused, the allowed ones pass | No such type |
| 10 | Source rules, below | Several broken |
| 11 | Names from the existing tests, for each command: the same output as before | Passes (guard) |
| 12 | `guardOutput` on a stand-in stream: a row with a padded tool name, U+009B and U+202E holds none of them and parses to the same entry; a text with line breaks stays one line; a normal row is unchanged; a `console.warn` bound beforehand is covered | No such function |
| 13 | The real daemon (the harness in `tests/helpers/daemon.mts`) gets a call of an unknown tool with such a name: its log line is escaped | Printed |
| 14 | `realDeps().audit` hands `systemd-cat` the escaped row | Raw |

**Source rules (test 10).** They cover what a type can't refuse. The test uses the TypeScript API, already a dev dependency, on `agent-cli.ts`, `reconnect.ts`, `mcp-config.ts` and `tmux.ts` unless stated:

1. Outside `clean.ts`, nothing in `src` is cast to a type that is or contains `Line`, and no `x is Line` is declared. In the four files nothing is cast to a type parameter either. The rule asks the compiler for the type, so another name for `Line` doesn't help.
2. No `new Error(`, no `console`, `process.stdout` or `process.stderr`, and `.message` is neither read nor assigned.
3. **No expression has the type `any`, or a type with `any` as an argument** (`any[]`, `Map<string, any>`), except in `parse()` of `mcp-config.ts`. This also covers `clean.ts`, and in `system.ts` and `real-deps.ts` the functions that print through a `Line`.
4. `typed(` is used three times, `snippet(` four times.
5. Only the files that import these four today may do so (`cli.ts`, `install.ts`, `real-deps.ts`, `upgrade.ts` and each other), with the same names. So a new command that reads an agent's data fails the test until its sink is narrowed.

Each rule is also run on small samples that break it, to show that it finds them. For rule 3 these all compile and must all be found:

```ts
const l: Line = JSON.parse(text).key; log(l);
const r: { reason: Line } = { reason: parsed.reason }; log(r.reason);
const f = (): Line => parsed; log(f());
const m = new Map<string, Line>(parsed); log(m.get("a")!);
log(line(parsed, 1));
const q = JSON.parse(text) as { status: "ok" | "bad" }; log(line`${q.status}`);
```

A scratch version of rules 1 and 3 found every one of them, and in the four files as they are only `parse()`.

**How it's checked that no place is left out:** in the agent commands the compiler visits every place (`npm run types:check`, part of `build` and of CI). Rule 5 keeps other files from printing an agent's data without that check. Test 6 does the same for errors.

## Build steps

One PR against `next`, after the hotfix is merged there. Suggested title: `refactor: check at compile time what the agent commands print`. The seven open places are fixed first, in a `fix:` commit. Step 5 has no tie to the others and can be a PR of its own.

| # | Step | Source | Tests |
| --- | --- | --- | --- |
| 1 | `clean.ts`: `Line`, `line`, `list`, `why`, `Told`, `asTold`, `renamed`, `typed`, `snippet`. `versionWarning` returns a `Line` | +100 −5 | 120 (8, 9) |
| 2 | Errors in `mcp-config.ts`, `tmux.ts`, `startBackground` and `vetNodePath` | +40 −30 | 80 (3, 4, 7) |
| 3 | The narrowed sinks; `agent-cli.ts`, `reconnect.ts` and three lines in `system.ts`. Doesn't compile until all are done | +105 −95 | 120 (1, 2, 5, 6, 11) |
| 4 | Source rules, `docs/agent-user-model.md` | +5 | 140 (10) |
| 5 | The daemon's journal: `src/output.ts`, one call in `index.ts`, one in `real-deps.ts` 393, `escapeText` if #415 isn't in yet | +35 −1 | 60 (12, 13, 14) |

About +285 −131 in the source and 520 lines of tests. Three quarters of step 3 is putting `line` in front of an existing template.

### Merging into next

- `cli.ts`: next has a `scrubHelp` line and more scrub commands. The design only adds two lines to `CliDeps`.
- `real-deps.ts`: next changed `scrubGithubForRoot`. The design touches `startBackground`.
- `scrub.ts`: not touched. Its lines above are different in next, and there is one more `error` (628 there, the `manual.md` warning). All are #415's.

## Existing test lines

**None change**, once the hotfix's own three are in (`reconnect.test` 549, 568 and 691, which still expect cleaned names at `fcdaa1c`). This is from reading all tests that compare agent output or errors; a run may show more. Why they hold:

- All names in them are plain.
- Their stand-in errors are plain `Error`s (`pane is dead`, `systemd-run: not found`, `EISDIR: illegal operation on a directory`, `changed while this command ran`) and come out as they are. So does `reconnect.test` 631, with `?` for the control characters.
- `Line` doesn't exist at run time, and tests aren't type-checked.
- The daemon's tests replace `console` or parse the rows, and an escaped row parses to the same.

## Not covered

- **Text that is plain.** A plain name can still be misleading (`/home/repo/done`). It has no spaces, so it can't look like a sentence or a command with arguments.
- **A plain `Error` made outside the four files** is printed. If one there is ever given an agent's value, control characters are cleaned, but padding and words are shown. Today only `run()` does that, and both its callers are closed. Hiding these messages too would change five test lines and hide why `gpasswd` or `systemctl` failed.
- **Deliberate evasion** in the source, such as a cast through `unknown` to a copy of the type. This guards against forgetting.
- **`cli.ts`, `install.ts` and `real-deps.ts`** can reach the agent files and keep a `log` that takes any string. Nothing of an agent's is printed there now. Rule 5 fixes which names they import, not what they do with them.
- **Long lines in the journal.** A value isn't shortened, so a long one wraps, and its words can stand at the start of a row on the screen. It is still inside its quotes.
- **An uncaught exception in the daemon** is written by Node itself, past the streams.
- **Programs that get root's terminal themselves.** `deploy/install.sh` runs `npm ci` and the build as the checkout's owner, with the terminal. If that owner is an agent's user, that is the same situation the hotfix ended for tmux. The device's own permissions also still decide whether another process of that user can write to the terminal.
- **`systemctl status` and `ps`** show the background wait's arguments, with the raw socket paths. Its journal lines are covered.
- **Not an agent's text:** the dates in the OTP state file, npm's login address and error text. Both are findings 8 and 9 of the audit and need their own fix where the value is checked.
- **The scrub commands and `manual.md`**: #415.

**Seen on the way, for an issue of its own:** a tmux call that runs out of time isn't reported as one. `run()` throws as soon as `spawnSync` returns an error (`system.ts` 48), and a timeout is one (`ETIMEDOUT`, checked). `tmux.ts` 168 isn't reached, and a server that hangs reads as "no Claude Code sessions running" instead of "tmux timed out". The tests don't show it because their stand-in returns a result without an error. This design doesn't change it.

## Decided

1. The plain folder stays in the copyable command, and `mcp-config.ts` keeps its checks.
2. tmux's own error text is dropped.

There are no open questions.
