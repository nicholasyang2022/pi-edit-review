import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	createEditToolDefinition,
	type EditToolInput,
	type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { computeGitDiff, type DiffStats } from "./diff/git-diff.js";

export type OperationKind = "edit" | "write-new" | "write-overwrite";

export interface PreviewResult {
	kind: "diff" | "identical" | "binary";
	operation: OperationKind;
	displayPath: string;
	resolvedPath: string;
	canonicalPath: string;
	beforeContent?: string;
	afterContent?: string;
	beforeBytes?: number;
	afterBytes?: number;
	unifiedDiff?: string;
	stats: DiffStats;
}

export type PreviewOutcome =
	| { passthrough: true }
	| { passthrough: false; preview: PreviewResult };

export async function simulateEditInMemory(
	input: Record<string, unknown>,
	rawBuffer: Buffer,
	cwd: string,
): Promise<string | null> {
	let capturedContent: string | undefined;

	const editTool = createEditToolDefinition(cwd, {
		operations: {
			access: async (absolutePath) => {
				await fs.access(absolutePath, fs.constants.R_OK | fs.constants.W_OK);
			},
			readFile: async () => rawBuffer,
			writeFile: async (_absolutePath, content) => {
				capturedContent = content;
			},
		},
	});

	const prepared = editTool.prepareArguments ? editTool.prepareArguments({ ...input }) : { ...input };

	try {
		await editTool.execute(
			"preview-sim",
			prepared as EditToolInput,
			undefined,
			undefined,
			{ cwd } as ExtensionToolContext,
		);
	} catch {
		return null;
	}

	return capturedContent ?? null;
}

export function normalizeToolPath(rawPath: string, cwd: string): { resolvedPath: string; displayPath: string } {
	const cleaned = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
	const resolvedPath = path.resolve(cwd, cleaned);
	const rel = path.relative(cwd, resolvedPath);
	const displayPath = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : resolvedPath;
	return { resolvedPath, displayPath: displayPath || path.basename(resolvedPath) || "." };
}

export async function resolveCanonicalPath(resolvedPath: string): Promise<string> {
	try {
		return await fs.realpath(resolvedPath);
	} catch {
		const dir = path.dirname(resolvedPath);
		const base = path.basename(resolvedPath);
		try {
			const realDir = await fs.realpath(dir);
			return path.join(realDir, base);
		} catch {
			return resolvedPath;
		}
	}
}

export function isBinaryBuffer(buf: Buffer): boolean {
	const sampleLen = Math.min(buf.length, 8192);
	if (sampleLen === 0) return false;

	let suspicious = 0;
	for (let i = 0; i < sampleLen; i++) {
		const byte = buf[i]!;
		if (byte === 0) {
			return true;
		}
		// Control chars other than tab (9), LF (10), VT (11), FF (12), CR (13), ESC (27)
		if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 11 && byte !== 12 && byte !== 13 && byte !== 27) {
			suspicious += 1;
		}
	}
	return suspicious / sampleLen > 0.3;
}

export interface BuildToolPreviewOptions {
	onGitDiffFallback?: (reason: string) => void;
}

