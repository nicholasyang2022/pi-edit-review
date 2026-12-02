import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DeltaRenderCache } from "./diff/delta.js";
import { runManualEditHandoff } from "./editor.js";
import { PreviewStore } from "./preview-store.js";
import { buildToolPreview, type PreviewOutcome } from "./preview.js";
import {
	createTurnState,
	EDIT_REVIEW_ENTRY_TYPE,
	EDIT_REVIEW_STATUS_KEY,
	formatReviewStatus,
	hasApprovedSiblingForPath,
	hasSteeredSiblingForPath,
	markTurnApproved,
	markTurnRejected,
	markTurnSteered,
	parseReviewCommandArg,
	reconstructReviewMode,
	resetTurnState,
} from "./state.js";
import { promptReviewGate } from "./ui/action-bar.js";
import { renderCompactResult, ToolDiffView } from "./ui/tool-diff-view.js";

export default function (pi: ExtensionAPI) {
	pi.registerFlag("edit-review-off", {
		description: "Disable the edit/write review gate at startup (pi-edit-review)",
		type: "boolean",
		default: false,
	});

	const getDefaultReviewEnabled = (): boolean => !Boolean(pi.getFlag("edit-review-off"));

	let reviewEnabled = getDefaultReviewEnabled();
	const turnState = createTurnState();
	const deltaCache = new DeltaRenderCache();
	const previewStore = new PreviewStore(200, (evictedId) => {
		deltaCache.clearToolCall(evictedId);
	});
	let gitDiffFallbackNotified = false;
	let latestUiContext: ExtensionContext | undefined;

	const refreshStatus = (ctx: ExtensionContext): void => {
		if (!ctx.hasUI) return;
		ctx.ui.setStatus(EDIT_REVIEW_STATUS_KEY, formatReviewStatus(ctx.ui.theme, reviewEnabled));
	};

	const setReviewEnabled = (enabled: boolean, ctx: ExtensionContext, persist: boolean): void => {
		reviewEnabled = enabled;
		if (persist) {
			pi.appendEntry(EDIT_REVIEW_ENTRY_TYPE, { enabled });
		}
		refreshStatus(ctx);
	};

	pi.on("session_start", (_event, ctx) => {
		latestUiContext = ctx;
		previewStore.clear();
		deltaCache.clear();
		reviewEnabled = reconstructReviewMode(ctx.sessionManager.getBranch(), getDefaultReviewEnabled());
		refreshStatus(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		latestUiContext = ctx;
		reviewEnabled = reconstructReviewMode(ctx.sessionManager.getBranch(), getDefaultReviewEnabled());
		refreshStatus(ctx);
	});

	pi.on("turn_start", () => {
		resetTurnState(turnState);
	});

	pi.on("agent_end", () => {
		resetTurnState(turnState);
	});

	pi.registerCommand("edit-review", {
		description: "Toggle or set edit/write review mode: /edit-review [on|off|yolo]",
		handler: async (args, ctx) => {
			latestUiContext = ctx;
			const parsed = parseReviewCommandArg(args);
			if (parsed.action === "invalid") {
				if (ctx.hasUI) {
					ctx.ui.notify("Usage: /edit-review [on|off|yolo]", "warning");
				}
				return;
			}

			const nextEnabled =
				parsed.action === "toggle" ? !reviewEnabled : parsed.action === "on";
			setReviewEnabled(nextEnabled, ctx, true);

			if (ctx.hasUI) {
				ctx.ui.notify(
					nextEnabled ? "edit-review: on" : "edit-review: off (YOLO)",
					nextEnabled ? "info" : "warning",
				);
			}
		},
	});

	pi.registerToolRenderer((toolName, next) => {
		if (toolName !== "edit" && toolName !== "write") {
			return next();
		}
		if (!reviewEnabled) {
			return next();
		}

		return {
			renderCall(_args, theme, context) {
				const existing = context.lastComponent;
				if (existing instanceof ToolDiffView) {
					existing.update(theme, context, toolName);
					return existing;
				}
				return new ToolDiffView({
					toolName,
					store: previewStore,
					deltaCache,
					theme,
					context,
					onDeltaFallback: (reason) => {
						latestUiContext?.ui.notify(
							`delta unavailable (${reason}); using plain diff rendering.`,
							"warning",
						);
					},
				});
			},
			renderResult(result, options, theme, context) {
				if (previewStore.has(context.toolCallId)) {
					return renderCompactResult(result, theme, context);
				}
				const fallback = next()?.renderResult;
				if (fallback) {
					return fallback(result, options, theme, context);
				}
				return renderCompactResult(result, theme, context);
			},
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		latestUiContext = ctx;

		if (event.toolName !== "edit" && event.toolName !== "write") {
			return undefined;
		}

		if (!reviewEnabled) {
			return undefined;
		}

		if (turnState.rejected) {
			return {
				block: true,
				terminate: true,
				reason: "Rejected by user.",
			};
		}

		if (!ctx.hasUI) {
			return undefined;
		}

		let outcome: PreviewOutcome;
		try {
			outcome = await buildToolPreview(
				event.toolName,
				event.input as Record<string, unknown>,
				ctx.cwd,
				{
					onGitDiffFallback: (reason) => {
						if (!gitDiffFallbackNotified) {
							gitDiffFallbackNotified = true;
							ctx.ui.notify(
								`git diff unavailable (${reason}); using built-in diff fallback.`,
								"warning",
							);
						}
					},
				},
			);
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			ctx.ui.notify(`Failed to compute diff preview (${msg}); blocking edit for safety.`, "error");
			markTurnRejected(turnState);
			if (turnState.approvedCount > 0) {
				ctx.abort();
			}
			return {
				block: true,
				terminate: true,
				reason: `Blocked by edit-review: failed to compute diff preview (${msg}).`,
			};
		}

		if (outcome.passthrough) {
			return undefined;
		}

		const { preview } = outcome;

		if (hasSteeredSiblingForPath(turnState, preview.canonicalPath)) {
			return {
				block: true,
				reason: `Skipped: earlier edit to ${preview.displayPath} was steered.`,
			};
		}

		const stackedWarning = hasApprovedSiblingForPath(turnState, preview.canonicalPath);

		previewStore.set({
			toolCallId: event.toolCallId,
			preview,
			status: "pending",
			stackedWarning,
		});

		const decision = await promptReviewGate({
			ui: ctx.ui,
			preview,
			stackedWarning,
			onManualEdit: (tui) =>
				runManualEditHandoff({
					tui,
					proposedContent: preview.afterContent ?? "",
					displayPath: preview.displayPath,
				}),
		});

		switch (decision.action) {
			case "approve": {
				markTurnApproved(turnState, preview.canonicalPath);
				previewStore.updateStatus(event.toolCallId, "approved");
				return undefined;
			}
			case "approve-yolo": {
				setReviewEnabled(false, ctx, true);
				markTurnApproved(turnState, preview.canonicalPath);
				previewStore.updateStatus(event.toolCallId, "approved");
				return undefined;
			}
			case "reject": {
				markTurnRejected(turnState);
				previewStore.updateStatus(event.toolCallId, "rejected");
				if (turnState.approvedCount > 0) {
					ctx.abort();
				}
				return {
					block: true,
					terminate: true,
					reason: "Rejected by user.",
				};
			}
			case "steer": {
				markTurnSteered(turnState, preview.canonicalPath);
				previewStore.updateStatus(event.toolCallId, "steered");
				return {
					block: true,
					reason: `Edit not applied. User steering feedback:\n\n${decision.prompt}`,
				};
			}
			case "edit": {
				markTurnSteered(turnState, preview.canonicalPath);
				previewStore.updateStatus(event.toolCallId, "edited");
				return {
					block: true,
					reason: decision.reason,
				};
			}
		}
	});
}
