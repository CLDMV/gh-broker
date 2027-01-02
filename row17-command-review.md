# Row 17, first part: review of `gh-broker search`

Files: `src/cli/search.ts`, `cli.ts`, `smoke.ts` (`rpcOver`), `tests/search-command.test.vitest.mts` as of ab1de4ce. The worktree's head is now ec1df665; its merge doesn't touch these files.

By reading. No test of the project was run. For M1 I ran one ten-line Node script of my own, in my scratch folder, to see what a signal does after its handler is taken off.

**Verdict: not yet. Four things first (M1 to M4), all small.** No word gets into argv, the environment, a file of ours, the terminal or an error. No released code is affected.

## Must fix

### M1. A second Ctrl-C, or an uncaught error, leaves the clone behind

`search.ts`, the `finally` of `searchCommand`: `process.off(...)` stands before `rmSync(folder)`.

- **Second signal.** Somebody presses Ctrl-C twice, or a service stop sends TERM and then HUP. The first one ends git, the `finally` takes the handlers off and starts to delete. The second one now has its default effect: it kills the process in the middle of `rmSync`. My script shows it: handler off, the process ends with 130 before the cleaning is done; handler still on, it finishes. The clone holds every old file version, so also the words.
- **Uncaught error.** A throw in an event handler never reaches the `finally`. Two exist: `Buffer.concat(out)` in `runGit`'s `close` handler, with output too large for one buffer, and `msg.id` in `rpcOver` when a line is `null`. git then even goes on writing, as it runs in a process group of its own.

**Fix:**
1. Take the handlers off after the folder is removed.
2. Right after `mkdtempSync`, `process.once("exit", …)` with `stop.abort()` (kills git at once) and the same `rmSync`. Take it off at the end. An uncaught error runs it, a signal's default doesn't.
3. `SIGQUIT` into the list of signals: Ctrl-\ otherwise leaves the clone and can write a core file with the words in it.
4. `kill -9` and running out of memory can't be caught. The file's header and publish.md say the clone is removed "however it ends" and "on every path". One sentence in the help instead: `If it is killed (kill -9, out of memory), delete gh-broker-search-* in your temporary folder yourself.`

Rows: a second signal while it cleans, SIGHUP, an uncaught error.

### M2. "Nothing was sent" can be untrue

`search.ts`, the `catch`. A signal during `session.scrub({ action: "search_report" … })` prints "stopped by SIGINT. Nothing was sent.", though the report is out and the broker may have saved it. If the broker closes the socket or takes over a minute there, only "the broker closed the connection" or "didn't answer in time" is said. That minute is realistic: the broker reads GitHub's whole list of refs before it answers.

**Fix:** a `sending` mark set right before that call. Then all three say: `The report was sent, but no answer came, so it isn't known whether it was saved. Run the command again.` The code stays 1 or the signal's. Row: the server gets the report and closes the socket.

### M3. The command never tells the broker which repo it searched

`search.ts`: `search_words` gets only the token, and `search_report` only the token and the report. OWNER/REPO, as typed, goes nowhere.

- With a mistyped repo of the same owner the command searches it for another repo's words. The broker can only say afterwards that the refs differ.
- With a copy whose refs are the same, the code part is right (same ids, same content), but the wiki read is the copy's. The digest of the code's refs doesn't catch that.

**Fix:** `repo` in both calls. The broker refuses in `search_words` when it isn't the name of the chain, before anything is cloned. It costs two words here, and it belongs in now, because it is the contract with the second part. Add it to publish.md.

### M4. The command can hang after its error

`search.ts`, `broker()`: only a failed connect destroys the socket. If `initialize` fails or gets no answer for a minute, `broker()` throws, `session` stays undefined, and nobody closes the socket. `src/bin/gh-broker.ts` sets only `process.exitCode`, so the process goes on until the broker hangs up.

**Fix:** destroy the socket on any throw inside `broker()`. Row: a server that takes the connection and answers `initialize` with an error; the child process ends.

## The questions

