# Test lines on origin/next for row 17, second part (`search_words`, `search_report`). To be sent with the run.

Three files list every scrub action, so two new actions need their lines. Insertions only, no line is changed or removed. The `-` side of each hunk is the file on origin/next with its surrounding lines, the `+` lines are what is added. The same text is `tmp/pod/lines.patch` in the worktree `search-actions`, which the targeted parts apply.

~~~diff
diff --git a/tests/helpers/scrub-phase-matrix.mts b/tests/helpers/scrub-phase-matrix.mts
index 789ee641..e8caaf22 100644
--- a/tests/helpers/scrub-phase-matrix.mts
+++ b/tests/helpers/scrub-phase-matrix.mts
@@ -47,6 +47,8 @@ export const PHASES: Record<string, ChainPhase[]> = {
 	restore_waive: ["walked", "restored", "actions-on"],
 	settings_diff: ["restored", "actions-on", "finished"],
 	finish: ["actions-on"],
+	search_words: ["walked", "restored", "actions-on"],
+	search_report: ["walked", "restored", "actions-on"],
 	session_close: ANY,
 	lock_release: ANY,
 	issue_search: ["snapshotted", "moved-out", "created", "walked", "restored", "actions-on"]
@@ -75,6 +77,8 @@ export const BUDGET: Record<string, string | null> = {
 	restore_waive: null,
 	settings_diff: null,
 	finish: null,
+	search_words: null,
+	search_report: null,
 	session_close: null,
 	lock_release: null,
 	issue_search: null
@@ -103,5 +107,7 @@ export const WORDS: Partial<Record<string, (p: ChainPhase) => string>> = {
 	restore_waive: (p) => `restore_waive runs from the walked phase on (the chain is ${p})`,
 	settings_diff: (p) => `settings_diff runs from the restored phase on (the chain is ${p})`,
 	finish: (p) => `finish runs in the actions-on phase (the chain is ${p})`,
+	search_words: (p) => `search_words runs in the walked, restored or actions-on phase (the chain is ${p})`,
+	search_report: (p) => `search_report runs in the walked, restored or actions-on phase (the chain is ${p})`,
 	issue_search: (p) => `issue_search runs in the snapshotted or moved-out phase, and from the created phase on (the chain is ${p})`
 };
diff --git a/tests/scrub-help-arguments.test.vitest.mts b/tests/scrub-help-arguments.test.vitest.mts
index db08a43e..463b4d75 100644
--- a/tests/scrub-help-arguments.test.vitest.mts
+++ b/tests/scrub-help-arguments.test.vitest.mts
@@ -199,6 +199,8 @@ const CASES: Record<string, Variant[]> = {
 	abort: [ONLY_TOKEN],
 	finish: [ONLY_TOKEN],
 	issue_search: [{ ...ONLY_TOKEN, optional: { words: ["made-up-word"], reason: "r" } }],
+	search_words: [{ ...ONLY_TOKEN, args: { ...ONLY_TOKEN.args, repo: "example-org/repo" } }],
+	search_report: [{ ...ONLY_TOKEN, args: { ...ONLY_TOKEN.args, repo: "example-org/repo", report: {} } }],
 	lock_release: [ONLY_TOKEN]
 };
 
diff --git a/tests/scrub-one-action.test.vitest.mts b/tests/scrub-one-action.test.vitest.mts
index d8327577..940d7883 100644
--- a/tests/scrub-one-action.test.vitest.mts
+++ b/tests/scrub-one-action.test.vitest.mts
@@ -481,6 +481,8 @@ const TABLE: Record<string, Row> = {
 		},
 		calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }]
 	},
+	search_words: { calls: [{ repo: "example-org/repo" }], free: "reads only" },
+	search_report: { calls: [{ repo: "example-org/repo", report: {} }] },
 	restore_waive: { calls: [{ kind: "labels", item: "bug", reason: "r" }] },
 	issue_search: { calls: [{}] },
 	session_status: { calls: [{}], free: "reads only" },
@@ -2013,6 +2015,8 @@ const CONTROL: Record<string, Partial<Record<Open, RegExp>>> = {
 	},
 	batch_approve: { "taken-over delete, repo gone": /no repo at that name for the batch approve/ },
 	"reserve batch": { "own delete": /has an attempted delete/, "taken-over delete, repo gone": /no repo at example-org\/repo/ },
+	search_words: Object.fromEntries(OPEN.map((open) => [open, /runs in the walked, restored or actions-on phase/])),
+	search_report: Object.fromEntries(OPEN.map((open) => [open, /runs in the walked, restored or actions-on phase/])),
 	issue_search: Object.fromEntries(OPEN.map((open) => [open, /^no word list was sent yet/])),
 	lock_release: Object.fromEntries(OPEN.map((open) => [open, /the scrub still has unfinished chains/])),
 	"resolve delete": { "move out": NOTHING_TO_RELEASE, "move back": NOTHING_TO_RELEASE }
~~~

Red until the yes (`LINES=0` leaves the patch out):

- `tests/scrub-help-arguments.test.vitest.mts`, 7 rows: "walks the whole list"; and for each of `search_words` and `search_report` "has a case", "are the ones the entry declares, in both directions" and "are all sent by the cases, so a declared argument cannot go unexercised".
- `tests/scrub-one-action.test.vitest.mts`, 2 rows: both rows named "the table covers every action in the code's list".
- `tests/helpers/scrub-phase-matrix.mts`: nothing turns red without its lines. They put the two actions under the phase, budget and text checks of `scrub-action-table`.
