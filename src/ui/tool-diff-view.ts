import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { type DeltaRenderCache, renderPlainUnifiedDiff, type ThemeAppearance } from "../diff/delta.js";
import { type PreviewRecord, PreviewStore } from "../preview-store.js";
import { normalizeToolPath, type OperationKind } from "../preview.js";
import type { ReviewDecisionStatus } from "../state.js";

export type ToolRenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

function formatOperationBadge(operation: OperationKind, theme: Theme): string {
	switch (operation) {
		case "edit":
			return theme.fg("toolTitle", theme.bold("edit"));
		case "write-new":
			return `${theme.fg("toolTitle", theme.bold("write"))} ${theme.fg("accent", "(new file)")}`;
		case "write-overwrite":
			return `${theme.fg("toolTitle", theme.bold("write"))} ${theme.fg("warning", "(overwrite)")}`;
	}
}

function formatStatusBadge(status: ReviewDecisionStatus, theme: Theme): string {
	switch (status) {
		case "pending":
			return theme.fg("warning", "Pending review");
		case "approved":
			return theme.fg("success", "✓ Approved");
		case "rejected":
			return theme.fg("error", "✗ Rejected");
		case "steered":
			return theme.fg("accent", "↪ Steered");
		case "edited":
			return theme.fg("accent", "✎ Manual edit sent");
	}
}

export function formatHeaderLine(
	record: PreviewRecord,
	theme: Theme,
	options?: { expanded?: boolean; expandHint?: string },
): string {
	const { preview, status, stackedWarning } = record;
	const parts: string[] = [
		formatOperationBadge(preview.operation, theme),
		theme.fg("accent", preview.displayPath),
	];

	if (preview.kind === "diff") {
		parts.push(
			`${theme.fg("toolDiffAdded", `+${preview.stats.added}`)} ${theme.fg("toolDiffRemoved", `-${preview.stats.removed}`)}`,
		);
	}

	if (stackedWarning) {
		parts.push(theme.fg("warning", "[⚠ sibling edit on same file]"));
	}

	parts.push(formatStatusBadge(status, theme));

	if (status !== "pending" && !options?.expanded && preview.kind === "diff" && options?.expandHint) {
		parts.push(theme.fg("dim", `(${options.expandHint})`));
	}

	return parts.join("  ");
}

export function preserveBgAcrossResets(line: string, bgAnsi: string): string {
	if (!bgAnsi) return line;
	return line.replace(/\x1b\[([0-9;]*)m/g, (match, params: string) => {
		if (params === "") {
			return `${match}${bgAnsi}`;
		}
		const codes = params.split(";");
		let needsBgRestore = false;
		for (let i = 0; i < codes.length; i++) {
			const code = Number(codes[i]);
			if (code === 0 || code === 49) {
				needsBgRestore = true;
			} else if (code === 38 || code === 58) {
				if (codes[i + 1] === "5") {
					i += 2;
				} else if (codes[i + 1] === "2") {
					i += 4;
				}
			} else if (code === 48) {
				needsBgRestore = false;
				if (codes[i + 1] === "5") {
					i += 2;
				} else if (codes[i + 1] === "2") {
					i += 4;
				}
			} else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
				needsBgRestore = false;
			}
		}
		return needsBgRestore ? `${match}${bgAnsi}` : match;
	});
}

export class ToolDiffView implements Component {
	private unsubscribe?: () => void;
	private toolName: "edit" | "write";
	private theme: Theme;
	private context: ToolRenderContext;
	private readonly store: PreviewStore;
	private readonly deltaCache: DeltaRenderCache;
	private readonly onDeltaFallback?: (reason: string) => void;

	constructor(params: {
		toolName: "edit" | "write";
		store: PreviewStore;
		deltaCache: DeltaRenderCache;
		theme: Theme;
		context: ToolRenderContext;
		onDeltaFallback?: (reason: string) => void;
	}) {
		this.toolName = params.toolName;
		this.store = params.store;
		this.deltaCache = params.deltaCache;
		this.theme = params.theme;
		this.context = params.context;
		this.onDeltaFallback = params.onDeltaFallback;
		this.subscribeToStore();
	}

