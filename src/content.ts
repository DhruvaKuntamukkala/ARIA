import { type BusRequest, type BusResponse } from './shared/types';
import { enableStealthMode, needsStealthMode } from './shared/stealth';

(() => {
    console.log('WebPilot content loaded');

    // Enable stealth mode for sites with anti-bot protection
    if (needsStealthMode(window.location.href)) {
        console.log('[Stealth] Enabling anti-detection for:', window.location.hostname);
        enableStealthMode();
    }

    // Recursively find element across all shadow roots
    const queryDeep = (selector: string, root: Document | ShadowRoot = document): Element | null => {
        try {
            const direct = root.querySelector(selector);
            if (direct) return direct;
        } catch (e) {
            // invalid selector
        }
        const all = root.querySelectorAll('*');
        for (const el of all) {
            if (el.shadowRoot) {
                const found = queryDeep(selector, el.shadowRoot);
                if (found) return found;
            }
        }
        return null;
    };

    const click = (selector: string) => {
        let el = queryDeep(selector) as HTMLElement | null;
        if (!el) {
            // Try self-healing selectors
            el = tryFuzzySelectors(selector) as HTMLElement | null;
        }
        if (!el) throw new Error('Element not found');
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
        return true;
    };

    const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
        // Use the native setter so frameworks like React detect the change reliably.
        const proto =
            el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc?.set) desc.set.call(el, value);
        else (el as any).value = value;
    };

    const dispatchInputEvents = (el: HTMLElement) => {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const typeText = async (target: string | Element, text: string) => {
        let el: HTMLElement | null = null;
        if (typeof target === 'string') {
            await waitFor(target, 5000);
            el = queryDeep(target) as HTMLElement | null;
            if (!el) el = tryFuzzySelectors(target) as HTMLElement | null;
        } else {
            el = target as HTMLElement;
        }

        if (!el) throw new Error('Input target not found');

        el.focus();

        // Support contenteditable targets too (some sites use div[contenteditable]).
        const isContentEditable = (el as any).isContentEditable || el.getAttribute('contenteditable') === 'true';

        if (isContentEditable) {
            el.textContent = text;
            dispatchInputEvents(el);
            return true;
        }

        const input = el as HTMLInputElement | HTMLTextAreaElement;
        setNativeValue(input, '');
        dispatchInputEvents(input);
        setNativeValue(input, text);
        try {
            if (typeof (input as any).setSelectionRange === 'function') {
                (input as any).setSelectionRange(text.length, text.length);
            }
        } catch { /* ignore */ }
        dispatchInputEvents(input);
        return true;
    };

    const waitFor = (selector: string, timeout = 5000) => new Promise<boolean>((resolve, reject) => {
        const start = performance.now();
        const check = () => {
            if (queryDeep(selector) || tryFuzzySelectors(selector)) return resolve(true);
            if (performance.now() - start > timeout) return reject(new Error('Timeout'));
            requestAnimationFrame(check);
        };
        check();
    });

    const highlight = (selector: string) => {
        let el = queryDeep(selector) as HTMLElement | null;
        if (!el) {
            // Try self-healing selectors
            el = tryFuzzySelectors(selector) as HTMLElement | null;
        }
        if (!el) throw new Error('Element not found');
        const rect = el.getBoundingClientRect();
        const overlayId = '__webpilot_overlay__';
        document.getElementById(overlayId)?.remove();
        const box = document.createElement('div');
        box.id = overlayId;
        box.style.position = 'fixed';
        box.style.left = `${Math.max(0, rect.left)}px`;
        box.style.top = `${Math.max(0, rect.top)}px`;
        box.style.width = `${Math.max(0, rect.width)}px`;
        box.style.height = `${Math.max(0, rect.height)}px`;
        box.style.border = '2px solid #4f46e5';
        box.style.borderRadius = '4px';
        box.style.zIndex = '2147483647';
        box.style.pointerEvents = 'none';
        document.body.appendChild(box);
        setTimeout(() => box.remove(), 1000);
        return true;
    };

    // Edge case handlers

    /**
     * Dismiss modals and popups automatically
     */
    const dismissModals = (): boolean => {
        const dismissSelectors = [
            'button[aria-label*="Close" i]',
            'button[aria-label*="Dismiss" i]',
            'button.close',
            '[data-dismiss="modal"]',
            '[data-dismiss="dialog"]',
            'div[role="dialog"] button:last-child',
            'button[class*="close" i]',
            'button[class*="dismiss" i]',
            '[aria-label*="No thanks" i]',
            'button:has-text("Close")',
            'button:has-text("×")'
        ];

        for (const sel of dismissSelectors) {
            try {
                const btn = queryDeep(sel) || tryFuzzySelectors(sel);
                if (btn && isInteractable(btn)) {
                    (btn as HTMLElement).click();
                    console.log('Dismissed modal/popup using selector:', sel);
                    return true;
                }
            } catch {
                // Continue trying other selectors
            }
        }

        return false;
    };

    /**
     * Ensure element is loaded (handle lazy loading)
     */
    const ensureElementLoaded = async (selector: string, maxScrolls: number = 10): Promise<boolean> => {
        // Check if element already exists
        if (queryDeep(selector) || tryFuzzySelectors(selector)) {
            return true;
        }

        // Scroll down in chunks until found or max scrolls reached
        const viewportHeight = window.innerHeight;
        for (let i = 0; i < maxScrolls; i++) {
            window.scrollBy({
                top: viewportHeight * 0.8,
                behavior: 'smooth'
            });

            // Wait for network idle
            await waitForNetworkIdle(1000);

            // Check if element now exists
            if (queryDeep(selector) || tryFuzzySelectors(selector)) {
                return true;
            }
        }

        return false;
    };

    /**
     * Wait for network idle (no requests for specified duration)
     */
    const waitForNetworkIdle = (idleDuration: number = 1000): Promise<void> => {
        return new Promise((resolve) => {
            let lastActivity = Date.now();
            const originalFetch = window.fetch;
            const originalXHR = window.XMLHttpRequest;

            // Monitor fetch requests
            window.fetch = async (...args) => {
                lastActivity = Date.now();
                return originalFetch(...args);
            };

            // Monitor XHR requests
            const originalOpen = originalXHR.prototype.open;
            originalXHR.prototype.open = function (...args: [string, string | URL, boolean?, string?, string?]) {
                lastActivity = Date.now();
                return originalOpen.apply(this, args as [string, string | URL, boolean, string?, string?]);
            };

            // Check for idle
            const checkIdle = () => {
                const now = Date.now();
                if (now - lastActivity >= idleDuration) {
                    // Restore originals
                    window.fetch = originalFetch;
                    originalXHR.prototype.open = originalOpen;
                    resolve();
                } else {
                    setTimeout(checkIdle, 100);
                }
            };

            setTimeout(checkIdle, idleDuration);
        });
    };

    /**
     * Query element across all frames (including iframes)
     */
    const queryAllFrames = (selector: string): Element | null => {
        // Try in main document first
        const mainEl = queryDeep(selector) || tryFuzzySelectors(selector);
        if (mainEl) return mainEl;

        // Check iframes
        const frames = document.querySelectorAll('iframe');
        for (const frame of frames) {
            try {
                const doc = frame.contentDocument || frame.contentWindow?.document;
                if (doc) {
                    const el = doc.querySelector(selector);
                    if (el && isInteractable(el)) {
                        return el;
                    }
                }
            } catch {
                // Cross-origin iframe, cannot access
                continue;
            }
        }

        return null;
    };

    /**
     * Safe execute with modal dismissal
     */
    const safeExecute = async <T>(fn: () => T | Promise<T>): Promise<T> => {
        // Try to dismiss any modals first
        dismissModals();
        await new Promise(r => setTimeout(r, 100));
        return fn();
    };

    const navigate = (url: string) => {
        try {
            if (location.href === url) return true;
            window.location.assign(url);
        } catch {
            window.location.href = url;
        }
        return true;
    };

    // Network-idle + DOM-settle wait (inspired by Playwright)
    const waitForPageReady = (timeout = 15000) => new Promise<boolean>((resolve) => {
        const start = performance.now();
        let pendingFetch = 0;
        let lastMutation = Date.now();
        const originalFetch = window.fetch;
        window.fetch = function (...args) {
            pendingFetch++;
            return originalFetch.apply(this, args).finally(() => { pendingFetch--; });
        };
        const obs = new MutationObserver(() => { lastMutation = Date.now(); });
        obs.observe(document.body, { childList: true, subtree: true });
        const check = () => {
            const elapsed = performance.now() - start;
            if (elapsed > timeout) {
                console.log(`[WebPilot] Page ready timeout after ${elapsed}ms (network idle: ${pendingFetch === 0}, DOM settled: ${Date.now() - lastMutation}ms ago)`);
                window.fetch = originalFetch;
                obs.disconnect();
                resolve(true);
                return;
            }
            // Wait for 800ms of DOM stability for SPAs (faster execution)
            const idle = pendingFetch === 0 && (Date.now() - lastMutation > 800);
            if (idle && document.readyState === 'complete') {
                console.log(`[WebPilot] Page ready in ${elapsed}ms`);
                window.fetch = originalFetch;
                obs.disconnect();
                resolve(true);
                return;
            }
            requestAnimationFrame(check);
        };
        check();
    });

    // Build a simplified DOM snapshot for LLM selector generation
    const allDeep = (root: Document | ShadowRoot): Element[] => {
        const acc: Element[] = [];
        const walk = (node: Document | ShadowRoot | Element) => {
            let iter: Iterable<Element> = [];
            if ((node as Document | ShadowRoot).querySelectorAll) {
                iter = (node as Document | ShadowRoot).querySelectorAll('*');
            }
            for (const el of iter) {
                acc.push(el);
                const sr = (el as HTMLElement).shadowRoot;
                if (sr) walk(sr);
            }
        };
        walk(root);
        return acc;
    };

    const buildSnapshot = () => {
        const candidatesSelector = 'button, a, input, select, textarea, [role="button"], [aria-label], [onclick]';
        const allElements = allDeep(document);
        console.log(`[WebPilot] Building snapshot: ${allElements.length} total elements`);

        const elements = allElements
            .filter((el) => {
                if (!(el as Element).matches?.(candidatesSelector)) return false;
                const rect = (el as HTMLElement).getBoundingClientRect?.();
                const computed = getComputedStyle(el as HTMLElement);
                return rect && rect.width > 0 && rect.height > 0 && computed.visibility !== 'hidden' && computed.display !== 'none';
            })
            .slice(0, 500)
            .map((el) => {
                const rect = (el as HTMLElement).getBoundingClientRect?.();
                const text = ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
                const attrs: Record<string, string | null> = {
                    id: (el as HTMLElement).id || null,
                    name: (el as HTMLElement).getAttribute('name'),
                    type: (el as HTMLElement).getAttribute('type'),
                    role: (el as HTMLElement).getAttribute('role'),
                    ariaLabel: (el as HTMLElement).getAttribute('aria-label'),
                    placeholder: (el as HTMLInputElement).placeholder || null,
                    value: (el as HTMLInputElement).value || null,
                    title: (el as HTMLElement).title || null,
                    classes: (el as HTMLElement).className?.toString() || null,
                };
                const guess = getUniqueSelector(el) || '';
                return {
                    tag: el.tagName.toLowerCase(),
                    attrs,
                    text,
                    rect: rect ? { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
                    guess,
                };
            });

        // Add metadata to help LLM understand if page is loaded/useful
        const inputCount = elements.filter(e => e.tag === 'input').length;
        const buttonCount = elements.filter(e => e.tag === 'button' || e.attrs.role === 'button').length;
        const linkCount = elements.filter(e => e.tag === 'a').length;
        const hasSearchBox = elements.some(e =>
            e.tag === 'input' &&
            (e.attrs.type === 'search' ||
                e.attrs.placeholder?.toLowerCase().includes('search') ||
                e.attrs.ariaLabel?.toLowerCase().includes('search'))
        );
        const hasForm = document.querySelector('form') !== null;

        console.log(`[WebPilot] Snapshot: ${elements.length} interactive elements found on ${location.href}`);
        console.log(`[WebPilot] Page stats: ${inputCount} inputs, ${buttonCount} buttons, ${linkCount} links, hasSearchBox=${hasSearchBox}, hasForm=${hasForm}`);
        console.log(`[WebPilot] Sample elements:`, elements.slice(0, 5).map(e => ({
            tag: e.tag,
            id: e.attrs.id,
            placeholder: e.attrs.placeholder,
            text: e.text?.slice(0, 30)
        })));

        return {
            url: location.href,
            title: document.title,
            elements,
            metadata: {
                totalInteractive: elements.length,
                inputCount,
                buttonCount,
                linkCount,
                hasSearchBox,
                hasForm,
                readyState: document.readyState
            }
        };
    };

    // Multi-strategy element finder
    const isInteractable = (el: Element | null) => {
        if (!el) return false;
        const rect = (el as HTMLElement).getBoundingClientRect?.();
        return !!rect && rect.width > 0 && rect.height > 0 && getComputedStyle(el as Element as HTMLElement).visibility !== 'hidden';
    };

    /**
     * Generic semantic element finder — works on ANY website.
     * No hardcoded site-specific selectors.
     * Uses aria-labels, placeholders, roles, names, text content, contenteditable, shadow DOM.
     */
    const findBySemantic = (desc: string): Element | null => {
        const lower = desc.toLowerCase();
        const preferInputs = /(box|input|field|bar|text|area|prompt|message|chat)/.test(lower);

        // 0. Shadow DOM scan — check all shadow roots for inputs
        if (preferInputs) {
            const allElements = document.querySelectorAll('*');
            for (const host of Array.from(allElements)) {
                const sr = (host as any).shadowRoot as ShadowRoot | null;
                if (!sr) continue;
                const candidates = sr.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"]');
                for (const el of Array.from(candidates)) {
                    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').toLowerCase();
                    if (label && lower.split(/\s+/).some(w => label.includes(w)) && isInteractable(el)) return el;
                }
            }
        }

        // 1. Try to find by aria-label (most reliable across all sites)
        const ariaElements = document.querySelectorAll('[aria-label]');
        for (const el of Array.from(ariaElements)) {
            const label = (el.getAttribute('aria-label') || '').toLowerCase();
            if (label && lower.split(/\s+/).some(w => w.length > 2 && label.includes(w)) && isInteractable(el)) {
                if (preferInputs) {
                    const tag = (el as HTMLElement).tagName.toLowerCase();
                    if (tag === 'input' || tag === 'textarea') return el;
                    if ((el as HTMLElement).isContentEditable) return el;
                    // Check if this element contains an input
                    const inner = el.querySelector('input, textarea, [contenteditable="true"]');
                    if (inner && isInteractable(inner)) return inner;
                    continue; // Skip non-input elements when preferring inputs
                } else {
                    return el;
                }
            }
        }

        // 2. Try by placeholder text (great for form fields)
        const placeholderEls = document.querySelectorAll('input[placeholder], textarea[placeholder]');
        for (const el of Array.from(placeholderEls)) {
            const ph = (el.getAttribute('placeholder') || '').toLowerCase();
            if (ph && lower.split(/\s+/).some(w => w.length > 2 && ph.includes(w)) && isInteractable(el)) return el;
        }

        // 3. Try contenteditable elements (ChatGPT, Notion, Google Docs, etc.)
        if (preferInputs) {
            const editables = document.querySelectorAll('[contenteditable="true"], [role="textbox"]');
            for (const el of Array.from(editables)) {
                if (!isInteractable(el)) continue;
                const label = (el.getAttribute('aria-label') || el.getAttribute('aria-placeholder') || el.getAttribute('data-placeholder') || '').toLowerCase();
                if (label && lower.split(/\s+/).some(w => w.length > 2 && label.includes(w))) return el;
                // If we're looking for "search", "message", "prompt", "chat" — contenteditable is likely it
                if (/search|message|prompt|chat|type|ask|write/.test(lower)) return el;
            }
        }

        // 4. Try by name attribute
        const nameEls = document.querySelectorAll('input[name], textarea[name], select[name]');
        for (const el of Array.from(nameEls)) {
            const name = (el.getAttribute('name') || '').toLowerCase();
            if (name && lower.split(/\s+/).some(w => w.length > 2 && name.includes(w)) && isInteractable(el)) return el;
        }

        // 5. Try by id attribute (fuzzy)
        const searchWords = lower.split(/\s+/).filter(w => w.length > 2);
        for (const kw of searchWords) {
            const byId = document.querySelectorAll(`[id*="${kw}" i]`);
            for (const el of Array.from(byId)) {
                if (!isInteractable(el)) continue;
                if (preferInputs) {
                    const tag = (el as HTMLElement).tagName.toLowerCase();
                    if (tag === 'input' || tag === 'textarea' || tag === 'select') return el;
                    if ((el as HTMLElement).isContentEditable) return el;
                    const inner = el.querySelector('input, textarea, select, [contenteditable="true"]');
                    if (inner && isInteractable(inner)) return inner;
                } else {
                    return el;
                }
            }
        }

        // 6. Try by data-testid or data-cy (React/modern frameworks)
        for (const kw of searchWords) {
            const byTestId = document.querySelectorAll(`[data-testid*="${kw}" i], [data-cy*="${kw}" i], [data-test*="${kw}" i]`);
            for (const el of Array.from(byTestId)) {
                if (isInteractable(el)) {
                    if (preferInputs) {
                        const tag = (el as HTMLElement).tagName.toLowerCase();
                        if (tag === 'input' || tag === 'textarea') return el;
                        if ((el as HTMLElement).isContentEditable) return el;
                        const inner = el.querySelector('input, textarea, [contenteditable="true"]');
                        if (inner && isInteractable(inner)) return inner;
                    } else {
                        return el;
                    }
                }
            }
        }

        // 7. Try by role
        const roleEls = document.querySelectorAll('[role]');
        for (const el of Array.from(roleEls)) {
            const role = (el.getAttribute('role') || '').toLowerCase();
            const text = ((el as HTMLElement).textContent || '').toLowerCase().slice(0, 100);
            if (role === 'searchbox' && /search/.test(lower) && isInteractable(el)) return el;
            if (role === 'combobox' && /search|from|to|city|select/.test(lower) && isInteractable(el)) return el;
            if (role === 'button' && !/input|field|box/.test(lower) && text && lower.split(/\s+/).some(w => text.includes(w)) && isInteractable(el)) return el;
            if (role === 'textbox' && preferInputs && isInteractable(el)) {
                const label = (el.getAttribute('aria-label') || (el as HTMLElement).textContent || '').toLowerCase();
                if (lower.split(/\s+/).some(w => w.length > 2 && label.includes(w))) return el;
            }
        }

        // 8. "first video" / "first result" / "first link" / "first item" — generic approach
        if (/^(first|1st|top)\s+(video|result|link|item|product|post)/i.test(lower)) {
            // Try to find the first meaningful link inside common list containers
            const containers = document.querySelectorAll('main, [role="main"], #content, #results, .results, article, section');
            for (const container of Array.from(containers)) {
                const links = container.querySelectorAll('a[href]');
                for (const link of Array.from(links)) {
                    if (!isInteractable(link)) continue;
                    const rect = link.getBoundingClientRect();
                    // Ignore tiny links (icons, nav links)
                    if (rect.width < 50 || rect.height < 20) continue;
                    // Ignore header/nav links
                    if (link.closest('nav, header, footer')) continue;
                    return link;
                }
            }
            // Fallback: just find the first large interactable link on the page
            const allLinks = document.querySelectorAll('a[href]');
            for (const link of Array.from(allLinks)) {
                if (!isInteractable(link)) continue;
                if (link.closest('nav, header, footer, aside')) continue;
                const rect = link.getBoundingClientRect();
                if (rect.width > 100 && rect.height > 30 && rect.top > 100) return link;
            }
        }

        // 9. Generic keyword-based fallback selectors
        const fallbackMapping: Record<string, string[]> = {
            'search': ['input[type="search"]', 'input[aria-label*="Search" i]', 'input[placeholder*="Search" i]', 'input[name*="search" i]', 'textarea[aria-label*="Search" i]', '[role="searchbox"]', '[contenteditable="true"]'],
            'submit': ['button[type="submit"]', 'input[type="submit"]'],
            'login': ['button[type="submit"]', 'input[type="submit"]'],
            'close': ['button[aria-label*="Close" i]', 'button.close', '[data-dismiss="modal"]'],
            'date': ['input[type="date"]', 'input[aria-label*="date" i]', 'input[placeholder*="date" i]'],
            'email': ['input[type="email"]', 'input[name*="email" i]', 'input[placeholder*="email" i]'],
            'password': ['input[type="password"]', 'input[name*="password" i]'],
        };

        for (const [keyword, selectors] of Object.entries(fallbackMapping)) {
            if (lower.includes(keyword)) {
                for (const sel of selectors) {
                    const el = queryDeep(sel);
                    if (isInteractable(el)) return el!;
                }
            }
        }

        return null;
    };

    const findByText = (desc: string): Element | null => {
        const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
        let node: Node | null = walker.currentNode;
        while ((node = walker.nextNode())) {
            const el = node as HTMLElement;
            const text = (el.innerText || el.textContent || '').trim().toLowerCase();
            if (text && text.includes(desc.toLowerCase()) && isInteractable(el)) return el;
        }
        return null;
    };

    const findByProximity = (desc: string): Element | null => {
        const labels = Array.from(document.querySelectorAll('label,span,div,button,a,p,h1,h2,h3,h4,h5,h6')).filter(el => {
            const text = (el.textContent || '').toLowerCase();
            return text.includes(desc.toLowerCase()) && text.length < 200;
        });
        for (const label of labels) {
            const forAttr = (label as HTMLElement).getAttribute('for');
            if (forAttr) {
                const input = document.getElementById(forAttr);
                if (isInteractable(input)) return input!;
            }
            // Check nearby inputs (sibling, parent's child)
            const nearby = (label.parentElement || document.body).querySelector('input,button,select,textarea,[contenteditable="true"]');
            if (isInteractable(nearby)) return nearby!;
            // Check parent for clickable element
            if (label instanceof HTMLElement && label.tagName.match(/^(BUTTON|A)$/i) && isInteractable(label)) return label;
        }
        return null;
    };

    /**
     * Generate alternative descriptions to try when the primary one fails.
     */
    const getAlternativeDescriptions = (desc: string): string[] => {
        const lower = desc.toLowerCase();
        const alts: string[] = [];

        if (/search\s*box/.test(lower)) {
            alts.push('search input', 'search field', 'search bar', 'search', 'prompt textarea', 'message input', 'text input', 'query input');
        } else if (/search\s*button/.test(lower)) {
            alts.push('search icon', 'search submit', 'submit button', 'go button');
        } else if (/first\s*(video|result|link)/.test(lower)) {
            alts.push('first item', 'first post', 'first card', 'top result');
        } else if (/message|prompt|chat/.test(lower)) {
            alts.push('search box', 'text input', 'prompt textarea', 'message field', 'chat input');
        }

        // Generic alternative: try individual words
        const words = lower.split(/\s+/).filter(w => w.length > 3);
        for (const w of words) {
            if (!alts.includes(w)) alts.push(w);
        }

        return alts;
    };

    const finderCache = new Map<string, string>();

    const findElementByDescription = (desc: string): string | null => {
        const cached = finderCache.get(desc);
        if (cached && queryDeep(cached)) return cached;

        const strategies = [findBySemantic, findByProximity, findByText];

        // Try primary description with all strategies
        for (const strat of strategies) {
            const el = strat(desc);
            if (el && isInteractable(el)) {
                const selector = getUniqueSelector(el!);
                if (selector) {
                    finderCache.set(desc, selector);
                    return selector;
                }
            }
        }

        // Try alternative descriptions
        const alternatives = getAlternativeDescriptions(desc);
        for (const alt of alternatives) {
            for (const strat of strategies) {
                const el = strat(alt);
                if (el && isInteractable(el)) {
                    const selector = getUniqueSelector(el!);
                    if (selector) {
                        finderCache.set(desc, selector);
                        return selector;
                    }
                }
            }
        }

        // Last resort: if looking for an input-like element, find ANY visible input/textarea on the page
        if (/(box|input|field|bar|text|area|prompt|message|chat|search)/.test(desc.toLowerCase())) {
            const anyInput = document.querySelectorAll('input:not([type="hidden"]), textarea, [contenteditable="true"], [role="textbox"]');
            for (const el of Array.from(anyInput)) {
                if (isInteractable(el)) {
                    const rect = el.getBoundingClientRect();
                    if (rect.width > 50 && rect.height > 15) {
                        const selector = getUniqueSelector(el);
                        if (selector) {
                            finderCache.set(desc, selector);
                            return selector;
                        }
                    }
                }
            }
        }

        return null;
    };
    // Self-healing selector system - fuzzy fallback strategies
    const findByPartialId = (selector: string): Element | null => {
        const idMatch = selector.match(/#([a-zA-Z0-9_-]+)/);
        if (!idMatch) return null;
        const id = idMatch[1];
        const partial = document.querySelector(`[id*="${id}"]`);
        return isInteractable(partial) ? partial : null;
    };

    const findByPartialClass = (selector: string): Element | null => {
        const classMatch = selector.match(/\.([a-zA-Z0-9_-]+)/);
        if (!classMatch) return null;
        const cls = classMatch[1];
        const partial = document.querySelector(`[class*="${cls}"]`);
        return isInteractable(partial) ? partial : null;
    };

    const findByAriaLabel = (selector: string): Element | null => {
        const ariaMatch = selector.match(/\[aria-label[*^$~]?="([^"]+)"\]/);
        if (!ariaMatch) return null;
        const label = ariaMatch[1];
        const partial = document.querySelector(`[aria-label*="${label}"]`);
        return isInteractable(partial) ? partial : null;
    };

    const findByDataTestId = (selector: string): Element | null => {
        const testIdMatch = selector.match(/\[data-test(?:id)?[*^$~]?="([^"]+)"\]/);
        if (!testIdMatch) return null;
        const testId = testIdMatch[1];
        const candidates = [
            `[data-testid*="${testId}"]`,
            `[data-test-id*="${testId}"]`,
            `[data-test*="${testId}"]`
        ];
        for (const sel of candidates) {
            const el = document.querySelector(sel);
            if (isInteractable(el)) return el;
        }
        return null;
    };

    const selectorToXPath = (selector: string): string => {
        if (selector.startsWith('#')) {
            const id = selector.slice(1);
            return `//*[@id="${id}"]`;
        }
        if (selector.startsWith('.')) {
            const cls = selector.slice(1);
            return `//*[contains(@class, "${cls}")]`;
        }
        const tagMatch = selector.match(/^([a-z]+)/i);
        if (tagMatch) {
            return `//${tagMatch[1]}`;
        }
        return `//*`;
    };

    const findByXPath = (xpath: string): Element | null => {
        try {
            const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
            const el = result.singleNodeValue as Element | null;
            return isInteractable(el) ? el : null;
        } catch {
            return null;
        }
    };

    // Try fuzzy selectors when exact match fails
    const tryFuzzySelectors = (selector: string): Element | null => {
        const strategies = [
            () => queryDeep(selector),
            () => queryDeep(selector.replace(/\s+/g, '')),
            () => findByPartialId(selector),
            () => findByPartialClass(selector),
            () => findByAriaLabel(selector),
            () => findByDataTestId(selector),
            () => findByXPath(selectorToXPath(selector))
        ];

        for (const strategy of strategies) {
            try {
                const el = strategy();
                if (el && isInteractable(el)) return el;
            } catch {
                // Strategy failed, continue
            }
        }
        return null;
    };

    // Create a simple unique selector for caching
    const getUniqueSelector = (el: Element): string | null => {
        if (el.id) return `#${CSS.escape(el.id)}`;
        const name = (el as HTMLElement).getAttribute('name');
        if (name) return `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
        const aria = (el as HTMLElement).getAttribute('aria-label');
        if (aria) return `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(aria)}"]`;
        // fallback to tag + class
        const cls = (el as HTMLElement).className?.toString().trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        if (cls) return `${el.tagName.toLowerCase()}.${cls}`;
        return null;
    };

    // Enhanced form field detection
    const findByFormContext = (desc: string): Element | null => {
        const lower = desc.toLowerCase();

        // Find labels containing description
        const labels = Array.from(document.querySelectorAll('label')).filter(el =>
            (el.textContent || '').toLowerCase().includes(lower)
        );

        for (const label of labels) {
            // Check for label[for] association
            const forAttr = label.getAttribute('for');
            if (forAttr) {
                const input = document.getElementById(forAttr);
                if (isInteractable(input)) return input!;
            }

            // Check for nested input
            const nested = label.querySelector('input, select, textarea');
            if (isInteractable(nested)) return nested!;
        }

        // Check for placeholder match
        const inputs = Array.from(document.querySelectorAll('input, select, textarea'));
        for (const input of inputs) {
            const placeholder = (input as HTMLInputElement).placeholder || '';
            if (placeholder.toLowerCase().includes(lower) && isInteractable(input)) {
                return input;
            }
        }

        // Check for aria-describedby
        for (const input of inputs) {
            const describedBy = (input as HTMLElement).getAttribute('aria-describedby');
            if (describedBy) {
                const desc = document.getElementById(describedBy);
                if (desc && desc.textContent?.toLowerCase().includes(lower) && isInteractable(input)) {
                    return input;
                }
            }
        }

        return null;
    };

    // Select dropdown option by value or text
    const selectOption = async (target: string | Element, value: string) => {
        let el: HTMLSelectElement | null = null;
        if (typeof target === 'string') {
            el = queryDeep(target) as HTMLSelectElement | null;
        } else {
            el = target as HTMLSelectElement;
        }

        if (!el) throw new Error('Select element not found');

        // Try by value first
        for (let i = 0; i < el.options.length; i++) {
            if (el.options[i].value === value) {
                el.selectedIndex = i;
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
        }

        // Try by text
        for (let i = 0; i < el.options.length; i++) {
            if (el.options[i].text.toLowerCase().includes(value.toLowerCase())) {
                el.selectedIndex = i;
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
        }

        throw new Error(`Option "${value}" not found in select`);
    };

    // File upload simulation (limited in extensions)
    const uploadFile = async (selector: string, fileName: string) => {
        const el = queryDeep(selector) as HTMLInputElement | null;
        if (!el || el.type !== 'file') throw new Error('File input not found');

        // Note: Cannot programmatically set files due to security restrictions
        // This will highlight the element for user to manually select file
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.focus();

        // Store filename hint for user
        const hint = document.createElement('div');
        hint.textContent = `Please select: ${fileName}`;
        hint.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#ff9800;color:#fff;padding:12px 24px;border-radius:4px;z-index:999999;font-size:14px;';
        document.body.appendChild(hint);

        await new Promise(resolve => setTimeout(resolve, 5000));
        return true;
    };

    const getLabel = (el: HTMLElement): string => {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
            const labelEl = document.getElementById(labelledBy);
            if (labelEl) return labelEl.textContent || '';
        }
        if (el.id) {
            const label = document.querySelector(`label[for="${el.id}"]`);
            if (label) return label.textContent || '';
        }
        const parentLabel = el.closest('label');
        if (parentLabel) return parentLabel.textContent || '';
        const prev = el.previousElementSibling;
        if (prev && (prev.tagName === 'SPAN' || prev.tagName === 'LABEL')) return prev.textContent || '';
        return '';
    };

    const getSurroundingText = (el: HTMLElement): string => {
        const textParts: string[] = [];
        // Look at previous siblings
        let prev = el.previousElementSibling;
        let limit = 2;
        while (prev && limit > 0) {
            const txt = (prev.textContent || '').trim();
            if (txt) textParts.push(txt);
            prev = prev.previousElementSibling;
            limit--;
        }
        // Look at parent's header/text
        const parent = el.parentElement;
        if (parent) {
            const parentText = Array.from(parent.childNodes)
                .filter(n => n.nodeType === Node.TEXT_NODE)
                .map(n => n.textContent?.trim())
                .filter(Boolean)
                .join(' ');
            if (parentText) textParts.push(parentText);
        }
        return textParts.join(' ').slice(0, 200);
    };

    chrome.runtime.onMessage.addListener((raw: BusRequest, _sender, sendResponse) => {
        const { type: msgType, payload } = raw || {} as BusRequest;
        const respond = (ok: boolean, data?: unknown, error?: string) => sendResponse({ id: raw?.id, success: ok, data, error } as BusResponse);

        try {
            if (msgType === 'ANALYZE_PAGE') {
                const buttons = document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]').length;
                const links = document.querySelectorAll('a[href]').length;
                const inputs = document.querySelectorAll('input:not([type="hidden"]), textarea, select, [contenteditable="true"]').length;
                const images = document.querySelectorAll('img[alt]').length;
                respond(true, {
                    url: location.href,
                    title: document.title,
                    stats: { buttons, links, inputs, images },
                    topHeading: document.querySelector('h1')?.innerText || 'None'
                });
                return true;
            }
            if (msgType === 'CLICK') {
                respond(true, click((payload as any).selector));
                return true;
            }
            if (msgType === 'TYPE') {
                typeText((payload as any).selector, (payload as any).text).then((r) => respond(true, r)).catch((e) => respond(false, undefined, String(e)));
                return true;
            }
            if (msgType === 'WAIT') {
                waitFor((payload as any).selector, (payload as any).timeout).then((r) => respond(true, r)).catch((e) => respond(false, undefined, String(e)));
                return true;
            }
            if (msgType === 'HIGHLIGHT') {
                respond(true, highlight((payload as any).selector));
                return true;
            }
            if (msgType === 'NAVIGATE') {
                respond(true, navigate(String((payload as any).url || '')));
                return true;
            }
            if (msgType === 'PAGE_READY') {
                waitForPageReady((payload as any)?.timeout || 8000).then((r) => respond(true, r)).catch((e) => respond(false, undefined, String(e)));
                return true;
            }
            if (msgType === 'PING_CONTENT') {
                respond(true, { ready: true, url: location.href });
                return true;
            }
            if (msgType === 'SCROLL') {
                const direction = String((payload as any)?.direction || 'down').toLowerCase();
                const amount = direction === 'up' ? -600 : 600;
                window.scrollBy({ top: amount, behavior: 'smooth' });
                respond(true, { scrolled: direction, amount });
                return true;
            }
            if (msgType === 'PRESS_KEY') {
                const key = String((payload as any)?.key || 'Enter');
                const selector = (payload as any)?.selector;
                let targetEl: Element | null = selector ? (queryDeep(selector) || tryFuzzySelectors(selector)) : document.activeElement;
                if (!targetEl) targetEl = document.body;

                // Include keyCode and which — many sites (YouTube, Google) check these legacy props
                const keyCode = key === 'Enter' ? 13 : key === 'Tab' ? 9 : key === 'Escape' ? 27 : key.charCodeAt(0);
                const opts: KeyboardEventInit & { keyCode?: number; which?: number; charCode?: number } = {
                    key,
                    code: key === 'Enter' ? 'Enter' : key === 'Tab' ? 'Tab' : `Key${key.toUpperCase()}`,
                    keyCode,
                    which: keyCode,
                    charCode: key === 'Enter' ? 13 : 0,
                    bubbles: true,
                    cancelable: true,
                    composed: true,
                };

                targetEl.dispatchEvent(new KeyboardEvent('keydown', opts));
                targetEl.dispatchEvent(new KeyboardEvent('keypress', opts));
                targetEl.dispatchEvent(new KeyboardEvent('keyup', opts));

                let submitted = false;

                if (key === 'Enter') {
                    // Strategy 1: Try form submission
                    if (targetEl instanceof HTMLInputElement || targetEl instanceof HTMLTextAreaElement) {
                        const form = targetEl.closest('form');
                        if (form) {
                            try {
                                form.requestSubmit();
                                submitted = true;
                            } catch {
                                try {
                                    form.submit();
                                    submitted = true;
                                } catch { /* ignore */ }
                            }
                        }
                    }

                    // Strategy 2: Click nearby search/submit buttons
                    if (!submitted) {
                        const searchBtnSelectors = [
                            'button[aria-label*="Search" i]',  // Generic
                            'button[type="submit"]',           // Generic forms
                            'input[type="submit"]',            // Generic forms
                            'button.search-button',            // Common pattern
                        ];
                        for (const btnSel of searchBtnSelectors) {
                            try {
                                const btn = queryDeep(btnSel) || tryFuzzySelectors(btnSel);
                                if (btn && isInteractable(btn)) {
                                    (btn as HTMLElement).click();
                                    submitted = true;
                                    console.log(`[WebPilot] Enter fallback: clicked ${btnSel}`);
                                    break;
                                }
                            } catch { /* ignore */ }
                        }
                    }
                }

                respond(true, { pressed: key, submitted });
                return true;
            }
            if (msgType === 'FIND') {
                const sel = findElementByDescription(String((payload as any).description || ''));
                if (!sel) { respond(false, undefined, 'Not found'); return true; }
                respond(true, { selector: sel });
                return true;
            }
            if (msgType === 'SNAPSHOT') {
                respond(true, buildSnapshot());
                return true;
            }
            if (msgType === 'SELECT') {
                selectOption((payload as any).selector, (payload as any).value).then((r) => respond(true, r)).catch((e) => respond(false, undefined, String(e)));
                return true;
            }
            if (msgType === 'UPLOAD') {
                uploadFile((payload as any).selector, (payload as any).fileName).then((r) => respond(true, r)).catch((e) => respond(false, undefined, String(e)));
                return true;
            }
            if (msgType === 'FIND_FORM_FIELD') {
                const el = findByFormContext(String((payload as any).description || ''));
                if (!el) { respond(false, undefined, 'Form field not found'); return true; }
                const sel = getUniqueSelector(el);
                respond(true, { selector: sel });
                return true;
            }

            // EXTRACT_CONTENT: Extract readable page content for summarization
            if (msgType === 'EXTRACT_CONTENT') {
                try {
                    const title = document.title;
                    const url = location.href;

                    // Extract main text content
                    const mainContentSelectors = ['article', 'main', '[role="main"]', '.content', '.post', '.article'];
                    let mainElement: Element | null = null;

                    for (const selector of mainContentSelectors) {
                        mainElement = document.querySelector(selector);
                        if (mainElement) break;
                    }

                    const textSource = mainElement || document.body;
                    const mainText = (textSource as HTMLElement).innerText || textSource.textContent || '';

                    // Extract headings
                    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4'))
                        .map(h => h.textContent?.trim())
                        .filter(Boolean);

                    // Extract key points (list items)
                    const keyPoints = Array.from(document.querySelectorAll('article li, main li, .content li'))
                        .slice(0, 10)
                        .map(li => li.textContent?.trim())
                        .filter(Boolean);

                    const wordCount = mainText.split(/\s+/).length;

                    respond(true, {
                        title,
                        url,
                        mainText: mainText.slice(0, 10000), // Limit to first 10k chars
                        headings: headings.slice(0, 20),
                        keyPoints: keyPoints.slice(0, 10),
                        wordCount
                    });
                } catch (e) {
                    respond(false, undefined, String(e));
                }
                return true;
            }

            // AUTOFILL_PROFILE: Intelligent profile autofill
            if (msgType === 'AUTOFILL_PROFILE') {
                const innerAutofill = async () => {
                    const { profileData, categories } = payload as any;
                    const inputs = document.querySelectorAll('input:not([type="hidden"]), textarea, select');
                    const filledFields: string[] = [];
                    const skippedFields: string[] = [];
                    const unmatchedFields: string[] = [];
                    const startTime = performance.now();

                    const FIELD_MAPPINGS: Record<string, string[]> = {
                        full_name: ['full name', 'fullname', 'name', 'display name', 'your name'],
                        first_name: ['first name', 'given name', 'fname', 'first'],
                        last_name: ['last name', 'surname', 'family name', 'lname', 'last'],
                        date_of_birth: ['dob', 'date of birth', 'birthdate', 'born on'],
                        gender: ['gender', 'sex'],
                        email: ['email', 'e-mail', 'mail address', 'login'],
                        phone_number: ['phone', 'mobile', 'cell', 'telephone', 'contact number', 'phone_number'],
                        alternate_phone: ['alt phone', 'alternate phone', 'emergency contact'],
                        address_line1: ['address 1', 'address line 1', 'street', 'addr1', 'address', 'residential address'],
                        address_line2: ['address 2', 'address line 2', 'suite', 'apartment', 'addr2', 'flat', 'unit', 'building', 'floor', 'wing', 'house number', 'flat number'],
                        city: ['city', 'town', 'location', 'district'],
                        state: ['state', 'province', 'region', 'territory', 'state/province'],
                        country: ['country', 'nation'],
                        postal_code: ['zip', 'postal', 'postcode', 'pincode', 'zip code', 'pin code', 'zipcode'],
                        nationality: ['nationality', 'citizen'],
                        linkedin: ['linkedin', 'linkedin profile'],
                        github: ['github', 'github profile'],
                        resume_link: ['resume', 'cv', 'portfolio'],
                    };

                    // Name splitting logic: if first/last name are missing but full name is present, split it.
                    if (profileData.fields.full_name && (!profileData.fields.first_name || !profileData.fields.last_name)) {
                        const fullNameValue = profileData.fields.full_name.value || '';
                        const parts = fullNameValue.split(/\s+/).filter(Boolean);
                        if (parts.length >= 2) {
                            if (!profileData.fields.first_name) {
                                profileData.fields.first_name = { value: parts[0], category: 'basic' };
                            }
                            if (!profileData.fields.last_name) {
                                profileData.fields.last_name = { value: parts.slice(1).join(' '), category: 'basic' };
                            }
                        } else if (parts.length === 1 && !profileData.fields.first_name) {
                            profileData.fields.first_name = { value: parts[0], category: 'basic' };
                        }
                    }

                    const getDeepLabel = (el: HTMLElement): string => {
                        // 1. Standard aria-labelledby support
                        const labelledBy = el.getAttribute('aria-labelledby');
                        if (labelledBy) {
                            const labelEl = document.getElementById(labelledBy);
                            if (labelEl) return labelEl.textContent || '';
                        }

                        // 2. Standard <label for="...">
                        if (el.id) {
                            const label = document.querySelector(`label[for="${el.id}"]`);
                            if (label) return label.textContent || '';
                        }

                        // 3. Nested label
                        const parentLabel = el.closest('label');
                        if (parentLabel) return parentLabel.textContent || '';

                        // 4. Proximity & Container Matching (Crucial for Google Forms / dynamic sites)
                        // Look at the text content of the immediate container or parent container
                        let current: HTMLElement | null = el;
                        for (let i = 0; i < 3; i++) {
                            if (!current) break;
                            const containerText = current.previousElementSibling?.textContent ||
                                current.parentElement?.previousElementSibling?.textContent ||
                                current.closest('[role="listitem"]')?.querySelector('div')?.textContent ||
                                '';
                            if (containerText.trim()) return containerText;
                            current = current.parentElement;
                        }

                        // 5. Placeholder fallback
                        return (el as any).placeholder || el.getAttribute('aria-label') || '';
                    };

                    const scanAndFill = async () => {
                        const inputs = document.querySelectorAll('input:not([type="hidden"]), textarea, select');
                        let passFilledCount = 0;

                        for (const input of Array.from(inputs)) {
                            const htmlEl = input as HTMLElement;
                            if (!isInteractable(htmlEl)) continue;

                            // Skip already filled fields to avoid loops/waste
                            if ((htmlEl as any).value && (htmlEl as any).value.length > 0 && htmlEl.style.outline === '2px solid rgb(0, 210, 160)') continue;

                            const label = getDeepLabel(htmlEl);
                            const signals = [
                                (htmlEl as any).name,
                                htmlEl.id,
                                (htmlEl as any).placeholder,
                                label,
                                htmlEl.getAttribute('aria-label')
                            ].map(s => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim());

                            let matchedKey: string | null = null;
                            for (const [profileKey, keywords] of Object.entries(FIELD_MAPPINGS)) {
                                if (!profileData.fields[profileKey]) continue;

                                const signalMatch = signals.some(signal => {
                                    if (!signal) return false;
                                    // Exact match is always preferred
                                    if (keywords.includes(signal)) return true;

                                    // Special case: avoid 'full name' matching 'first name' or 'last name' fields
                                    if (profileKey === 'full_name' && (signal.includes('first') || signal.includes('last'))) return false;

                                    return keywords.some(k => {
                                        if (k.length > 3 && signal.includes(k)) return true;
                                        return false;
                                    });
                                });

                                if (signalMatch) {
                                    matchedKey = profileKey;
                                    break;
                                }
                            }

                            if (matchedKey) {
                                const field = profileData.fields[matchedKey];
                                const shouldFill = categories.all ||
                                    (field.category === 'basic' && categories.basic) ||
                                    (field.category === 'contact' && categories.contact) ||
                                    (field.category === 'address' && categories.address) ||
                                    (field.category === 'custom' && categories.all);

                                if (shouldFill) {
                                    try {
                                        htmlEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        await new Promise(r => setTimeout(r, 400));

                                        if (htmlEl.tagName === 'SELECT') {
                                            await selectOption(htmlEl, field.value);
                                        } else {
                                            await typeText(htmlEl, field.value);
                                        }

                                        htmlEl.style.outline = '2px solid #00d2a0';
                                        htmlEl.style.boxShadow = '0 0 8px rgba(0, 210, 160, 0.4)';
                                        filledFields.push(`${matchedKey} filled`);
                                        passFilledCount++;
                                        await new Promise(r => setTimeout(r, 100));
                                    } catch (e) {
                                        skippedFields.push(`${matchedKey} (error)`);
                                    }
                                }
                            }
                        }
                        return passFilledCount;
                    };

                    // Execute multiple scan passes with scrolling to handle lazy loading
                    await scanAndFill();

                    // Scroll a bit and scan again in case of lazy sections
                    window.scrollBy({ top: 500, behavior: 'smooth' });
                    await new Promise(r => setTimeout(r, 800));
                    await scanAndFill();

                    return {
                        filledCount: filledFields.length,
                        skippedCount: skippedFields.length,
                        unmatchedCount: 0,
                        duration: Math.round(performance.now() - startTime),
                        logs: { filledFields, skippedFields }
                    };
                };

                innerAutofill().then(res => respond(true, res)).catch(err => respond(false, undefined, String(err)));
                return true;
            }

            // CAPTURE_PROFILE: Scan page and save current values
            if (msgType === 'CAPTURE_PROFILE') {
                const inputs = document.querySelectorAll('input:not([type="hidden"]), textarea, select');
                const capturedData: Record<string, string> = {};

                const FIELD_MAPPINGS: Record<string, string[]> = {
                    full_name: ['full name', 'fullname', 'name', 'display name', 'your name'],
                    first_name: ['first name', 'given name', 'fname', 'first'],
                    last_name: ['last name', 'surname', 'family name', 'lname', 'last'],
                    date_of_birth: ['dob', 'date of birth', 'birthdate', 'born on'],
                    gender: ['gender', 'sex'],
                    email: ['email', 'e-mail', 'mail address', 'login'],
                    phone_number: ['phone', 'mobile', 'cell', 'telephone', 'contact number', 'phone_number'],
                    address_line1: ['address 1', 'address line 1', 'street', 'addr1', 'address'],
                    city: ['city', 'town', 'location'],
                    state: ['state', 'province', 'region', 'territory'],
                    country: ['country', 'nation'],
                    postal_code: ['zip', 'postal', 'postcode', 'pincode', 'zip code'],
                    linkedin: ['linkedin'],
                    github: ['github'],
                    resume_link: ['resume'],
                };

                for (const input of Array.from(inputs)) {
                    const htmlEl = input as any;
                    const value = (htmlEl.value || '').trim();
                    if (!value) continue;

                    const signals = [
                        htmlEl.name,
                        htmlEl.id,
                        htmlEl.placeholder,
                        getLabel(htmlEl),
                        htmlEl.getAttribute('aria-label')
                    ].map(s => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim());

                    for (const [profileKey, keywords] of Object.entries(FIELD_MAPPINGS)) {
                        if (capturedData[profileKey]) continue; // Already found a value for this
                        for (const signal of signals) {
                            if (!signal) continue;
                            if (keywords.some(k => signal === k || signal.includes(k) || k.includes(signal))) {
                                capturedData[profileKey] = value;
                                htmlEl.style.outline = '2px solid #4f46e5';
                                break;
                            }
                        }
                        if (capturedData[profileKey]) break;
                    }
                }

                respond(true, { capturedFields: capturedData, count: Object.keys(capturedData).length });
                return true;
            }

            // GET_FORM_SNAPSHOT: Deep scan of all inputs for engine analysis
            if (msgType === 'GET_FORM_SNAPSHOT') {
                const snapshot: any[] = [];
                const inputs = document.querySelectorAll('input:not([type="hidden"]), textarea, select');

                inputs.forEach((el: any) => {
                    const rect = el.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                        const elementId = `prism-${Math.random().toString(36).slice(2, 9)}`;
                        el.dataset.prismId = elementId; // Mark it for later filling

                        snapshot.push({
                            elementId,
                            tag: el.tagName.toLowerCase(),
                            type: el.type || '',
                            name: el.name || '',
                            id: el.id || '',
                            placeholder: el.placeholder || '',
                            label: getLabel(el),
                            surroundingText: getSurroundingText(el),
                            ariaLabel: el.getAttribute('aria-label') || '',
                            required: el.required || false,
                            value: el.value || ''
                        });
                    }
                });

                respond(true, snapshot);
                return true;
            }

            // SMART_FILL: Fills fields based on a mapping provided by the backend
            if (msgType === 'SMART_FILL') {
                const innerSmartFill = async () => {
                    const mapping = (payload as any).mapping || {};
                    let filledCount = 0;

                    for (const [prismId, value] of Object.entries(mapping)) {
                        const el = document.querySelector(`[data-prism-id="${prismId}"]`) as any;
                        if (el) {
                            try {
                                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                if (el.tagName === 'SELECT') {
                                    const options = Array.from(el.options) as HTMLOptionElement[];
                                    const bestOpt = options.find(opt =>
                                        opt.value === value ||
                                        opt.text.toLowerCase().includes(String(value).toLowerCase())
                                    );
                                    if (bestOpt) el.value = bestOpt.value;
                                } else {
                                    await typeText(el, String(value));
                                }
                                el.style.outline = '2px solid #00d2a0';
                                filledCount++;
                            } catch (e) {
                                console.error(`Failed to fill ${prismId}`, e);
                            }
                        }
                    }
                    return { filledCount };
                };

                innerSmartFill().then(res => respond(true, res)).catch(err => respond(false, undefined, String(err)));
                return true;
            }
            // EXTRACT_DATA: Extract structured data based on targets
            if (msgType === 'EXTRACT_DATA') {
                try {
                    const targets = (payload as any).targets || [];
                    const items: Array<Record<string, any>> = [];
                    const seenItems = new Set<string>();

                    // For each target, find matching elements
                    for (const target of targets) {
                        const description = target.description;
                        const selectors = target.selectors || [];
                        const dataType = target.dataType || 'text';

                        for (const selector of selectors) {
                            try {
                                const elements = document.querySelectorAll(selector);

                                for (const el of Array.from(elements)) {
                                    let value = '';

                                    // Extract value based on data type
                                    if (dataType === 'url' && el instanceof HTMLAnchorElement) {
                                        value = el.href;
                                    } else if (dataType === 'email' && el instanceof HTMLAnchorElement) {
                                        value = el.href.replace('mailto:', '');
                                    } else {
                                        value = (el.textContent || '').trim();

                                        // Clean up price values
                                        if (dataType === 'price') {
                                            value = value.replace(/[^\d.,]/g, '');
                                        }
                                    }

                                    if (!value) continue;

                                    // Create unique key to avoid duplicates
                                    const itemKey = `${description}:${value}`;
                                    if (seenItems.has(itemKey)) continue;
                                    seenItems.add(itemKey);

                                    items.push({
                                        [description]: value
                                    });

                                    // Limit results
                                    if (items.length >= 200) break;
                                }
                            } catch (e) {
                                console.error(`Selector failed: ${selector}`, e);
                            }

                            if (items.length >= 200) break;
                        }

                        if (items.length >= 200) break;
                    }

                    respond(true, {
                        items,
                        count: items.length,
                        extractedAt: Date.now(),
                        sourceUrl: location.href
                    });
                } catch (e) {
                    respond(false, undefined, String(e));
                }
                return true;
            }
        } catch (e) {
            respond(false, undefined, String(e));
            return true;
        }
        return false;
    });
})();


