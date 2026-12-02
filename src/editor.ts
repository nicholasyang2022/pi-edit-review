import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { TUI } from "@earendil-works/pi-tui";
import { computeGitDiff } from "./diff/git-diff.js";

const MAX_MANUAL_EDIT_DIFF_CHARS = 24_000;

export function splitCommandLine(command: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	let escaped = false;

	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (escaped) {
			current += ch;
			escaped = false;
			continue;
		}
		if (ch === "\\" && quote !== "'") {
			escaped = true;
			continue;
		}
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}

	if (current.length > 0) {
		tokens.push(current);
	}
	return tokens;
}

export function resolveEditorCommand(env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
	const raw = (env.VISUAL || env.EDITOR || "vi").trim();
	const tokens = splitCommandLine(raw);
	if (tokens.length === 0) {
		return { cmd: "vi", args: [] };
	}
	return { cmd: tokens[0]!, args: tokens.slice(1) };
}

export function buildManualEditReason(displayPath: string, manualDiff: string): string {
	let diffBody = manualDiff.trimEnd();
	if (diffBody.length > MAX_MANUAL_EDIT_DIFF_CHARS) {
		diffBody = `${diffBody.slice(0, MAX_MANUAL_EDIT_DIFF_CHARS)}\n… (manual edit diff truncated) …`;
	}

	return [
		`Edit to ${displayPath} was NOT applied to disk.`,
		`The user manually edited your proposed file content in an external editor.`,
		`Review the user's modifications below (relative to your proposed content), check for any typos, syntax errors, or inconsistencies, and propose a clean next \`edit\` or \`write\` tool call.`,
		"",
		"```diff",
		diffBody,
		"```",
	].join("\n");
}

export type ManualEditOutcome =
	| { status: "modified"; reason: string; editedContent: string }
	| { status: "unchanged" }
	| { status: "error"; message: string };

export async function runManualEditHandoff(params: {
	tui: TUI;
	proposedContent: string;
	displayPath: string;
	env?: NodeJS.ProcessEnv;
	tmpParent?: string;
}): Promise<ManualEditOutcome> {
	const { tui, proposedContent, displayPath, env = process.env, tmpParent = os.tmpdir() } = params;
	let tmpDir: string | undefined;

	try {
		tmpDir = await fs.mkdtemp(path.join(tmpParent, "pi-edit-review-edit-"));
		const basename = path.basename(displayPath) || "edit.txt";
		const tempPath = path.join(tmpDir, basename);

		await fs.writeFile(tempPath, proposedContent, "utf8");

		const { cmd, args } = resolveEditorCommand(env);

		tui.stop();
		process.stdout.write("\x1b[2J\x1b[H");

		let spawnError: Error | undefined;
		let exitStatus: number | null = null;
		let signal: NodeJS.Signals | null = null;

		try {
			const result = spawnSync(cmd, [...args, tempPath], {
				stdio: "inherit",
				env,
			});
			spawnError = result.error;
			exitStatus = result.status;
			signal = result.signal;
		} finally {
			tui.start();
			tui.requestRender(true);
		}

		if (spawnError) {
			return { status: "error", message: `Failed to launch editor "${cmd}": ${spawnError.message}` };
		}
		if (exitStatus !== 0) {
			const detail = signal ? `signal ${signal}` : `exit code ${exitStatus}`;
			return { status: "error", message: `Editor "${cmd}" exited abnormally (${detail}).` };
		}

		const editedContent = await fs.readFile(tempPath, "utf8");
		if (editedContent === proposedContent) {
			return { status: "unchanged" };
		}

		const diff = await computeGitDiff({
			beforeContent: proposedContent,
			afterContent: editedContent,
			displayPath,
			isNewFile: false,
		});

		if (!diff.hasChanges) {
			return { status: "unchanged" };
		}

		return {
			status: "modified",
			editedContent,
			reason: buildManualEditReason(displayPath, diff.unifiedDiff),
		};
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		return { status: "error", message: `Manual edit failed: ${message}` };
	} finally {
		if (tmpDir) {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	}
}