	update(theme: Theme, context: ToolRenderContext, toolName?: "edit" | "write"): void {
		const prevId = this.context.toolCallId;
		this.theme = theme;
		this.context = context;
		if (toolName) {
			this.toolName = toolName;
		}
		if (prevId !== context.toolCallId) {
			this.unsubscribe?.();
			this.subscribeToStore();
		}
	}

	private subscribeToStore(): void {
		this.unsubscribe = this.store.subscribe(this.context.toolCallId, () => {
			this.context.invalidate();
		});
	}

	dispose(): void {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
	}

	invalidate(): void {
		// Delta cache is keyed by (toolCallId, width, appearance) so no extra state to clear here.
	}

	render(width: number): string[] {
		const record = this.store.get(this.context.toolCallId);
		const innerWidth = Math.max(20, width);
		const bgToken = this.context.isPartial
			? "toolPendingBg"
			: this.context.isError
				? "toolErrorBg"
				: "toolSuccessBg";
		const bgAnsi = this.theme.getBgAnsi(bgToken);
		const finalizeLine = (line: string): string =>
			preserveBgAcrossResets(truncateToWidth(line, width), bgAnsi);

		if (!record) {
			const args = this.context.args as Record<string, unknown> | undefined;
			const rawPath = typeof args?.path === "string" ? args.path : "";
			const displayPath = rawPath ? normalizeToolPath(rawPath, this.context.cwd).displayPath : "";
			const fallback = displayPath
				? `${this.theme.fg("toolTitle", this.theme.bold(this.toolName))} ${this.theme.fg("accent", displayPath)}`
				: this.theme.fg("toolTitle", this.theme.bold(this.toolName));
			return [finalizeLine(fallback)];
		}

		const expandHint = this.context.keyHint("app.tools.expand", "to expand");
		const header = finalizeLine(
			formatHeaderLine(record, this.theme, { expanded: this.context.expanded, expandHint }),
		);

		const showBody = record.status === "pending" || this.context.expanded;
		if (!showBody) {
			return [header];
		}

		const { preview } = record;
		if (preview.kind === "identical") {
			const msg = finalizeLine(this.theme.fg("muted", "No changes (identical to existing file)"));
			return [header, msg];
		}

		if (preview.kind === "binary") {
			const beforeStr = (preview.beforeBytes ?? 0).toLocaleString();
			const afterStr = (preview.afterBytes ?? 0).toLocaleString();
			const msg = finalizeLine(
				this.theme.fg("warning", `Binary file differs (${beforeStr} B → ${afterStr} B)`),
			);
			return [header, msg];
		}

		const unifiedDiff = preview.unifiedDiff ?? "";
		if (!unifiedDiff) {
			return [header];
		}

		const appearance: ThemeAppearance = this.theme.appearance === "light" ? "light" : "dark";
		let bodyLines = this.deltaCache.getCached(record.toolCallId, innerWidth, appearance);
		if (!bodyLines) {
			this.deltaCache.requestRender({
				toolCallId: record.toolCallId,
				unifiedDiff,
				width: innerWidth,
				theme: this.theme,
				onReady: () => this.context.invalidate(),
				onFallback: this.onDeltaFallback,
			});
			bodyLines = renderPlainUnifiedDiff(unifiedDiff, this.theme, innerWidth);
		}

		const out = [header];
		for (const line of bodyLines) {
			out.push(finalizeLine(line));
		}
		return out;
	}
}

const COMPACT_ERROR_MAX_LINES = 5;

export function renderCompactResult(
	result: { content: Array<{ type: string; text?: string }>; isError?: boolean },
	theme: Theme,
	context: ToolRenderContext,
): Component {
	const firstText = result.content.find((c) => c.type === "text")?.text;

	if (context.isError || result.isError) {
		const text = firstText ?? "Tool failed";
		const lines = text.split("\n");
		if (context.expanded || lines.length <= COMPACT_ERROR_MAX_LINES) {
			return new Text(theme.fg("error", text), 0, 0);
		}
		const head = lines.slice(0, COMPACT_ERROR_MAX_LINES).join("\n");
		const remaining = lines.length - COMPACT_ERROR_MAX_LINES;
		const hint = theme.fg(
			"dim",
			`… (${remaining} more lines, ${context.keyHint("app.tools.expand", "to expand")})`,
		);
		return new Text(`${theme.fg("error", head)}\n${hint}`, 0, 0);
	}

	return new Container();
}
