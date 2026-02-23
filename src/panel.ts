/**
 * ARIA Panel Controller
 *
 * Production-ready agent panel with:
 * - Multi-provider LLM support with runtime switching
 * - SSE streaming with live token display
 * - Generalized Observe-Think-Act-Verify agent loop
 * - Detection strategy integration with auto fallback
 * - Structured logging with export
 * - Action visualizer
 * - Memory-augmented prompts
 */

import {
    createId,
    type BusRequest,
    type BusResponse,
    type TaskStep,
    type InternalStep,
    type LlmProvider,
    DEFAULT_PROVIDERS,
} from './shared/types';
import {
    loadLlmConfig,
    saveLlmConfig,
    loadAgentLoopConfig,
    saveAgentLoopConfig,
    saveTaskHistory,
    loadTaskHistory,
    getHistoryStats,
    pruneTaskHistory,
    clearTaskHistory,
    loadAllTaskHistory,
    buildMemoryContext,
} from './shared/storage';
import {
    planWithLLM,
    planSiteApproach,
    createNextActionPrompt,
    createOptimizedPrompt,
    optimizeSnapshot,
} from './shared/llmClient';
import { findSimilarTasks } from './shared/taskMatcher';
import { logger } from './shared/logger';
import { saveApiKey, loadApiKey, validateApiKey } from './shared/keyManager';
import * as profileManager from './profileManager';
import { ChatUI, createChatMessage } from './ui/chat';
import { SettingsUI } from './ui/settings';
import { loadUIState, saveUIState } from './ui/state';

// ── DOM References ──────────────────────────────────────────────────
const $ = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

const taskInput = $<HTMLInputElement>('task');
const progressEl = $<HTMLDivElement>('progress');
const streamOutput = $<HTMLDivElement>('stream-output');
const actionVisualizer = $<HTMLDivElement>('action-visualizer');
const logPanel = $<HTMLDivElement>('log-panel');
const selInput = () => ($<HTMLInputElement>('sel'))?.value || '';
const textInput = () => ($<HTMLInputElement>('text'))?.value || '';
const descInput = () => ($<HTMLInputElement>('desc'))?.value || '';
const getTask = () => taskInput?.value || '';

// ── UI Components ───────────────────────────────────────────────────
const chat = new ChatUI('chat-history');
const settings = new SettingsUI('settings-overlay');
const typingIndicator = $('typing-indicator');

function showTyping(show: boolean) {
    if (typingIndicator) typingIndicator.style.display = show ? 'flex' : 'none';
}

function updateStatus(msg: string, isBusy = false) {
    const dot = $('status-dot');
    const text = $('status-text');
    if (dot) dot.className = `status-dot ${isBusy ? 'busy' : ''}`;
    if (text) text.textContent = msg;
}

// ── State ───────────────────────────────────────────────────────────
let stopRequested = false;
let isRunning = false;

// ── UI Helpers ──────────────────────────────────────────────────────
function setRunning(running: boolean) {
    isRunning = running;
    stopRequested = false;
    const runBtn = $<HTMLButtonElement>('btn-run-task');
    const stopBtn = $<HTMLButtonElement>('btn-stop');
    if (runBtn) runBtn.disabled = running;
    if (stopBtn) stopBtn.disabled = !running;

    updateStatus(running ? 'Busy' : 'Ready', running);
    if (!running) showTyping(false);
}

function updateProgress(msg: string, state: 'idle' | 'active' | 'success' | 'error' = 'active') {
    updateStatus(msg, state === 'active');
    if (state === 'active') {
        showTyping(true);
    } else {
        showTyping(false);
        chat.appendMessage(createChatMessage('agent', msg, state === 'error' ? 'error' : 'text'));
    }

    if (progressEl) {
        progressEl.textContent = msg;
        progressEl.className = `progress-bar ${state}`;
    }
}

function showStreamOutput(text: string) {
    chat.updateLastMessage(text, 'stream');
    if (streamOutput) {
        streamOutput.classList.add('visible');
        streamOutput.textContent += text;
        streamOutput.scrollTop = streamOutput.scrollHeight;
    }
}

function clearStreamOutput() {
    // We don't necessarily want to clear chat history here, 
    // but we can prepare for a new agent response.
    chat.appendMessage(createChatMessage('agent', '', 'stream'));
    if (streamOutput) {
        streamOutput.textContent = '';
        streamOutput.classList.remove('visible');
    }
}

function addActionStep(step: InternalStep, index: number, status: 'pending' | 'running' | 'success' | 'failed' = 'pending') {
    const icons: Record<string, string> = {
        NAVIGATE: '🔗', NEW_TAB: '🆕', FIND: '🔍', CLICK: '👆', TYPE: '⌨️',
        WAIT: '⏳', SELECT: '📋', SCROLL: '↕️', DONE: '✅', ERROR: '❌',
        PRESS_ENTER: '↵',
    };
    const icon = icons[step.action] || '⚡';
    const label = [step.action, step.target || step.value || step.url || ''].filter(Boolean).join(': ');

    // Add to chat as a small bubble/line - more compact for steps
    if (status === 'running') {
        const stepMsg = `${icon} ${label}`;
        // If the last message was also an agent step, append to it
        chat.updateLastMessage(stepMsg, 'text');
    } else if (status === 'success' || status === 'failed') {
        const prefix = status === 'success' ? '✅' : '❌';
        chat.updateLastMessage(`${prefix} ${label}`, 'text');
    }

    if (!actionVisualizer) return;
    const existingEl = actionVisualizer.querySelector(`[data-step="${index}"]`) as HTMLDivElement | null;
    if (existingEl) {
        existingEl.className = `action-step ${status} animate-in ${status === 'running' ? 'pulse' : ''}`;
        const iconEl = existingEl.querySelector('.step-icon');
        if (iconEl) {
            iconEl.textContent = status === 'success' ? '✓' : status === 'failed' ? '✗' : icon;
        }
        return;
    }

    const el = document.createElement('div');
    el.className = `action-step ${status} animate-in`;
    el.dataset.step = String(index);
    el.innerHTML = `
		<span class="step-icon">${icon}</span>
		<span style="color: var(--text-secondary); flex: 1;">${label.slice(0, 80)}</span>
		<span style="color: var(--text-muted); font-size: 10px;">#${index + 1}</span>
	`;
    actionVisualizer.appendChild(el);
    actionVisualizer.scrollTop = actionVisualizer.scrollHeight;
}

function clearActionVisualizer() {
    if (actionVisualizer) actionVisualizer.innerHTML = '';
}

function showResult(title: string, content: string | HTMLElement, type: 'info' | 'success' | 'warning' = 'info') {
    const container = $<HTMLDivElement>('results-container');
    if (!container) return;

    // Also add to chat
    const textContent = typeof content === 'string' ? content : content.textContent || 'Result';
    chat.appendMessage(createChatMessage('agent', `**${title}**\n${textContent.slice(0, 500)}`, 'text'));

    const el = document.createElement('div');
    el.className = `card open animate-in mt-8`;
    el.innerHTML = `
        <div class="card-header" style="background: var(--bg-hover)">
            <span>${title}</span>
            <button class="btn-close btn btn-secondary btn-sm" style="padding: 2px 6px;">✕</button>
        </div>
        <div class="card-body">
            <div class="result-content" style="font-size: 12px; color: var(--text-secondary)"></div>
        </div>
    `;

    // MV3: No inline onclick allowed, use listener
    el.querySelector('.btn-close')?.addEventListener('click', (e) => {
        e.stopPropagation();
        el.remove();
    });

    // Toggle for the results card itself
    el.querySelector('.card-header')?.addEventListener('click', () => {
        el.classList.toggle('open');
    });

    const body = el.querySelector('.result-content')!;
    if (typeof content === 'string') {
        body.innerHTML = content;
    } else {
        body.appendChild(content);
    }

    container.prepend(el);
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// MV3: Support card toggling without inline onclick
document.addEventListener('click', (e) => {
    const header = (e.target as HTMLElement).closest('.card-header');
    if (header && header.parentElement?.classList.contains('card')) {
        // Don't toggle if we clicked a button inside the header
        if ((e.target as HTMLElement).closest('button')) return;
        header.parentElement.classList.toggle('open');
    }
});

// ── Log Panel ───────────────────────────────────────────────────────
function addLogEntry(level: string, message: string, data?: unknown) {
    if (!logPanel) return;
    const time = new Date().toLocaleTimeString('en-US', { hour12: false });
    const entry = document.createElement('div');
    entry.className = 'log-entry animate-in';
    const dataStr = data ? ` ${JSON.stringify(data)}` : '';
    entry.innerHTML = `
		<span class="log-time">${time}</span>
		<span class="log-level ${level}">${level}</span>
		<span class="log-msg">${message}${dataStr}</span>
	`;
    logPanel.appendChild(entry);
    logPanel.scrollTop = logPanel.scrollHeight;

    // Keep log panel manageable
    while (logPanel.children.length > 200) {
        logPanel.removeChild(logPanel.firstChild!);
    }
}

// Subscribe to logger
logger.onLog((entry) => {
    addLogEntry(entry.level, `[${entry.category}] ${entry.message}`, entry.data);
});

// ── Message Bus ─────────────────────────────────────────────────────
const sendToActive = <T = unknown>(type: string, payload?: unknown) =>
    new Promise<BusResponse<T>>((resolve) => {
        const req: BusRequest = { id: createId(), type, payload, target: 'activeTab' };
        chrome.runtime.sendMessage(req, (resp: BusResponse<T>) => resolve(resp));
    });

// ── LLM Step Parsing ────────────────────────────────────────────────
const HTML_TAGS = new Set([
    'a', 'button', 'div', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'img', 'input', 'label', 'li', 'link', 'main', 'nav', 'ol', 'option',
    'p', 'pre', 'section', 'select', 'span', 'table', 'td', 'textarea',
    'th', 'tr', 'ul', 'video', 'audio', 'iframe', 'header', 'footer',
]);

function normalizeSelector(raw: string | undefined | null): string {
    const s = (raw || '').trim();
    if (!s) return '';
    if (/[#.[\] >,:()\"'=]/.test(s)) return s;
    if (HTML_TAGS.has(s.toLowerCase())) return s.toLowerCase();
    if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(s)) return `#${s}`;
    return s;
}

function extractNavigateUrl(line: string): string | null {
    const m = line.trim().match(/^NAVIGATE[\s:]+(.+)$/i);
    if (!m) return null;
    let url = m[1].trim().replace(/^url\s*[=:]\s*/i, '').trim();
    const urlToken =
        url.match(/https?:\/\/\S+/i)?.[0] ??
        url.match(/\/\/\S+/)?.[0] ??
        url.match(/www\.\S+/i)?.[0] ??
        url;
    return urlToken.replace(/[)\],.]+$/g, '').trim();
}

