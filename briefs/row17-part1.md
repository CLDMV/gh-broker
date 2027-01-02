# Row 17, first part: `gh-broker search`

Read first: common.md; publish.md parts 1, 2, 7 and row 7 of part 8; ORDER.md lines 214 to 227 (one function per question); 536.md on the word list and `wordsIn`.

**Goal.** The command a second agent runs in a fresh clone: it searches every file version, path, commit message, author and committer, note, signed tag, branch and tag name, and `refs/pull/N/head` for the approved list, and the wiki the same way. This part is everything up to the report. The second part adds the two broker actions `search_words` and `search_report` and the saved report.

**In this part**
1. `src/scrub/git-search.ts` (or the name you propose): from a mirror clone and a list, the report of publish.md part 2. The clone, the checks (shallow, fsck), all git calls with `GIT_NO_REPLACE_OBJECTS=1`, contents through `cat-file --batch`, paths through `git log --raw -z`, a tag on a tree walked.
2. `src/cli/search.ts`: arguments, socket, clone in a new 0700 folder, output with words masked, the clone deleted on every path (success, error, SIGINT, SIGTERM). Where it asks the broker, it calls the two actions by name; until the second part is in, the broker answers "unknown action", and the command says so.
3. `digestOf` in `approval.ts` (first caller) and `refsOf` from `refs.ts`.

**Rules**
- The words never appear in argv, environment, any file, the output or an error, git's own error text included.
- Git runs with the user's own access, never asks on the terminal (`GIT_TERMINAL_PROMPT=0`), runs no hook, and takes nothing from the repo as an option: `--` before every name, and no name from the repo as an argument where stdin works.
- The repo's content is somebody else's: a path or ref with control characters is printed escaped (`escapeText`). Memory: a file over 20 MiB is counted, not read; output is streamed, not collected.
- A git call that fails or ends early is an error, never "nothing found". The numbers of `rev-list` and `cat-file` must match.
- No root needed, and nothing about this machine in the texts.

**Rows** as in publish.md part 8, row 7, with real git in the pod (is git in the image? say how you know). A new test file each for the reader and the command.

Size of this part: 270 source, 300 tests. Plan first.
