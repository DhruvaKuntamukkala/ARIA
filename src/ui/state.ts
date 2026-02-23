
/**
 * ARIA UI State Management
 */

interface UIState {
    lastSession: string | null;
    selectedProfile: string | null;
    selectedProvider: string | null;
    selectedModel: string | null;
    theme: 'dark' | 'light';
}

export async function saveUIState(state: Partial<UIState>) {
    const existing = await loadUIState();
    const updated = { ...existing, ...state };
    await chrome.storage.local.set({ ui_state: updated });
}

export async function loadUIState(): Promise<UIState> {
    const data = await chrome.storage.local.get('ui_state');
    return data.ui_state || {
        lastSession: null,
        selectedProfile: null,
        selectedProvider: 'openrouter',
        selectedModel: null,
        theme: 'dark'
    };
}