function normalizeUrl(raw: string): string | null {
    let url = (raw || '').trim();
    if (!url) return null;
    if (/^https?:?$/i.test(url)) return null;
    url = url.replace(/^url\s*[=:]\s*/i, '').trim();
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return `https:${url}`;
    if (/^www\./i.test(url)) return `https://${url}`;
    if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(url)) return `https://${url}`;
    return null;
}

function parseLineToStep(line: string): InternalStep | null {
    const trimmed = (line || '').trim();
    if (!trimmed) return null;
    if (/^DONE\b/i.test(trimmed)) return { action: 'DONE' };

    // Handle NEW_TAB action
    const newTabMatch = trimmed.match(/^NEW_TAB[\s:]+(.+)$/i);
    if (newTabMatch) {
        const url = newTabMatch[1].trim();
        return { action: 'NEW_TAB', url };
    }

    // Handle PRESS_ENTER / PRESS_KEY
    if (/^PRESS_ENTER\b/i.test(trimmed)) {
        return { action: 'PRESS_ENTER' as any };
    }

    const navUrl = extractNavigateUrl(trimmed);
    if (navUrl) return { action: 'NAVIGATE', url: navUrl };

    // Handle SCROLL
    if (/^SCROLL[\s:]+(.+)$/i.test(trimmed)) {
        const dir = trimmed.match(/^SCROLL[\s:]+(.+)$/i)?.[1]?.trim() || 'down';
        return { action: 'SCROLL', value: dir };
    }

    const m = trimmed.match(/^(FIND|TYPE|CLICK|WAIT|SELECT|UPLOAD|HIGHLIGHT)[\s:]+(.+)$/i);
    if (!m) return null;
    const action = m[1].toUpperCase() as InternalStep['action'];
    const rest = (m[2] || '').trim();

    const idx = rest.indexOf(':');
    const target = (idx >= 0 ? rest.slice(0, idx) : rest).trim();
    const value = (idx >= 0 ? rest.slice(idx + 1) : '').trim();

    if (action === 'TYPE') {
        const selector = target?.split('->')[1] || target || 'AUTO';
        return { action, target: normalizeSelector(selector), value };
    }
    if (action === 'FIND') {
        const parts = target.split('->');
        const desc = parts[0]?.trim() || '';
        const selector = parts[1]?.trim() || '';
        return { action, target: selector ? normalizeSelector(selector) : '', value: desc || target };
    }
    if (action === 'SELECT') {
        const selector = target?.split('->')[1] || target || 'AUTO';
        return { action, target: normalizeSelector(selector), value };
    }
    if (action === 'WAIT') {
        const ms = /^\d+$/.test(target) ? target : /^\d+$/.test(value) ? value : '1000';
        return { action, value: ms };
    }
    // CLICK, HIGHLIGHT, UPLOAD
    const selector = target?.split('->')[1] || target || 'AUTO';
    return { action, target: normalizeSelector(selector), value };
}

// ── Step Executor ───────────────────────────────────────────────────
let lastSelector = '';
const foundSelectors: Record<string, string> = {};

async function execStep(step: InternalStep, stepIndex: number, maxSteps: number): Promise<void> {
    updateProgress(`Step ${stepIndex + 1}/${maxSteps}: ${step.action} ${step.value || step.url || step.target || ''}`, 'active');

    // NEW_TAB: Open a new browser tab with the given URL
    if ((step.action as string) === 'NEW_TAB' && step.url) {
        const url = normalizeUrl(step.url);
        if (!url) throw new Error(`Invalid URL: ${step.url}`);
        logger.info('Exec', `NEW_TAB → ${url}`);
        // Use chrome.tabs.create via background message
        const req: BusRequest = { id: createId(), type: 'NEW_TAB', payload: { url }, target: 'background' };
        await new Promise<void>((resolve) => {
            chrome.runtime.sendMessage(req, () => resolve());
        });
        // Wait for the new tab to load and become active
        await new Promise(r => setTimeout(r, 800));
        // Wait for content script to be ready in new tab
        for (let j = 0; j < 10; j++) {
            try {
                const pong = await sendToActive('PING_CONTENT', {});
                if ((pong as any)?.success) break;
            } catch { /* ignore */ }
            await new Promise(r => setTimeout(r, 150));
        }
        try {
            await sendToActive('PAGE_READY', { timeout: 5000 });
        } catch {
            logger.warn('Exec', 'PAGE_READY timeout (new tab)');
        }
        return;
    }

    if (step.action === 'NAVIGATE' && step.url) {
        const url = normalizeUrl(step.url);
        if (!url) throw new Error(`Invalid URL: ${step.url}`);
        logger.info('Exec', `NAVIGATE → ${url}`);
        await sendToActive('NAVIGATE', { url });
        // Wait for content script to reconnect
        for (let j = 0; j < 10; j++) {
            try {
                const pong = await sendToActive('PING_CONTENT', {});
                if ((pong as any)?.success) break;
            } catch { /* ignore */ }
            await new Promise(r => setTimeout(r, 150));
        }
        try {
            await sendToActive('PAGE_READY', { timeout: 5000 });
        } catch {
            logger.warn('Exec', 'PAGE_READY timeout');
        }
        return;
    }

    if (step.action === 'FIND' && step.value) {
        if (step.target) {
            lastSelector = normalizeSelector(step.target);
            const h = await sendToActive('HIGHLIGHT', { selector: lastSelector });
            logger.info('Exec', `FIND → using selector: ${lastSelector} (${h.success ? 'found' : 'not found'})`);
            if (step.value) foundSelectors[step.value] = lastSelector;
            await new Promise(r => setTimeout(r, 200));
            return;
        }
        let r: BusResponse<{ selector: string }> | undefined;
        for (let k = 0; k < 10; k++) {
            r = await sendToActive<{ selector: string }>('FIND', { description: step.value });
            if (r.success && r.data?.selector) break;
            // Progressive wait: 400, 500, 600...
            await new Promise(res => setTimeout(res, 400 + (k * 100)));
        }
        if (r?.success && r.data?.selector) {
            lastSelector = r.data.selector;
            await sendToActive('HIGHLIGHT', { selector: lastSelector });
            if (step.value) foundSelectors[step.value] = r.data.selector;
            logger.info('Exec', `FIND "${step.value}" → ${lastSelector}`);
        } else {
            throw new Error(`FIND failed: "${step.value}"`);
        }
        return;
    }

    if (step.action === 'TYPE') {
        const selector = normalizeSelector(step.target === 'AUTO' ? lastSelector : step.target || '');
        if (!selector) throw new Error('TYPE: no selector');
        logger.info('Exec', `TYPE "${step.value}" into ${selector}`);
        const r = await sendToActive('TYPE', { selector, text: step.value || '' });
        if (!r.success) throw new Error(r.error || 'TYPE failed');
        return;
    }

    if (step.action === 'CLICK') {
        const selector = normalizeSelector(step.target === 'AUTO' ? lastSelector : step.target || '');
        if (!selector) throw new Error('CLICK: no selector');
        logger.info('Exec', `CLICK ${selector}`);
        const r = await sendToActive('CLICK', { selector });
        if (!r.success) {
            await new Promise(r2 => setTimeout(r2, 500));
            const r2 = await sendToActive('CLICK', { selector });
            if (!r2.success) throw new Error(r2.error || 'CLICK failed');
        }
        await new Promise(r2 => setTimeout(r2, 300));
        return;
    }

    if (step.action === 'SELECT') {
        const selector = normalizeSelector(step.target === 'AUTO' ? lastSelector : step.target || '');
        if (!selector) throw new Error('SELECT: no selector');
        const r = await sendToActive('SELECT', { selector, value: step.value });
        if (!r.success) throw new Error(r.error || 'SELECT failed');
        return;
    }

    if (step.action === 'SCROLL') {
        const dir = (step.value || 'down').toLowerCase();
        logger.info('Exec', `SCROLL ${dir}`);
        await sendToActive('SCROLL', { direction: dir });
        await new Promise(r => setTimeout(r, 500));
        return;
    }

    // PRESS_ENTER: press Enter key on the active/last element
    if ((step.action as string) === 'PRESS_ENTER') {
        logger.info('Exec', 'PRESS_ENTER');
        await sendToActive('PRESS_KEY', { key: 'Enter', selector: lastSelector || undefined });
        await new Promise(r => setTimeout(r, 500));
        // Quick wait for page to settle after form submission / search
        try {
            await sendToActive('PAGE_READY', { timeout: 3000 });
        } catch {
            logger.warn('Exec', 'PAGE_READY timeout after PRESS_ENTER');
        }
        return;
    }

    if (step.action === 'WAIT' && step.value) {
        const ms = Math.min(parseInt(step.value || '500'), 1000);
        await new Promise(r => setTimeout(r, ms));
        return;
    }
}

