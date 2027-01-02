# Row 17, the reader (`git-search.ts`): review of `40ef4569..3c4a400a`

From reading only: the source, the rows, `words.ts`, the brief, publish.md and git's manual. I ran no tests, no git tries and no mutants. What I know of git's inside from memory is marked "from memory". Line references are to functions of `src/scrub/git-search.ts`.

**Verdict: not accepted yet.** The way through the history is right. But a word can stand in four places that the reader neither finds nor counts (M1 to M4). All four fixes are small.

## Musts

### M1. Text in another encoding is passed over in silence

`readings` tries UTF-8 and Latin-1. A file in windows-1251, Shift-JIS, CP850 or Mac Roman counts as a file that was searched, but a word with letters outside ASCII is never found in it. GitHub's website shows such files, and anybody can read them in a clone. A word in plain ASCII is still found.

The same goes for:

- a path, ref name, message or author that isn't UTF-8 and names no encoding;
- a commit whose `encoding` header Node doesn't know. `objectReadings` says so only in a comment. git takes names from iconv (`CP932`, `eucJP`) that `TextDecoder` doesn't know.

Fix: count them. One more number in `unread`, say `encoding`: files, names, commits and tags that aren't UTF-8 and whose encoding is not named or not known. It goes under NOT SEARCHED like the others, and publish.md's report gets the field. If you want it quieter, count only when the list holds a word with a letter outside ASCII, as only then can something be missed.

UTF-16 is said today, but only as "binary". With a byte order mark at the start it can be read: decode it and search it.

### M2. Some headers are never read

`textsOf` picks headers by name and drops the rest:

- **Tag:** only `tag`, `tagger` and the message. Any other header of a tag is ignored.
- **Commit, second `author` or `committer`:** `value()` takes the first, and `known` drops the second.
- **Commit, unknown header:** its value is read, its name isn't.
- **Commit, `encoding`:** its value isn't read.

`git fsck --connectivity-only` doesn't check the format, so none of this is refused.

Fix: turn it round. Take out what is known to be harmless (`tree`, `parent`, `object` and `type` with a checked id or type, the first `author` and `committer`), and search everything else as it stands, names included. That is shorter than today's list too.

### M3. Signature lines are left out, and the result doesn't say so

`withoutSignature` drops every line of 40 or more base64 characters inside an armored block. Two things go wrong:

- **The signature itself can hold a name.** An S/MIME signature (`BEGIN SIGNED MESSAGE`) carries the signer's certificate, with name, organization and e-mail address. GitHub shows parts of it at the "Verified" mark. A PGP signature can carry the signer's address (from memory).
- **The block needn't be a signature.** After `BEGIN PGP SIGNED MESSAGE` comes plain text. A line of 40 or more letters, digits and slashes, say a long path, is dropped there. So is any such line that somebody put between two armor lines.

Fix: don't drop the lines, decode them. Search the decoded bytes, read as Latin-1, in place of the base64 text. A chance hit of four letters in a few hundred decoded bytes is about one in a hundred million, so the reason for leaving them out is met. A line that decodes to nothing sensible because it is really text must be searched as it stands: in `SIGNED MESSAGE` of PGP only the part from `BEGIN PGP SIGNATURE` is base64. If you'd rather not decode, count the signatures under `unread`.

### M4. A folder without files is never named

`diff-tree` runs with `-r` but without `-t`. A tree can hold an entry that points at the empty tree. git's own commands don't make one, but `mktree` and other tools do. `-r` walks into it, finds nothing and prints nothing, so a word in that folder's name is neither found nor counted. Every clone has it.

Fix: add `-t`. The walk of a tagged tree has it already.

## Question 1, the rest: fine

- **Old versions, deleted files:** every blob once through `rev-list --objects --all`.
- **Renamed there and back, merges, root commits:** `--no-renames`, `-m`, `--root` and `--always`; the number of commits is compared.
- **Symlinks:** the target is a blob and is read.
- **Submodules:** the path is printed, the address is in `.gitmodules`. Add `--ignore-submodules=none`: in a clone with a work tree `.gitmodules` can hide one (from memory). A mirror has no work tree.
- **Mode-only changes:** printed; the path was seen before anyway.
- **`refs/replace`, grafts, shallow:** switched off or refused.
- **Notes, `refs/pull/N/head` and `merge`:** all searched. `merge` is only left out of the digest and the number.
- **Tags, nested, on a tree or on a blob; a ref straight on a tree or blob:** read. A hit in a blob without a path comes without a path.
- **A word across a chunk border:** can't be missed. Every object, path and line is put together before it is read.
- **20 MiB:** exactly 20 MiB is read, one byte more is counted.
- **`mergetag`, `gpgsig` and their continuation lines:** in the message, apart from M3.

