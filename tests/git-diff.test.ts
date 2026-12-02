import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	computeFallbackUnifiedDiff,
	computeGitDiff,
	parseDiffStats,
	rewriteDiffHeaders,
} from "../src/diff/git-diff.js";

describe("computeGitDiff", () => {
	it("generates a histogram unified diff with rewritten headers and exact stats", async () => {
		const before = ["function greet(name: string) {", "  return `Hello ${name}`;", "}", ""].join("\n");
		const after = ["function greet(name: string) {", "  const trimmed = name.trim();", "  return `Hi ${trimmed}!`;", "}", ""].join(
			"\n",
		);

		const tmpParent = await fs.mkdtemp(path.join(os.tmpdir(), "git-diff-test-"));
		try {
			const result = await computeGitDiff({
				beforeContent: before,
				afterContent: after,
				displayPath: "src/greet.ts",
				isNewFile: false,
				tmpParent,
			});

			expect(result.hasChanges).toBe(true);
			expect(result.stats).toEqual({ added: 2, removed: 1 });
			expect(result.unifiedDiff).toContain("diff --git a/src/greet.ts b/src/greet.ts");
			expect(result.unifiedDiff).toContain("--- a/src/greet.ts");
			expect(result.unifiedDiff).toContain("+++ b/src/greet.ts");
			expect(result.unifiedDiff).toContain("@@ ");
			expect(result.unifiedDiff).toContain("function greet");

			const remaining = await fs.readdir(tmpParent);
			expect(remaining).toEqual([]);
		} finally {
			await fs.rm(tmpParent, { recursive: true, force: true });
		}
	});

	it("uses /dev/null for new files", async () => {
		const result = await computeGitDiff({
			beforeContent: "",
			afterContent: "line1\nline2\n",
			displayPath: "new-file.ts",
			isNewFile: true,
		});

		expect(result.hasChanges).toBe(true);
		expect(result.stats).toEqual({ added: 2, removed: 0 });
		expect(result.unifiedDiff).toContain("--- /dev/null");
		expect(result.unifiedDiff).toContain("+++ b/new-file.ts");
	});

	it("represents trailing newline differences accurately without miscounting stats", async () => {
		const result = await computeGitDiff({
			beforeContent: "hello",
			afterContent: "hello\n",
			displayPath: "note.txt",
		});

		expect(result.hasChanges).toBe(true);
		expect(result.unifiedDiff).toContain("\\ No newline at end of file");
		expect(result.stats).toEqual({ added: 1, removed: 1 });
	});

	it("returns hasChanges=false for identical content", async () => {
		const result = await computeGitDiff({
			beforeContent: "same\n",
			afterContent: "same\n",
			displayPath: "same.txt",
		});

		expect(result.hasChanges).toBe(false);
		expect(result.unifiedDiff).toBe("");
		expect(result.stats).toEqual({ added: 0, removed: 0 });
	});

	it("falls back to built-in unified patch when git binary is missing", async () => {
		const onFallback = vi.fn();
		const result = await computeGitDiff({
			beforeContent: "const a = 1;\nconst b = 2;\n",
			afterContent: "const a = 1;\nconst b = 3;\n",
			displayPath: "src/app.ts",
			isNewFile: false,
			gitBinary: "/nonexistent/git-binary-xyz",
			onFallback,
		});

		expect(result.usedFallback).toBe(true);
		expect(result.fallbackReason).toContain("not found");
		expect(onFallback).toHaveBeenCalledTimes(1);
		expect(result.hasChanges).toBe(true);
		expect(result.stats).toEqual({ added: 1, removed: 1 });
		expect(result.unifiedDiff).toContain("diff --git a/src/app.ts b/src/app.ts");
		expect(result.unifiedDiff).toContain("--- a/src/app.ts");
		expect(result.unifiedDiff).toContain("+++ b/src/app.ts");
		expect(result.unifiedDiff).toContain("-const b = 2;");
		expect(result.unifiedDiff).toContain("+const b = 3;");
	});

	it("falls back to built-in unified patch with /dev/null header when tmpParent is invalid", async () => {
		const onFallback = vi.fn();
		const result = await computeGitDiff({
			beforeContent: "",
			afterContent: "export const x = 1;\n",
			displayPath: "src/new.ts",
			isNewFile: true,
			tmpParent: "/nonexistent/tmp-parent-xyz",
			onFallback,
		});

		expect(result.usedFallback).toBe(true);
		expect(onFallback).toHaveBeenCalledTimes(1);
		expect(result.hasChanges).toBe(true);
		expect(result.stats).toEqual({ added: 1, removed: 0 });
		expect(result.unifiedDiff).toContain("diff --git a/src/new.ts b/src/new.ts");
		expect(result.unifiedDiff).toContain("--- /dev/null");
		expect(result.unifiedDiff).toContain("+++ b/src/new.ts");
	});

	it("falls back cleanly when git exits with a non-0/1 error code", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "git-diff-failbin-"));
		const failBin = path.join(tmpDir, "fake-git.sh");
		await fs.writeFile(failBin, "#!/bin/sh\necho 'fatal: boom' >&2\nexit 2\n", { mode: 0o755 });

		try {
			const onFallback = vi.fn();
			const result = await computeGitDiff({
				beforeContent: "old\n",
				afterContent: "new\n",
				displayPath: "file.txt",
				gitBinary: failBin,
				onFallback,
			});

			expect(result.usedFallback).toBe(true);
			expect(result.fallbackReason).toContain("exit code 2");
			expect(onFallback).toHaveBeenCalledTimes(1);
			expect(result.hasChanges).toBe(true);
			expect(result.stats).toEqual({ added: 1, removed: 1 });
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("computeFallbackUnifiedDiff returns no changes for identical content", () => {
		const res = computeFallbackUnifiedDiff("same\n", "same\n", "a.txt");
		expect(res.hasChanges).toBe(false);
		expect(res.unifiedDiff).toBe("");
		expect(res.stats).toEqual({ added: 0, removed: 0 });
	});
});

describe("rewriteDiffHeaders & parseDiffStats", () => {
	it("does not rewrite lines inside hunks that happen to start with --- or +++", () => {
		const raw = [
			"diff --git a/tmp/a.md b/tmp/a.md",
			"--- a/tmp/a.md",
			"+++ b/tmp/a.md",
			"@@ -1,2 +1,2 @@",
			"--- old markdown hr",
			"+++ added line",
		].join("\n");

		const rewritten = rewriteDiffHeaders(raw, path.join("docs", "a.md"), false);
		expect(rewritten).toContain("diff --git a/docs/a.md b/docs/a.md");
		expect(rewritten).toContain("--- a/docs/a.md");
		expect(rewritten).toContain("+++ b/docs/a.md");
		expect(rewritten).toContain("--- old markdown hr");
		expect(rewritten).toContain("+++ added line");
		expect(parseDiffStats(rewritten)).toEqual({ added: 1, removed: 1 });
	});
});
