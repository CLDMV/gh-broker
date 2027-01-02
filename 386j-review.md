# #386 step 8C review (#393)

Reviewed: 52503fe4427387927eec5b1a1524e9f494210e62 on 8B ea9a84ce63d5804f610c48968d3aa2b773f97953. By reading only, nothing was run. It is cb184b9 with only the stub commit amended (a `number` in three test files); the source is identical.

**Verdict: not accepted yet, one must-fix (M1, a text).** The checks themselves are right, and nothing gets past owner rule A or B.

## Must-fix

**M1. Where GitHub can't settle it, `resolve` refuses and names no way on.** The adoption's refusal says the recovery is root's `resolve`. `resolve` then refuses with, for example, `another pending record (pending:node-5) of that second fits node-77 as well — nothing was changed`, and that is all. Until step 9 brings `--reason`, this applies to:

- two records of one repo and second, one of them on an ended chain (which `resolve` can't touch: it only takes an unfinished chain);
- two unrecorded issues of that second, or one with a hidden source;
- a record without a creation time;
- a source issue in the old repo under another number: `--adopted` points to `--not-transferred`, which refuses on the number.

On the base, root's word settled these, so root is worse off here than today, and `abort` is blocked by the same record. A way exists now: `sudo gh-broker scrub retire <chain>`. It asks GitHub nothing, lists what stays behind, gives the `--strand` number and prints the steps by hand. The design says so for the time before step 9 (386.md line 88). These refusals should end with that command, with a row for it. For the changed number, moving the issue into holding by hand and running the action again works too.

## Small, none blocks

- **S1. Another repo's record is ignored even when the issue's history names that repo.** `proveAdopted` has the history (`node.from`), so it could still refuse, or at least tell root, when the other record's repo is in it. It needs an issue that was moved twice and two lost answers of one second. Root chose the issue by hand, and nothing GitHub says contradicts it.
- **S2. "Where is the source issue" is now decided in two places:** `adoptPendingRecords` and the two `prove…` functions (old repo with the right number, holding, third repo). They agree today. One small shared function would keep it so, following the standing rule. Can be its own issue.
- **S3. A transfer that lands after the read.** `--not-transferred` is right at the moment it reads. If a timed-out transfer lands later, the issue is in holding without a record. The broker's own adoption has the same gap, and the design leaves it to #383's wait.
- **S4. No row for `--adopted` with the source's own id** (the transfer kept its id). The code accepts it.
- **S5. `red-pass-ok.txt` describes one row wrongly.** "stores a holding issue…" is not true before the change: it also expects the listing to be asked, so it fails at the base. The count is still right (three passes: the two "isn't stopped by" cases and "drops the record"), so the red stage is not affected.

## The questions

1. **Contradicted or unread.** `--adopted` refuses when the node is missing, in another repo, of another second, without a transfer from the old repo, already recorded on any chain, not in the listing, or not the only candidate. It also refuses when the source issue is still in the old repo, in a third repo, or in holding under another id. `--not-transferred` needs the source in the old repo under the recorded number. Every read goes through `readFor`, which refuses on any failure, including a credential that can't be read, a missing cursor, the page cap and a time limit. An unreadable time refuses too. An id typed in another form than GitHub returns also refuses. The file's signature is taken before the reads, so a broker write meanwhile stops the save.
2. **Shared rules.** `recordedNodes`, `pendingAt` and `theTransferred` are used by both, with no second copy. The separate source check in `proveAdopted` only gives the exact reason. One issue can't be recorded for two chains: `recordedNodes` covers every chain, so the second attempt gets "already recorded".
3. **Two chains of different repos, one second:** both orders work and have rows. Two records of one repo refuse: see M1.
4. **The save after a search** refuses when any record it settled is gone, saves nothing, and says so. That is true, and running the action again works. When root recorded the same node, the older message comes first and is true as well.
5. **Root's command** uses the scrub credential, decrypted once. Each of the four reads has the existing limit of 10 seconds, and the listing has it for all its pages together, so it can't hang on GitHub. With GitHub down, `resolve` refuses for transfer records. `resolve <chain> claim` and `retire` still work, as they ask GitHub nothing.
6. **Rows, mutants, pod files.** All rows read to the last line, and the expectations fit the code. The 6 mutants' old texts each occur once and their titles exist. The five changed existing places keep every expectation; only what the stubs answer was added. `src.patch` equals the diff. `head.sum` matches the amended tree. `casts.mjs` is not in `tmp/pod`; by grep there is no new cast or non-null assertion in `src/scrub`. The two `!` in `src/cli/real-deps.ts` are outside what that check covers. The commits are signed and neutral.

**`Resolves #393` holds with this part alone:** the issue asks for exactly these two checks.

# Second round

Reviewed: 8eee1a16b2e8518fcfa36e4c336b8f2b3de0722a, the changes since 52503fe4427387927eec5b1a1524e9f494210e62. By reading only, nothing was run.

**Verdict: the commits are accepted, M1 is fixed. One pod file must be corrected before the run (P1); it is not part of a commit.**

**P1. `tmp/pod/red-pass-ok.txt` now allows one pass too few, and my S5 led to that.** `run-stages.sh` counts the lines for each file and compares them with the number of tests that pass on the old code. In `scrub-resolve-asks` three pass: both cases of "isn't stopped by an issue of that second that …" and "drops the record …". The file has two lines since the wrong one was removed, so the red stage would report `RED UNEXPECTED: 3 tests pass … lists 2`. Write one line for each of the two "isn't stopped by" cases.

**The number for `--strand`.** `resolve` prints no number, it names `retire <chain>`. Without `--strand`, that command prints `--strand <count>` and changes nothing. The printed and the accepted number are the same value, `issuesInHolding(chain).length`. It counts `pending:` records, because they carry `in-holding`. So it fits in all four cases: a rival record (only this chain's records count), a second or hidden issue, no creation time, and a renumbered source. It changes only if a record of the chain changes in between, and then `retire` refuses and prints the new number.

**Finding the issues afterwards.** Yes. `retire` lists them by original number, with unsettled ones as "there or still in" the repo, and writes the same list to `manual.md`. It then prints the steps: the link to the holding repo's issues, how to recognise them, and the order. The retired chain is kept with its node ids for as long as it has such records, and no other scrub can start until holding is empty. The refusal says that `retire` lists what stays behind and prints the steps. Two small gaps, neither blocks:

- With a hidden source, the step "take only issues whose timeline says transferred from …" may not show it to a person either. The refusal before it does name the node ids when the listing was ambiguous.
- A renumbered source is in the old repo already, but its number is still in the list of issues to move. The line above it says "there or still in".

**The earlier small points.**

- **S1 is a bug and needs its own issue:** "`scrub resolve --adopted` ignores another repo's unsettled transfer record of the same second even when the named issue's transfer history includes that repo, so an issue that was moved twice can be recorded for the wrong repo." Rare, so it doesn't hold this up.
- **S2 is not a bug.** The two places agree today. The standing rule asks for one function, so file it as a cleanup or leave it to step 9, which adds a third place.
- **S4 can stay.** It is a missing row for a path that is right.

**Rows, mutants, pod files.** The new rows fit the code to their last line, and each fails by assertion on the old code. The 8 mutants' old texts each occur once and their titles exist. `src.patch` equals the diff and `head.sum` matches. A failed read names no `retire`, which is right: trying again is the way on. Commits signed and neutral.

# Third round

Reviewed: f559f880bbb5fa80a5a021466ff73d7e5f730a86, the changes since 8eee1a16b2e8518fcfa36e4c336b8f2b3de0722a. By reading only, nothing was run.

**Verdict: accepted, no must-fix.**

**S2, `sourcePlace`.** The adoption and both proofs use it, and every case keeps its outcome and its text: old repo with the recorded number, renumbered, holding, third repo, not found. `--not-transferred` still reads the holding repo only when the issue has left the old one, and a failure of that read still refuses. No third copy is left. The two other comparisons with the holding id in `service.ts` (8943, 9529) ask something else: whether an issue about to be moved back or rebuilt is in holding.

**S1, the rival check.** It now runs after the history is read and counts the records of every repo the history names, the old repo always among them. Both orders for two repos still work, because each issue's history names only its own repo. An issue whose history names both is refused with the `retire` command. All checks run before the only save, so nothing is written earlier.

One small gap is left, not blocking: when the history names the old repo and also has a source GitHub hides, another repo's record isn't counted, although the hidden source could be that repo. Counting every record when `node.from` contains `null` would close it. It needs an issue that was moved twice, a hidden source and two lost answers of one second. It belongs in the same place as S1: add it here if there is another round, otherwise file it.

**S4** has its row: the issue is stored under the record's own node.

**Pod files.** The four `red-pass-ok.txt` lines match the four tests that pass on the old code (two "isn't stopped by" cases, the kept id, the dropped record). P1 is fixed. The 9 mutants' old texts each occur once and their titles exist. `src.patch` equals the diff, `head.sum` matches the tree. `casts.mjs` is still only in `tmp/agents/fix-0212`; by grep there is no new cast or non-null assertion in `src/scrub`. The commits are signed and neutral.
