import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import {
	buildManualEditReason,
	resolveEditorCommand,
	runManualEditHandoff,
	splitCommandLine,
} from "../src/editor.js";

describe("splitCommandLine & resolveEditorCommand", () => {
	it("splits multi-token and quoted editor commands", () => {
		expect(splitCommandLine("code --wait")).toEqual(["code", "--wait"]);
		expect(splitCommandLine('"/Applications/My Editor/bin/ed" --arg')).toEqual([
			"/Applications/My Editor/bin/ed",
			"--arg",
		]);
		expect(resolveEditorCommand({ VISUAL: "nvim -u NONE", EDITOR: "vi" })).toEqual({
			cmd: "nvim",
			args: ["-u", "NONE"],
		});
		expect(resolveEditorCommand({})).toEqual({ cmd: "vi", args: [] });
	});
});

describe("buildManualEditReason", () => {
	it("includes non-applied notice and diff block", () => {
		const reason = buildManualEditReason("src/foo.ts", "@@ -1 +1 @@\n-old\n+new\n");
		expect(reason).toContain("NOT applied to disk");
		expect(reason).toContain("```diff");
		expect(reason).toContain("+new");
	});
});

describe("runManualEditHandoff", () => {
	it("suspends/resumes TUI, detects user edits, cleans up temp files, and returns diff reason", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-edit-review-edtest-"));
		const scriptPath = path.join(tmpDir, "fake-editor.mjs");
		await fs.writeFile(
			scriptPath,
			[
				'import fs from "node:fs";',
				"const file = process.argv[2];",
				'const content = fs.readFileSync(file, "utf8");',
				'fs.writeFileSync(file, content.replace("proposed", "manual"), "utf8");',
			].join("\n"),
			"utf8",
		);

		const tui = {
			stop: vi.fn(),
			start: vi.fn(),
			requestRender: vi.fn(),
		} as unknown as TUI;

		try {
			const outcome = await runManualEditHandoff({
				tui,
				proposedContent: "const x = 'proposed';\n",
				displayPath: "src/example.ts",
				env: { ...process.env, VISUAL: `${process.execPath} ${scriptPath}` },
			});

			expect(tui.stop).toHaveBeenCalledTimes(1);
			expect(tui.start).toHaveBeenCalledTimes(1);
			expect(tui.requestRender).toHaveBeenCalledWith(true);

			expect(outcome.status).toBe("modified");
			if (outcome.status === "modified") {
				expect(outcome.editedContent).toBe("const x = 'manual';\n");
				expect(outcome.reason).toContain("-const x = 'proposed';");
				expect(outcome.reason).toContain("+const x = 'manual';");
			}
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("returns unchanged when editor exits without modifying content", async () => {
		const tui = {
			stop: vi.fn(),
			start: vi.fn(),
			requestRender: vi.fn(),
		} as unknown as TUI;

		const outcome = await runManualEditHandoff({
			tui,
			proposedContent: "same\n",
			displayPath: "a.ts",
			env: { ...process.env, VISUAL: `${process.execPath} -e "process.exit(0)" --` },
		});

		expect(outcome).toEqual({ status: "unchanged" });
		expect(tui.stop).toHaveBeenCalledTimes(1);
		expect(tui.start).toHaveBeenCalledTimes(1);
	});

	it("returns error when editor exits non-zero and still resumes TUI", async () => {
		const tui = {
			stop: vi.fn(),
			start: vi.fn(),
			requestRender: vi.fn(),
		} as unknown as TUI;

		const outcome = await runManualEditHandoff({
			tui,
			proposedContent: "same\n",
			displayPath: "a.ts",
			env: { ...process.env, VISUAL: `${process.execPath} -e "process.exit(2)"` },
		});

		expect(outcome.status).toBe("error");
		expect(tui.stop).toHaveBeenCalledTimes(1);
		expect(tui.start).toHaveBeenCalledTimes(1);
	});

	it("returns error outcome instead of rejecting when mkdtemp fails", async () => {
		const tui = {
			stop: vi.fn(),
			start: vi.fn(),
			requestRender: vi.fn(),
		} as unknown as TUI;

		const outcome = await runManualEditHandoff({
			tui,
			proposedContent: "same\n",
			displayPath: "a.ts",
			tmpParent: "/nonexistent/tmp-parent-xyz",
		});

		expect(outcome.status).toBe("error");
		if (outcome.status === "error") {
			expect(outcome.message).toContain("Manual edit failed:");
		}
		expect(tui.stop).not.toHaveBeenCalled();
	});
});