## 2. Does an early end always become an error?

A bad exit, a missing object, a wrong id and an answer cut inside an object: yes. Three gaps remain, all only when git ends with 0 after too little:

- `for-each-ref`: `named.rest()` isn't checked, so a cut last line is dropped.
- `rev-list` cut at a line end: nothing notices. One check covers most of it: every id of `for-each-ref` must be among the ids read.
- `ls-tree` with no output at all is accepted.

## 3. Can the repo steer git or the terminal?

Fine: no name from the repo is an argument, ids are checked or come back from git, and there are no text filters, hooks or external diffs in these calls. Three points:

- **Must be fixed with the round: git's error text can let out part of a word.** `runGit` keeps the last 4000 characters and masks afterwards. If the cut falls inside a word, its rest is printed. Drop the first, cut line. Also, each chunk is decoded by itself, so a letter such as `ü` on a chunk border breaks and the word isn't recognised. Keep the bytes and decode at the end.
- `masked` returns a path unescaped, and says so. The command has to escape it; that needs a row there.
- A user with `safe.bareRepository=explicit` gets an error at every call. It isn't silent, but the command can't be used then. Pass `--git-dir`.

`GIT_ASKPASS` from the environment still counts and can open a window. That is outside "never asks on the terminal", so only decide it knowingly.

## 4. Memory

- **20 MiB file:** `formsOf` keeps about seven forms at about 3 bytes a character, so roughly 0.4 to 0.5 GB for one reading. Each round of decoding (`&amp;`, `%20`) adds as much, up to four times. That is my estimate, not a measurement. Running out ends the process, so it isn't silent, but the clone then stays behind. Measure one 20 MiB file full of `&amp;amp;` in the pod, and lower the limit if it needs more than about 1 GB.
- **Large history:** the ids are held as buffer, text, array and joined text again. Fine up to a few million objects; above about 13 million the text is too long for Node and it throws. Not a must.
- **Commits and tags have no limit:** `batch` holds one of any size. Pass over and count those above 20 MiB like files.
- `withoutSignature` takes quadratic time on a message with very many `BEGIN` lines and no `END`, and an abort can't stop it.

## 5. `counted` and `unread`

`commits`, `refs`, `large` and `lfs` are right. Counted as read although it wasn't:

- files in another encoding (M1);
- a file whose first NUL comes after 8000 bytes, such as some PDFs. Look for a NUL in the whole file; it is in memory anyway;
- LFS pointers with the older address `https://hawser.github.com/spec/v1` (from memory).

`counted.files` includes the unread ones. The approval must say "of which", not "and".

## 6. What can go

About 30 to 40 lines:

- `textsOf` and `parts` get shorter with M2.
- `masked` asks "does this name hold a word" a second time, beside `count(readings(…))`. Use one function for both.
- `NOT_INHERITED` misses names. `git rev-parse --local-env-vars` prints git's own list. A fixed list is fine too, but add `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_COUNT`, or say why they stay.
- `rest` of `pieces`: let `pieces` throw at its end itself. That replaces three checks and closes the `for-each-ref` gap.

`digestOf` has no twin; the other hashes in `src` are over bytes or one text. `refsOf`, `wordsIn`, `shown` and `escapeText` are used, not copied. The size is above the plan of 270 for reader and command together, but I see no large part that is too much.

## 7. The rows

They prove the old version, the two renames, replace, tag on a tree, notes, pull request, Latin-1, a named encoding, and the early ends. I found no list of mutants in the commit or in `tmp/agents/row17`, so I can't say which were tried.

Missing:

- M1: a windows-1251 file, an unknown `encoding` header, a UTF-16 file;
- M2: a tag with an extra header, a second `author`, a word as a header's name;
- M3: a word in the decoded bytes, and a long line in a `PGP SIGNED MESSAGE`;
- M4: a folder with the empty tree;
- a word that only a merge brought in, once in a file and once in a path;
- a submodule's path, and a symlink's target;
- a nested tag, and a tag on a blob;
- a file just under 20 MiB with the word at its end. This also proves the chunk border;
- `mergetag` and `gpgsig` in a commit;
- a path with a line break and one that starts with ":";
- an error text over 4000 characters with a word at the cut;
- an abort in the middle: git is gone and the call throws.

Mutants I'd want: without `-m`, `--root`, `-t`, `--no-renames`, `GIT_NO_REPLACE_OBJECTS`, the Latin-1 reading, and the check of `seen.size`.

## Small things

- The named commit isn't always the one that brought the word. `rev-list` orders by date, and a wrong clock turns that round. Say "a commit" in the text.
- One file version at several paths is one place and names only one path. Say so, or whoever cleans takes out only that one.
