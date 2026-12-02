import type { Theme } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	buildDeltaArgs,
	DeltaRenderCache,
	renderDiffWithDelta,
	truncateDiffLines,
} from "../src/diff/delta.js";

const mockTheme = {
	appearance: "dark",
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

const sampleDiff = [
	"diff --git a/src/foo.ts b/src/foo.ts",
	"--- a/src/foo.ts",
	"+++ b/src/foo.ts",
	"@@ -1,2 +1,2 @@",
	"-const x = 1;",
	"+const x = 2;",
].join("\n");

describe("buildDeltaArgs", () => {
	it("includes TUI-safe flags without --no-gitconfig", () => {
		const darkArgs = buildDeltaArgs({ width: 100, appearance: "dark" });
		expect(darkArgs).toEqual([
			"--paging=never",
			"--width=100",
			"--file-style=omit",
			"--features=-side-by-side",
			"--dark",
		]);
		expect(darkArgs).not.toContain("--no-gitconfig");

		const lightArgs = buildDeltaArgs({ width: 10, appearance: "light" });
		expect(lightArgs).toContain("--width=20");
		expect(lightArgs).toContain("--light");
	});
});

describe("truncateDiffLines", () => {
	it("truncates diffs exceeding the line ceiling", () => {
		const diff = Array.from({ length: 15 }, (_, i) => `+line ${i}`).join("\n");
		const res = truncateDiffLines(diff, 10);
		expect(res.truncated).toBe(true);
		expect(res.totalLines).toBe(15);
		expect(res.diff.split("\n")).toHaveLength(10);
	});
});

describe("renderDiffWithDelta", () => {
	it("renders via delta subprocess without erase-to-end-of-line CSI codes", async () => {
		const result = await renderDiffWithDelta({
			unifiedDiff: sampleDiff,
			width: 80,
			appearance: "dark",
			theme: mockTheme,
		});

		expect(result.usedFallback).toBe(false);
		expect(result.lines.length).toBeGreaterThan(0);
		for (const line of result.lines) {
			expect(line).not.toMatch(/\x1b\[0?K/);
		}
	});

	it("falls back cleanly to plain unified diff when delta binary is missing", async () => {
		const result = await renderDiffWithDelta({
			unifiedDiff: sampleDiff,
			width: 80,
			appearance: "dark",
			theme: mockTheme,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});

		expect(result.usedFallback).toBe(true);
		expect(result.errorReason).toContain("not found");
		expect(result.lines.some((l) => l.includes("-const x = 1;"))).toBe(true);
		expect(result.lines.some((l) => l.includes("+const x = 2;"))).toBe(true);
	});
});

describe("DeltaRenderCache", () => {
	it("caches rendered lines per (toolCallId, width, appearance) and notifies once on fallback", async () => {
		const cache = new DeltaRenderCache();
		const onReady = vi.fn();
		const onFallback = vi.fn();

		cache.requestRender({
			toolCallId: "call-1",
			unifiedDiff: sampleDiff,
			width: 80,
			theme: mockTheme,
			onReady,
			onFallback,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});

		await vi.waitFor(() => {
			expect(onReady).toHaveBeenCalledTimes(1);
		});

		expect(onFallback).toHaveBeenCalledTimes(1);
		expect(cache.getCached("call-1", 80, "dark")).toBeDefined();
		expect(cache.getCached("call-1", 100, "dark")).toBeUndefined();

		// Second failure should not re-trigger one-time fallback warning
		cache.requestRender({
			toolCallId: "call-1",
			unifiedDiff: sampleDiff,
			width: 100,
			theme: mockTheme,
			onReady,
			onFallback,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});

		await vi.waitFor(() => {
			expect(onReady).toHaveBeenCalledTimes(2);
		});
		expect(onFallback).toHaveBeenCalledTimes(1);
	});

	it("evicts least-recently-used entries when maxEntries is exceeded", async () => {
		const cache = new DeltaRenderCache(2);
		const onReady = vi.fn();

		cache.requestRender({
			toolCallId: "call-1",
			unifiedDiff: sampleDiff,
			width: 80,
			theme: mockTheme,
			onReady,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});
		await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));

		cache.requestRender({
			toolCallId: "call-2",
			unifiedDiff: sampleDiff,
			width: 80,
			theme: mockTheme,
			onReady,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});
		await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));

		// Touch call-1 so call-2 becomes least-recently-used
		expect(cache.getCached("call-1", 80, "dark")).toBeDefined();

		cache.requestRender({
			toolCallId: "call-3",
			unifiedDiff: sampleDiff,
			width: 80,
			theme: mockTheme,
			onReady,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});
		await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(3));

		expect(cache.getCached("call-1", 80, "dark")).toBeDefined();
		expect(cache.getCached("call-2", 80, "dark")).toBeUndefined();
		expect(cache.getCached("call-3", 80, "dark")).toBeDefined();
	});

	it("discards stale in-flight results when clearToolCall or clear is called", async () => {
		const cache = new DeltaRenderCache();
		const onReady = vi.fn();

		cache.requestRender({
			toolCallId: "call-stale",
			unifiedDiff: sampleDiff,
			width: 80,
			theme: mockTheme,
			onReady,
			deltaBinary: "/nonexistent/delta-binary-xyz",
		});
		cache.clearToolCall("call-stale");

		// Let the spawned process error settle
		await new Promise((r) => setTimeout(r, 50));

		expect(onReady).not.toHaveBeenCalled();
		expect(cache.getCached("call-stale", 80, "dark")).toBeUndefined();
	});
});
