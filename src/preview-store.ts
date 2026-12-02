import type { PreviewResult } from "./preview.js";
import type { ReviewDecisionStatus } from "./state.js";

export interface PreviewRecord {
	toolCallId: string;
	preview: PreviewResult;
	status: ReviewDecisionStatus;
	stackedWarning: boolean;
	reason?: string;
}

export class PreviewStore {
	private readonly records = new Map<string, PreviewRecord>();
	private readonly listeners = new Map<string, Set<() => void>>();
	private readonly maxEntries: number;
	private readonly onEvict?: (toolCallId: string) => void;

	constructor(maxEntries = 200, onEvict?: (toolCallId: string) => void) {
		this.maxEntries = maxEntries;
		this.onEvict = onEvict;
	}

	set(record: PreviewRecord): void {
		if (this.records.has(record.toolCallId)) {
			this.records.delete(record.toolCallId);
		}
		this.records.set(record.toolCallId, record);
		this.evictIfNeeded();
		this.notify(record.toolCallId);
	}

	get(toolCallId: string): PreviewRecord | undefined {
		const record = this.records.get(toolCallId);
		if (!record) return undefined;
		// Refresh LRU order
		this.records.delete(toolCallId);
		this.records.set(toolCallId, record);
		return record;
	}

	has(toolCallId: string): boolean {
		return this.records.has(toolCallId);
	}

	updateStatus(toolCallId: string, status: ReviewDecisionStatus, reason?: string): void {
		const existing = this.records.get(toolCallId);
		if (!existing) return;
		existing.status = status;
		if (reason !== undefined) {
			existing.reason = reason;
		}
		this.notify(toolCallId);
	}

	subscribe(toolCallId: string, listener: () => void): () => void {
		let set = this.listeners.get(toolCallId);
		if (!set) {
			set = new Set();
			this.listeners.set(toolCallId, set);
		}
		set.add(listener);
		return () => {
			const current = this.listeners.get(toolCallId);
			if (!current) return;
			current.delete(listener);
			if (current.size === 0) {
				this.listeners.delete(toolCallId);
			}
		};
	}

	clear(): void {
		this.records.clear();
		this.listeners.clear();
	}

	private notify(toolCallId: string): void {
		const set = this.listeners.get(toolCallId);
		if (!set) return;
		for (const listener of set) {
			listener();
		}
	}

	private evictIfNeeded(): void {
		while (this.records.size > this.maxEntries) {
			const oldestKey = this.records.keys().next().value;
			if (oldestKey === undefined) break;
			this.records.delete(oldestKey);
			this.listeners.delete(oldestKey);
			this.onEvict?.(oldestKey);
		}
	}
}
