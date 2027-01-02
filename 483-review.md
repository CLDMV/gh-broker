# Review of #483 at `20336a71ac8cb4028942b9a824ea6dbe0012a2b4`

By reading only, nothing was run. Read: `bb4e359..20336a7`.

**Not accepted.** Two must-fixes.

## Must-fix

1. **`waiveRefusal` quotes before it looks for the dash.** An item `-old stuff` becomes `'-old stuff'`. It starts with a quote, so the printed command gets no `--`. The shell takes the quotes off and the parser refuses the name as an unknown flag. Fix: `scrubWords([chain.oldName, kind, item]).map(shellQuote)`. `--` stays bare under `shellQuote`, so the test on `words[0]` still works. Add a row with `-old stuff` and a mutant that swaps the order back.
2. **The `--help` row leaves a rejected promise behind.** `readConfig` is synchronous, and `runCli` calls it without `await`. The row's `readConfig: () => Promise.reject(…)` is therefore never caught. The test itself passes, but Vitest counts an unhandled rejection as an error and exits 1. The green stage would fail, and the mutants would be skipped. Fix: `readConfig: () => { throw new Error("no config"); }`. `runCli` catches that and returns 1.

## The parser

- **After `--`:** every argument is a word, a second `--` included. Words are still counted, and one too many is refused.
- **Before it:** flags are read as before, none is lost, and an unknown one is refused.
- **`--reason`:** a value with one dash (`-x`) is taken, one with two dashes is refused with "needs a value". `--reason -- …` is refused the same way, so the end mark is never taken as the reason.
- **`--adopted`:** any value that starts with a dash is refused. A node id never does.
- **`--help`:** looked for only before the first `--`.
- **Existing input:** a bare `--` was refused before as an unknown flag. Nothing else is parsed differently.

## The printed commands

- `waive` and `lock-clear` are the only two that print a name which can start with a dash. Repository names, node ids, grant ids and file paths can't.
- Without a dash both print exactly what they did before, quoting included.

## Rows, mutants, docs, files

- **Rows:** the others are green by hand, and red on the old source where they cover new behaviour.
- **Mutants:** all five apply and each has a row that fails.
- **Docs:** the sentence in the `waive` row is right.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral. `Resolves #483` is right.

## Small, not required

- The refusal for protected environments prints `waive <chain> environments <name> --reason <text>` with placeholders. For a name with a dash that form fails, and nothing there mentions `--`.
- The usage lines don't mention `--` either. The "unknown flag" refusal could say it: "put `--` before a name that starts with a dash".

---

# Second look: `2d99672003e484bc17c197d481d13ec7babcc8df`

By reading only, nothing of the project was run. Read: the whole branch, `bb4e359..2d99672`.

**Accepted.**

- **Must-fix 1:** done. The dash is looked for before the quoting, with rows for `-old stuff` and `-it's` and a mutant that swaps the order.
- **Must-fix 2:** done. `readConfig` throws, `runCli` catches it, and no rejection is left behind.
- **Hints:** the unknown-flag refusal and the protected-environments refusal both say where such a name goes. No existing test compares either text whole.
- **Scope:** the changed lines, rows, mutants and commit messages name only `waive`.
- **Mutants:** all seven change one line each, and each has a row that fails.
- **Pod files and commits:** the sums and the patch match. Signed, conventional, neutral.

**Small:** the test file's header and its second `describe` say "a command the broker prints". Only `waive` has it, so "the printed waive command" is exact.
