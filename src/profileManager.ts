import { logger } from './shared/logger';

const BACKEND_URL = 'http://localhost:5001/api';

export interface Profile {
    id: number;
    name: string;
    updated_at: string;
}

export interface ProfileData {
    id: number;
    name: string;
    fields: Record<string, { value: string; category: string }>;
}

export async function checkBackendHealth(): Promise<boolean> {
    try {
        const resp = await fetch(`${BACKEND_URL}/health`);
        return resp.ok;
    } catch {
        return false;
    }
}

export async function listProfiles(): Promise<Profile[]> {
    try {
        const resp = await fetch(`${BACKEND_URL}/profiles`);
        if (!resp.ok) throw new Error('Failed to fetch profiles');
        return await resp.json();
    } catch (error) {
        logger.error('Profile', 'listProfiles failed', { error: String(error) });
        return [];
    }
}

export async function createProfile(name: string): Promise<Profile | null> {
    try {
        const resp = await fetch(`${BACKEND_URL}/profiles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if (!resp.ok) throw new Error('Failed to create profile');
        return await resp.json();
    } catch (error) {
        logger.error('Profile', 'createProfile failed', { error: String(error) });
        return null;
    }
}

export async function getProfile(id: number): Promise<ProfileData | null> {
    try {
        const resp = await fetch(`${BACKEND_URL}/profiles/${id}`);
        if (!resp.ok) throw new Error('Failed to get profile');
        return await resp.json();
    } catch (error) {
        logger.error('Profile', 'getProfile failed', { id, error: String(error) });
        return null;
    }
}

export async function updateProfile(id: number, fields: Record<string, string>): Promise<boolean> {
    try {
        const resp = await fetch(`${BACKEND_URL}/profiles/${id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });
        return resp.ok;
    } catch (error) {
        logger.error('Profile', 'updateProfile failed', { id, error: String(error) });
        return false;
    }
}

export async function deleteProfile(id: number): Promise<boolean> {
    try {
        const resp = await fetch(`${BACKEND_URL}/profiles/${id}`, { method: 'DELETE' });
        return resp.ok;
    } catch (error) {
        logger.error('Profile', 'deleteProfile failed', { id, error: String(error) });
        return false;
    }
}

export async function uploadResume(file: File, profileName: string, provider: string, model: string, apiKey?: string): Promise<any> {
    try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('profile_name', profileName);
        formData.append('provider', provider);
        formData.append('model', model);
        if (apiKey) formData.append('api_key', apiKey);

        const resp = await fetch(`${BACKEND_URL}/resume/upload`, {
            method: 'POST',
            body: formData
        });

        if (!resp.ok) {
            let errorMsg = 'Upload failed';
            try {
                const err = await resp.json();
                errorMsg = err.error || errorMsg;
            } catch (e) {
                errorMsg = `Server error (${resp.status}): ${resp.statusText}`;
            }
            throw new Error(errorMsg);
        }

        try {
            return await resp.json();
        } catch (e) {
            throw new Error('Server returned invalid data format');
        }
    } catch (error) {
        logger.error('Profile', 'uploadResume failed', { error: String(error) });
        throw error;
    }
}

export async function mapForm(profileId: number, snapshot: any[]): Promise<any> {
    try {
        const resp = await fetch(`${BACKEND_URL}/forms/map`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile_id: profileId, snapshot })
        });

        if (!resp.ok) {
            let errorMsg = 'Mapping failed';
            try {
                const err = await resp.json();
                errorMsg = err.error || errorMsg;
            } catch (e) {
                errorMsg = `Server error (${resp.status}): ${resp.statusText}`;
            }
            throw new Error(errorMsg);
        }

        try {
            return await resp.json();
        } catch (e) {
            throw new Error('Server returned invalid data format');
        }
    } catch (error) {
        logger.error('Profile', 'mapForm failed', { profileId, error: String(error) });
        throw error;
    }
}

export async function deleteField(profileId: number, fieldKey: string): Promise<boolean> {
    try {
        const response = await fetch(`${BACKEND_URL}/profile/field/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile_id: profileId, field_key: fieldKey })
        });
        const result = await response.json();
        return !!result.success;
    } catch (error) {
        logger.error('Profile', 'deleteField failed', { profileId, fieldKey, error: String(error) });
        return false;
    }
}

export async function getActiveProfileId(): Promise<number | null> {
    const data = await chrome.storage.local.get('activeProfileId');
    return (data.activeProfileId as number) || null;
}

export async function setActiveProfileId(id: number | null) {
    await chrome.storage.local.set({ activeProfileId: id });
}
