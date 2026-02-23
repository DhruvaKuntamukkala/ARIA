/**
 * Chrome Storage Helpers
 *
 * Manages persisted configuration, task history, and agent loop settings.
 * All data is stored in chrome.storage.local.
 */

import type {
	LlmConfig,
	AgentLoopConfig,
	TaskHistoryEntry,
	HistoryIndex,
	TaskStep,
	DetectionStrategy,
} from './types';
import { generateTaskFingerprint, calculateConfidence, shouldPrunePattern, generateUUID } from './taskMatcher';

// ── LLM Config ──────────────────────────────────────────────────────
export async function loadLlmConfig(): Promise<LlmConfig> {
	try {
		const result = await chrome.storage.local.get('llm_config');
		return result.llm_config || { mode: 'heuristic', provider: 'openrouter' };
	} catch {
		return { mode: 'heuristic', provider: 'openrouter' };
	}
}

export async function saveLlmConfig(config: LlmConfig): Promise<void> {
	await chrome.storage.local.set({ llm_config: config });
}

// ── Agent Loop Config ───────────────────────────────────────────────
export async function loadAgentLoopConfig(): Promise<AgentLoopConfig> {
	try {
		const result = await chrome.storage.local.get('agent_loop');
		return result.agent_loop || { enabled: false, maxIterations: 20 };
	} catch {
		return { enabled: false, maxIterations: 20 };
	}
}

export async function saveAgentLoopConfig(config: AgentLoopConfig): Promise<void> {
	await chrome.storage.local.set({ agent_loop: config });
}

// ── Task History ────────────────────────────────────────────────────
const HISTORY_PREFIX = 'th_';
const HISTORY_INDEX_KEY = 'th_index';
const MAX_ENTRIES_PER_DOMAIN = 50;
const MAX_TOTAL_ENTRIES = 500;

/** Load history index */
async function loadHistoryIndex(): Promise<HistoryIndex> {
	try {
		const result = await chrome.storage.local.get(HISTORY_INDEX_KEY);
		return result[HISTORY_INDEX_KEY] || {
			version: 1,
			domains: {},
			totalEntries: 0,
			lastUpdated: Date.now(),
		};
	} catch {
		return { version: 1, domains: {}, totalEntries: 0, lastUpdated: Date.now() };
	}
}

/** Save history index */
async function saveHistoryIndex(index: HistoryIndex): Promise<void> {
	await chrome.storage.local.set({ [HISTORY_INDEX_KEY]: index });
}

/** Hash a domain name */
function hashDomain(domain: string): string {
	let hash = 0;
	for (let i = 0; i < domain.length; i++) {
		const char = domain.charCodeAt(i);
		hash = ((hash << 5) - hash) + char;
		hash |= 0;
	}
	return `d${Math.abs(hash).toString(36)}`;
}

/** Load task history for a specific domain */
export async function loadTaskHistory(domain: string): Promise<TaskHistoryEntry[]> {
	const domainHash = hashDomain(domain);
	const storageKey = `${HISTORY_PREFIX}${domainHash}`;
	try {
		const result = await chrome.storage.local.get(storageKey);
		return result[storageKey] || [];
	} catch {
		return [];
	}
}

/** Save a task to history */
export async function saveTaskHistory(
	taskDescription: string,
	domain: string,
	steps: TaskStep[],
	executionTime: number,
	selectors: Record<string, string>,
	success: boolean
): Promise<void> {
	const domainHash = hashDomain(domain);
	const storageKey = `${HISTORY_PREFIX}${domainHash}`;
	const index = await loadHistoryIndex();

	// Load existing entries for this domain
	const existing = await loadTaskHistory(domain);

	// Generate fingerprint for task matching
	const fingerprint = generateTaskFingerprint(taskDescription, domain);

	// Check if a similar entry already exists
	const existingIdx = existing.findIndex(e => e.normalizedTask === fingerprint.normalizedTask);

	if (existingIdx >= 0) {
		// Update existing entry
		const entry = existing[existingIdx];
		if (success) {
			entry.successCount++;
			entry.steps = steps;
			entry.selectors = { ...entry.selectors, ...selectors };
		} else {
			entry.failureCount++;
		}
		entry.lastExecuted = Date.now();
		entry.averageExecutionTime = (
			(entry.averageExecutionTime * (entry.successCount + entry.failureCount - 1) + executionTime) /
			(entry.successCount + entry.failureCount)
		);
		entry.confidence = calculateConfidence(entry);
		existing[existingIdx] = entry;
	} else {
		// Create new entry
		const entry: TaskHistoryEntry = {
			id: generateUUID(),
			taskDescription,
			domainHash,
			normalizedTask: fingerprint.normalizedTask,
			steps,
			successCount: success ? 1 : 0,
			failureCount: success ? 0 : 1,
			lastExecuted: Date.now(),
			createdAt: Date.now(),
			averageExecutionTime: executionTime,
			selectors,
			confidence: success ? 0.5 : 0.1,
		};
		existing.push(entry);

		// Enforce per-domain limit
		if (existing.length > MAX_ENTRIES_PER_DOMAIN) {
			existing.sort((a, b) => b.confidence - a.confidence);
			existing.splice(MAX_ENTRIES_PER_DOMAIN);
		}
	}

	// Update index
	if (!index.domains[domainHash]) {
		index.domains[domainHash] = [];
	}
	index.domains[domainHash] = existing.map(e => e.id);
	index.totalEntries = Object.values(index.domains).reduce((sum, ids) => sum + ids.length, 0);
	index.lastUpdated = Date.now();

	// Persist
	await chrome.storage.local.set({ [storageKey]: existing });
	await saveHistoryIndex(index);
}

