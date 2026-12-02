import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { generateUnifiedPatch } from "@earendil-works/pi-coding-agent";

export const DEFAULT_GIT_DIFF_TIMEOUT_MS = 10_000;

export interface DiffStats {
	added: number;
	removed: number;
}

export interface GitDiffResult {
	unifiedDiff: string;
	stats: DiffStats;
	hasChanges: boolean;
	usedFallback?: boolean;
	fallbackReason?: string;
}

export interface ComputeGitDiffOptions {
	beforeContent: string;
	afterContent: string;
	displayPath: string;
	isNewFile?: boolean;
	contextLines?: number;
	tmpParent?: string;
	gitBinary?: string;
	timeoutMs?: number;
	onFallback?: (reason: string) => void;
}

function runGitDiff(
	beforeFile: string,
	afterFile: string,
	contextLines: number,
	gitBinary: string,
	timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const child = spawn(
			gitBinary,
			[
				"diff",
				"--no-index",
				"--no-ext-diff",
				"--no-textconv",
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

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill("SIGKILL");
			reject(new Error(`git diff timed out after ${timeoutMs}ms`));
		}, timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

		child.on("error", (err: NodeJS.ErrnoException) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(err.code === "ENOENT" ? new Error("git binary not found") : err);
		});

		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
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

export function computeFallbackUnifiedDiff(
	beforeContent: string,
	afterContent: string,
	displayPath: string,
	isNewFile = false,
	contextLines = 3,
): GitDiffResult {
	if (beforeContent === afterContent) {
		return {
			unifiedDiff: "",
			stats: { added: 0, removed: 0 },
			hasChanges: false,
			usedFallback: true,
		};
	}

	const normalized = displayPath.replace(/\\/g, "/").replace(/^\/+/, "");
	const rawPatch = generateUnifiedPatch(normalized, beforeContent, afterContent, contextLines);
	const withGitHeader = rawPatch.startsWith("diff --git ")
		? rawPatch
		: `diff --git a/${normalized} b/${normalized}\n${rawPatch}`;
	const unifiedDiff = rewriteDiffHeaders(withGitHeader, displayPath, isNewFile);
	const stats = parseDiffStats(unifiedDiff);
	const hasChanges = stats.added > 0 || stats.removed > 0 || unifiedDiff.includes("@@ ");

	return {
		unifiedDiff: hasChanges ? unifiedDiff : "",
		stats,
		hasChanges,
		usedFallback: true,
	};
}

export async function computeGitDiff(options: ComputeGitDiffOptions): Promise<GitDiffResult> {
	const {
		beforeContent,
		afterContent,
		displayPath,
		isNewFile = false,
		contextLines = 3,
		tmpParent = os.tmpdir(),
		gitBinary = "git",
		timeoutMs = DEFAULT_GIT_DIFF_TIMEOUT_MS,
		onFallback,
	} = options;

	if (beforeContent === afterContent) {
		return {
			unifiedDiff: "",
			stats: { added: 0, removed: 0 },
			hasChanges: false,
		};
	}

	let tmpDir: string | undefined;
	try {
		tmpDir = await fs.mkdtemp(path.join(tmpParent, "pi-edit-review-"));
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

		const { code, stdout, stderr } = await runGitDiff(
			beforeFile,
			afterFile,
			contextLines,
			gitBinary,
			timeoutMs,
		);

		if (code === 0) {
			return {
				unifiedDiff: "",
				stats: { added: 0, removed: 0 },
				hasChanges: false,
			};
		}

		if (code !== 1 || !stdout) {
			throw new Error(`git diff failed with exit code ${code}: ${stderr.trim() || "unknown error"}`);
		}

		const unifiedDiff = rewriteDiffHeaders(stdout, displayPath, isNewFile);
		const stats = parseDiffStats(unifiedDiff);

		return {
			unifiedDiff,
			stats,
			hasChanges: true,
			usedFallback: false,
		};
	} catch (err: unknown) {
		const reason = err instanceof Error ? err.message : String(err);
		onFallback?.(reason);
		const fallback = computeFallbackUnifiedDiff(
			beforeContent,
			afterContent,
			displayPath,
			isNewFile,
			contextLines,
		);
		return {
			...fallback,
			fallbackReason: reason,
		};
	} finally {
		if (tmpDir) {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	}
}
