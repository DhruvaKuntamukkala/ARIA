/**
 * Background Service Worker
 *
 * Persistent service worker with session recovery, crash handling,
 * and message routing between panel and content scripts.
 */

import { createId, type BusRequest, type BusResponse } from './shared/types';
import { logger } from './shared/logger';

// ── Installation & Lifecycle ────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
    logger.info('Background', `WebPilot installed (reason: ${details.reason})`);
    // Auto-open side panel on toolbar click
    if (chrome.sidePanel?.setPanelBehavior) {
        chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => { });
    }
    // Store installation time for diagnostics
    chrome.storage.local.set({ webpilot_installed: Date.now() });
});

// ── Session Recovery ────────────────────────────────────────────────
// Service workers can be killed at any time. Track active tasks.
let activeTaskId: string | null = null;

chrome.runtime.onStartup.addListener(() => {
    logger.info('Background', 'Service worker started');
    recoverSession();
});

async function recoverSession() {
    try {
        const result = await chrome.storage.session?.get?.('active_task');
        if (result?.active_task) {
            logger.warn('Background', 'Recovering from crash - previous task was active', {
                taskId: result.active_task,
            });
            // Clear the stale task marker
            await chrome.storage.session?.remove?.('active_task');
        }
    } catch {
        // Session storage not available (MV3 compat) - ignore
    }
}

export function setActiveTask(taskId: string | null) {
    activeTaskId = taskId;
    try {
        if (taskId) {
            chrome.storage.session?.set?.({ active_task: taskId });
        } else {
            chrome.storage.session?.remove?.('active_task');
        }
    } catch {
        // Ignore
    }
}

// ── Keep-alive mechanism ────────────────────────────────────────────
// Chrome can kill service workers after ~30s of inactivity.
// Use alarms to keep it alive during active tasks.
chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === 'keepalive') {
        logger.debug('Background', 'Keep-alive ping');
    }
});

export function startKeepAlive() {
    chrome.alarms?.create?.('keepalive', { periodInMinutes: 0.4 }); // ~24s
}

export function stopKeepAlive() {
    chrome.alarms?.clear?.('keepalive');
}

// ── Content Script Injection ────────────────────────────────────────
function getContentScriptFilesFromManifest(): string[] {
    const manifest = chrome.runtime.getManifest();
    const cs = manifest.content_scripts;
    if (!cs?.length) return [];
    const files: string[] = [];
    for (const script of cs) {
        if (script.js) files.push(...script.js);
    }
    return files;
}

async function ensureContentScriptReady(tabId: number): Promise<boolean> {
    try {
        // Ping the content script
        const response = await chrome.tabs.sendMessage(tabId, {
            id: createId(),
            type: 'PING_CONTENT',
            target: 'activeTab',
        });
        return !!(response as BusResponse)?.success;
    } catch {
        // Content script not loaded - inject it
        logger.info('Background', `Injecting content script into tab ${tabId}`);
        try {
            const files = getContentScriptFilesFromManifest();
            if (files.length > 0) {
                await chrome.scripting.executeScript({
                    target: { tabId },
                    files,
                });
                // Wait a bit for script to initialize
                await new Promise(r => setTimeout(r, 200));
                return true;
            }
        } catch (e) {
            logger.error('Background', `Failed to inject content script: ${e}`);
        }
        return false;
    }
}

// ── Message Router ──────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((raw: BusRequest, sender, sendResponse) => {
    const { type, payload, target, id } = raw || {};

    // Internal ping
    if (type === 'PING') {
        sendResponse({ id, success: true, data: { pong: true, activeTask: activeTaskId } } as BusResponse);
        return false;
    }

    // NEW_TAB: Open a new browser tab with a specific URL
    if (type === 'NEW_TAB') {
        const url = (payload as any)?.url;
        if (url) {
            (async () => {
                try {
                    logger.info('Background', `Opening new tab: ${url}`);
                    await chrome.tabs.create({ url, active: true });
                    sendResponse({ id, success: true, data: true } as BusResponse);
                } catch (e) {
                    logger.error('Background', `Failed to open new tab: ${e}`);
                    sendResponse({ id, success: false, error: String(e) } as BusResponse);
                }
            })();
            return true; // Keep channel open for async response
        }
        sendResponse({ id, success: false, error: 'No URL provided' } as BusResponse);
        return false;
    }

    // Route to active tab
    if (target === 'activeTab') {
        (async () => {
            try {
                const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                if (!tab?.id) {
                    sendResponse({ id, success: false, error: 'No active tab' } as BusResponse);
                    return;
                }

                // For NAVIGATE, use Chrome API instead of content script
                if (type === 'NAVIGATE') {
                    const url = (payload as any)?.url;
                    if (url) {
                        await chrome.tabs.update(tab.id, { url });
                        sendResponse({ id, success: true, data: true } as BusResponse);
                        return;
                    }
                }

                // Ensure content script is loaded
                await ensureContentScriptReady(tab.id);

                // Forward message to content script
                const response = await chrome.tabs.sendMessage(tab.id, raw);
                sendResponse(response);
            } catch (e) {
                logger.error('Background', `Message routing failed: ${e}`);
                sendResponse({ id, success: false, error: String(e) } as BusResponse);
            }
        })();
        return true; // Keep channel open for async response
    }

    return false;
});

// ── Tab event listeners for session tracking ────────────────────────
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') {
        logger.debug('Background', `Tab ${tabId} loaded: ${changeInfo.url || 'unknown'}`);
    }
});

// ── Error handling ──────────────────────────────────────────────────
self.addEventListener('unhandledrejection', (event) => {
    logger.error('Background', `Unhandled rejection: ${event.reason}`);
});

self.addEventListener('error', (event) => {
    logger.error('Background', `Uncaught error: ${event.message}`);
});

logger.info('Background', 'Service worker loaded');
