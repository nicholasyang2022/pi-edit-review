import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	matchesKey,
	truncateToWidth,
	type TUI,
} from "@earendil-works/pi-tui";
import type { ManualEditOutcome } from "../editor.js";
import type { OperationKind, PreviewResult } from "../preview.js";

export type ReviewGateDecision =
	| { action: "approve" }
	| { action: "approve-yolo" }
	| { action: "reject" }
	| { action: "steer"; prompt: string }
	| { action: "edit"; reason: string };

function formatOpLabel(operation: OperationKind): string {
	switch (operation) {
		case "edit":
			return "edit";
		case "write-new":
			return "write (new file)";
		case "write-overwrite":
			return "write (overwrite)";
	}
}

function createEditorTheme(theme: Theme): EditorTheme {
	return {
		borderColor: (s: string) => theme.fg("accent", s),
		selectList: {
			selectedPrefix: (s: string) => theme.fg("accent", s),
			selectedText: (s: string) => theme.fg("accent", s),
			description: (s: string) => theme.fg("muted", s),
			scrollInfo: (s: string) => theme.fg("dim", s),
			noMatch: (s: string) => theme.fg("muted", s),
		},
	};
}

export class ReviewActionBar implements Component, Focusable {
	private mode: "review" | "steer" = "review";
	private _focused = false;
	private isEditingExternal = false;
	private steerError: string | undefined;
	private readonly editor: Editor;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsManager;
	private readonly preview: PreviewResult;
	private readonly stackedWarning: boolean;
	private readonly done: (decision: ReviewGateDecision) => void;
	private readonly onManualEdit: (tui: TUI) => Promise<ManualEditOutcome>;
	private readonly notify: (message: string, level: "info" | "warning" | "error") => void;

	constructor(params: {
		tui: TUI;
		theme: Theme;
		keybindings: KeybindingsManager;
		preview: PreviewResult;
		stackedWarning: boolean;
		done: (decision: ReviewGateDecision) => void;
		onManualEdit: (tui: TUI) => Promise<ManualEditOutcome>;
		notify: (message: string, level: "info" | "warning" | "error") => void;
	}) {
		this.tui = params.tui;
		this.theme = params.theme;
		this.keybindings = params.keybindings;
		this.preview = params.preview;
		this.stackedWarning = params.stackedWarning;
		this.done = params.done;
		this.onManualEdit = params.onManualEdit;
		this.notify = params.notify;

		this.editor = new Editor(this.tui, createEditorTheme(this.theme), { paddingX: 1 });
		this.editor.onSubmit = (text: string) => {
			const trimmed = text.trim();
			if (!trimmed) {
				this.steerError = "Enter steering feedback before submitting (or press Esc to cancel).";
				this.tui.requestRender();
				return;
			}
			this.done({ action: "steer", prompt: trimmed });
		};
		this.editor.onChange = () => {
			if (this.steerError) {
				this.steerError = undefined;
			}
		};
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.editor.focused = value && this.mode === "steer";
	}

	invalidate(): void {
		this.editor.invalidate();
	}

	private renderSummaryLine(width: number): string {
		const opLabel = formatOpLabel(this.preview.operation);
		const parts: string[] = [
			`${this.theme.fg("toolTitle", this.theme.bold(opLabel))} ${this.theme.fg("dim", "·")} ${this.theme.fg("accent", this.preview.displayPath)}`,
		];

		if (this.preview.kind === "diff") {
			parts.push(
				`${this.theme.fg("toolDiffAdded", `+${this.preview.stats.added}`)} ${this.theme.fg("toolDiffRemoved", `-${this.preview.stats.removed}`)}`,
			);
		} else if (this.preview.kind === "identical") {
			parts.push(this.theme.fg("muted", "No changes (identical)"));
		} else if (this.preview.kind === "binary") {
			parts.push(this.theme.fg("warning", "Binary file"));
		}

		if (this.stackedWarning) {
			parts.push(this.theme.fg("warning", "[⚠ sibling edit pending on same file]"));
		}

		return truncateToWidth(parts.join("  "), width);
	}

