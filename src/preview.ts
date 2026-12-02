import * as fs from "node:fs/promises";
import * as path from "node:path";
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

export interface EditEntry {
	oldText: string;
	newText: string;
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

export function extractEdits(input: Record<string, unknown>): EditEntry[] | null {
	if (Array.isArray(input.edits) && input.edits.length > 0) {
		const parsed: EditEntry[] = [];
		for (const item of input.edits) {
			if (
				typeof item === "object" &&
				item !== null &&
				typeof (item as Record<string, unknown>).oldText === "string" &&
				typeof (item as Record<string, unknown>).newText === "string"
			) {
				parsed.push({
					oldText: (item as Record<string, unknown>).oldText as string,
					newText: (item as Record<string, unknown>).newText as string,
				});
			} else {
				return null;
			}
		}
		return parsed;
	}

	if (typeof input.oldText === "string" && typeof input.newText === "string") {
		return [{ oldText: input.oldText, newText: input.newText }];
	}

	return null;
}

export function applyEditsInMemory(originalContent: string, edits: EditEntry[]): string | null {
	if (edits.length === 0) return null;

	const matches: Array<{ start: number; end: number; newText: string }> = [];

	for (const edit of edits) {
		if (edit.oldText.length === 0) {
			return null;
		}
		const firstIdx = originalContent.indexOf(edit.oldText);
		if (firstIdx === -1) {
			return null;
		}
		const secondIdx = originalContent.indexOf(edit.oldText, firstIdx + 1);
		if (secondIdx !== -1) {
			return null;
		}
		matches.push({
			start: firstIdx,
			end: firstIdx + edit.oldText.length,
			newText: edit.newText,
		});
	}

	matches.sort((a, b) => a.start - b.start);
	for (let i = 1; i < matches.length; i++) {
		if (matches[i - 1]!.end > matches[i]!.start) {
			return null;
		}
	}

	let result = "";
	let cursor = 0;
	for (const m of matches) {
		result += originalContent.slice(cursor, m.start);
		result += m.newText;
		cursor = m.end;
	}
	result += originalContent.slice(cursor);
	return result;
}

export async function buildToolPreview(
	toolName: "edit" | "write",
	input: Record<string, unknown>,
	cwd: string,
): Promise<PreviewOutcome> {
	const rawPath = input.path;
	if (typeof rawPath !== "string" || rawPath.trim() === "") {
		return { passthrough: true };
	}

	const { resolvedPath, displayPath } = normalizeToolPath(rawPath, cwd);
	const canonicalPath = await resolveCanonicalPath(resolvedPath);

	if (toolName === "edit") {
		const edits = extractEdits(input);
		if (!edits) {
			return { passthrough: true };
		}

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
		const afterContent = applyEditsInMemory(beforeContent, edits);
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
