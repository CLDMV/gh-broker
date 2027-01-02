# Test lines, group 11: #535, a test that sometimes failed by itself

Head e31ff5ece56a04c8b45201aee20d5cb3ca5fccf8. Run 20 times in a row in a pod, 41 of 41 tests green each time. An independent reviewer accepted it. Only this one test changes, no program code, and no expected result.

What was wrong: the test needs a process that has ended but that its parent never collects. It started one that ends at once, and sometimes the shell collected it before turning into `sleep`. Now the process waits until its parent is `sleep`, and only then ends.

`-` is before, `+` is after:

```diff
--- tests/lock-owner.test.vitest.mts
@@ -24,0 +25 @@ import { join } from "node:path";
+import type { Writable } from "node:stream";
@@ -186 +187,2 @@ describe("a running process's lock", () => {
-		const parent = spawn("sh", ["-c", "true & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] });
+		// The child ends only once its parent is `sleep`, which never collects it; a shell might.
+		const parent = spawn("sh", ["-c", "cat <&3 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore", "pipe"] });
@@ -188 +190,3 @@ describe("a running process's lock", () => {
-			const pid = Number(await new Promise<string>((done) => parent.stdout.once("data", (b) => done(String(b).trim()))));
+			const pid = Number(await new Promise<string>((done) => parent.stdout!.once("data", (b) => done(String(b).trim()))));
+			await vi.waitFor(() => expect(readFileSync(`/proc/${parent.pid}/comm`, "utf8")).toBe("sleep\n"));
+			(parent.stdio[3] as Writable).end();
@@ -194,0 +199,2 @@ describe("a running process's lock", () => {
+			// The child reads this: closed, it ends even where the test failed before closing it.
+			parent.stdio[3]?.destroy();
```

The whole test after the change:

```ts
	it("is kept when /proc says nothing that can be used", () => {
		faults.stat = () => "nonsense";
		plant(`${OTHER}:1:x`, HOUR);
		expectHeld(`${OTHER}:1:x`);
	});

	it("is kept when the process has finished and isn't collected yet", async () => {
		// The child ends only once its parent is `sleep`, which never collects it; a shell might.
		const parent = spawn("sh", ["-c", "cat <&3 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore", "pipe"] });
		try {
			const pid = Number(await new Promise<string>((done) => parent.stdout!.once("data", (b) => done(String(b).trim()))));
			await vi.waitFor(() => expect(readFileSync(`/proc/${parent.pid}/comm`, "utf8")).toBe("sleep\n"));
			(parent.stdio[3] as Writable).end();
			await vi.waitFor(() => expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toContain(") Z "));
			const target = `${pid}:${startOf(pid)}:x`;
			plant(target, HOUR);
			expectHeld(target, pid);
		} finally {
			parent.kill("SIGKILL");
			// The child reads this: closed, it ends even where the test failed before closing it.
			parent.stdio[3]?.destroy();
		}
	});

	it("is not judged by its age while its link can't be read", () => {
		plant(`${OTHER}:x`, HOUR);
		faults.link = true;
```
