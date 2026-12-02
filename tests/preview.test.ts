import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildToolPreview, normalizeToolPath, simulateEditInMemory } from "../src/preview.js";

describe("normalizeToolPath", () => {
	it("strips leading @ and resolves relative to cwd", () => {
		const res = normalizeToolPath("@src/foo.ts", "/workspace/app");
		expect(res.resolvedPath).toBe(path.resolve("/workspace/app", "src/foo.ts"));
		expect(res.displayPath).toBe(path.join("src", "foo.ts"));
	});
});

describe("simulateEditInMemory", () => {
	let tmpDir: string;

	beforeEach(async () => {
		tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-edit-review-sim-"));
	});

	afterEach(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	it("applies multiple non-overlapping edits regardless of input order", async () => {
		const filePath = path.join(tmpDir, "sample.txt");
		const original = "aaa\nbbb\nccc\n";
		await fs.writeFile(filePath, original, "utf8");

		const updated = await simulateEditInMemory(
			{
				path: "sample.txt",
				edits: [
					{ oldText: "ccc", newText: "CCC" },
					{ oldText: "aaa", newText: "AAA" },
				],
			},
			Buffer.from(original, "utf8"),
			tmpDir,
		);
		expect(updated).toBe("AAA\nbbb\nCCC\n");
	});

	it("returns null on missing, non-unique, or overlapping edits", async () => {
		const filePath = path.join(tmpDir, "sample.txt");
		await fs.writeFile(filePath, "placeholder", "utf8");

		expect(
			await simulateEditInMemory(
				{ path: "sample.txt", edits: [{ oldText: "baz", newText: "qux" }] },
				Buffer.from("foo bar", "utf8"),
				tmpDir,
			),
		).toBeNull();
		expect(
			await simulateEditInMemory(
				{ path: "sample.txt", edits: [{ oldText: "foo", newText: "bar" }] },
				Buffer.from("foo foo", "utf8"),
				tmpDir,
			),
		).toBeNull();
		expect(
			await simulateEditInMemory(
				{
					path: "sample.txt",
					edits: [
						{ oldText: "abcd", newText: "X" },
						{ oldText: "cdef", newText: "Y" },
					],
				},
				Buffer.from("abcdef", "utf8"),
				tmpDir,
			),
		).toBeNull();
	});

	it("matches CRLF, UTF-8 BOM, fuzzy whitespace/quotes, and JSON-stringified edits like built-in edit", async () => {
		const crlfPath = path.join(tmpDir, "crlf.ts");
		const crlfContent = "\uFEFFconst a = 1;\r\nconst b = 2;\r\n";
		await fs.writeFile(crlfPath, crlfContent, "utf8");

		const crlfOutcome = await buildToolPreview(
			"edit",
			{
				path: "crlf.ts",
				edits: [{ oldText: "const a = 1;\nconst b = 2;", newText: "const a = 10;\nconst b = 20;" }],
			},
			tmpDir,
		);
		expect(crlfOutcome.passthrough).toBe(false);
		if (!crlfOutcome.passthrough) {
			expect(crlfOutcome.preview.kind).toBe("diff");
			expect(crlfOutcome.preview.afterContent).toBe("\uFEFFconst a = 10;\r\nconst b = 20;\r\n");
		}

		const fuzzyPath = path.join(tmpDir, "fuzzy.ts");
		await fs.writeFile(fuzzyPath, "const msg = \u201Chello\u201D;   \n", "utf8");
		const fuzzyOutcome = await buildToolPreview(
			"edit",
			{
				path: "fuzzy.ts",
				edits: JSON.stringify([{ oldText: 'const msg = "hello";', newText: 'const msg = "world";' }]),
			},
			tmpDir,
		);
		expect(fuzzyOutcome.passthrough).toBe(false);
		if (!fuzzyOutcome.passthrough) {
			expect(fuzzyOutcome.preview.kind).toBe("diff");
			expect(fuzzyOutcome.preview.afterContent).toBe('const msg = "world";\n');
		}
	});
});

describe("buildToolPreview", () => {
	let tmpDir: string;

	beforeEach(async () => {
		tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-edit-review-preview-"));
	});

	afterEach(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	it("computes diff for edit with edits[] and legacy oldText/newText without modifying disk", async () => {
		const filePath = path.join(tmpDir, "app.ts");
		await fs.writeFile(filePath, "const a = 1;\nconst b = 2;\n", "utf8");

		const outcome = await buildToolPreview(
			"edit",
			{
				path: "@app.ts",
				edits: [{ oldText: "const b = 2;", newText: "const b = 3;" }],
			},
			tmpDir,
		);

		expect(outcome.passthrough).toBe(false);
		if (!outcome.passthrough) {
			expect(outcome.preview.kind).toBe("diff");
			expect(outcome.preview.operation).toBe("edit");
			expect(outcome.preview.stats).toEqual({ added: 1, removed: 1 });
			expect(outcome.preview.afterContent).toBe("const a = 1;\nconst b = 3;\n");
		}
		expect(await fs.readFile(filePath, "utf8")).toBe("const a = 1;\nconst b = 2;\n");

		const legacy = await buildToolPreview(
			"edit",
			{
				path: "app.ts",
				oldText: "const a = 1;",
				newText: "const a = 10;",
			},
			tmpDir,
		);
		expect(legacy.passthrough).toBe(false);
	});

	it("passes through invalid edit payloads so built-in edit surfaces standard errors", async () => {
		const missing = await buildToolPreview(
			"edit",
			{ path: "missing.ts", edits: [{ oldText: "a", newText: "b" }] },
			tmpDir,
		);
		expect(missing.passthrough).toBe(true);

		const filePath = path.join(tmpDir, "dup.ts");
		await fs.writeFile(filePath, "dup\ndup\n", "utf8");
		const nonUnique = await buildToolPreview(
			"edit",
			{ path: "dup.ts", edits: [{ oldText: "dup", newText: "one" }] },
			tmpDir,
		);
		expect(nonUnique.passthrough).toBe(true);
	});

	it("handles write (new file), write (overwrite), identical no-op, truncation-to-empty, and binary", async () => {
		const newOutcome = await buildToolPreview(
			"write",
			{ path: "created.ts", content: "export const x = 1;\n" },
			tmpDir,
		);
		expect(newOutcome.passthrough).toBe(false);
		if (!newOutcome.passthrough) {
			expect(newOutcome.preview.kind).toBe("diff");
			expect(newOutcome.preview.operation).toBe("write-new");
			expect(newOutcome.preview.stats).toEqual({ added: 1, removed: 0 });
		}

		const existingPath = path.join(tmpDir, "existing.ts");
		await fs.writeFile(existingPath, "line1\nline2\nline3\n", "utf8");

		const overwriteOutcome = await buildToolPreview(
			"write",
			{ path: "existing.ts", content: "line1\nline2-edited\nline3\n" },
			tmpDir,
		);
		expect(overwriteOutcome.passthrough).toBe(false);
		if (!overwriteOutcome.passthrough) {
			expect(overwriteOutcome.preview.kind).toBe("diff");
			expect(overwriteOutcome.preview.operation).toBe("write-overwrite");
			expect(overwriteOutcome.preview.stats).toEqual({ added: 1, removed: 1 });
		}

		const identicalOutcome = await buildToolPreview(
			"write",
			{ path: "existing.ts", content: "line1\nline2\nline3\n" },
			tmpDir,
		);
		expect(identicalOutcome.passthrough).toBe(false);
		if (!identicalOutcome.passthrough) {
			expect(identicalOutcome.preview.kind).toBe("identical");
		}

		const truncateOutcome = await buildToolPreview(
			"write",
			{ path: "existing.ts", content: "" },
			tmpDir,
		);
		expect(truncateOutcome.passthrough).toBe(false);
		if (!truncateOutcome.passthrough) {
			expect(truncateOutcome.preview.kind).toBe("diff");
			expect(truncateOutcome.preview.stats).toEqual({ added: 0, removed: 3 });
		}

		const binPath = path.join(tmpDir, "data.bin");
		await fs.writeFile(binPath, Buffer.from([0x00, 0x01, 0x02, 0x03]));
		const binOutcome = await buildToolPreview(
			"write",
			{ path: "data.bin", content: "text" },
			tmpDir,
		);
		expect(binOutcome.passthrough).toBe(false);
		if (!binOutcome.passthrough) {
			expect(binOutcome.preview.kind).toBe("binary");
			expect(binOutcome.preview.beforeBytes).toBe(4);
		}
	});
});