// ── Well-Known Sites Map ────────────────────────────────────────────
const WELL_KNOWN_SITES: Record<string, string> = {
    // AI / Chat
    'chatgpt': 'https://chatgpt.com',
    'chat gpt': 'https://chatgpt.com',
    'openai': 'https://chatgpt.com',
    'claude': 'https://claude.ai',
    'gemini': 'https://gemini.google.com',
    'bard': 'https://gemini.google.com',
    'perplexity': 'https://www.perplexity.ai',
    'copilot': 'https://copilot.microsoft.com',
    'hugging face': 'https://huggingface.co',
    'huggingface': 'https://huggingface.co',
    // Social
    'twitter': 'https://x.com',
    'x': 'https://x.com',
    'facebook': 'https://www.facebook.com',
    'instagram': 'https://www.instagram.com',
    'linkedin': 'https://www.linkedin.com',
    'reddit': 'https://www.reddit.com',
    'tiktok': 'https://www.tiktok.com',
    'pinterest': 'https://www.pinterest.com',
    'discord': 'https://discord.com/app',
    'whatsapp': 'https://web.whatsapp.com',
    'telegram': 'https://web.telegram.org',
    // Media
    'youtube': 'https://www.youtube.com',
    'netflix': 'https://www.netflix.com',
    'spotify': 'https://open.spotify.com',
    'twitch': 'https://www.twitch.tv',
    // Productivity
    'gmail': 'https://mail.google.com',
    'google mail': 'https://mail.google.com',
    'outlook': 'https://outlook.live.com',
    'google drive': 'https://drive.google.com',
    'google docs': 'https://docs.google.com',
    'google sheets': 'https://sheets.google.com',
    'google slides': 'https://slides.google.com',
    'google calendar': 'https://calendar.google.com',
    'google maps': 'https://maps.google.com',
    'notion': 'https://www.notion.so',
    'trello': 'https://trello.com',
    'slack': 'https://app.slack.com',
    // Dev
    'github': 'https://github.com',
    'gitlab': 'https://gitlab.com',
    'stackoverflow': 'https://stackoverflow.com',
    'stack overflow': 'https://stackoverflow.com',
    'codepen': 'https://codepen.io',
    'replit': 'https://replit.com',
    'vercel': 'https://vercel.com',
    'netlify': 'https://app.netlify.com',
    // Shopping
    'amazon': 'https://www.amazon.com',
    'amazon india': 'https://www.amazon.in',
    'amazon.in': 'https://www.amazon.in',
    'flipkart': 'https://www.flipkart.com',
    'ebay': 'https://www.ebay.com',
    // Search
    'google': 'https://www.google.com',
    'bing': 'https://www.bing.com',
    'duckduckgo': 'https://duckduckgo.com',
    // Reference
    'wikipedia': 'https://en.wikipedia.org',
    'wiki': 'https://en.wikipedia.org',
    // News
    'cnn': 'https://www.cnn.com',
    'bbc': 'https://www.bbc.com',
    'nytimes': 'https://www.nytimes.com',
    'hackernews': 'https://news.ycombinator.com',
    'hacker news': 'https://news.ycombinator.com',
    // Travel
    'makemytrip': 'https://www.makemytrip.com',
    'make my trip': 'https://www.makemytrip.com',
    'goibibo': 'https://www.goibibo.com',
    'cleartrip': 'https://www.cleartrip.com',
    'irctc': 'https://www.irctc.co.in',
    'booking': 'https://www.booking.com',
    'booking.com': 'https://www.booking.com',
    'airbnb': 'https://www.airbnb.com',
    'expedia': 'https://www.expedia.com',
    'skyscanner': 'https://www.skyscanner.com',
    'kayak': 'https://www.kayak.com',
    // Food
    'zomato': 'https://www.zomato.com',
    'swiggy': 'https://www.swiggy.com',
    'uber eats': 'https://www.ubereats.com',
    // Finance
    'zerodha': 'https://kite.zerodha.com',
    'groww': 'https://groww.in',
    // Misc
    'canva': 'https://www.canva.com',
    'figma': 'https://www.figma.com',
    'medium': 'https://medium.com',
};

/**
 * Resolve a user intent ("open chatgpt", "go to youtube") into a direct URL.
 * Returns null if the site name can't be resolved.
 */
function resolveUrlFromTask(task: string): string | null {
    const lc = task.toLowerCase().trim();

    // Strip common prefixes to get the site name
    const stripped = lc
        .replace(/^(open|go to|navigate to|visit|launch|start|load|take me to|bring up|show me|head to|pull up)\s+/i, '')
        .replace(/\s+(for me|please|now|page|site|website|app|application)$/i, '')
        .trim();

    // 1. Exact match in WELL_KNOWN_SITES
    if (WELL_KNOWN_SITES[stripped]) {
        return WELL_KNOWN_SITES[stripped];
    }

    // 2. Fuzzy match: check if any known site name is contained in the stripped task
    for (const [name, url] of Object.entries(WELL_KNOWN_SITES)) {
        if (stripped === name || stripped.includes(name)) {
            return url;
        }
    }

    // 3. Does it look like a domain? (e.g., "open example.com")
    const domainMatch = stripped.match(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(\/.*)?$/i);
    if (domainMatch) {
        return `https://${stripped}`;
    }

    return null;
}

// ── Compound Task Parser ───────────────────────────────────────
/**
 * Split a compound task into sub-tasks.
 * e.g. "open makemytrip and search for flights from hyderabad to vijayawada"
 * → ["open makemytrip", "search for flights from hyderabad to vijayawada"]
 */
function splitCompoundTask(task: string): string[] {
    const parts = task.split(/\s+(?:and then|then|after that|afterwards|next|and)\s+/i);
    return parts.map(p => p.trim()).filter(p => p.length > 2);
}

/**
 * Generic sub-task planner — NO hardcoded selectors.
 * Uses only FIND by natural language description.
 */
function planSubTask(subTask: string): InternalStep[] {
    const lc = subTask.toLowerCase().trim();
    const steps: InternalStep[] = [];

    // "search for X" / "search X"
    const searchMatch = lc.match(/^search\s+(?:for\s+)?(.+)$/i);
    if (searchMatch) {
        const query = searchMatch[1].trim();
        steps.push({ action: 'FIND', value: 'search box' });
        steps.push({ action: 'TYPE', target: 'AUTO', value: query });
        steps.push({ action: 'PRESS_ENTER' as any });
        steps.push({ action: 'WAIT', value: '800' });
        return steps;
    }

    // "click on X" / "click X" / "click the X"
    const clickMatch = lc.match(/^click\s+(?:on\s+)?(?:the\s+)?(.+)$/i);
    if (clickMatch) {
        steps.push({ action: 'FIND', value: clickMatch[1].trim() });
        steps.push({ action: 'CLICK', target: 'AUTO' });
        steps.push({ action: 'WAIT', value: '500' });
        return steps;
    }

    // "type X" / "enter X" / "write X"
    const typeMatch = lc.match(/^(?:type|enter|write|input)\s+(.+)$/i);
    if (typeMatch) {
        steps.push({ action: 'TYPE', target: 'AUTO', value: typeMatch[1].trim() });
        return steps;
    }

    // "scroll down" / "scroll up"
    if (/^scroll\s+(up|down)/i.test(lc)) {
        steps.push({ action: 'SCROLL', value: lc.includes('up') ? 'up' : 'down' });
        return steps;
    }

    // "wait" / "wait X seconds"
    const waitMatch = lc.match(/^wait\s+(?:(\d+)\s*(?:seconds?|s)?)?/i);
    if (waitMatch) {
        steps.push({ action: 'WAIT', value: String(Math.min(parseInt(waitMatch[1] || '1') * 1000, 1000)) });
        return steps;
    }

    // "press enter"
    if (/^press\s+enter/i.test(lc)) {
        steps.push({ action: 'PRESS_ENTER' as any });
        return steps;
    }

    // "select X" / "choose X"
    const selectMatch = lc.match(/^(?:select|choose|pick)\s+(.+)$/i);
    if (selectMatch) {
        steps.push({ action: 'FIND', value: selectMatch[1].trim() });
        steps.push({ action: 'CLICK', target: 'AUTO' });
        steps.push({ action: 'WAIT', value: '500' });
        return steps;
    }

    // Fallback: try to find and click
    steps.push({ action: 'FIND', value: subTask });
    steps.push({ action: 'CLICK', target: 'AUTO' });
    return steps;
}

