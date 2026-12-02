import { spawn } from "node:child_process";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

export const DEFAULT_MAX_DIFF_LINES = 10_000;
export const DEFAULT_DELTA_TIMEOUT_MS = 5_000;

export type ThemeAppearance = "dark" | "light";

export interface DeltaArgsOptions {
	width: number;
	appearance: ThemeAppearance;
}

export function buildDeltaArgs(options: DeltaArgsOptions): string[] {
	const width = Math.max(20, Math.floor(options.width));
	return [
		"--paging=never",
		`--width=${width}`,
		"--file-style=omit",
		"--features=-side-by-side",
		options.appearance === "light" ? "--light" : "--dark",
	];
}

export function truncateDiffLines(
	unifiedDiff: string,
	maxLines = DEFAULT_MAX_DIFF_LINES,
): { diff: string; truncated: boolean; totalLines: number } {
	const lines = unifiedDiff.split("\n");
	if (lines.length <= maxLines) {
		return { diff: unifiedDiff, truncated: false, totalLines: lines.length };
	}
	return {
		diff: lines.slice(0, maxLines).join("\n"),
		truncated: true,
		totalLines: lines.length,
	};
}

export function stripEraseToEndOfLine(text: string): string {
	return text.replace(/\x1b\[0?K/g, "");
}

export function renderPlainUnifiedDiff(unifiedDiff: string, theme: Theme, width: number, maxLines = DEFAULT_MAX_DIFF_LINES): string[] {
	const { diff, truncated, totalLines } = truncateDiffLines(unifiedDiff, maxLines);
	const lines = diff.split("\n");
	const rendered: string[] = [];

	for (const line of lines) {
		if (line.startsWith("diff --git ") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
			rendered.push(truncateToWidth(theme.fg("dim", line), width));
		} else if (line.startsWith("@@ ")) {
			rendered.push(truncateToWidth(theme.fg("accent", line), width));
		} else if (line.startsWith("+")) {
			rendered.push(truncateToWidth(theme.fg("toolDiffAdded", line), width));
		} else if (line.startsWith("-")) {
			rendered.push(truncateToWidth(theme.fg("toolDiffRemoved", line), width));
		} else {
			rendered.push(truncateToWidth(theme.fg("toolDiffContext", line), width));
		}
	}

	if (truncated) {
		rendered.push(
			truncateToWidth(
				theme.fg("warning", `… diff truncated at ${maxLines.toLocaleString()} of ${totalLines.toLocaleString()} lines …`),
				width,
			),
		);
	}

	return rendered;
}

export interface RunDeltaOptions {
	unifiedDiff: string;
	width: number;
	appearance: ThemeAppearance;
	timeoutMs?: number;
	maxLines?: number;
	deltaBinary?: string;
}

export interface RunDeltaResult {
	lines: string[];
	usedFallback: boolean;
	errorReason?: string;
}

export function runDeltaProcess(options: RunDeltaOptions): Promise<{ ok: true; stdout: string; truncated: boolean; totalLines: number } | { ok: false; reason: string }> {
	const {
		unifiedDiff,
		width,
		appearance,
		timeoutMs = DEFAULT_DELTA_TIMEOUT_MS,
		maxLines = DEFAULT_MAX_DIFF_LINES,
		deltaBinary = "delta",
	} = options;

	const { diff, truncated, totalLines } = truncateDiffLines(unifiedDiff, maxLines);
	const args = buildDeltaArgs({ width, appearance });

	return new Promise((resolve) => {
		let settled = false;
		const child = spawn(deltaBinary, args, {
			stdio: ["pipe", "pipe", "pipe"],
		});

		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill("SIGKILL");
			resolve({ ok: false, reason: `delta timed out after ${timeoutMs}ms` });
		}, timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

		child.on("error", (err: NodeJS.ErrnoException) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({ ok: false, reason: err.code === "ENOENT" ? "delta binary not found" : err.message });
		});

		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (code !== 0) {
				const errText = Buffer.concat(stderrChunks).toString("utf8").trim();
				resolve({ ok: false, reason: errText || `delta exited with code ${code}` });
				return;
			}
			resolve({
				ok: true,
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				truncated,
				totalLines,
			});
		});

		child.stdin.on("error", () => {
			// Ignore EPIPE if child exits early
		});
		child.stdin.end(diff, "utf8");
	});
}

export async function renderDiffWithDelta(
	options: RunDeltaOptions & { theme: Theme },
): Promise<RunDeltaResult> {
	const maxLines = options.maxLines ?? DEFAULT_MAX_DIFF_LINES;
	const res = await runDeltaProcess(options);
	if (!res.ok) {
		return {
			lines: renderPlainUnifiedDiff(options.unifiedDiff, options.theme, options.width, maxLines),
			usedFallback: true,
			errorReason: res.reason,
		};
	}

	const cleaned = stripEraseToEndOfLine(res.stdout).replace(/\r\n/g, "\n");
	const rawLines = cleaned.split("\n");
	// Trim single leading/trailing empty lines produced by delta formatting
	while (rawLines.length > 0 && rawLines[0] === "") {
		rawLines.shift();
	}
	while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
		rawLines.pop();
	}

	const lines = rawLines.map((line) => truncateToWidth(line, options.width));
	if (res.truncated) {
		lines.push(
			truncateToWidth(
				options.theme.fg(
					"warning",
					`… diff truncated at ${maxLines.toLocaleString()} of ${res.totalLines.toLocaleString()} lines …`,
				),
				options.width,
			),
		);
	}

	return {
		lines,
		usedFallback: false,
	};
}

export class DeltaRenderCache {
	private readonly cache = new Map<string, string[]>();
	private readonly inflight = new Map<string, Promise<void>>();
	private fallbackNotified = false;

	private makeKey(toolCallId: string, width: number, appearance: ThemeAppearance): string {
		return `${toolCallId}:${width}:${appearance}`;
	}

	getCached(toolCallId: string, width: number, appearance: ThemeAppearance): string[] | undefined {
		return this.cache.get(this.makeKey(toolCallId, width, appearance));
	}

	requestRender(params: {
		toolCallId: string;
		unifiedDiff: string;
		width: number;
		theme: Theme;
		onReady: () => void;
		onFallback?: (reason: string) => void;
		deltaBinary?: string;
	}): void {
		const appearance: ThemeAppearance = params.theme.appearance === "light" ? "light" : "dark";
		const key = this.makeKey(params.toolCallId, params.width, appearance);
		if (this.cache.has(key) || this.inflight.has(key)) {
			return;
		}

		const task = renderDiffWithDelta({
			unifiedDiff: params.unifiedDiff,
			width: params.width,
			appearance,
			theme: params.theme,
			deltaBinary: params.deltaBinary,
		})
			.then((result) => {
				this.cache.set(key, result.lines);
				if (result.usedFallback && result.errorReason && !this.fallbackNotified) {
					this.fallbackNotified = true;
					params.onFallback?.(result.errorReason);
				}
				params.onReady();
			})
			.finally(() => {
				this.inflight.delete(key);
			});

		this.inflight.set(key, task);
	}

	clearToolCall(toolCallId: string): void {
		const prefix = `${toolCallId}:`;
		for (const key of this.cache.keys()) {
			if (key.startsWith(prefix)) {
				this.cache.delete(key);
			}
		}
	}

	clear(): void {
		this.cache.clear();
		this.inflight.clear();
	}
}