	render(width: number): string[] {
		const summary = this.renderSummaryLine(width);

		if (this.mode === "review") {
			const keys = [
				`${this.theme.fg("success", "[Enter]")} Approve`,
				`${this.theme.fg("error", "[Esc]")} Reject`,
				`${this.theme.fg("accent", "[s]")} Steer`,
				this.preview.kind === "binary"
					? this.theme.fg("dim", "[e] Edit")
					: `${this.theme.fg("accent", "[e]")} Edit`,
				`${this.theme.fg("warning", "[Y]")} Approve & YOLO`,
			].join("  ");
			return [summary, truncateToWidth(keys, width)];
		}

		const promptHeader = truncateToWidth(
			`${summary}  ${this.theme.fg("dim", "|")}  ${this.theme.fg("accent", "Steer:")} ${this.theme.fg("dim", "Enter submit, Shift+Enter newline, Esc cancel")}`,
			width,
		);
		const editorLines = this.editor.render(width);
		if (this.steerError) {
			return [promptHeader, ...editorLines, truncateToWidth(this.theme.fg("error", this.steerError), width)];
		}
		return [promptHeader, ...editorLines];
	}

	handleInput(data: string): void {
		if (this.isEditingExternal) {
			return;
		}

		if (this.mode === "steer") {
			if (matchesKey(data, "escape") || this.keybindings.matches(data, "tui.select.cancel")) {
				this.mode = "review";
				this.steerError = undefined;
				this.editor.focused = false;
				this.tui.requestRender();
				return;
			}
			this.editor.handleInput(data);
			return;
		}

		// Review mode keybindings
		if (matchesKey(data, "enter") || this.keybindings.matches(data, "tui.select.confirm")) {
			this.done({ action: "approve" });
			return;
		}

		if (
			matchesKey(data, "escape") ||
			matchesKey(data, "ctrl+c") ||
			this.keybindings.matches(data, "tui.select.cancel")
		) {
			this.done({ action: "reject" });
			return;
		}

		if (data === "Y" || matchesKey(data, "shift+y")) {
			this.done({ action: "approve-yolo" });
			return;
		}

		if (data === "s" || data === "S") {
			this.mode = "steer";
			this.steerError = undefined;
			this.editor.focused = this._focused;
			this.tui.requestRender();
			return;
		}

		if (data === "e" || data === "E") {
			if (this.preview.kind === "binary" || this.preview.afterContent === undefined) {
				this.notify("Manual editing is not supported for binary files.", "warning");
				return;
			}
			this.isEditingExternal = true;
			void this.onManualEdit(this.tui)
				.then((outcome) => {
					if (outcome.status === "modified") {
						this.done({ action: "edit", reason: outcome.reason });
						return;
					}
					if (outcome.status === "unchanged") {
						this.notify("No manual edits detected.", "info");
					} else {
						this.notify(outcome.message, "error");
					}
				})
				.catch((err: unknown) => {
					const message = err instanceof Error ? err.message : String(err);
					this.notify(`Manual edit failed: ${message}`, "error");
				})
				.finally(() => {
					this.isEditingExternal = false;
					this.tui.requestRender();
				});
		}
	}
}

export async function promptReviewGate(params: {
	ui: ExtensionUIContext;
	preview: PreviewResult;
	stackedWarning: boolean;
	onManualEdit: (tui: TUI) => Promise<ManualEditOutcome>;
}): Promise<ReviewGateDecision> {
	const { ui, preview, stackedWarning, onManualEdit } = params;
	const opLabel = formatOpLabel(preview.operation);

	const decision = await ui.custom<ReviewGateDecision>(
		(tui, theme, keybindings, done) =>
			new ReviewActionBar({
				tui,
				theme,
				keybindings,
				preview,
				stackedWarning,
				done,
				onManualEdit,
				notify: (msg, level) => ui.notify(msg, level),
			}),
		{
			blocked: {
				kind: "permission",
				message: `Review ${opLabel} ${preview.displayPath}`,
			},
		},
	);

	return decision ?? { action: "reject" };
}
