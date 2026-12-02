import type { Theme } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	createTurnState,
	EDIT_REVIEW_ENTRY_TYPE,
	formatReviewStatus,
	hasApprovedSiblingForPath,
	hasSteeredSiblingForPath,
	markTurnApproved,
	markTurnRejected,
	markTurnSteered,
	parseReviewCommandArg,
	reconstructReviewMode,
	resetTurnState,
} from "../src/state.js";

describe("TurnState", () => {
	it("tracks approved, steered, and rejected siblings within a turn and resets cleanly", () => {
		const state = createTurnState();
		expect(state.approvedCount).toBe(0);
		expect(state.rejected).toBe(false);

		markTurnApproved(state, "/repo/a.ts");
		expect(state.approvedCount).toBe(1);
		expect(hasApprovedSiblingForPath(state, "/repo/a.ts")).toBe(true);
		expect(hasApprovedSiblingForPath(state, "/repo/b.ts")).toBe(false);

		markTurnSteered(state, "/repo/b.ts");
		expect(hasSteeredSiblingForPath(state, "/repo/b.ts")).toBe(true);

		markTurnRejected(state);
		expect(state.rejected).toBe(true);

		resetTurnState(state);
		expect(state.approvedCount).toBe(0);
		expect(state.rejected).toBe(false);
		expect(hasApprovedSiblingForPath(state, "/repo/a.ts")).toBe(false);
		expect(hasSteeredSiblingForPath(state, "/repo/b.ts")).toBe(false);
	});
});

describe("reconstructReviewMode", () => {
	it("uses fallback when no matching entries exist", () => {
		expect(reconstructReviewMode([], true)).toBe(true);
		expect(reconstructReviewMode([], false)).toBe(false);
	});

	it("replays the latest edit-review-mode entry on the active branch", () => {
		const entries = [
			{ type: "message", data: { enabled: false } },
			{ type: "custom", customType: "other-ext", data: { enabled: false } },
			{ type: "custom", customType: EDIT_REVIEW_ENTRY_TYPE, data: { enabled: false } },
			{ type: "custom", customType: EDIT_REVIEW_ENTRY_TYPE, data: { enabled: true } },
			{ type: "custom", customType: EDIT_REVIEW_ENTRY_TYPE, data: { enabled: false } },
		];
		expect(reconstructReviewMode(entries, true)).toBe(false);
	});
});

describe("parseReviewCommandArg", () => {
	it("parses toggle, on, off/yolo, and invalid arguments", () => {
		expect(parseReviewCommandArg("")).toEqual({ action: "toggle" });
		expect(parseReviewCommandArg("  ")).toEqual({ action: "toggle" });
		expect(parseReviewCommandArg("on")).toEqual({ action: "on" });
		expect(parseReviewCommandArg("REVIEW")).toEqual({ action: "on" });
		expect(parseReviewCommandArg("off")).toEqual({ action: "off" });
		expect(parseReviewCommandArg("yolo")).toEqual({ action: "off" });
		expect(parseReviewCommandArg("bogus")).toEqual({ action: "invalid" });
	});
});

describe("formatReviewStatus", () => {
	const mockTheme = {
		fg: (_color: string, text: string) => text,
		bold: (text: string) => text,
	} as unknown as Theme;

	it("clears footer status when enabled and shows edit-review: off when disabled", () => {
		expect(formatReviewStatus(mockTheme, true)).toBeUndefined();
		expect(formatReviewStatus(mockTheme, false)).toBe("edit-review: off");
	});
});
