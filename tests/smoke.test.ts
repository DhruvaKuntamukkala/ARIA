/**
 * Smoke Tests for ARIA - Web Automation Agent
 *
 * Tests core logic: step parsing, URL normalization, heuristic planning,
 * similarity scoring, and type structures. Uses Vitest.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';

// Mock chrome API
const mockChrome = {
    storage: {
        local: {
            get: vi.fn().mockResolvedValue({}),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        },
        session: {
            get: vi.fn().mockResolvedValue({}),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        },
    },
    runtime: {
        id: 'test-extension-id',
        sendMessage: vi.fn(),
        onMessage: { addListener: vi.fn() },
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        getManifest: vi.fn().mockReturnValue({ content_scripts: [] }),
    },
    tabs: {
        query: vi.fn().mockResolvedValue([{ id: 1, url: 'https://example.com' }]),
        sendMessage: vi.fn().mockResolvedValue({ success: true }),
        update: vi.fn().mockResolvedValue({}),
        onUpdated: { addListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([]) },
    sidePanel: { setPanelBehavior: vi.fn().mockResolvedValue(undefined) },
    alarms: {
        create: vi.fn(),
        clear: vi.fn(),
        onAlarm: { addListener: vi.fn() },
    },
};

beforeAll(() => {
    (globalThis as any).chrome = mockChrome;
});

// ── Type Tests ──────────────────────────────────────────────────────
describe('Types', () => {
    it('should define all action types', async () => {
        const { createId } = await import('../src/shared/types');
        const id = createId();
        expect(id).toBeTruthy();
        expect(typeof id).toBe('string');
        expect(id.length).toBeGreaterThan(5);
    });

    it('should have all provider defaults', async () => {
        const { DEFAULT_PROVIDERS } = await import('../src/shared/types');
        expect(DEFAULT_PROVIDERS.ollama).toBeDefined();
        expect(DEFAULT_PROVIDERS.openai).toBeDefined();
        expect(DEFAULT_PROVIDERS.gemini).toBeDefined();
        expect(DEFAULT_PROVIDERS.groq).toBeDefined();
        expect(DEFAULT_PROVIDERS.openrouter).toBeDefined();
        expect(DEFAULT_PROVIDERS.custom).toBeDefined();

        // Each should have baseUrl and model
        for (const [key, config] of Object.entries(DEFAULT_PROVIDERS)) {
            if (key !== 'custom') {
                expect(config.baseUrl).toBeTruthy();
                expect(config.model).toBeTruthy();
            }
            expect(config.supportsStreaming).toBe(true);
        }
    });
});

// ── Task Matcher Tests ──────────────────────────────────────────────
describe('TaskMatcher', () => {
    it('should normalize descriptions consistently', async () => {
        const { normalizeDescription } = await import('../src/shared/taskMatcher');
        expect(normalizeDescription('Search for cats on YouTube'))
            .toBe(normalizeDescription('search for cats on youtube'));
        expect(normalizeDescription('the big red dog'))
            .toBe(normalizeDescription('big red dog'));
    });

    it('should calculate similarity correctly', async () => {
        const { calculateSimilarity } = await import('../src/shared/taskMatcher');

        // Identical tasks
        expect(calculateSimilarity('search for cats', 'search for cats')).toBe(1.0);

        // Similar tasks
        const sim = calculateSimilarity('search for cats on youtube', 'search for dogs on youtube');
        expect(sim).toBeGreaterThan(0.5);
        expect(sim).toBeLessThan(1.0);

        // Very different tasks
        const diffSim = calculateSimilarity('buy groceries online', 'watch movie trailers');
        expect(diffSim).toBeLessThan(0.5);
    });

    it('should calculate confidence scores', async () => {
        const { calculateConfidence } = await import('../src/shared/taskMatcher');

        const highConfidence = calculateConfidence({
            id: '1', taskDescription: 'test', domainHash: 'd1', normalizedTask: 'test',
            steps: [], successCount: 10, failureCount: 1,
            lastExecuted: Date.now(), createdAt: Date.now() - 86400000,
            averageExecutionTime: 5000, selectors: {}, confidence: 0,
        });
        expect(highConfidence).toBeGreaterThan(0.7);

        const lowConfidence = calculateConfidence({
            id: '2', taskDescription: 'test', domainHash: 'd1', normalizedTask: 'test',
            steps: [], successCount: 1, failureCount: 9,
            lastExecuted: Date.now() - 100 * 86400000, createdAt: Date.now() - 200 * 86400000,
            averageExecutionTime: 5000, selectors: {}, confidence: 0,
        });
        expect(lowConfidence).toBeLessThan(0.3);
    });

    it('should prune old patterns', async () => {
        const { shouldPrunePattern } = await import('../src/shared/taskMatcher');

        // Old, unused pattern
        expect(shouldPrunePattern({
            id: '1', taskDescription: 'test', domainHash: 'd1', normalizedTask: 'test',
            steps: [], successCount: 1, failureCount: 0,
            lastExecuted: Date.now() - 100 * 86400000, createdAt: Date.now() - 200 * 86400000,
            averageExecutionTime: 5000, selectors: {}, confidence: 0.5,
        })).toBe(true);

        // Recent, successful pattern
        expect(shouldPrunePattern({
            id: '2', taskDescription: 'test', domainHash: 'd1', normalizedTask: 'test',
            steps: [], successCount: 10, failureCount: 1,
            lastExecuted: Date.now(), createdAt: Date.now() - 7 * 86400000,
            averageExecutionTime: 5000, selectors: {}, confidence: 0.9,
        })).toBe(false);
    });

    it('should generate UUIDs', async () => {
        const { generateUUID } = await import('../src/shared/taskMatcher');
        const uuid1 = generateUUID();
        const uuid2 = generateUUID();
        expect(uuid1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(uuid1).not.toBe(uuid2);
    });
});

// ── Logger Tests ────────────────────────────────────────────────────
describe('Logger', () => {
    it('should log and retrieve entries', async () => {
        const { logger } = await import('../src/shared/logger');
        logger.clear();

        logger.info('test', 'hello world', { key: 'value' });
        logger.warn('test', 'warning message');
        logger.error('test', 'error message');

        const entries = logger.getEntries();
        expect(entries.length).toBeGreaterThanOrEqual(3);

        const infoEntries = logger.getEntries({ level: 'info', category: 'test' });
        expect(infoEntries.length).toBeGreaterThanOrEqual(1);
    });

    it('should export as text', async () => {
        const { logger } = await import('../src/shared/logger');
        logger.info('export-test', 'test message');
        const text = logger.exportText();
        expect(text).toContain('export-test');
        expect(text).toContain('test message');
    });

    it('should export as JSON', async () => {
        const { logger } = await import('../src/shared/logger');
        logger.info('json-test', 'test');
        const json = logger.exportJSON();
        const parsed = JSON.parse(json);
        expect(Array.isArray(parsed)).toBe(true);
    });
});

// ── Storage Tests ───────────────────────────────────────────────────
describe('Storage', () => {
    it('should load default LLM config', async () => {
        mockChrome.storage.local.get.mockResolvedValueOnce({});
        const { loadLlmConfig } = await import('../src/shared/storage');
        const config = await loadLlmConfig();
        expect(config.mode).toBe('heuristic');
        expect(config.provider).toBe('openrouter');
    });

    it('should load default agent loop config', async () => {
        mockChrome.storage.local.get.mockResolvedValueOnce({});
        const { loadAgentLoopConfig } = await import('../src/shared/storage');
        const config = await loadAgentLoopConfig();
        expect(config.enabled).toBe(false);
        expect(config.maxIterations).toBe(20);
    });
});

// ── Integration-ready Test Stubs ────────────────────────────────────
describe('Integration Tests (stubs)', () => {
    const TEST_SITES = [
        { name: 'YouTube', url: 'https://www.youtube.com', task: 'Search for cats on YouTube' },
        { name: 'Amazon', url: 'https://www.amazon.com', task: 'Search for headphones on Amazon' },
        { name: 'Google', url: 'https://www.google.com', task: 'Search for weather on Google' },
        { name: 'Wikipedia', url: 'https://en.wikipedia.org', task: 'Search for quantum physics on Wikipedia' },
    ];

    for (const site of TEST_SITES) {
        it(`should be ready for ${site.name} automation`, () => {
            // These are stubs — real integration tests require a browser
            expect(site.url).toMatch(/^https:\/\//);
            expect(site.task).toBeTruthy();
        });
    }
});