// ── Heuristic Planner (Generic, No Hardcoded Selectors) ─────────────
function heuristicPlan(task: string): InternalStep[] {
    const lc = task.toLowerCase();
    const steps: InternalStep[] = [];

    // 1. Direct URL in the task ("go to https://example.com")
    const urlMatch = task.match(/https?:\/\/\S+/i);
    if (urlMatch) {
        steps.push({ action: 'NEW_TAB', url: urlMatch[0] });
        return steps;
    }

    // 2. Split compound tasks ("open X and do Y and do Z")
    const subTasks = splitCompoundTask(task);

    if (subTasks.length > 1) {
        logger.info('Exec', `Compound task: ${subTasks.length} sub-tasks`);
        let isFirstNavDone = false;

        for (const sub of subTasks) {
            const subLc = sub.toLowerCase();
            const isNav = /^(open|go to|navigate to|visit|launch)\b/i.test(subLc);
            const resolvedUrl = resolveUrlFromTask(sub);

            if (isNav && resolvedUrl && !isFirstNavDone) {
                steps.push({ action: 'NEW_TAB', url: resolvedUrl });
                steps.push({ action: 'WAIT', value: '800' });
                isFirstNavDone = true;
            } else if (!isNav || !resolvedUrl) {
                // Make sure we have a page open first
                if (!isFirstNavDone) {
                    // Try resolving the full task for a site name
                    const fullUrl = resolveUrlFromTask(task);
                    if (fullUrl) {
                        steps.push({ action: 'NEW_TAB', url: fullUrl });
                        steps.push({ action: 'WAIT', value: '800' });
                        isFirstNavDone = true;
                    }
                }
                const subSteps = planSubTask(sub);
                steps.push(...subSteps);
            } else {
                if (resolvedUrl) {
                    steps.push({ action: 'NAVIGATE', url: resolvedUrl });
                    steps.push({ action: 'WAIT', value: '800' });
                }
            }
        }
        return steps;
    }

    // 3. "open X" / "go to X" → Resolve to direct URL
    const isOpenIntent = /^(open|go to|navigate to|visit|launch|start|load|take me to|bring up|show me|head to|pull up)\b/i.test(lc);
    if (isOpenIntent) {
        const resolvedUrl = resolveUrlFromTask(task);
        if (resolvedUrl) {
            logger.info('Exec', `Resolved "${task}" → ${resolvedUrl}`);
            steps.push({ action: 'NEW_TAB', url: resolvedUrl });
            return steps;
        }
    }

    // 4. Try to resolve site name without explicit "open" prefix
    const resolvedUrl = resolveUrlFromTask(task);
    if (resolvedUrl) {
        logger.info('Exec', `Resolved "${task}" → ${resolvedUrl}`);
        steps.push({ action: 'NEW_TAB', url: resolvedUrl });
        return steps;
    }

    // 5. Generic fallback: Google search
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(task)}`;
    logger.info('Exec', `No direct match, searching Google: ${task}`);
    steps.push({ action: 'NEW_TAB', url: searchUrl });
    return steps;
}

// ── Initial Setup ──────────────────────────────────────────────────
(async () => {
    const uiState = await loadUIState();
    if (uiState.theme === 'light') {
        document.documentElement.classList.add('light-mode');
    }
})();

// Settings Toggle
const settingsBtn = $<HTMLButtonElement>('btn-settings-toggle');
if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        settings.toggle();
    });
}

// Close settings
const settingsClose = document.querySelector('.settings-close');
if (settingsClose) {
    settingsClose.addEventListener('click', () => settings.toggle(false));
}

// Enter to send
taskInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        $<HTMLButtonElement>('btn-run-task')?.click();
    }
});

// ── Main Task Runner ────────────────────────────────────────────────
$<HTMLButtonElement>('btn-stop')?.addEventListener('click', () => {
    stopRequested = true;
    updateProgress('Stopping...', 'idle');
});

$<HTMLButtonElement>('btn-run-task')?.addEventListener('click', async () => {
    const task = getTask();
    if (!task || isRunning) return;

    // Log to chat
    chat.appendMessage(createChatMessage('user', task));
    if (taskInput) taskInput.value = '';

    const startTime = Date.now();
    const cfg = await loadLlmConfig();
    const agentCfg = await loadAgentLoopConfig();
    setRunning(true);
    clearStreamOutput();
    clearActionVisualizer();
    lastSelector = '';

    // Get current domain
    const currentTab = await chrome.tabs.query({ active: true, currentWindow: true });
    const currentUrl = currentTab[0]?.url || '';
    const domain = (() => {
        try { return new URL(currentUrl.startsWith('http') ? currentUrl : 'https://example.com').hostname; }
        catch { return 'example.com'; }
    })();

    logger.info('Agent', `Starting task: "${task}"`, { mode: cfg.mode, provider: cfg.provider, domain });

    try {
        // ── TASK CLASSIFICATION ──────────────────────────────────────
        if (cfg.mode === 'llm') {
            try {
                updateProgress('🔍 Classifying task...', 'active');
                const { classifyTask } = await import('./shared/taskClassifier.js');
                const classified = await classifyTask(task);
                logger.info('Agent', `Task classified: ${classified.type}`, { intent: classified.extractedIntent });

                // Route to specific workflows
                if (classified.type === 'form_filling') {
                    await runFormFillingWorkflow(task, startTime);
                    return;
                }
                if (classified.type === 'summarization') {
                    await runSummarizationWorkflow(startTime);
                    return;
                }
                if (classified.type === 'data_extraction') {
                    await runDataExtractionWorkflow(task, currentUrl, startTime);
                    return;
                }
            } catch (error) {
                logger.warn('Agent', 'Task classification failed, using general automation', { error: String(error) });
            }
        }

        // ── AGENT LOOP MODE (default for LLM mode) ────────────────────
        // The agent loop is the primary execution mode for LLM.
        // It observes the page, asks the LLM what to do next, executes, and repeats.
        if (cfg.mode === 'llm') {
            // Use agent loop config for max iterations, default to 20
            const loopCfg = agentCfg.enabled ? agentCfg : { enabled: true, maxIterations: agentCfg.maxIterations || 20 };
            await runAgentLoop(task, domain, cfg, loopCfg, startTime);
            return;
        }


        // ── HEURISTIC MODE (no LLM) ──────────────────────────────────
        let steps: InternalStep[] = [];
        let usedHistory = false;

        // Check memory first
        try {
            const history = await loadTaskHistory(domain);
            const similar = await findSimilarTasks(task, domain, history, 0.8, 3);
            if (similar.length > 0 && similar[0].confidence >= 0.8) {
                logger.info('Memory', `Reusing pattern: "${similar[0].taskDescription}" (confidence: ${similar[0].confidence.toFixed(2)})`);
                updateProgress(`Using cached pattern (${similar[0].successCount} successes)...`, 'active');
                steps = similar[0].steps.map(s => ({ ...s }));
                usedHistory = true;
            }
        } catch { /* ignore */ }

        // Heuristic fallback
        if (steps.length === 0) {
            logger.info('Agent', 'Using heuristic planner');
            steps = heuristicPlan(task);
        }

        // Execute steps
        updateProgress(`Executing ${steps.length} steps...`, 'active');
        for (let i = 0; i < steps.length; i++) {
            if (stopRequested) {
                logger.info('Agent', 'Stopped by user');
                updateProgress('Stopped', 'idle');
                break;
            }
            const s = steps[i];

            // Step retry logic: try each step up to 3 times
            let stepSuccess = false;
            let lastError: any = null;

            for (let retry = 0; retry < 3; retry++) {
                if (stopRequested) break;

                addActionStep(s, i, 'running');
                if (retry > 0) {
                    logger.info('Exec', `Retrying step ${i + 1} (attempt ${retry + 1}/3)...`);
                    updateProgress(`Retrying step ${i + 1} (${retry + 1}/3)...`, 'active');
                }

                try {
                    await execStep(s, i, steps.length);
                    addActionStep(s, i, 'success');
                    stepSuccess = true;
                    break;
                } catch (e) {
                    lastError = e;
                    logger.warn('Exec', `Step ${i + 1} attempt ${retry + 1} failed: ${e}`);
                    addActionStep(s, i, 'failed');
                    // Wait a bit before retry, longer if it's multiple failures
                    await new Promise(r => setTimeout(r, 1000 + (retry * 500)));
                }
            }

            if (!stepSuccess) {
                logger.error('Exec', `Step ${i + 1} permanently failed after 3 attempts. Stopping.`);
                throw new Error(`Failed at step ${i + 1}: ${lastError}`);
            }
        }

        // Save to history
        const executionTime = Date.now() - startTime;
        if (!usedHistory) {
            try {
                const taskSteps: TaskStep[] = steps.map(s => ({
                    action: s.action, target: s.target, value: s.value, url: s.url,
                }));
                await saveTaskHistory(task, domain, taskSteps, executionTime, foundSelectors, true);
                logger.info('Memory', 'Saved to task history');
            } catch { /* ignore */ }
        }

        updateProgress(`✅ Done in ${(executionTime / 1000).toFixed(1)}s`, 'success');
        logger.info('Agent', `Task completed in ${executionTime}ms`);

    } catch (e) {
        logger.error('Agent', `Task failed: ${e}`);
        updateProgress(`❌ Error: ${String(e).slice(0, 80)}`, 'error');
    } finally {
        setRunning(false);
    }
});

// ── Agent Loop (Observe → Think → Act → Verify) ────────────────────
async function runAgentLoop(
    task: string,
    domain: string,
    cfg: Awaited<ReturnType<typeof loadLlmConfig>>,
    agentCfg: Awaited<ReturnType<typeof loadAgentLoopConfig>>,
    startTime: number
) {
    const maxIter = Math.max(1, Math.min(200, agentCfg.maxIterations || 20));
    const recent: (InternalStep & { ok?: boolean; error?: string })[] = [];
    let consecutiveFailures = 0;
    let consecutiveWaits = 0;

    // Phase 1: Planning
    updateProgress('🧠 Phase 1: Planning approach...', 'active');
    const guidance = await planSiteApproach(task);
    if (guidance.startUrl) {
        logger.info('Agent', `Planned start URL: ${guidance.startUrl}`);
    }

    // Build memory context
    const memory = await buildMemoryContext(task, domain);
    if (memory) logger.info('Memory', 'Injecting past experience into prompts');

    // Phase 2: Execution
    updateProgress('⚙️ Phase 2: Executing...', 'active');
    let navigatedOnce = false;

    try {
        for (let i = 0; i < maxIter; i++) {
            if (stopRequested) {
                logger.info('Agent', 'Stopped by user');
                updateProgress('Stopped', 'idle');
                break;
            }

            // OBSERVE: Get page snapshot
            const snap = await sendToActive('SNAPSHOT', {});
            const snapshotData = (snap as any)?.data || { url: '', title: '', elements: [] };
            const optimized = optimizeSnapshot(snapshotData);

            let step: InternalStep | null = null;

            // First iteration: use planned URL if available
            if (i === 0 && guidance.startUrl?.startsWith('http')) {
                step = { action: 'NEW_TAB' as any, url: guidance.startUrl };
            } else {
                // THINK: Ask LLM for next action
                const prompt = createNextActionPrompt({
                    snapshot: optimized,
                    task,
                    recentSteps: recent.slice(-8),
                    siteApproach: guidance.approach,
                    memory,
                });

                const onToken = (token: { text: string; done: boolean }) => {
                    if (token.text) showStreamOutput(token.text);
                };

                const text = await planWithLLM(prompt, onToken);
                clearStreamOutput();
                showStreamOutput(text);

                const firstLine = (text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)[0] || '';
                step = parseLineToStep(firstLine);
            }

            if (!step) {
                recent.push({ action: 'ERROR', ok: false, error: 'No parseable action' });
                logger.warn('Agent', 'LLM returned no parseable action');
                continue;
            }

            // DONE check
            if (step.action === 'DONE') {
                updateProgress('✅ Task complete!', 'success');
                logger.info('Agent', 'LLM reported DONE');
                break;
            }

            // Navigation guard: warn but don't block (complex tasks may need multiple navigations)
            if ((step.action === 'NAVIGATE' || (step.action as string) === 'NEW_TAB') && navigatedOnce) {
                logger.info('Agent', `Additional navigation to ${step.url}`);
            }
            if (step.action === 'NAVIGATE' || (step.action as string) === 'NEW_TAB') navigatedOnce = true;

            // ACT: Execute with retry
            addActionStep(step, i, 'running');
            let succeeded = false;
            for (let retry = 0; retry < 3 && !succeeded; retry++) {
                try {
                    if (retry > 0) {
                        await new Promise(r => setTimeout(r, Math.pow(2, retry - 1) * 500));
                    }
                    await execStep(step, i, maxIter);
                    succeeded = true;
                    recent.push({ ...step, ok: true });
                    consecutiveFailures = 0;
                    if (step.action === 'WAIT') consecutiveWaits++;
                    else consecutiveWaits = 0;
                } catch (e) {
                    if (retry === 2) {
                        recent.push({ ...step, ok: false, error: String(e) });
                        consecutiveFailures++;
                        logger.error('Exec', `Step failed after retries: ${e}`);
                    }
                }
            }

            addActionStep(step, i, succeeded ? 'success' : 'failed');

            // VERIFY: Check for stuck loops
            if (consecutiveFailures >= 5) {
                logger.error('Agent', 'Aborting: 5+ consecutive failures');
                updateProgress('❌ Too many failures', 'error');
                break;
            }
            if (consecutiveWaits >= 6) {
                logger.error('Agent', 'Aborting: stuck in wait loop');
                updateProgress('❌ Agent stuck', 'error');
                break;
            }
        }
    } finally {
        const executionTime = Date.now() - startTime;
        setRunning(false);
        logger.info('Agent', `Agent loop finished in ${executionTime}ms`);

        // Save to history
        try {
            const taskSteps: TaskStep[] = recent.filter(s => s.ok).map(s => ({
                action: s.action, target: s.target, value: s.value, url: s.url,
            }));
            if (taskSteps.length > 0) {
                await saveTaskHistory(task, domain, taskSteps, executionTime, foundSelectors, true);
            }
        } catch { /* ignore */ }
    }
}

// ── Workflow Runners ────────────────────────────────────────────────
async function runFormFillingWorkflow(task: string, startTime: number) {
    try {
        updateProgress('📝 Detecting form fields...', 'active');
        const { detectFormFields, generateFormInputHTML, collectFormData, fillFormWithData, extractFormDataFromPrompt } =
            await import('./workflows/formFilling.js');

        const snap = await sendToActive('SNAPSHOT', {});
        const snapshotData = (snap as any)?.data || { elements: [] };
        const form = detectFormFields(snapshotData);

        if (form.fields.length === 0) {
            updateProgress('❌ No form fields found', 'error');
            return;
        }

        const extractedData = await extractFormDataFromPrompt(task, form);
        const matchedFields = form.fields.filter((f: any) => extractedData[f.selector]).length;

        updateProgress(`📋 Found ${form.fields.length} fields (${matchedFields} auto-filled)`, 'active');

        const dialogContainer = $<HTMLDivElement>('form-dialog-container');
        const dialogContent = $<HTMLDivElement>('form-dialog-content');

        if (dialogContainer && dialogContent) {
            dialogContent.innerHTML = generateFormInputHTML(form, extractedData);
            dialogContainer.style.display = 'block';

            await new Promise<void>((resolve) => {
                $<HTMLButtonElement>('form-submit-data')?.addEventListener('click', async () => {
                    const data = collectFormData(form);
                    if (data) {
                        dialogContainer.style.display = 'none';
                        updateProgress('✍️ Filling form...', 'active');
                        await fillFormWithData(form, data, (msg: unknown) => logger.info('Form', JSON.stringify(msg)));
                        updateProgress('✅ Form filled!', 'success');
                        resolve();
                    }
                });
                $<HTMLButtonElement>('form-cancel-data')?.addEventListener('click', () => {
                    dialogContainer.style.display = 'none';
                    updateProgress('Cancelled', 'idle');
                    resolve();
                });
            });
        }
    } catch (error) {
        logger.error('Form', `Form filling failed: ${error}`);
        updateProgress('❌ Form filling failed', 'error');
    } finally {
        setRunning(false);
    }
}

async function runSummarizationWorkflow(startTime: number) {
    try {
        updateProgress('📄 Extracting content...', 'active');
        const { executeSummarizationWorkflow, generateSummaryHTML } = await import('./workflows/summarization.js');
        const summary = await executeSummarizationWorkflow((msg: unknown) => logger.info('Summary', JSON.stringify(msg)));

        const resultsContainer = $<HTMLDivElement>('results-container');
        if (resultsContainer) {
            resultsContainer.innerHTML = generateSummaryHTML(summary);
            $<HTMLButtonElement>('copy-summary')?.addEventListener('click', () => {
                navigator.clipboard.writeText(summary.content);
            });
        }
        updateProgress('✅ Summary generated!', 'success');
    } catch (error) {
        logger.error('Summary', `Summarization failed: ${error}`);
        updateProgress('❌ Summarization failed', 'error');
    } finally {
        setRunning(false);
    }
}

async function runDataExtractionWorkflow(task: string, currentUrl: string, startTime: number) {
    try {
        updateProgress('📊 Identifying data targets...', 'active');
        const { executeDataExtractionWorkflow, generateExtractionHTML, dataToCSV } = await import('./workflows/dataExtraction.js');

        const snap = await sendToActive('SNAPSHOT', {});
        const snapshotData = (snap as any)?.data || { elements: [] };
        const data = await executeDataExtractionWorkflow(task, snapshotData, (msg: unknown) => logger.info('Extract', JSON.stringify(msg)));

        const resultsContainer = $<HTMLDivElement>('results-container');
        if (resultsContainer) {
            resultsContainer.innerHTML = generateExtractionHTML(data, []);
            $<HTMLButtonElement>('copy-extraction-json')?.addEventListener('click', () => {
                navigator.clipboard.writeText(JSON.stringify(data.items, null, 2));
            });
            $<HTMLButtonElement>('copy-extraction-csv')?.addEventListener('click', () => {
                navigator.clipboard.writeText(dataToCSV(data));
            });
        }
        updateProgress(`✅ Extracted ${data.count} items!`, 'success');
    } catch (error) {
        logger.error('Extract', `Data extraction failed: ${error}`);
        updateProgress('❌ Extraction failed', 'error');
    } finally {
        setRunning(false);
    }
}

// ── Manual Console Controls ─────────────────────────────────────────
$<HTMLButtonElement>('btn-analyze')?.addEventListener('click', async () => {
    const r = await sendToActive<any>('ANALYZE_PAGE');
    logger.info('Console', 'Analyze', r);
    if (r.success && r.data) {
        const d = r.data;
        const html = `
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                <div class="stat-box" style="background: var(--bg-tertiary); padding: 8px; border-radius: 4px;">
                    <div style="font-size: 10px; color: var(--text-muted)">Buttons</div>
                    <div style="font-size: 16px; font-weight: 600; color: var(--accent-primary)">${d.stats.buttons}</div>
                </div>
                <div class="stat-box" style="background: var(--bg-tertiary); padding: 8px; border-radius: 4px;">
                    <div style="font-size: 10px; color: var(--text-muted)">Inputs</div>
                    <div style="font-size: 16px; font-weight: 600; color: var(--accent-secondary)">${d.stats.inputs}</div>
                </div>
                <div class="stat-box" style="background: var(--bg-tertiary); padding: 8px; border-radius: 4px;">
                    <div style="font-size: 10px; color: var(--text-muted)">Links</div>
                    <div style="font-size: 16px; font-weight: 600; color: var(--info)">${d.stats.links}</div>
                </div>
                <div class="stat-box" style="background: var(--bg-tertiary); padding: 8px; border-radius: 4px;">
                    <div style="font-size: 10px; color: var(--text-muted)">H1</div>
                    <div style="font-size: 11px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${d.topHeading}">${d.topHeading}</div>
                </div>
            </div>
            <div style="margin-top: 8px; font-size: 11px; color: var(--text-muted)">
                Title: <span style="color: var(--text-secondary)">${d.title}</span><br/>
                URL: <span style="color: var(--text-secondary); word-break: break-all;">${d.url}</span>
            </div>
        `;
        showResult('Page Analysis', html);
    }
});

async function pulseButton(id: string, success: boolean) {
    const btn = $<HTMLButtonElement>(id);
    if (!btn) return;
    const originalText = btn.textContent;
    btn.textContent = success ? '✓ Done' : '✗ Failed';
    btn.classList.add(success ? 'success' : 'error');
    setTimeout(() => {
        btn.textContent = originalText;
        btn.classList.remove('success', 'error');
    }, 2000);
}

$<HTMLButtonElement>('btn-highlight')?.addEventListener('click', async () => {
    const r = await sendToActive('HIGHLIGHT', { selector: selInput() });
    logger.info('Console', 'Highlight', r);
    pulseButton('btn-highlight', r.success);
});

$<HTMLButtonElement>('btn-find')?.addEventListener('click', async () => {
    const desc = descInput();
    const r = await sendToActive<{ selector: string }>('FIND', { description: desc });
    logger.info('Console', 'Find', r);
    if (r.success && r.data?.selector) {
        ($<HTMLInputElement>('sel'))!.value = r.data.selector;
        await sendToActive('HIGHLIGHT', { selector: r.data.selector });
        pulseButton('btn-find', true);
    } else {
        pulseButton('btn-find', false);
    }
});

$<HTMLButtonElement>('btn-click')?.addEventListener('click', async () => {
    const r = await sendToActive('CLICK', { selector: selInput() });
    logger.info('Console', 'Click', r);
    pulseButton('btn-click', r.success);
});

$<HTMLButtonElement>('btn-type')?.addEventListener('click', async () => {
    const r = await sendToActive('TYPE', { selector: selInput(), text: textInput() });
    logger.info('Console', 'Type', r);
    pulseButton('btn-type', r.success);
});

$<HTMLButtonElement>('btn-wait')?.addEventListener('click', async () => {
    const r = await sendToActive('WAIT', { selector: selInput(), timeout: 5000 });
    logger.info('Console', 'Wait', r);
    pulseButton('btn-wait', r.success);
});

$<HTMLButtonElement>('btn-scroll-up')?.addEventListener('click', async () => {
    const r = await sendToActive('SCROLL', { direction: 'up' });
    logger.info('Console', 'Scroll Up', r);
    pulseButton('btn-scroll-up', r.success);
});

$<HTMLButtonElement>('btn-scroll-down')?.addEventListener('click', async () => {
    const r = await sendToActive('SCROLL', { direction: 'down' });
    logger.info('Console', 'Scroll Down', r);
    pulseButton('btn-scroll-down', r.success);
});

$<HTMLButtonElement>('btn-refresh')?.addEventListener('click', async () => {
    const r = await sendToActive('NAVIGATE', { url: 'javascript:location.reload()' });
    logger.info('Console', 'Refresh', 'Page reload triggered');
    pulseButton('btn-refresh', r.success);
});

// ── Provider Settings ───────────────────────────────────────────────

async function updateProviderUI(provider: LlmProvider, resetDefaults = false) {
    const defaults = DEFAULT_PROVIDERS[provider];

    // Reset to defaults if requested
    if (resetDefaults && defaults) {
        const urlInput = $<HTMLInputElement>('llm-url');
        const modelInput = $<HTMLInputElement>('llm-model');
        if (urlInput) urlInput.value = defaults.baseUrl;
        if (modelInput) modelInput.value = defaults.model;
    }

    const keyInput = $<HTMLInputElement>('llm-key');
    const statusEl = $<HTMLSpanElement>('key-status');
    if (!keyInput || !statusEl) return;

    if (provider === 'ollama') {
        keyInput.value = '';
        keyInput.placeholder = 'Not required for Ollama';
        keyInput.disabled = true;
        statusEl.style.display = 'inline-flex';
        statusEl.className = 'key-status valid';
        statusEl.textContent = '✓ Ready';
    } else {
        keyInput.disabled = false;
        // Check if key is already saved for this provider
        const key = await loadApiKey(provider);
        if (key) {
            keyInput.value = '';
            keyInput.placeholder = '●●●●●●●● (saved securely)';
            statusEl.style.display = 'inline-flex';
            statusEl.className = 'key-status valid';
            statusEl.textContent = '✓ Stored';
        } else {
            keyInput.value = '';
            keyInput.placeholder = 'Enter your API key';
            statusEl.style.display = 'none';
        }
    }
}

// Auto-fill URL/model when provider changes
$<HTMLSelectElement>('llm-provider')?.addEventListener('change', async (e) => {
    const provider = (e.target as HTMLSelectElement).value as LlmProvider;
    await updateProviderUI(provider, true);
});

// Save settings
$<HTMLButtonElement>('save-llm')?.addEventListener('click', async () => {
    const mode = ($<HTMLSelectElement>('llm-mode'))!.value as 'heuristic' | 'llm';
    const provider = ($<HTMLSelectElement>('llm-provider'))!.value as LlmProvider;
    const baseUrl = ($<HTMLInputElement>('llm-url'))!.value.trim();
    const apiKey = ($<HTMLInputElement>('llm-key'))!.value.trim();
    const model = ($<HTMLInputElement>('llm-model'))!.value.trim();
    const detectionStrategy = ($<HTMLSelectElement>('detection-strategy'))!.value as any;
    const useVisionFallback = ($<HTMLInputElement>('use-vision-fallback'))!.checked;

    // Save API key encrypted (only if provided and not Ollama)
    if (apiKey && provider !== 'ollama') {
        await saveApiKey(provider, apiKey);
        await updateProviderUI(provider, false); // Refresh UI state
    }

    await saveLlmConfig({ mode, provider, baseUrl, model, detectionStrategy, useVisionFallback });

    const enabled = ($<HTMLInputElement>('agent-loop'))!.checked;
    const maxIterations = parseInt(($<HTMLInputElement>('agent-max'))!.value || '20', 10);
    await saveAgentLoopConfig({
        enabled,
        maxIterations: Number.isFinite(maxIterations) ? maxIterations : 20,
    });

    logger.info('Settings', 'Configuration saved', { mode, provider, model, detectionStrategy });
    updateProgress('✅ Settings saved', 'success');
    setTimeout(() => updateProgress('Ready', 'idle'), 2000);
});

// Validate key
$<HTMLButtonElement>('validate-key')?.addEventListener('click', async () => {
    const statusEl = $<HTMLSpanElement>('key-status');
    if (!statusEl) return;

    statusEl.style.display = 'inline-flex';
    statusEl.className = 'key-status checking';
    statusEl.textContent = '⏳ Checking...';

    const provider = ($<HTMLSelectElement>('llm-provider'))!.value;
    const baseUrl = ($<HTMLInputElement>('llm-url'))!.value.trim();
    let apiKey = ($<HTMLInputElement>('llm-key'))!.value.trim();

    // If no key in input, try loaded key
    if (!apiKey) apiKey = await loadApiKey(provider);

    const result = await validateApiKey(provider, apiKey, baseUrl);

    if (result.valid) {
        statusEl.className = 'key-status valid';
        statusEl.textContent = '✓ Valid';
    } else {
        statusEl.className = 'key-status invalid';
        statusEl.textContent = `✗ ${result.error || 'Invalid'}`;
    }
});

// ── Load saved settings ─────────────────────────────────────────────
(async () => {
    const cfg = await loadLlmConfig();
    const providerDef = cfg.provider || 'openrouter';

    const provSelect = $<HTMLSelectElement>('llm-provider');
    const urlInput = $<HTMLInputElement>('llm-url');
    const modelInput = $<HTMLInputElement>('llm-model');
    const modeSelect = $<HTMLSelectElement>('llm-mode');
    const stratSelect = $<HTMLSelectElement>('detection-strategy');
    const visionCheck = $<HTMLInputElement>('use-vision-fallback');

    if (modeSelect) modeSelect.value = cfg.mode;
    if (provSelect) provSelect.value = providerDef;
    if (urlInput) urlInput.value = cfg.baseUrl || DEFAULT_PROVIDERS[providerDef].baseUrl;
    if (modelInput) modelInput.value = cfg.model || DEFAULT_PROVIDERS[providerDef].model;
    if (stratSelect) stratSelect.value = cfg.detectionStrategy || 'dom';
    if (visionCheck) visionCheck.checked = !!cfg.useVisionFallback;

    // Update UI state based on provider (key input, etc.)
    await updateProviderUI(providerDef, false);

    const agent = await loadAgentLoopConfig();
    ($<HTMLInputElement>('agent-loop'))!.checked = !!agent.enabled;
    ($<HTMLInputElement>('agent-max'))!.value = String(agent.maxIterations ?? 20);
})();

// ── History Management ──────────────────────────────────────────────
async function refreshHistoryStats() {
    try {
        const stats = await getHistoryStats();
        const el = $<HTMLDivElement>('history-stats');
        if (el) {
            const sizeMB = (stats.storageSize / 1024 / 1024).toFixed(2);
            el.textContent = `${stats.totalEntries} patterns · ${stats.totalSuccesses} successes · ${stats.domains} domains · ${sizeMB} MB`;
        }
    } catch { /* ignore */ }
}

$<HTMLButtonElement>('view-history')?.addEventListener('click', async () => {
    const all = await loadAllTaskHistory();
    if (!all || all.length === 0) {
        showResult('Task History', '<div style="text-align:center; padding: 20px;">No history patterns saved yet.</div>');
        return;
    }

    const items = all.slice(0, 10).map(entry => `
        <div style="border-bottom: 1px solid var(--border); padding: 8px 0;">
            <div style="font-weight: 600; color: var(--text-primary); font-size: 12px;">${entry.taskDescription}</div>
            <div style="display: flex; gap: 12px; margin-top: 4px; font-size: 10px; color: var(--text-muted);">
                <span>Last Run: <span style="color: var(--info)">${new Date(entry.lastExecuted).toLocaleDateString()}</span></span>
                <span>Success: <span style="color: var(--success)">${entry.successCount}</span></span>
                <span>Steps: <span style="color: var(--text-secondary)">${entry.steps.length}</span></span>
                <span>Confidence: <span style="color: var(--accent-secondary)">${(entry.confidence * 100).toFixed(0)}%</span></span>
            </div>
        </div>
    `).join('');

    const html = `
        <div style="max-height: 300px; overflow-y: auto;">
            ${items}
        </div>
        <div style="margin-top: 8px; font-size: 10px; color: var(--text-muted); text-align: right;">
            Showing last 10 of ${all.length} patterns
        </div>
    `;
    showResult('Task History', html);
});

$<HTMLButtonElement>('prune-history')?.addEventListener('click', async () => {
    const pruned = await pruneTaskHistory();
    logger.info('History', `Pruned ${pruned} old patterns`);
    await refreshHistoryStats();
});

$<HTMLButtonElement>('clear-history')?.addEventListener('click', async () => {
    if (confirm('Clear all task history?')) {
        await clearTaskHistory();
        logger.info('History', 'All history cleared');
        await refreshHistoryStats();
    }
});

refreshHistoryStats();



// ── Profile Manager ────────────────────────────────────────────────
const profileSelector = $<HTMLSelectElement>('profile-selector');
const btnCreateProfile = $<HTMLButtonElement>('btn-create-profile');
const btnEditProfile = $<HTMLButtonElement>('btn-edit-profile');
const btnCaptureProfile = $<HTMLButtonElement>('btn-capture-profile');
const btnDeleteProfile = $<HTMLButtonElement>('btn-delete-profile');
const btnFillProfile = $<HTMLButtonElement>('btn-fill-profile');

function updateProfileButtonsState(hasSelection: boolean) {
    if (btnEditProfile) btnEditProfile.disabled = !hasSelection;
    if (btnCaptureProfile) btnCaptureProfile.disabled = !hasSelection;
    if (btnDeleteProfile) btnDeleteProfile.disabled = !hasSelection;
    if (btnFillProfile) btnFillProfile.disabled = !hasSelection;
    if (btnSmartFill) btnSmartFill.disabled = !hasSelection;
}

async function loadProfilesList() {
    try {
        const profiles = await profileManager.listProfiles();
        if (!profileSelector) return;

        const activeId = await profileManager.getActiveProfileId();
        profileSelector.innerHTML = '<option value="">-- Select Profile --</option>';

        profiles.forEach(p => {
            const opt = document.createElement('option');
            opt.value = String(p.id);
            opt.textContent = p.name;
            if (p.id === activeId) opt.selected = true;
            profileSelector.appendChild(opt);
        });

        const statusEl = $<HTMLDivElement>('profile-status');
        if (statusEl) statusEl.textContent = profiles.length > 0 ? '' : 'No profiles found. Create one to start.';

        const infoDiv = $<HTMLDivElement>('active-profile-info');
        const nameSpan = $<HTMLSpanElement>('active-profile-name');

        if (activeId && infoDiv && nameSpan) {
            const data = await profileManager.getProfile(activeId);
            if (data) {
                infoDiv.style.display = 'block';
                nameSpan.textContent = `${data.name} (${Object.keys(data.fields).length} fields)`;
            }
        } else if (infoDiv) {
            infoDiv.style.display = 'none';
        }

        updateProfileButtonsState(!!activeId);
    } catch (e) {
        logger.error('Profile', 'Failed to load profiles', e);
    }
}

profileSelector?.addEventListener('change', async () => {
    const pid = parseInt(profileSelector.value);
    const hasSelection = !isNaN(pid);
    updateProfileButtonsState(hasSelection);
    if (hasSelection) {
        await profileManager.setActiveProfileId(pid);
    } else {
        await profileManager.setActiveProfileId(null);
    }
    await loadProfilesList();
});

async function runProfileWizard(pid: number, preFill: Record<string, string> = {}) {
    const fields: Record<string, string> = { ...preFill };
    const wizardSteps = [
        { key: 'full_name', label: 'Full Name' },
        { key: 'email', label: 'Email Address' },
        { key: 'phone_number', label: 'Phone Number' },
        { key: 'address_line1', label: 'Street Address' },
        { key: 'city', label: 'City' },
        { key: 'state', label: 'State/Province' },
        { key: 'country', label: 'Country' },
        { key: 'postal_code', label: 'Zip/Postal Code' },
        { key: 'linkedin', label: 'LinkedIn URL' },
        { key: 'github', label: 'GitHub URL' },
        { key: 'resume_link', label: 'Resume/Portfolio Link' }
    ];

    updateProgress('Profile Wizard started...', 'active');

    for (const step of wizardSteps) {
        const currentVal = fields[step.key] || '';
        const promptMsg = `[Step ${wizardSteps.indexOf(step) + 1}/${wizardSteps.length}]\n${step.label}:`;
        const val = prompt(promptMsg, currentVal);

        if (val === null) {
            const quit = confirm("Stop setup here and save what we have?");
            if (quit) break;
            else continue;
        }
        fields[step.key] = val.trim();
    }

    updateProgress('Saving details...', 'active');
    await profileManager.updateProfile(pid, fields);
    await loadProfilesList();
    updateProgress('Profile setup complete!', 'success');
}

btnCreateProfile?.addEventListener('click', async () => {
    const name = prompt('Give this profile a nickname (e.g. "Personal"):');
    if (!name) return;

    updateProgress('Creating profile...', 'active');
    const profile = await profileManager.createProfile(name);
    if (profile) {
        await profileManager.setActiveProfileId(profile.id);
        await loadProfilesList();
        updateProfileButtonsState(true);
        updateProgress('Profile created. Starting Wizard...', 'active');

        // Launch wizard for a fresh profile
        await runProfileWizard(profile.id);

        logger.info('Profile', `New profile and setup wizard finished: ${name}`, { id: profile.id });
    } else {
        updateProgress('Failed to create profile', 'error');
    }
});


btnDeleteProfile?.addEventListener('click', async () => {
    const pid = parseInt(profileSelector?.value || '');
    if (isNaN(pid)) return;

    if (confirm('Are you sure you want to delete this profile?')) {
        updateProgress('Deleting profile...', 'active');
        const success = await profileManager.deleteProfile(pid);
        if (success) {
            await profileManager.setActiveProfileId(null);
            await loadProfilesList();
            updateProfileButtonsState(false);
            updateProgress('Profile deleted', 'success');
        } else {
            updateProgress('Delete failed', 'error');
        }
    }
});

btnCaptureProfile?.addEventListener('click', async () => {
    const pid = parseInt(profileSelector?.value || '');
    if (isNaN(pid)) return;

    updateProgress('Extracting fields...', 'active');
    try {
        const response = await sendToActive('CAPTURE_PROFILE', {});
        if (response.success) {
            const data = response.data as any;
            if (data.count === 0) {
                updateProgress('No filled fields found', 'error');
                return;
            }

            updateProgress(`Captured ${data.count} fields. Saving...`, 'active');
            const success = await profileManager.updateProfile(pid, data.capturedFields);
            if (success) {
                updateProgress(`Saved ${data.count} fields to profile`, 'success');
                logger.info('Profile', `Captured and saved ${data.count} fields`, data.capturedFields);
            } else {
                updateProgress('Failed to save to backend', 'error');
            }
        } else {
            updateProgress('Capture failed', 'error');
        }
    } catch (e) {
        updateProgress('Page not responsive', 'error');
    }
});

btnEditProfile?.addEventListener('click', async () => {
    const pid = parseInt(profileSelector?.value || '');
    if (isNaN(pid)) {
        alert('Please select a profile to edit');
        return;
    }
    openProfileEditor(pid);
});

async function openProfileEditor(pid: number) {
    const modal = $<HTMLDivElement>('profile-editor-modal');
    const container = $<HTMLDivElement>('editor-fields-container');
    const nameSpan = $<HTMLSpanElement>('editor-profile-name');
    if (!modal || !container) return;

    const profileData = await profileManager.getProfile(pid);
    if (!profileData) return;

    nameSpan ? (nameSpan.textContent = profileData.name) : null;
    modal.style.display = 'block';

    const renderFields = () => {
        container.innerHTML = '';
        Object.entries(profileData.fields).forEach(([key, field]) => {
            const row = document.createElement('div');
            row.className = 'field-row';
            row.innerHTML = `
                <div class="field-key">${key}</div>
                <input class="field-value form-input" data-key="${key}" value="${field.value}" />
                <button class="btn-icon delete-field" data-key="${key}" title="Delete field">🗑️</button>
            `;
            container.appendChild(row);
        });

        // Add delete listeners
        container.querySelectorAll('.delete-field').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const key = (e.currentTarget as HTMLElement).dataset.key!;
                if (confirm(`Delete field "${key}"?`)) {
                    await profileManager.deleteField(pid, key);
                    delete profileData.fields[key];
                    renderFields();
                }
            });
        });
    };

    renderFields();

    // Add field logic
    const btnAddField = $<HTMLButtonElement>('btn-add-field');
    const newFieldKey = $<HTMLInputElement>('new-field-key');
    btnAddField?.addEventListener('click', () => {
        const key = newFieldKey?.value.trim();
        if (key && !profileData.fields[key]) {
            profileData.fields[key] = { value: '', category: 'custom' };
            if (newFieldKey) newFieldKey.value = '';
            renderFields();
        }
    });

    const btnSave = $<HTMLButtonElement>('btn-save-profile');
    const closeEditor = () => { modal.style.display = 'none'; };

    btnSave?.addEventListener('click', async () => {
        const newFields: Record<string, string> = {};
        container.querySelectorAll('.field-value').forEach((input: any) => {
            newFields[input.dataset.key] = input.value;
        });

        if (btnSave) {
            btnSave.disabled = true;
            btnSave.textContent = '⌛ Saving...';
        }
        await profileManager.updateProfile(pid, newFields);
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.textContent = '💾 Save Changes';
        }
        closeEditor();
        updateProgress('Profile updated successfully', 'success');
        await loadProfilesList();
    });

    $<HTMLButtonElement>('btn-close-editor')?.addEventListener('click', closeEditor);
    $<HTMLButtonElement>('btn-cancel-edit')?.addEventListener('click', closeEditor);
}

btnFillProfile?.addEventListener('click', async () => {
    const pid = parseInt(profileSelector?.value || '');
    if (isNaN(pid)) {
        updateProgress('Select a profile first', 'error');
        return;
    }

    const categories = {
        basic: ($<HTMLInputElement>('fill-basic'))?.checked ?? true,
        contact: ($<HTMLInputElement>('fill-contact'))?.checked ?? true,
        address: ($<HTMLInputElement>('fill-address'))?.checked ?? true,
        all: ($<HTMLInputElement>('fill-all'))?.checked ?? false,
    };

    updateProgress('Fetching profile...', 'active');
    let profileData = await profileManager.getProfile(pid);
    if (!profileData) {
        updateProgress('Profile load failed', 'error');
        return;
    }

    // --- SMART ADDRESS PARSING (LLM INTEGRATION) ---
    if (categories.address && profileData.fields.address_line1 && profileData.fields.address_line1.value.length > 10) {
        // If the user has a long address string but might be missing split fields, use LLM to parse it
        const hasSplitFields = !!(profileData.fields.city || profileData.fields.state || profileData.fields.postal_code);

        // We always try to refine it because forms might have 'Flat' or 'Building' which aren't in standard schema
        updateProgress('Smartly parsing address...', 'active');
        try {
            const addressString = profileData.fields.address_line1.value;
            const parsePrompt = `Extract address components from this string: "${addressString}"
            Return a JSON object with these keys if you can find them:
            "flat_no", "building", "street", "city", "state", "pincode", "country"
            
            Return ONLY the JSON.`;

            const llmResponse = await planWithLLM(parsePrompt);
            const jsonMatch = llmResponse.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[0]);
                logger.info('Profile', 'Smart address parsed', parsed);

                // Inject parsed fields back into profileData for this autofill run
                // Map LLM keys to our content script FIELD_MAPPINGS keys
                const keyMap: Record<string, string> = {
                    flat_no: 'address_line2', // Common fallback for flat
                    building: 'address_line2',
                    street: 'address_line1',
                    city: 'city',
                    state: 'state',
                    pincode: 'postal_code',
                    country: 'country'
                };

                for (const [k, v] of Object.entries(parsed)) {
                    const profileKey = keyMap[k];
                    if (profileKey && v && !profileData.fields[profileKey]) {
                        profileData.fields[profileKey] = { value: String(v), category: 'address' };
                    }
                    // Also keep the original keys if they are unique
                    if (v) {
                        profileData.fields[k] = { value: String(v), category: 'address' };
                    }
                }
            }
        } catch (e) {
            logger.warn('Profile', 'Smart address parsing failed, using default', e);
        }
    }
    // -----------------------------------------------

    updateProgress('Autofilling page...', 'active');
    try {
        const response = await sendToActive('AUTOFILL_PROFILE', { profileData, categories });
        if (response.success) {
            const data = response.data as any;
            updateProgress(`Success! Filled ${data.filledCount} fields`, 'success');
            logger.info('Profile', 'Autofill complete', data);
        } else {
            updateProgress('Autofill failed', 'error');
            logger.error('Profile', 'Autofill content script error', response.error);
        }
    } catch (e) {
        updateProgress('Page not responsive', 'error');
        logger.error('Profile', 'Message passing failed', e);
    }
});

// ── Resume Intelligence & Smart Fill ────────────────────────────────
const resumeInput = $<HTMLInputElement>('resume-upload');
const btnTriggerUpload = $<HTMLButtonElement>('btn-trigger-upload');
const btnProcessResume = $<HTMLButtonElement>('btn-process-resume');
const btnSmartFill = $<HTMLButtonElement>('btn-smart-fill');
const uploadStatus = $<HTMLDivElement>('resume-upload-status');
const resumeProvider = $<HTMLSelectElement>('resume-provider');
const resumeModel = $<HTMLSelectElement>('resume-model');

const PROVIDER_MODELS: Record<string, string[]> = {
    ollama: ['llama3.2', 'llama3.1', 'qwen2.5:14b', 'mistral', 'phi3'],
    openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-3.5-turbo'],
    gemini: ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-1.5-flash'],
    groq: ['llama-3.3-70b-versatile', 'llama-3.1-70b-versatile', 'mixtral-8x7b-32768', 'gemma2-9b-it']
};

async function updateResumeModels() {
    if (!resumeProvider || !resumeModel) return;
    const provider = resumeProvider.value;

    // Clear and show loading for Ollama
    if (provider === 'ollama') {
        resumeModel.innerHTML = '<option>Loading...</option>';
        try {
            const res = await fetch(`http://127.0.0.1:5001/api/list_ollama_models`);
            if (res.ok) {
                const data = await res.json();
                if (data.models && data.models.length > 0) {
                    resumeModel.innerHTML = data.models.map((m: string) => `<option value="${m}">${m}</option>`).join('');
                    return;
                }
            }
        } catch { /* ignore and use defaults */ }
    }

    const models = PROVIDER_MODELS[provider] || [];
    resumeModel.innerHTML = models.map(m => `<option value="${m}">${m}</option>`).join('');
}

