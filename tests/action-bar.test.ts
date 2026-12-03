import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { PreviewResult } from "../src/preview.js";
import { ReviewActionBar } from "../src/ui/action-bar.js";

const mockTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

const mockTui = {
	requestRender: vi.fn(),
	terminal: { rows: 24, columns: 120 },
} as unknown as TUI;

const mockKeybindings = {
	matches: () => false,
} as unknown as KeybindingsManager;

const samplePreview: PreviewResult = {
	kind: "diff",
	operation: "edit",
	displayPath: "src/foo.ts",
	resolvedPath: "/tmp/repo/src/foo.ts",
	canonicalPath: "/tmp/repo/src/foo.ts",
	unifiedDiff: "--- a/src/foo.ts\n+++ b/src/foo.ts\n@@ -1 +1 @@\n-a\n+b",
	stats: { added: 1, removed: 1 },
};

describe("ReviewActionBar", () => {
	it("displays [Enter] Approve and [Esc] Reject in review mode", () => {
		const bar = new ReviewActionBar({
			tui: mockTui,
			theme: mockTheme,
			keybindings: mockKeybindings,
			preview: samplePreview,
			stackedWarning: false,
			done: vi.fn(),
			onManualEdit: vi.fn(),
			notify: vi.fn(),
		});

		const lines = bar.render(120);
		expect(lines[1]).toContain("[Enter] Approve");
		expect(lines[1]).toContain("[Esc] Reject");
		expect(lines[1]).not.toContain("[a]");
		expect(lines[1]).not.toContain("[r/Esc]");
	});

	it("approves on Enter, rejects on Esc, and ignores a/r", () => {
		const done = vi.fn();
		const bar = new ReviewActionBar({
			tui: mockTui,
			theme: mockTheme,
			keybindings: mockKeybindings,
			preview: samplePreview,
			stackedWarning: false,
			done,
			onManualEdit: vi.fn(),
			notify: vi.fn(),
		});

		bar.handleInput("a");
		bar.handleInput("A");
		bar.handleInput("r");
		bar.handleInput("R");
		expect(done).not.toHaveBeenCalled();

		bar.handleInput("\r");
		expect(done).toHaveBeenNthCalledWith(1, { action: "approve" });

		bar.handleInput("\x1b");
		expect(done).toHaveBeenNthCalledWith(2, { action: "reject" });
	});

	it("handles rejected onManualEdit promises without unhandled rejection and re-enables input", async () => {
		const done = vi.fn();
		const notify = vi.fn();
		const onManualEdit = vi.fn().mockRejectedValue(new Error("ENOSPC"));
		const bar = new ReviewActionBar({
			tui: mockTui,
			theme: mockTheme,
			keybindings: mockKeybindings,
			preview: { ...samplePreview, afterContent: "b\n" },
			stackedWarning: false,
			done,
			onManualEdit,
			notify,
		});

		bar.handleInput("e");

		await vi.waitFor(() => {
			expect(notify).toHaveBeenCalledWith("Manual edit failed: ENOSPC", "error");
		});
		expect(done).not.toHaveBeenCalled();

		// Input should be re-enabled after failure
		bar.handleInput("\r");
		expect(done).toHaveBeenCalledWith({ action: "approve" });
	});

	it("supports multi-line steering with Shift+Enter, Ctrl+J, and backslash+Enter before submitting on Enter", () => {
		const done = vi.fn();
		const bar = new ReviewActionBar({
			tui: mockTui,
			theme: mockTheme,
			keybindings: mockKeybindings,
			preview: samplePreview,
			stackedWarning: false,
			done,
			onManualEdit: vi.fn(),
			notify: vi.fn(),
		});

		bar.focused = true;
		bar.handleInput("s");
		expect(bar.render(120)[0]).toContain("Enter submit, Ctrl+J newline, Esc cancel");

		// Line 1 + Kitty Shift+Enter (\x1b[13;2u)
		for (const ch of "first line") bar.handleInput(ch);
		bar.handleInput("\x1b[13;2u");
		expect(done).not.toHaveBeenCalled();

		// Line 2 + modifyOtherKeys Shift+Enter (\x1b[27;2;13~)
		for (const ch of "second line") bar.handleInput(ch);
		bar.handleInput("\x1b[27;2;13~");
		expect(done).not.toHaveBeenCalled();

		// Line 3 + Ctrl+J (\n)
		for (const ch of "third line") bar.handleInput(ch);
		bar.handleInput("\n");
		expect(done).not.toHaveBeenCalled();

		// Line 4 + backslash + Enter (\r)
		for (const ch of "fourth line\\") bar.handleInput(ch);
		bar.handleInput("\r");
		expect(done).not.toHaveBeenCalled();

		// Line 5 + Enter submits all lines
		for (const ch of "fifth line") bar.handleInput(ch);
		bar.handleInput("\r");

		expect(done).toHaveBeenCalledTimes(1);
		expect(done).toHaveBeenCalledWith({
			action: "steer",
			prompt: "first line\nsecond line\nthird line\nfourth line\nfifth line",
		});
	});

	it("cancels steer mode on Esc without submitting", () => {
		const done = vi.fn();
		const bar = new ReviewActionBar({
			tui: mockTui,
			theme: mockTheme,
			keybindings: mockKeybindings,
			preview: samplePreview,
			stackedWarning: false,
			done,
			onManualEdit: vi.fn(),
			notify: vi.fn(),
		});

		bar.focused = true;
		bar.handleInput("s");
		for (const ch of "partial feedback") bar.handleInput(ch);
		bar.handleInput("\x1b");

		expect(done).not.toHaveBeenCalled();
		expect(bar.render(120)[1]).toContain("[Enter] Approve");
	});
});
