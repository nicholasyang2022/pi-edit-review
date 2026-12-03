import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { DeltaRenderCache } from "../src/diff/delta.js";
import { PreviewStore } from "../src/preview-store.js";
import {
	preserveBgAcrossResets,
	renderCompactResult,
	ToolDiffView,
	type ToolRenderContext,
} from "../src/ui/tool-diff-view.js";

const PENDING_BG = "\x1b[48;2;40;40;50m";
const SUCCESS_BG = "\x1b[48;2;40;55;45m";
const ERROR_BG = "\x1b[48;2;60;40;40m";

const mockTheme = {
	appearance: "dark",
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
	getBgAnsi: (color: string) => {
		if (color === "toolPendingBg") return PENDING_BG;
		if (color === "toolSuccessBg") return SUCCESS_BG;
		if (color === "toolErrorBg") return ERROR_BG;
		return "";
	},
} as unknown as Theme;

function makeContext(overrides: Partial<ToolRenderContext> = {}): ToolRenderContext {
	return {
		args: { path: "src/foo.ts" },
		toolCallId: "call-1",
		invalidate: vi.fn(),
		lastComponent: undefined,
		state: {},
		cwd: "/tmp/repo",
		executionStarted: true,
		argsComplete: true,
		isPartial: true,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText: () => "ctrl+e",
		keyHint: (_id: string, desc: string) => `ctrl+e ${desc}`,
		...overrides,
	};
}

describe("preserveBgAcrossResets", () => {
	it("reapplies bgAnsi after full SGR resets and 49m", () => {
		expect(preserveBgAcrossResets("foo\x1b[0mbar", PENDING_BG)).toBe(
			`foo\x1b[0m${PENDING_BG}bar`,
		);
		expect(preserveBgAcrossResets("foo\x1b[mbar", PENDING_BG)).toBe(
			`foo\x1b[m${PENDING_BG}bar`,
		);
		expect(preserveBgAcrossResets("foo\x1b[49mbar", PENDING_BG)).toBe(
			`foo\x1b[49m${PENDING_BG}bar`,
		);
		expect(preserveBgAcrossResets("foo\x1b[0;32mbar", PENDING_BG)).toBe(
			`foo\x1b[0;32m${PENDING_BG}bar`,
		);
	});

	it("does not override explicit background colors or misread 38;5;49", () => {
		expect(preserveBgAcrossResets("foo\x1b[0;48;2;10;20;30mbar", PENDING_BG)).toBe(
			"foo\x1b[0;48;2;10;20;30mbar",
		);
		expect(preserveBgAcrossResets("foo\x1b[38;5;49mbar", PENDING_BG)).toBe(
			"foo\x1b[38;5;49mbar",
		);
	});
});