resumeProvider?.addEventListener('change', () => updateResumeModels());
updateResumeModels(); // Initial load

btnTriggerUpload?.addEventListener('click', () => resumeInput?.click());

resumeInput?.addEventListener('change', () => {
    if (resumeInput.files && resumeInput.files.length > 0) {
        if (btnProcessResume) {
            btnProcessResume.disabled = false;
            btnProcessResume.textContent = `🚀 Process ${resumeInput.files[0].name.slice(0, 15)}...`;
        }
    }
});

btnProcessResume?.addEventListener('click', async () => {
    const file = resumeInput?.files?.[0];
    if (!file) return;

    if (btnProcessResume) btnProcessResume.disabled = true;
    if (uploadStatus) {
        uploadStatus.style.display = 'block';
        uploadStatus.innerHTML = '<div class="spinner"></div> Extracting intelligence...';
    }

    try {
        const provider = resumeProvider?.value || 'groq';
        const model = resumeModel?.value || 'llama-3.3-70b-versatile';
        const apiKey = await loadApiKey(provider as any);
        const baseName = file.name.split('.').slice(0, -1).join('.') || file.name || 'Resume';
        const nickname = `${baseName}_cv`;

        const result = await profileManager.uploadResume(
            file,
            nickname,
            provider,
            model,
            apiKey
        );

        if (result.success) {
            await profileManager.setActiveProfileId(result.profile_id);
            await loadProfilesList();
            if (uploadStatus) {
                uploadStatus.innerHTML = `<span style="color:var(--success)">✅ Profile "${nickname}" created with ${Object.keys(result.data).length} fields!</span>`;
            }
            logger.info('Resume', `Successfully processed resume and created profile: ${nickname}`);
        }
    } catch (e) {
        if (uploadStatus) uploadStatus.innerHTML = `<span style="color:var(--error)">❌ Error: ${String(e)}</span>`;
        logger.error('Resume', 'Failed to process resume', e);
    } finally {
        if (btnProcessResume) btnProcessResume.disabled = false;
    }
});