/** Get all task history across all domains */
export async function loadAllTaskHistory(): Promise<TaskHistoryEntry[]> {
	const index = await loadHistoryIndex();
	const all: TaskHistoryEntry[] = [];

	for (const domainHash of Object.keys(index.domains)) {
		const storageKey = `${HISTORY_PREFIX}${domainHash}`;
		try {
			const result = await chrome.storage.local.get(storageKey);
			const entries = result[storageKey] || [];
			all.push(...entries);
		} catch { /* ignore */ }
	}

	return all.sort((a, b) => b.lastExecuted - a.lastExecuted);
}

/** Get history statistics */
export async function getHistoryStats(): Promise<{
	totalEntries: number;
	totalSuccesses: number;
	totalFailures: number;
	domains: number;
	storageSize: number;
}> {
	const all = await loadAllTaskHistory();
	return {
		totalEntries: all.length,
		totalSuccesses: all.reduce((sum, e) => sum + e.successCount, 0),
		totalFailures: all.reduce((sum, e) => sum + e.failureCount, 0),
		domains: new Set(all.map(e => e.domainHash)).size,
		storageSize: JSON.stringify(all).length,
	};
}

/** Prune old/low-confidence entries */
export async function pruneTaskHistory(): Promise<number> {
	const index = await loadHistoryIndex();
	let totalPruned = 0;

	for (const domainHash of Object.keys(index.domains)) {
		const storageKey = `${HISTORY_PREFIX}${domainHash}`;
		try {
			const result = await chrome.storage.local.get(storageKey);
			const entries: TaskHistoryEntry[] = result[storageKey] || [];
			const before = entries.length;
			const kept = entries.filter(e => !shouldPrunePattern(e));
			totalPruned += before - kept.length;

			await chrome.storage.local.set({ [storageKey]: kept });
			index.domains[domainHash] = kept.map(e => e.id);
		} catch { /* ignore */ }
	}

	// Remove empty domains
	for (const [hash, ids] of Object.entries(index.domains)) {
		if (ids.length === 0) delete index.domains[hash];
	}
	index.totalEntries = Object.values(index.domains).reduce((sum, ids) => sum + ids.length, 0);
	index.lastUpdated = Date.now();
	await saveHistoryIndex(index);

	return totalPruned;
}

/** Clear all task history */
export async function clearTaskHistory(): Promise<void> {
	const index = await loadHistoryIndex();

	for (const domainHash of Object.keys(index.domains)) {
		await chrome.storage.local.remove(`${HISTORY_PREFIX}${domainHash}`);
	}

	await chrome.storage.local.remove(HISTORY_INDEX_KEY);
}

/** Build memory context from history for prompt injection */
export async function buildMemoryContext(task: string, domain: string): Promise<string> {
	const history = await loadTaskHistory(domain);
	if (history.length === 0) return '';

	const { findSimilarTasks } = await import('./taskMatcher');
	const similar = await findSimilarTasks(task, domain, history, 0.6, 3);
	if (similar.length === 0) return '';

	const lines = similar.map(entry => {
		const steps = entry.steps.map(s => {
			const parts = [s.action];
			if (s.target) parts.push(s.target);
			if (s.value) parts.push(s.value);
			if (s.url) parts.push(s.url);
			return parts.join(':');
		}).join(' → ');
		return `Task: "${entry.taskDescription}" (${entry.successCount} successes, confidence: ${entry.confidence.toFixed(2)})\nSteps: ${steps}`;
	});

	return `Previously successful patterns for this domain:\n${lines.join('\n\n')}`;
}