1. **Words.** See M1 for what stays behind. Otherwise clean: git's arguments are the address and the folder, the environment gets no word, git's errors are masked line by line, an answer that can't be read isn't quoted. The broker closing the socket during the clone is safe: the clone is removed, and nothing was sent. It is only noticed after the search is done; see S1. One leak that is the user's own doing: `GIT_TRACE_PACKET=/some/file` in their environment writes ref names to that file. `runGit` could drop `GIT_TRACE*`; that is the reader's file, so one line for its reviewer.
2. **Only the clone.** Nothing else can be deleted: `rmSync` gets only the name `mkdtempSync` gave, with 0700 whatever the umask, and it doesn't follow links inside.
   - Relative TMPDIR: works. Missing one: error, nothing made. Full disk: git fails and the folder goes.
   - TMPDIR as a link: fine, unless the link is pointed elsewhere during the run. Then `force: true` finds nothing and says nothing. `realpathSync(tmpdir())` closes that; optional.
3. **Address.** The form is checked, `--` stands before it, and only github.com is built. `insteadOf` can still send it elsewhere, and has to: many people use it for their SSH access.
   - For the code, the broker's own digest of the refs catches any other content. A mirror with the same refs has the same files.
   - For the wiki nothing in this part does. A searched wiki has its own `refs`, which the second part must compare with GitHub's. `null` has nothing to compare, so the broker must not believe it alone: it can ask GitHub itself (`repo.wiki.git/info/refs`, 385.md, "The wiki"). Note that in the brief of the second part.
4. **Wiki.** A wiki with a hit can't end as "none" when the address really is GitHub's. The two ways left are an `insteadOf` to a server that answers with the same words, and other credentials for the wiki's address than for the repo's (`credential.useHttpPath`). The broker's own look closes both.
   - How a private repo on Team answers for a wiki that has pages isn't tried yet (385.md says so). "None" with `has_wiki: true` rests on that.
   - Compare before masking: **yes**, but never keep the raw text on the error, because Node prints an error's own fields. Give `runGit` the pattern (`absent?: RegExp`) and let the error carry only `absent: true`. Today a list with the word "repository" makes every missing wiki "unread", in each run, with no way out.
   - Let that count only for `clone`. Now the pattern is also tried on errors of the search itself.
5. **Lock file and token.** Read safely: no text of the file in any error, the token only over the socket. Fine.
6. **Claims.** M2, S2 and S3. Exit codes: right, 0 with hits is in the help.
7. **`rpcOver`.** The same code, moved. `smoke` sends the same messages in the same order, with the same deadline and errors. Fine.
8. See the cuts.

## Small things (no second round)

- **S1. A lost socket is noticed only after the whole search.** A restart of the broker during a long clone costs the full time. Stop at once when the socket closes: let its `close` abort the same way a signal does, with its own text.
- **S2. The summary says nothing of what the wiki's search passed over.** "Wiki: searched, found in 0 places" also when 30 of its files were binary. Print the same numbers for both. "unsure" and "unread" need words: `GitHub shows none, but a switched-off one looks the same` and `it couldn't be read`.
- **S3. The help says "every file version".** Binary files and those over 20 MiB aren't read. Add: `What it can't read is counted in the report.`
- **S4. After a failed clone** it isn't said that nothing was sent. Add it for every error before the report.
- **S5. Rows** that are missing besides those above: the socket closing during the clone, and "Repository not found" over SSH (`ERROR:`).

## Cuts

| What | Lines |
| --- | --- |
| `NAMED`, `TEXTS` and the choice between them: one `Record<FoundKind, string>` | about 4 |
| `broker()`: `lost`, `late` and the timer. One `AbortController` that the signal, the socket's `close` and `error` abort, and `AbortSignal.timeout` per request. S1 comes with it | about 10 |
| The text for a broker without `search_words`: goes when the second part is in. The broker's own refusal says it already | 4, and a row |

M1, M2 and M4 add about 12. So it stays near 280; the rest is needed.
