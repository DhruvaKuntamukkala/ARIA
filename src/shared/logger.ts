/**
 * Structured Logger
 *
 * Centralized logging with levels, categories, structured data,
 * export capability, and optional debug mode.
 */

import type { LogEntry, LogLevel } from './types';

const MAX_LOG_ENTRIES = 2000;
const LOG_STORAGE_KEY = 'webpilot_logs';

class Logger {
    private entries: LogEntry[] = [];
    private debugMode = false;
    private listeners: Array<(entry: LogEntry) => void> = [];

    constructor() {
        this.loadDebugMode();
    }

    private async loadDebugMode() {
        try {
            const result = await chrome.storage.local.get('webpilot_debug');
            this.debugMode = !!result.webpilot_debug;
        } catch {
            // Not in extension context
        }
    }

    setDebugMode(enabled: boolean) {
        this.debugMode = enabled;
        chrome.storage.local.set({ webpilot_debug: enabled }).catch(() => { });
    }

    isDebugMode(): boolean {
        return this.debugMode;
    }

    /** Subscribe to new log entries */
    onLog(listener: (entry: LogEntry) => void): () => void {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    private emit(entry: LogEntry) {
        this.entries.push(entry);
        if (this.entries.length > MAX_LOG_ENTRIES) {
            this.entries = this.entries.slice(-MAX_LOG_ENTRIES);
        }
        for (const listener of this.listeners) {
            try { listener(entry); } catch { /* ignore */ }
        }
    }

    private log(level: LogLevel, category: string, message: string, data?: unknown) {
        const entry: LogEntry = {
            timestamp: Date.now(),
            level,
            category,
            message,
            data,
        };

        this.emit(entry);

        // Console output
        const prefix = `[${category}]`;
        switch (level) {
            case 'debug':
                if (this.debugMode) console.debug(prefix, message, data ?? '');
                break;
            case 'info':
                console.info(prefix, message, data ?? '');
                break;
            case 'warn':
                console.warn(prefix, message, data ?? '');
                break;
            case 'error':
                console.error(prefix, message, data ?? '');
                break;
        }
    }

    debug(category: string, message: string, data?: unknown) {
        this.log('debug', category, message, data);
    }

    info(category: string, message: string, data?: unknown) {
        this.log('info', category, message, data);
    }

    warn(category: string, message: string, data?: unknown) {
        this.log('warn', category, message, data);
    }

    error(category: string, message: string, data?: unknown) {
        this.log('error', category, message, data);
    }

    /** Get all log entries, optionally filtered */
    getEntries(options?: { level?: LogLevel; category?: string; since?: number }): LogEntry[] {
        let result = this.entries;
        if (options?.level) result = result.filter(e => e.level === options.level);
        if (options?.category) result = result.filter(e => e.category === options.category);
        if (options?.since) result = result.filter(e => e.timestamp >= options.since!);
        return result;
    }

    /** Export logs as JSON string */
    exportJSON(): string {
        return JSON.stringify(this.entries, null, 2);
    }

    /** Export logs as human-readable text */
    exportText(): string {
        return this.entries.map(e => {
            const time = new Date(e.timestamp).toISOString();
            const dataStr = e.data ? ` | ${JSON.stringify(e.data)}` : '';
            return `[${time}] [${e.level.toUpperCase()}] [${e.category}] ${e.message}${dataStr}`;
        }).join('\n');
    }

    /** Persist current logs to chrome.storage */
    async persistLogs(): Promise<void> {
        try {
            const toSave = this.entries.slice(-500); // Only persist last 500
            await chrome.storage.local.set({ [LOG_STORAGE_KEY]: toSave });
        } catch {
            // Ignore storage errors
        }
    }

    /** Load persisted logs from chrome.storage */
    async loadPersistedLogs(): Promise<void> {
        try {
            const result = await chrome.storage.local.get(LOG_STORAGE_KEY);
            const saved = result[LOG_STORAGE_KEY];
            if (Array.isArray(saved)) {
                this.entries = [...saved, ...this.entries];
            }
        } catch {
            // Ignore
        }
    }

    /** Clear all logs */
    clear() {
        this.entries = [];
        chrome.storage.local.remove(LOG_STORAGE_KEY).catch(() => { });
    }
}

/** Singleton logger instance */
export const logger = new Logger();
