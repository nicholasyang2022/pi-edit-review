import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface DiffStats {
	added: number;
	removed: number;
}

export interface GitDiffResult {
	unifiedDiff: string;
	stats: DiffStats;
	hasChanges: boolean;
}

export interface ComputeGitDiffOptions {
	beforeContent: string;
	afterContent: string;
	displayPath: string;
	isNewFile?: boolean;
	contextLines?: number;
	tmpParent?: string;
}

function runGitDiff(beforeFile: string, afterFile: string, contextLines: number): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"git",
			[
				"diff",
				"--no-index",
				"--no-ext-diff",
				"--no-color",
				"--diff-algorithm=histogram",
				`--unified=${contextLines}`,
				"--",
				beforeFile,
				afterFile,
			],
			{
				stdio: ["ignore", "pipe", "pipe"],
			},
		);

		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

		child.on("error", (err) => {
			reject(err);
		});

		child.on("close", (code) => {
			resolve({
				code: code ?? 2,
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
			});
		});
	});
}

export function rewriteDiffHeaders(rawDiff: string, displayPath: string, isNewFile = false): string {
	if (!rawDiff) return "";
	const normalized = displayPath.replace(/\\/g, "/").replace(/^\/+/, "");
	const lines = rawDiff.split("\n");
	const out: string[] = [];
	let inHunk = false;

	for (const line of lines) {
		if (!inHunk) {
			if (line.startsWith("@@ ")) {
				inHunk = true;
				out.push(line);
				continue;
			}
			if (line.startsWith("diff --git ")) {
				out.push(`diff --git a/${normalized} b/${normalized}`);
				continue;
			}
			if (line.startsWith("--- ")) {
				out.push(isNewFile ? "--- /dev/null" : `--- a/${normalized}`);
				continue;
			}
			if (line.startsWith("+++ ")) {
				out.push(`+++ b/${normalized}`);
				continue;
			}
		} else if (line.startsWith("diff --git ")) {
			inHunk = false;
			out.push(`diff --git a/${normalized} b/${normalized}`);
			continue;
		}
		out.push(line);
	}

	return out.join("\n");
}

export function parseDiffStats(unifiedDiff: string): DiffStats {
	if (!unifiedDiff) return { added: 0, removed: 0 };

	let added = 0;
	let removed = 0;
	let inHunk = false;

	for (const line of unifiedDiff.split("\n")) {
		if (line.startsWith("@@ ")) {
			inHunk = true;
			continue;
		}
		if (!inHunk) continue;
		if (line.startsWith("diff --git ")) {
			inHunk = false;
			continue;
		}
		if (line.startsWith("+")) {
			added += 1;
		} else if (line.startsWith("-")) {
			removed += 1;
		}
	}

	return { added, removed };
}

export async function computeGitDiff(options: ComputeGitDiffOptions): Promise<GitDiffResult> {
	const { beforeContent, afterContent, displayPath, isNewFile = false, contextLines = 3, tmpParent = os.tmpdir() } = options;

	if (beforeContent === afterContent) {
		return {
			unifiedDiff: "",
			stats: { added: 0, removed: 0 },
			hasChanges: false,
		};
	}

	const tmpDir = await fs.mkdtemp(path.join(tmpParent, "pi-edit-review-"));
	try {
		const beforeDir = path.join(tmpDir, "before");
		const afterDir = path.join(tmpDir, "after");
		await Promise.all([fs.mkdir(beforeDir), fs.mkdir(afterDir)]);

		const base = path.basename(displayPath) || "file.txt";
		const beforeFile = path.join(beforeDir, base);
		const afterFile = path.join(afterDir, base);

		await Promise.all([
			fs.writeFile(beforeFile, beforeContent, "utf8"),
			fs.writeFile(afterFile, afterContent, "utf8"),
		]);

		const { code, stdout, stderr } = await runGitDiff(beforeFile, afterFile, contextLines);

		if (code === 0) {
			return {
				unifiedDiff: "",
				stats: { added: 0, removed: 0 },
				hasChanges: false,
			};
		}

		if (code !== 1) {
			throw new Error(`git diff failed with exit code ${code}: ${stderr.trim() || "unknown error"}`);
		}

		const unifiedDiff = rewriteDiffHeaders(stdout, displayPath, isNewFile);
		const stats = parseDiffStats(unifiedDiff);

		return {
			unifiedDiff,
			stats,
			hasChanges: true,
		};
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
}