describe("ToolDiffView", () => {
	it("renders without manual outputPad and preserves pending/success/error bg across resets", () => {
		const store = new PreviewStore();
		const deltaCache = new DeltaRenderCache();

		store.set({
			toolCallId: "call-1",
			status: "pending",
			stackedWarning: false,
			preview: {
				kind: "diff",
				operation: "edit",
				displayPath: "src/foo.ts",
				resolvedPath: "/tmp/repo/src/foo.ts",
				canonicalPath: "/tmp/repo/src/foo.ts",
				unifiedDiff: "--- a/src/foo.ts\n+++ b/src/foo.ts\n@@ -1 +1 @@\n-a\n+b",
				stats: { added: 1, removed: 1 },
			},
		});

		// Seed deltaCache directly so render() uses lines with SGR resets
		(deltaCache as unknown as { cache: Map<string, string[]> }).cache.set(
			"call-1:80:dark",
			["\x1b[32m+b\x1b[0m"],
		);

		const pendingView = new ToolDiffView({
			toolName: "edit",
			store,
			deltaCache,
			theme: mockTheme,
			context: makeContext({ isPartial: true, outputPad: 2 }),
		});

		const pendingLines = pendingView.render(80);
		expect(pendingLines[0]?.startsWith("  ")).toBe(false);
		expect(pendingLines[1]).toBe(`\x1b[32m+b\x1b[0m${PENDING_BG}`);

		// Approved + expanded -> toolSuccessBg
		store.updateStatus("call-1", "approved");
		pendingView.update(mockTheme, makeContext({ isPartial: false, isError: false, expanded: true }));
		const successLines = pendingView.render(80);
		expect(successLines[1]).toBe(`\x1b[32m+b\x1b[0m${SUCCESS_BG}`);

		// Rejected + expanded -> toolErrorBg
		store.updateStatus("call-1", "rejected");
		pendingView.update(mockTheme, makeContext({ isPartial: false, isError: true, expanded: true }));
		const errorLines = pendingView.render(80);
		expect(errorLines[1]).toBe(`\x1b[32m+b\x1b[0m${ERROR_BG}`);
	});

	it("renders exact toolName (edit or write) in fallback when no preview record exists", () => {
		const store = new PreviewStore();
		const deltaCache = new DeltaRenderCache();

		const editFallback = new ToolDiffView({
			toolName: "edit",
			store,
			deltaCache,
			theme: mockTheme,
			context: makeContext({ toolCallId: "missing-1", args: { path: "src/a.ts" } }),
		});
		expect(editFallback.render(80)[0]).toBe("edit src/a.ts");

		const writeFallback = new ToolDiffView({
			toolName: "write",
			store,
			deltaCache,
			theme: mockTheme,
			context: makeContext({ toolCallId: "missing-2", args: { path: "src/b.ts" } }),
		});
		expect(writeFallback.render(80)[0]).toBe("write src/b.ts");

		const absFallback = new ToolDiffView({
			toolName: "edit",
			store,
			deltaCache,
			theme: mockTheme,
			context: makeContext({
				toolCallId: "missing-3",
				cwd: "/tmp/repo",
				args: { path: "/tmp/repo/docs/design.md" },
			}),
		});
		expect(absFallback.render(80)[0]).toBe("edit docs/design.md");
	});
});

describe("renderCompactResult", () => {
	it("returns empty Container on success and Text(0,0) on error", () => {
		const ok = renderCompactResult(
			{ content: [{ type: "text", text: "Applied" }] },
			mockTheme,
			makeContext({ isPartial: false, isError: false }),
		);
		expect(ok).toBeInstanceOf(Container);
		expect(ok.render(80)).toEqual([]);

		const err = renderCompactResult(
			{ content: [{ type: "text", text: "Rejected by user.\nDetails" }], isError: true },
			mockTheme,
			makeContext({ isPartial: false, isError: true }),
		);
		expect(err).toBeInstanceOf(Text);
		expect(err.render(80).map((l) => l.trimEnd())).toEqual([
			"Rejected by user.",
			"Details",
		]);
	});

	it("renders short steering feedback in full and folds long errors until expanded", () => {
		const steerResult = renderCompactResult(
			{
				content: [
					{
						type: "text",
						text: "Edit not applied. User steering feedback:\n\nUse a Map instead",
					},
				],
				isError: true,
			},
			mockTheme,
			makeContext({ isPartial: false, isError: true, expanded: false }),
		);
		expect(steerResult.render(80).map((l) => l.trimEnd())).toEqual([
			"Edit not applied. User steering feedback:",
			"",
			"Use a Map instead",
		]);

		const longText = [
			"Line 1",
			"Line 2",
			"Line 3",
			"Line 4",
			"Line 5",
			"Line 6",
			"Line 7",
		].join("\n");

		const collapsedLong = renderCompactResult(
			{ content: [{ type: "text", text: longText }], isError: true },
			mockTheme,
			makeContext({ isPartial: false, isError: true, expanded: false }),
		);
		expect(collapsedLong.render(80).map((l) => l.trimEnd())).toEqual([
			"Line 1",
			"Line 2",
			"Line 3",
			"Line 4",
			"Line 5",
			"… (2 more lines, ctrl+e to expand)",
		]);

		const expandedLong = renderCompactResult(
			{ content: [{ type: "text", text: longText }], isError: true },
			mockTheme,
			makeContext({ isPartial: false, isError: true, expanded: true }),
		);
		expect(expandedLong.render(80).map((l) => l.trimEnd())).toEqual([
			"Line 1",
			"Line 2",
			"Line 3",
			"Line 4",
			"Line 5",
			"Line 6",
			"Line 7",
		]);
	});
});
