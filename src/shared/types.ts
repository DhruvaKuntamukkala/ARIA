// ── Bus / Message Types ─────────────────────────────────────────────
export type BusTarget = 'activeTab' | 'background';

export interface BusRequest {
	id: string;
	type: string;
	payload?: unknown;
	target: BusTarget;
}

export interface BusResponse<T = unknown> {
	id: string;
	success: boolean;
	data?: T;
	error?: string;
}

export const createId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// ── LLM Provider Types ─────────────────────────────────────────────
export type LlmProvider = 'ollama' | 'openai' | 'gemini' | 'groq' | 'openrouter' | 'custom';

export interface ProviderConfig {
	provider: LlmProvider;
	baseUrl: string;
	apiKey: string;
	model: string;
	/** Whether this provider supports streaming */
	supportsStreaming: boolean;
	/** Whether the key has been validated */
	validated: boolean;
	/** Priority for failover (lower = higher priority) */
	priority: number;
}

export const DEFAULT_PROVIDERS: Record<LlmProvider, Omit<ProviderConfig, 'apiKey' | 'validated' | 'priority'>> = {
	ollama: {
		provider: 'ollama',
		baseUrl: 'http://127.0.0.1:11434/v1',
		model: 'qwen2.5:14b',
		supportsStreaming: true,
	},
	openai: {
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
		model: 'gpt-4o-mini',
		supportsStreaming: true,
	},
	gemini: {
		provider: 'gemini',
		baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
		model: 'gemini-2.0-flash',
		supportsStreaming: true,
	},
	groq: {
		provider: 'groq',
		baseUrl: 'https://api.groq.com/openai/v1',
		model: 'llama-3.3-70b-versatile',
		supportsStreaming: true,
	},
	openrouter: {
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
		model: 'qwen/qwen-2.5-32b-instruct',
		supportsStreaming: true,
	},
	custom: {
		provider: 'custom',
		baseUrl: '',
		model: '',
		supportsStreaming: true,
	},
};

// ── Detection Strategy ──────────────────────────────────────────────
export type DetectionStrategy = 'dom' | 'a11y' | 'vision';

// ── LLM Config (persisted) ──────────────────────────────────────────
export interface LlmConfig {
	mode: 'heuristic' | 'llm';
	provider: LlmProvider;
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	agentLoop?: boolean;
	maxSteps?: number;
	detectionStrategy?: DetectionStrategy;
	useVisionFallback?: boolean;
	/** Encrypted API keys keyed by provider */
	encryptedKeys?: Record<string, string>;
}

// ── Agent Loop Config ───────────────────────────────────────────────
export interface AgentLoopConfig {
	enabled: boolean;
	maxIterations: number;
}

// ── Task Step Types ─────────────────────────────────────────────────
export type ActionType = 'NAVIGATE' | 'NEW_TAB' | 'FIND' | 'TYPE' | 'CLICK' | 'WAIT' | 'SELECT' | 'UPLOAD' | 'DONE' | 'SCROLL' | 'EXTRACT_CONTENT' | 'EXTRACT_DATA' | 'HIGHLIGHT' | 'ERROR';

export interface TaskStep {
	action: ActionType;
	target?: string;
	value?: string;
	url?: string;
}

export interface InternalStep extends TaskStep {
	ok?: boolean;
	error?: string;
}

// ── Task History Memory Types ───────────────────────────────────────
export interface TaskHistoryEntry {
	id: string;
	taskDescription: string;
	domainHash: string;
	normalizedTask: string;
	steps: TaskStep[];
	successCount: number;
	failureCount: number;
	lastExecuted: number;
	createdAt: number;
	averageExecutionTime: number;
	selectors: Record<string, string>;
	confidence: number;
}

export interface HistoryIndex {
	version: number;
	domains: Record<string, string[]>;
	totalEntries: number;
	lastUpdated: number;
}

// ── Streaming Types ─────────────────────────────────────────────────
export interface StreamToken {
	text: string;
	done: boolean;
	/** Optional reasoning/thinking token (for models that support it) */
	reasoning?: string;
}

export type StreamCallback = (token: StreamToken) => void;

// ── Log Types ───────────────────────────────────────────────────────
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
	timestamp: number;
	level: LogLevel;
	category: string;
	message: string;
	data?: unknown;
}

// ── Snapshot Types ───────────────────────────────────────────────────
export interface SnapshotElement {
	tag: string;
	attrs: Record<string, string | null>;
	text: string;
	rect: { x: number; y: number; w: number; h: number } | null;
	guess: string;
}

export interface PageSnapshot {
	url: string;
	title: string;
	elements: SnapshotElement[];
	metadata?: {
		totalInteractive: number;
		inputCount: number;
		buttonCount: number;
		linkCount: number;
		hasSearchBox: boolean;
		hasForm: boolean;
		readyState: string;
	};
}