btnSmartFill?.addEventListener('click', async () => {
    const pid = parseInt(profileSelector?.value || '');
    if (isNaN(pid)) {
        updateProgress('Select a profile first', 'error');
        return;
    }

    updateProgress('Scanning form architecture...', 'active');
    try {
        // 1. Get snapshot from content script
        const snapshotResp = await sendToActive<any[]>('GET_FORM_SNAPSHOT', {});
        if (!snapshotResp.success || !snapshotResp.data) {
            throw new Error('Could not analyze form');
        }

        // 2. Map via backend FormEngine
        updateProgress('AI mapping fields...', 'active');
        const mapResult = await profileManager.mapForm(pid, snapshotResp.data);

        // 3. Handle missing fields
        if (mapResult.missing && mapResult.missing.length > 0) {
            logger.info('SmartFill', `${mapResult.missing.length} missing fields found`);
            // In a full implementation, we'd show the dialog here.
            // For now, we proceed with what we have.
        }

        // 4. Fill via content script
        updateProgress(`Smart filling ${Object.keys(mapResult.mapping).length} fields...`, 'active');
        const fillResp = await sendToActive('SMART_FILL', { mapping: mapResult.mapping });

        if (fillResp.success) {
            updateProgress(`✨ Success! Smart filled ${(fillResp.data as any).filledCount} fields`, 'success');
            logger.info('SmartFill', 'Completed intelligent form filling', fillResp.data);
        } else {
            throw new Error(fillResp.error || 'Fill failed');
        }
    } catch (e) {
        updateProgress(`Mapping failed: ${String(e)}`, 'error');
        logger.error('SmartFill', 'Execution error', e);
    }
});



// Start checking backend and load profiles
(async () => {
    const isUp = await profileManager.checkBackendHealth();
    if (!isUp) {
        logger.warn('Backend', 'Profile backend server is not reachable on localhost:5001');
        const statusEl = $<HTMLDivElement>('profile-status');
        if (statusEl) statusEl.innerHTML = '<span style="color:var(--error)">Backend Offline</span>';
    } else {
        await loadProfilesList();
        const activeId = await profileManager.getActiveProfileId();
        if (activeId && btnSmartFill) btnSmartFill.disabled = false;
    }
})();

// ── Log Export & Clear ──────────────────────────────────────────────
$<HTMLButtonElement>('btn-export-logs')?.addEventListener('click', () => {
    const text = logger.exportText();
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aria-logs-${new Date().toISOString().slice(0, 10)}.log`;
    a.click();
    URL.revokeObjectURL(url);
    logger.info('Logs', 'Exported to file');
});

$<HTMLButtonElement>('btn-clear-logs')?.addEventListener('click', () => {
    if (logPanel) logPanel.innerHTML = '';
    logger.clear();
});
