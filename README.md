# ARIA – Autonomous Responsive Intelligent Agent

A Chrome extension that automates web tasks using AI planning and intelligent element detection. Built for Samsung Web Agentic AI demonstration.

## 🎯 What It Does

ARIA is a Chrome extension that understands natural language commands and executes them on **any website**. It can navigate, search, click, type, fill forms, extract data, and summarize pages — all autonomously.

**Example commands**:
- `Search for lofi hip hop on YouTube`
- `Search for iPhone 15 Pro Max on Amazon`
- `Search for quantum physics on Wikipedia`
- `Fill this job application form`
- `Summarize this article`
- `Extract product prices from this page`

## ✨ Key Features

### 🤖 Multi-Provider LLM Support
Connect to **any** LLM provider with runtime switching:
| Provider | Model | Notes |
|----------|-------|-------|
| **Ollama** (local) | `qwen2.5:14b` | Free, private, no API key needed |
| **OpenAI** | `gpt-4o-mini` | Fast, reliable |
| **Google Gemini** | `gemini-2.0-flash` | Native API (not OpenAI-compatible) |
| **Groq** | `llama-3.3-70b-versatile` | Ultra-fast inference |
| **OpenRouter** | `qwen/qwen-2.5-32b-instruct` | Multi-model gateway |
| **Custom** | Any | Any OpenAI-compatible API |

### 📡 Real-Time Streaming
SSE token streaming from all providers with live output display in the panel.

### 🧠 Memory System
- Learns from successful task executions
- Replays known patterns instantly (no LLM call needed)
- Memory-augmented prompts for better performance
- Automatic pruning of old/failed patterns

### 🔒 Encrypted Key Storage
API keys encrypted with AES-GCM using Web Crypto API:
- PBKDF2 key derivation from extension ID + random salt
- Keys never stored in plaintext
- Per-installation unique encryption
- Key rotation support

### 🔄 Agent Loop (Observe → Think → Act → Verify)
Generalized multi-turn execution with:
- Exponential backoff retries (3 attempts per step)
- Consecutive failure detection (auto-abort after 5)
- Wait loop detection (prevents infinite waits)
- Automatic provider failover

### 🎨 Premium UI
Dark theme with glassmorphism, micro-animations, and:
- Provider/model selector with auto-fill
- API key validation badge
- Live streaming output
- Action step visualizer
- Structured log viewer with export
- Collapsible settings cards

### 📊 Structured Logging
- Levels: debug, info, warn, error
- Categories for filtering
- Export as JSON or plain text
- Persistence to chrome.storage

### 🔍 Detection Strategies
- **DOM Snapshot** (default) — Full interactive element scan
- **Accessibility Tree** — Faster, semantic-based
- **Vision Model** — Screenshot-based fallback

### 📋 Specialized Workflows
- **Form Filling** — Auto-detects fields, LLM-assisted data extraction
- **Data Extraction** — Structured data with CSV/JSON export
- **Summarization** — Page content analysis with key points

## 🚀 Quick Start

### Step 1: Install Dependencies

```bash
npm install
npm run build
```

### Step 2: Load Extension in Chrome

1. Open Chrome → `chrome://extensions/`
2. Enable **"Developer mode"** (toggle in top-right)
3. Click **"Load unpacked"**
4. Select the `dist` folder

### Step 3: Configure a Provider

1. Click the ARIA extension icon → side panel opens
2. Expand **⚙️ Provider & Model**
3. Select your provider and enter your API key
4. Click **Save Settings**
5. Click **🔑 Validate Key** to verify

#### Quick Test (No API Key)
Select **Mode: Heuristic** to test basic search tasks on YouTube, Amazon, Google, and Wikipedia.

## 📁 Project Structure

```
ARIA-Autonomous-Responsive-Intelligent-Agent/
├── src/
│   ├── manifest.ts          # Chrome extension manifest (MV3)
│   ├── background.ts        # Service worker (crash recovery, keep-alive)
│   ├── content.ts           # Content script (DOM interaction, element finding)
│   ├── panel.ts             # Side panel logic (agent loop, UI, workflows)
│   ├── panel.html           # Side panel UI (premium dark theme)
│   ├── stealth-inject.ts    # Anti-bot detection bypass
│   ├── shared/
│   │   ├── types.ts         # All TypeScript interfaces (single source of truth)
│   │   ├── llmClient.ts     # Multi-provider LLM client with streaming
│   │   ├── storage.ts       # Chrome storage helpers + memory context
│   │   ├── logger.ts        # Structured logging system
│   │   ├── keyManager.ts    # AES-GCM encrypted key storage
│   │   ├── taskMatcher.ts   # Fuzzy matching for task history
│   │   ├── taskClassifier.ts # Task type classification
│   │   ├── stealth.ts       # Anti-detection utilities
│   │   ├── userProfile.ts   # User profile for form filling
│   │   ├── sitePatterns.ts  # Site-specific patterns
│   │   ├── communityPatterns.ts # Community patterns
│   │   ├── telemetry.ts     # Usage telemetry
│   │   ├── visionClient.ts  # Vision model client
│   │   └── accessibilitySnapshot.ts # A11y tree snapshot
│   └── workflows/
│       ├── formFilling.ts   # Form detection & filling
│       ├── dataExtraction.ts # Structured data extraction
│       └── summarization.ts # Page summarization
├── tests/
│   └── smoke.test.ts        # Vitest smoke tests (16 tests)
├── dist/                    # Build output (load this in Chrome)
├── package.json
├── tsconfig.json
├── vite.config.ts
└── README.md
```

## 🏗️ Architecture

### Message Flow

```
Side Panel (UI) → Background Service Worker → Content Script → DOM
     ↑                                              ↓
     └──────────── Progress Updates ────────────────┘
```

### Agent Loop

```
1. OBSERVE  → Take page snapshot (DOM / A11y / Vision)
2. THINK    → Send to LLM with task + context + memory
3. ACT      → Execute action with retry (up to 3x)
4. VERIFY   → Check for stuck loops, failures
5. REPEAT   → Until DONE or max iterations
```

### Supported Actions

| Action | Description | Example |
|--------|-------------|---------|
| `NAVIGATE` | Go to a URL | `NAVIGATE:https://youtube.com` |
| `FIND` | Locate element by description | `FIND:search box` |
| `TYPE` | Enter text | `TYPE:AUTO:hello world` |
| `CLICK` | Click an element | `CLICK:#submit-btn` |
| `WAIT` | Wait for duration | `WAIT:2000` |
| `SELECT` | Select dropdown option | `SELECT:#country:USA` |
| `SCROLL` | Scroll page | `SCROLL:down` |
| `DONE` | Task complete | `DONE` |

## 🔧 Development

```bash
npm install          # Install dependencies
npm run dev          # Build with watch mode
npm run build        # Build for production
npm test             # Run tests (vitest)
```

## 🐛 Troubleshooting

| Issue | Solution |
|-------|----------|
| Element not found | Enable LLM mode for better detection |
| LLM returns no steps | Check API key, try different model |
| Connection error | Reload page after loading extension |
| Slow performance | Try Groq (fastest) or local Ollama |

## 📜 License

Built with open-source tools under permissive licenses:
- **TypeScript** (Apache 2.0)
- **Vite** (MIT)
- **Chrome Extension APIs** (Google)

Recommended LLMs — all open-source with permissive licenses:
- **Qwen 2.5** (Apache 2.0) — Recommended
- **Llama 3.3** (Llama 3 Community License)
- **Gemini Flash** (Google Terms)

---

Built for Samsung Web Agentic AI demonstration.
