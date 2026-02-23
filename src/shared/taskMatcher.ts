/**
 * Task Pattern Matching Logic
 *
 * Implements fuzzy matching and similarity scoring for task history memory.
 */

import type { TaskHistoryEntry, TaskStep } from './types';

// Re-export types for backward compat
export type { TaskHistoryEntry, TaskStep };

// Stop words to ignore in task descriptions
const STOP_WORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
    'of', 'with', 'by', 'from', 'as', 'is', 'was', 'are', 'were', 'be',
    'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
    'would', 'should', 'could', 'may', 'might', 'must', 'can'
]);

/**
 * Simple SHA-256 hash implementation
 */
async function sha256(str: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Normalize task description for fingerprinting
 */
export function normalizeDescription(description: string): string {
    return description.toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .split(/\s+/)
        .filter(word => word.length > 0 && !STOP_WORDS.has(word))
        .sort()
        .join('_');
}

/**
 * Generate task fingerprint (synchronous version for storage.ts)
 * Returns both the normalized task and the full fingerprint data.
 */
export function generateTaskFingerprint(
    description: string,
    domain: string
): { normalizedTask: string; domain: string } {
    const normalized = normalizeDescription(description);
    return { normalizedTask: normalized, domain };
}

/**
 * Calculate Levenshtein distance between two strings
 */
function levenshteinDistance(str1: string, str2: string): number {
    const len1 = str1.length;
    const len2 = str2.length;
    const matrix: number[][] = [];

    for (let i = 0; i <= len1; i++) matrix[i] = [i];
    for (let j = 0; j <= len2; j++) matrix[0][j] = j;

    for (let i = 1; i <= len1; i++) {
        for (let j = 1; j <= len2; j++) {
            const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1,
                matrix[i][j - 1] + 1,
                matrix[i - 1][j - 1] + cost
            );
        }
    }
    return matrix[len1][len2];
}

/**
 * Calculate similarity score between two descriptions (0-1)
 */
export function calculateSimilarity(desc1: string, desc2: string): number {
    const norm1 = normalizeDescription(desc1);
    const norm2 = normalizeDescription(desc2);
    if (norm1 === norm2) return 1.0;
    const distance = levenshteinDistance(norm1, norm2);
    const maxLength = Math.max(norm1.length, norm2.length);
    if (maxLength === 0) return 0;
    return 1 - (distance / maxLength);
}

/**
 * Calculate recency bonus (0-1)
 */
function calculateRecencyBonus(lastExecuted: number): number {
    const daysSince = (Date.now() - lastExecuted) / (1000 * 60 * 60 * 24);
    if (daysSince < 7) return 1.0;
    if (daysSince < 30) return 0.8;
    if (daysSince < 90) return 0.5;
    return 0.2;
}

/**
 * Calculate confidence score for a task entry
 */
export function calculateConfidence(entry: TaskHistoryEntry): number {
    const total = entry.successCount + entry.failureCount;
    if (total === 0) return 0;
    const successRate = entry.successCount / total;
    const recencyBonus = calculateRecencyBonus(entry.lastExecuted);
    const frequencyBonus = Math.min(entry.successCount / 10, 1);
    return (successRate * 0.6) + (recencyBonus * 0.2) + (frequencyBonus * 0.2);
}

/**
 * Find similar tasks in history
 */
export async function findSimilarTasks(
    taskDescription: string,
    domain: string,
    history: TaskHistoryEntry[],
    minConfidence: number = 0.6,
    minSuccesses: number = 1
): Promise<TaskHistoryEntry[]> {
    if (history.length === 0) return [];

    // Filter by similarity
    const scored = history.map(entry => ({
        entry,
        similarity: calculateSimilarity(taskDescription, entry.taskDescription)
    }));

    return scored
        .filter(item =>
            item.similarity >= 0.6 &&
            item.entry.successCount >= minSuccesses &&
            item.entry.confidence >= minConfidence
        )
        .sort((a, b) => {
            if (Math.abs(a.similarity - b.similarity) > 0.05) {
                return b.similarity - a.similarity;
            }
            return b.entry.confidence - a.entry.confidence;
        })
        .map(item => item.entry);
}

/**
 * Check if a pattern should be pruned
 */
export function shouldPrunePattern(entry: TaskHistoryEntry): boolean {
    const now = Date.now();
    const age = now - entry.lastExecuted;
    const NINETY_DAYS = 90 * 24 * 60 * 60 * 1000;
    const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
    const total = entry.successCount + entry.failureCount;
    const successRate = total > 0 ? entry.successCount / total : 0;

    return (
        age > NINETY_DAYS ||
        successRate < 0.3 ||
        (total <= 2 && age > THIRTY_DAYS)
    );
}

/**
 * Generate a simple UUID
 */
export function generateUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}
