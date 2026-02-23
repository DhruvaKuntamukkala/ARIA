/**
 * Multi-Provider LLM Client with Streaming
 *
 * Supports: Ollama, OpenAI, Gemini, Groq, OpenRouter, and any OpenAI-compatible API.
 * Features: SSE streaming, automatic failover, provider-specific optimizations.
 */

import type { LlmProvider, StreamCallback, StreamToken, LlmConfig } from './types';
import { loadApiKey } from './keyManager';
import { logger } from './logger';

// ── Model-specific configurations ───────────────────────────────────
interface ModelConfig {
	temperature: number;
	maxTokens: number;
	systemPromptStyle?: 'chat' | 'instruct' | 'plain';
}

const MODEL_CONFIGS: Record<string, Partial<ModelConfig>> = {
	'qwen/qwen-2.5-32b-instruct': { temperature: 0.1, maxTokens: 512, systemPromptStyle: 'instruct' },
	'qwen/qwen-2.5-72b-instruct': { temperature: 0.1, maxTokens: 512, systemPromptStyle: 'instruct' },
	'qwen2.5:14b': { temperature: 0.1, maxTokens: 512, systemPromptStyle: 'instruct' },
	'qwen2.5:32b': { temperature: 0.1, maxTokens: 512, systemPromptStyle: 'instruct' },
	'meta-llama/llama-3.3-70b-instruct': { temperature: 0.15, maxTokens: 512 },
	'llama-3.3-70b-versatile': { temperature: 0.15, maxTokens: 512 },
	'gpt-4o-mini': { temperature: 0.1, maxTokens: 512 },
	'gpt-4o': { temperature: 0.1, maxTokens: 1024 },
	'gemini-2.0-flash': { temperature: 0.1, maxTokens: 1024 },
	'gemini-1.5-pro': { temperature: 0.1, maxTokens: 1024 },
};

function getModelConfig(model: string): ModelConfig {
	const specific = MODEL_CONFIGS[model];
	return {
		temperature: specific?.temperature ?? 0.1,
		maxTokens: specific?.maxTokens ?? 512,
		systemPromptStyle: specific?.systemPromptStyle ?? 'chat',
	};
}

// ── Loading LLM config from storage ─────────────────────────────────
export async function loadLlmConfig(): Promise<LlmConfig> {
	const fallback: LlmConfig = { mode: 'heuristic', provider: 'openrouter' };
	try {
		const result = await chrome.storage.local.get('llm_config');
		return result.llm_config || fallback;
	} catch {
		return fallback;
	}
}

export async function saveLlmConfig(config: LlmConfig): Promise<void> {
	await chrome.storage.local.set({ llm_config: config });
}

// ── Get effective API key (from keyManager or fallback to config) ────
async function getApiKey(config: LlmConfig): Promise<string> {
	// Try encrypted key store first
	const provider = config.provider || 'custom';
	const encrypted = await loadApiKey(provider);
	if (encrypted) return encrypted;
	// Fallback to plain config
	return config.apiKey || '';
}

// ── Get effective base URL for provider ─────────────────────────────
function getBaseUrl(config: LlmConfig): string {
	if (config.baseUrl) return config.baseUrl;
	switch (config.provider) {
		case 'ollama': return 'http://127.0.0.1:11434/v1';
		case 'openai': return 'https://api.openai.com/v1';
		case 'gemini': return 'https://generativelanguage.googleapis.com/v1beta';
		case 'groq': return 'https://api.groq.com/openai/v1';
		case 'openrouter': return 'https://openrouter.ai/api/v1';
		default: return config.baseUrl || '';
	}
}

