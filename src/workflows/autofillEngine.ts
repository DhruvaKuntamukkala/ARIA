/**
 * ARIA Autofill Engine
 * 
 * Intelligent field matching and safe form filling.
 */

export interface FormField {
    id: string;
    name: string;
    placeholder: string;
    label: string;
    ariaLabel: string;
    type: string;
    selector: string;
}

export interface ProfileData {
    fields: Record<string, { value: string; category: string }>;
}

const FIELD_MAPPINGS: Record<string, string[]> = {
    full_name: ['full name', 'fullname', 'name', 'display name', 'your name'],
    first_name: ['first name', 'given name', 'fname', 'first'],
    last_name: ['last name', 'surname', 'family name', 'lname', 'last'],
    date_of_birth: ['dob', 'date of birth', 'birthdate', 'born on'],
    gender: ['gender', 'sex'],
    email: ['email', 'e-mail', 'mail address', 'login'],
    phone_number: ['phone', 'mobile', 'cell', 'telephone', 'contact number', 'phone_number'],
    alternate_phone: ['alt phone', 'alternate phone', 'emergency contact'],
    address_line1: ['address 1', 'address line 1', 'street', 'addr1', 'address'],
    address_line2: ['address 2', 'address line 2', 'suite', 'apartment', 'addr2'],
    city: ['city', 'town', 'location'],
    state: ['state', 'province', 'region', 'territory'],
    country: ['country', 'nation'],
    postal_code: ['zip', 'postal', 'postcode', 'pincode', 'zip code'],
    nationality: ['nationality', 'citizen'],
    linkedin: ['linkedin', 'linkedin profile'],
    github: ['github', 'github profile'],
    resume_link: ['resume', 'cv', 'portfolio'],
};

/**
 * Heuristic field matcher using multiple signals
 */
export function findMatchingField(input: FormField, profileFields: Record<string, { value: string; category: string }>): string | null {
    const signals = [
        input.name,
        input.id,
        input.placeholder,
        input.label,
        input.ariaLabel
    ].map(s => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim());

    for (const [profileKey, keywords] of Object.entries(FIELD_MAPPINGS)) {
        // If profile doesn't have this field, skip
        if (!profileFields[profileKey]) continue;

        const profileValue = profileFields[profileKey].value;
        if (!profileValue) continue;

        // Try exact match or keyword match in signals
        for (const signal of signals) {
            if (!signal) continue;

            // Check if any keyword matches the signal
            if (keywords.some(k => signal === k || signal.includes(k) || k.includes(signal))) {
                return profileKey;
            }

            // Fuzzy regex match
            const regex = new RegExp(profileKey.replace('_', '[_ ]?'), 'i');
            if (regex.test(signal)) return profileKey;
        }
    }

    return null;
}

/**
 * Filter profile data based on requested categories
 */
export function filterProfileByCategories(
    profileData: ProfileData,
    categories: { basic: boolean; contact: boolean; address: boolean; all: boolean }
): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, field] of Object.entries(profileData.fields)) {
        const cat = field.category;
        if (categories.all) {
            result[key] = field.value;
        } else if (cat === 'basic' && categories.basic) {
            result[key] = field.value;
        } else if (cat === 'contact' && categories.contact) {
            result[key] = field.value;
        } else if (cat === 'address' && categories.address) {
            result[key] = field.value;
        } else if (cat === 'custom' && categories.all) {
            result[key] = field.value;
        }
    }
    return result;
}