export async function buildToolPreview(
	toolName: "edit" | "write",
	input: Record<string, unknown>,
	cwd: string,
	options?: BuildToolPreviewOptions,
): Promise<PreviewOutcome> {
	const rawPath = input.path;
	if (typeof rawPath !== "string" || rawPath.trim() === "") {
		return { passthrough: true };
	}

	const { resolvedPath, displayPath } = normalizeToolPath(rawPath, cwd);
	const canonicalPath = await resolveCanonicalPath(resolvedPath);

	if (toolName === "edit") {
		let rawBuffer: Buffer;
		try {
			const stat = await fs.stat(resolvedPath);
			if (stat.isDirectory()) {
				return { passthrough: true };
			}
			rawBuffer = await fs.readFile(resolvedPath);
		} catch {
			return { passthrough: true };
		}

		if (isBinaryBuffer(rawBuffer)) {
			return {
				passthrough: false,
				preview: {
					kind: "binary",
					operation: "edit",
					displayPath,
					resolvedPath,
					canonicalPath,
					beforeBytes: rawBuffer.length,
					afterBytes: rawBuffer.length,
					stats: { added: 0, removed: 0 },
				},
			};
		}

		const beforeContent = rawBuffer.toString("utf8");
		const afterContent = await simulateEditInMemory(input, rawBuffer, cwd);
		if (afterContent === null) {
			return { passthrough: true };
		}

		if (beforeContent === afterContent) {
			return {
				passthrough: false,
				preview: {
					kind: "identical",
					operation: "edit",
					displayPath,
					resolvedPath,
					canonicalPath,
					beforeContent,
					afterContent,
					beforeBytes: rawBuffer.length,
					afterBytes: Buffer.byteLength(afterContent, "utf8"),
					stats: { added: 0, removed: 0 },
				},
			};
		}

		const diffResult = await computeGitDiff({
			beforeContent,
			afterContent,
			displayPath,
			isNewFile: false,
			onFallback: options?.onGitDiffFallback,
		});

		return {
			passthrough: false,
			preview: {
				kind: "diff",
				operation: "edit",
				displayPath,
				resolvedPath,
				canonicalPath,
				beforeContent,
				afterContent,
				beforeBytes: rawBuffer.length,
				afterBytes: Buffer.byteLength(afterContent, "utf8"),
				unifiedDiff: diffResult.unifiedDiff,
				stats: diffResult.stats,
			},
		};
	}

	// toolName === "write"
	const afterContent = input.content;
	if (typeof afterContent !== "string") {
		return { passthrough: true };
	}

	let operation: OperationKind = "write-new";
	let beforeBuffer = Buffer.alloc(0);

	try {
		const stat = await fs.stat(resolvedPath);
		if (stat.isDirectory()) {
			return { passthrough: true };
		}
		beforeBuffer = await fs.readFile(resolvedPath);
		operation = "write-overwrite";
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException | undefined)?.code;
		if (code !== "ENOENT") {
			return { passthrough: true };
		}
		operation = "write-new";
	}

	const afterBuffer = Buffer.from(afterContent, "utf8");

	if (isBinaryBuffer(beforeBuffer) || isBinaryBuffer(afterBuffer)) {
		if (operation === "write-overwrite" && beforeBuffer.equals(afterBuffer)) {
			return {
				passthrough: false,
				preview: {
					kind: "identical",
					operation,
					displayPath,
					resolvedPath,
					canonicalPath,
					beforeBytes: beforeBuffer.length,
					afterBytes: afterBuffer.length,
					stats: { added: 0, removed: 0 },
				},
			};
		}
		return {
			passthrough: false,
			preview: {
				kind: "binary",
				operation,
				displayPath,
				resolvedPath,
				canonicalPath,
				beforeBytes: beforeBuffer.length,
				afterBytes: afterBuffer.length,
				stats: { added: 0, removed: 0 },
			},
		};
	}

	const beforeContent = beforeBuffer.toString("utf8");

	if (operation === "write-overwrite" && beforeContent === afterContent) {
		return {
			passthrough: false,
			preview: {
				kind: "identical",
				operation,
				displayPath,
				resolvedPath,
				canonicalPath,
				beforeContent,
				afterContent,
				beforeBytes: beforeBuffer.length,
				afterBytes: afterBuffer.length,
				stats: { added: 0, removed: 0 },
			},
		};
	}

	const diffResult = await computeGitDiff({
		beforeContent,
		afterContent,
		displayPath,
		isNewFile: operation === "write-new",
		onFallback: options?.onGitDiffFallback,
	});

	return {
		passthrough: false,
		preview: {
			kind: "diff",
			operation,
			displayPath,
			resolvedPath,
			canonicalPath,
			beforeContent,
			afterContent,
			beforeBytes: beforeBuffer.length,
			afterBytes: afterBuffer.length,
			unifiedDiff: diffResult.unifiedDiff,
			stats: diffResult.stats,
		},
	};
}