// ── Clean LLM output (remove thinking tags, etc.) ───────────────────
function cleanLlmOutput(text: string): string {
	let cleaned = text;
	// Remove <think>...</think> blocks (Qwen, DeepSeek R1 style)
	cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '');
	// Remove <|begin_of_text|> style markers
	cleaned = cleaned.replace(/<\|[^|]+\|>/g, '');
	// Remove markdown code fences if the response is wrapped
	if (cleaned.trim().startsWith('```')) {
		cleaned = cleaned.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```\s*$/, '');
	}
	return cleaned.trim();
}

// ── Gemini API (different format from OpenAI) ───────────────────────
async function callGemini(
	config: LlmConfig,
	prompt: string,
	systemPrompt: string,
	onToken?: StreamCallback
): Promise<string> {
	const apiKey = await getApiKey(config);
	const model = config.model || 'gemini-2.0-flash';
	const modelConfig = getModelConfig(model);
	const baseUrl = getBaseUrl(config);

	const body = {
		contents: [
			{ role: 'user', parts: [{ text: systemPrompt + '\n\n' + prompt }] }
		],
		generationConfig: {
			temperature: modelConfig.temperature,
			maxOutputTokens: modelConfig.maxTokens,
		},
	};

	if (onToken) {
		// Streaming via SSE
		const url = `${baseUrl}/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});

		if (!res.ok) {
			const errText = await res.text();
			throw new Error(`Gemini API error ${res.status}: ${errText}`);
		}

		let fullText = '';
		const reader = res.body?.getReader();
		if (!reader) throw new Error('No response body');

		const decoder = new TextDecoder();
		let buffer = '';

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split('\n');
			buffer = lines.pop() || '';

			for (const line of lines) {
				if (!line.startsWith('data: ')) continue;
				const data = line.slice(6);
				if (data === '[DONE]') {
					onToken({ text: '', done: true });
					break;
				}
				try {
					const parsed = JSON.parse(data);
					const text = parsed?.candidates?.[0]?.content?.parts?.[0]?.text || '';
					if (text) {
						fullText += text;
						onToken({ text, done: false });
					}
				} catch { /* ignore parse errors in stream */ }
			}
		}

		onToken({ text: '', done: true });
		return cleanLlmOutput(fullText);
	} else {
		// Non-streaming
		const url = `${baseUrl}/models/${model}:generateContent?key=${apiKey}`;
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});

		if (!res.ok) {
			const errText = await res.text();
			throw new Error(`Gemini API error ${res.status}: ${errText}`);
		}

		const json = await res.json();
		const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
		return cleanLlmOutput(text);
	}
}

// ── OpenAI-compatible API (OpenAI, Groq, OpenRouter, Ollama, Custom) ─
async function callOpenAICompatible(
	config: LlmConfig,
	prompt: string,
	systemPrompt: string,
	onToken?: StreamCallback
): Promise<string> {
	const apiKey = await getApiKey(config);
	const model = config.model || 'gpt-4o-mini';
	const modelConfig = getModelConfig(model);
	const baseUrl = getBaseUrl(config);

	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
	};
	if (apiKey) {
		headers['Authorization'] = `Bearer ${apiKey}`;
	}
	// OpenRouter specific headers
	if (config.provider === 'openrouter') {
		headers['HTTP-Referer'] = 'chrome-extension://webpilot';
		headers['X-Title'] = 'WebPilot Agent';
	}

	const messages = [
		{ role: 'system', content: systemPrompt },
		{ role: 'user', content: prompt },
	];

	const body: Record<string, unknown> = {
		model,
		messages,
		temperature: modelConfig.temperature,
		max_tokens: modelConfig.maxTokens,
		stream: !!onToken,
	};

	// Provider-specific tweaks
	if (config.provider === 'groq') {
		// Groq prefers lower temps and has strict token limits
		body.max_tokens = Math.min(modelConfig.maxTokens, 1024);
	}

	const url = `${baseUrl}/chat/completions`;
	const res = await fetch(url, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
	});

	if (!res.ok) {
		const errText = await res.text();
		throw new Error(`LLM API error ${res.status}: ${errText}`);
	}

	if (onToken && res.body) {
		// SSE streaming
		let fullText = '';
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split('\n');
			buffer = lines.pop() || '';

			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed.startsWith('data: ')) continue;
				const data = trimmed.slice(6);
				if (data === '[DONE]') {
					onToken({ text: '', done: true });
					break;
				}
				try {
					const parsed = JSON.parse(data);
					const delta = parsed?.choices?.[0]?.delta?.content || '';
					const reasoning = parsed?.choices?.[0]?.delta?.reasoning_content || '';
					if (delta || reasoning) {
						fullText += delta;
						onToken({ text: delta, done: false, reasoning });
					}
				} catch { /* ignore parse errors */ }
			}
		}

		onToken({ text: '', done: true });
		return cleanLlmOutput(fullText);
	} else {
		// Non-streaming
		const json = await res.json();
		const text = json?.choices?.[0]?.message?.content || '';
		return cleanLlmOutput(text);
	}
}

