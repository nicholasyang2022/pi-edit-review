import type { Theme } from "@earendil-works/pi-coding-agent";

export const EDIT_REVIEW_ENTRY_TYPE = "edit-review-mode";
export const EDIT_REVIEW_STATUS_KEY = "edit-review";

export type ReviewDecisionStatus = "pending" | "approved" | "rejected" | "steered" | "edited";

export interface TurnState {
	approvedCount: number;
	rejected: boolean;
	approvedPaths: Set<string>;
	steeredPaths: Set<string>;
}

export function createTurnState(): TurnState {
	return {
		approvedCount: 0,
		rejected: false,
		approvedPaths: new Set(),
		steeredPaths: new Set(),
	};
}

export function resetTurnState(state: TurnState): void {
	state.approvedCount = 0;
	state.rejected = false;
	state.approvedPaths.clear();
	state.steeredPaths.clear();
}

export function markTurnApproved(state: TurnState, canonicalPath: string): void {
	state.approvedCount += 1;
	state.approvedPaths.add(canonicalPath);
}

export function markTurnRejected(state: TurnState): void {
	state.rejected = true;
}

export function markTurnSteered(state: TurnState, canonicalPath: string): void {
	state.steeredPaths.add(canonicalPath);
}

export function hasApprovedSiblingForPath(state: TurnState, canonicalPath: string): boolean {
	return state.approvedPaths.has(canonicalPath);
}

export function hasSteeredSiblingForPath(state: TurnState, canonicalPath: string): boolean {
	return state.steeredPaths.has(canonicalPath);
}

export interface BranchEntryLike {
	type: string;
	customType?: string;
	data?: unknown;
}

export function reconstructReviewMode(entries: readonly BranchEntryLike[], fallbackEnabled: boolean): boolean {
	let enabled = fallbackEnabled;
	for (const entry of entries) {
		if (entry.type === "custom" && entry.customType === EDIT_REVIEW_ENTRY_TYPE) {
			const data = entry.data as { enabled?: unknown } | undefined;
			if (typeof data?.enabled === "boolean") {
				enabled = data.enabled;
			}
		}
	}
	return enabled;
}

export function formatReviewStatus(theme: Theme, reviewEnabled: boolean): string | undefined {
	if (reviewEnabled) {
		return undefined;
	}
	return theme.fg("warning", theme.bold("edit-review: off"));
}

export function parseReviewCommandArg(rawArgs: string): { action: "toggle" | "on" | "off" } | { action: "invalid" } {
	const arg = rawArgs.trim().toLowerCase();
	if (arg === "") return { action: "toggle" };
	if (arg === "on" || arg === "review" || arg === "enable") return { action: "on" };
	if (arg === "off" || arg === "yolo" || arg === "disable") return { action: "off" };
	return { action: "invalid" };
}
