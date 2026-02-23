/**
 * Secure Key Manager
 *
 * Encrypts API keys before storing in chrome.storage.local.
 * Uses Web Crypto API (SubtleCrypto) with AES-GCM.
 * The encryption key is derived from a device-bound salt + extension ID.
 */

const STORAGE_KEY = 'webpilot_encrypted_keys';
const SALT_KEY = 'webpilot_key_salt';

/**
 * Derive an AES-GCM key from a passphrase using PBKDF2.
 * The passphrase is the extension ID + a random salt, making it
 * unique per installation.
 */
async function deriveKey(salt: Uint8Array): Promise<CryptoKey> {
    // Use extension ID as the base passphrase (unique per install)
    const passphrase = chrome.runtime?.id || 'webpilot-local-dev-key';
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
        'raw',
        enc.encode(passphrase),
        'PBKDF2',
        false,
        ['deriveKey']
    );
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
}

/** Get or create the installation-unique salt */
async function getSalt(): Promise<Uint8Array> {
    const result = await chrome.storage.local.get(SALT_KEY);
    if (result[SALT_KEY]) {
        return new Uint8Array(result[SALT_KEY]);
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await chrome.storage.local.set({ [SALT_KEY]: Array.from(salt) });
    return salt;
}

/** Encrypt a plaintext string */
async function encrypt(plaintext: string): Promise<string> {
    const salt = await getSalt();
    const key = await deriveKey(salt);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const enc = new TextEncoder();
    const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        enc.encode(plaintext)
    );
    // Encode as base64: iv + ciphertext
    const combined = new Uint8Array(iv.length + new Uint8Array(ciphertext).length);
    combined.set(iv);
    combined.set(new Uint8Array(ciphertext), iv.length);
    return btoa(String.fromCharCode(...combined));
}

/** Decrypt a ciphertext string */
async function decrypt(encoded: string): Promise<string> {
    const salt = await getSalt();
    const key = await deriveKey(salt);
    const combined = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);
    const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ciphertext
    );
    return new TextDecoder().decode(plaintext);
}

export interface StoredKeys {
    [provider: string]: string; // encrypted key strings
}

/** Save an API key securely for a given provider */
export async function saveApiKey(provider: string, apiKey: string): Promise<void> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const existing: StoredKeys = result[STORAGE_KEY] || {};
    if (apiKey) {
        existing[provider] = await encrypt(apiKey);
    } else {
        delete existing[provider];
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: existing });
}

/** Load an API key for a given provider */
export async function loadApiKey(provider: string): Promise<string> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored: StoredKeys = result[STORAGE_KEY] || {};
    if (!stored[provider]) return '';
    try {
        return await decrypt(stored[provider]);
    } catch {
        // If decryption fails (e.g. salt was reset), return empty
        return '';
    }
}

/** Check if a key exists for a provider (without decrypting) */
export async function hasApiKey(provider: string): Promise<boolean> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored: StoredKeys = result[STORAGE_KEY] || {};
    return !!stored[provider];
}

/** Delete a stored key */
export async function deleteApiKey(provider: string): Promise<void> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored: StoredKeys = result[STORAGE_KEY] || {};
    delete stored[provider];
    await chrome.storage.local.set({ [STORAGE_KEY]: stored });
}

/** List providers that have stored keys */
export async function listStoredProviders(): Promise<string[]> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored: StoredKeys = result[STORAGE_KEY] || {};
    return Object.keys(stored);
}

/** Rotate (re-encrypt) all keys with a new salt */
export async function rotateKeys(): Promise<void> {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored: StoredKeys = result[STORAGE_KEY] || {};

    // Decrypt all keys with current salt
    const decrypted: Record<string, string> = {};
    for (const [provider, encrypted] of Object.entries(stored)) {
        try {
            decrypted[provider] = await decrypt(encrypted);
        } catch {
            // Skip keys that can't be decrypted
        }
    }

    // Generate new salt
    const newSalt = crypto.getRandomValues(new Uint8Array(16));
    await chrome.storage.local.set({ [SALT_KEY]: Array.from(newSalt) });

    // Re-encrypt all keys with new salt
    const reEncrypted: StoredKeys = {};
    for (const [provider, key] of Object.entries(decrypted)) {
        reEncrypted[provider] = await encrypt(key);
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: reEncrypted });
}

/**
 * Validate an API key by making a lightweight request to the provider.
 * Returns true if the key is valid.
 */
export async function validateApiKey(
    provider: string,
    apiKey: string,
    baseUrl: string
): Promise<{ valid: boolean; error?: string }> {
    try {
        switch (provider) {
            case 'ollama': {
                const res = await fetch(`${baseUrl.replace('/v1', '')}/api/tags`, {
                    signal: AbortSignal.timeout(5000),
                });
                return { valid: res.ok };
            }
            case 'openai': {
                const res = await fetch(`${baseUrl}/models`, {
                    headers: { Authorization: `Bearer ${apiKey}` },
                    signal: AbortSignal.timeout(5000),
                });
                if (res.status === 401) return { valid: false, error: 'Invalid API key' };
                return { valid: res.ok };
            }
            case 'gemini': {
                const res = await fetch(
                    `${baseUrl}/models?key=${apiKey}`,
                    { signal: AbortSignal.timeout(5000) }
                );
                if (res.status === 400 || res.status === 401)
                    return { valid: false, error: 'Invalid API key' };
                return { valid: res.ok };
            }
            case 'groq': {
                const res = await fetch(`${baseUrl}/models`, {
                    headers: { Authorization: `Bearer ${apiKey}` },
                    signal: AbortSignal.timeout(5000),
                });
                if (res.status === 401) return { valid: false, error: 'Invalid API key' };
                return { valid: res.ok };
            }
            case 'openrouter': {
                const res = await fetch(`${baseUrl}/models`, {
                    headers: { Authorization: `Bearer ${apiKey}` },
                    signal: AbortSignal.timeout(5000),
                });
                if (res.status === 401) return { valid: false, error: 'Invalid API key' };
                return { valid: res.ok };
            }
            default: {
                // Custom provider: try /models endpoint
                const res = await fetch(`${baseUrl}/models`, {
                    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
                    signal: AbortSignal.timeout(5000),
                });
                return { valid: res.ok };
            }
        }
    } catch (e) {
        return { valid: false, error: `Connection failed: ${String(e)}` };
    }
}