// ── Main API: planWithLLM ───────────────────────────────────────────
/**
 * Send a prompt to the configured LLM provider.
 * Supports streaming via the `onToken` callback.
 */
export async function planWithLLM(
	prompt: string,
	onToken?: StreamCallback
): Promise<string> {
	const config = await loadLlmConfig();
	const provider = config.provider || 'openrouter';

	const systemPrompt = `You are an intelligent web automation agent. You analyze real web page DOM snapshots and decide the single best next action to accomplish the user's task.

Think step by step:
1. READ the page snapshot — identify forms, inputs, buttons, links, dropdowns, date pickers, autocomplete suggestions
2. UNDERSTAND what the user wants (e.g. search flights, fill form, click button)
3. DECIDE the single best next action right now
4. For multi-field forms, fill fields ONE AT A TIME

ACTIONS (output exactly ONE per response):
- NEW_TAB:<url> — Open a new tab with URL
- NAVIGATE:<url> — Navigate current tab to URL
- FIND:<description> — Find element by natural language (e.g. "from city input", "search button")
- CLICK:<css_selector> — Click element by CSS selector from snapshot
- TYPE:<css_selector>:<text> — Type into a field (use AUTO after FIND)
- PRESS_ENTER — Press Enter on focused element
- SELECT:<css_selector>:<value> — Select dropdown option
- SCROLL:<up|down> — Scroll page
- WAIT:<ms> — Wait (max 1000ms)
- DONE — Task complete

RULES:
1. Output EXACTLY ONE action line. No explanations.
2. Use CSS selectors from snapshot when available, otherwise FIND.
3. After FIND, use AUTO as selector: TYPE:AUTO:Mumbai
4. For multi-field forms (travel, booking): click field → type → wait for autocomplete → click suggestion
5. When autocomplete shows, CLICK the correct suggestion
6. For date pickers: click date field → click correct date
7. Check snapshot state before deciding action
8. DONE only when task is visibly complete
9. Skip fields that already have the correct value
10. Use real URLs (e.g. https://www.makemytrip.com)`;

	logger.info('LLM', `Calling ${provider}/${config.model || 'default'}`, {
		promptLength: prompt.length,
		streaming: !!onToken,
	});

	const startTime = Date.now();

	try {
		let result: string;

		if (provider === 'gemini') {
			result = await callGemini(config, prompt, systemPrompt, onToken);
		} else {
			result = await callOpenAICompatible(config, prompt, systemPrompt, onToken);
		}

		logger.info('LLM', `Response received in ${Date.now() - startTime}ms`, {
			responseLength: result.length,
		});

		return result;
	} catch (error) {
		logger.error('LLM', `Provider ${provider} failed: ${error}`, { error: String(error) });

		// Attempt failover to next provider if configured
		const failoverResult = await attemptFailover(config, prompt, systemPrompt, onToken);
		if (failoverResult !== null) return failoverResult;

		throw error;
	}
}

// ── Failover logic ──────────────────────────────────────────────────
const FAILOVER_ORDER: LlmProvider[] = ['groq', 'openrouter', 'openai', 'ollama'];

async function attemptFailover(
	originalConfig: LlmConfig,
	prompt: string,
	systemPrompt: string,
	onToken?: StreamCallback
): Promise<string | null> {
	for (const provider of FAILOVER_ORDER) {
		if (provider === originalConfig.provider) continue;

		const apiKey = await loadApiKey(provider);
		if (!apiKey && provider !== 'ollama') continue;

		logger.warn('LLM', `Attempting failover to ${provider}`);

		try {
			const fallbackConfig: LlmConfig = {
				...originalConfig,
				provider,
				apiKey,
			};

			if (provider === 'gemini') {
				return await callGemini(fallbackConfig, prompt, systemPrompt, onToken);
			} else {
				return await callOpenAICompatible(fallbackConfig, prompt, systemPrompt, onToken);
			}
		} catch (e) {
			logger.warn('LLM', `Failover to ${provider} also failed: ${e}`);
		}
	}

	return null;
}

// ── planSiteApproach (planning phase) ───────────────────────────────
export interface SiteApproach {
	startUrl: string;
	approach: string;
}

export async function planSiteApproach(task: string): Promise<SiteApproach> {
	const prompt = `Given this user task: "${task}"

Determine:
1. What website URL to start at (use real, complete URLs like https://www.makemytrip.com)
2. A detailed step-by-step approach to complete the task on that website

Think about:
- What forms need to be filled?
- What fields need values (search boxes, city inputs, date pickers, dropdowns)?
- What buttons need to be clicked?
- Will there be autocomplete suggestions to select?
- What's the correct order of actions?

Format your response EXACTLY like this:
START_URL: https://example.com
APPROACH:
- Step 1: description
- Step 2: description
- ...

Be specific and practical. Use real website URLs.`;

	try {
		const response = await planWithLLM(prompt);
		const urlMatch = response.match(/START_URL:\s*(.+)/i);
		const approachMatch = response.match(/APPROACH:\s*([\s\S]+)/i);

		return {
			startUrl: urlMatch?.[1]?.trim() || '',
			approach: approachMatch?.[1]?.trim() || response,
		};
	} catch {
		return { startUrl: '', approach: '' };
	}
}

// ── Prompt helpers ──────────────────────────────────────────────────

/** Optimize a snapshot for token efficiency */
export function optimizeSnapshot(snapshot: any): any {
	if (!snapshot?.elements) return snapshot;

	const optimized = { ...snapshot };
	optimized.elements = snapshot.elements
		.filter((el: any) => {
			// Remove invisible/useless elements
			if (!el.rect || el.rect.w === 0 || el.rect.h === 0) return false;
			// Remove elements with no distinguishing features
			if (!el.attrs?.id && !el.attrs?.name && !el.attrs?.ariaLabel &&
				!el.attrs?.placeholder && !el.text && !el.attrs?.role) return false;
			return true;
		})
		.slice(0, 100) // Limit to 100 elements
		.map((el: any) => {
			// Strip null attributes
			const attrs: Record<string, string> = {};
			for (const [k, v] of Object.entries(el.attrs || {})) {
				if (v) attrs[k] = v as string;
			}
			return {
				tag: el.tag,
				...(Object.keys(attrs).length > 0 ? { attrs } : {}),
				...(el.text ? { text: el.text.slice(0, 60) } : {}),
				...(el.guess ? { sel: el.guess } : {}),
			};
		});

	return optimized;
}

/** Create a prompt for the next action in agent loop */
export function createNextActionPrompt(options: {
	snapshot: any;
	task: string;
	recentSteps: any[];
	siteApproach?: string;
	memory?: string;
}): string {
	const { snapshot, task, recentSteps, siteApproach, memory } = options;

	const snapshotStr = JSON.stringify(snapshot, null, 0);
	const recentStr = recentSteps.slice(-8).map(s => {
		const parts = [s.action];
		if (s.target) parts.push(s.target);
		if (s.value) parts.push(s.value);
		if (s.url) parts.push(s.url);
		if (s.ok === false) parts.push(`[FAILED: ${s.error || 'unknown'}]`);
		return parts.join(' ');
	}).join('\n');

	let prompt = `TASK: ${task}\n\nCURRENT PAGE:\n${snapshotStr}\n`;

	if (siteApproach) {
		prompt += `\nPLANNED APPROACH:\n${siteApproach}\n`;
	}

	if (memory) {
		prompt += `\nPAST EXPERIENCE:\n${memory}\n`;
	}

	if (recentStr) {
		prompt += `\nRECENT ACTIONS:\n${recentStr}\n`;
	}

	prompt += `\nWhat is the SINGLE next action? Output exactly one line.`;

	return prompt;
}

/** Create a prompt for single-shot planning */
export function createOptimizedPrompt(snapshot: any, task: string): string {
	const snapshotStr = JSON.stringify(snapshot, null, 0);
	return `TASK: ${task}\n\nPAGE SNAPSHOT:\n${snapshotStr}\n\nGenerate all steps needed to complete this task. Output one action per line.`;
}
