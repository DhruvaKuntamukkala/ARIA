import os
import sqlite3
import base64
import json
from cryptography.fernet import Fernet
from typing import Dict, List, Optional, Any
import profile_schema

# Key management
KEY_FILE = os.path.join(os.path.dirname(__file__), ".profile.key")

def get_or_create_key():
    if os.path.exists(KEY_FILE):
        with open(KEY_FILE, "rb") as f:
            return f.read()
    else:
        key = Fernet.generate_key()
        with open(KEY_FILE, "wb") as f:
            f.write(key)
        try:
            # On Windows this might not work perfectly but we try
            os.chmod(KEY_FILE, 0o600)
        except:
            pass
        return key

class ProfileManager:
    DEFAULT_CATEGORIES = {
        'full_name': 'basic',
        'first_name': 'basic',
        'last_name': 'basic',
        'date_of_birth': 'basic',
        'gender': 'basic',
        'nationality': 'basic',
        'email': 'contact',
        'phone': 'contact',
        'phone_number': 'contact',
        'alternate_phone': 'contact',
        'linkedin': 'contact',
        'github': 'contact',
        'portfolio': 'contact',
        'resume_link': 'contact',
        'address': 'address',
        'address_line1': 'address',
        'address_line2': 'address',
        'city': 'address',
        'state': 'address',
        'country': 'address',
        'postal_code': 'address',
        'summary': 'professional',
        'skills': 'professional',
        'education': 'education',
        'experience': 'experience',
        'projects': 'project',
        'certifications': 'professional'
    }

    def __init__(self):
        self.key = get_or_create_key()
        self.fernet = Fernet(self.key)
        profile_schema.init_db()

    def encrypt(self, data: Any) -> bytes:
        if data is None: return b""
        # Serialize to JSON if it's not a string
        if not isinstance(data, str):
            data = json.dumps(data)
        return self.fernet.encrypt(data.encode())

    def decrypt(self, token: bytes) -> Any:
        if not token: return None
        decrypted_str = self.fernet.decrypt(token).decode()
        try:
            # Try to parse as JSON, fallback to string
            return json.loads(decrypted_str)
        except json.JSONDecodeError:
            return decrypted_str

    def create_profile(self, profile_name: str) -> int:
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("INSERT INTO profiles (profile_name) VALUES (?)", (profile_name,))
            profile_id = cursor.lastrowid
            conn.commit()
            return profile_id
        except sqlite3.IntegrityError:
            # If it exists, return its ID
            cursor.execute("SELECT id FROM profiles WHERE profile_name = ?", (profile_name,))
            row = cursor.fetchone()
            if row:
                return row['id']
            raise ValueError(f"Profile '{profile_name}' already exists.")
        finally:
            conn.close()

    def _flatten_data(self, data: Dict[str, Any], prefix: str = "") -> Dict[str, Any]:
        flat = {}
        for k, v in data.items():
            new_key = f"{prefix}{k}" if not prefix else f"{prefix}.{k}"
            if isinstance(v, dict):
                flat.update(self._flatten_data(v, f"{k}_" if not prefix else f"{prefix}_{k}_")) # Simplified for form filling
                # Also keep the nested key as a fallback
                flat[new_key] = v
            else:
                flat[new_key] = v
        return flat

    def save_profile_data(self, profile_id: int, data: Dict[str, Any]):
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            # Flatten once for easier matching (e.g. address.city becomes city)
            flat_data = {}
            def flatten(d, pref=""):
                for k, v in d.items():
                    if isinstance(v, dict):
                        flatten(v, f"{k}_")
                    else:
                        flat_data[f"{pref}{k}"] = v
            
            flatten(data)
            # Merge with original data to keep structural integrity if needed
            data.update(flat_data)

            for key, value in data.items():
                encrypted_value = self.encrypt(value)
                category = self.DEFAULT_CATEGORIES.get(key, 'custom')
                if '_' in key and category == 'custom':
                    # Guess category from prefix (e.g. address_city -> address)
                    prefix = key.split('_')[0]
                    category = self.DEFAULT_CATEGORIES.get(prefix, 'custom')

                cursor.execute('''
                    INSERT INTO profile_fields (profile_id, field_key, field_value, category)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(profile_id, field_key) DO UPDATE SET
                        field_value = excluded.field_value,
                        category = excluded.category,
                        updated_at = CURRENT_TIMESTAMP
                ''', (profile_id, key, encrypted_value, category))
            
            cursor.execute("UPDATE profiles SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (profile_id,))
            conn.commit()
        finally:
            conn.close()

    def get_profile(self, profile_id: int) -> Dict[str, Any]:
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT profile_name FROM profiles WHERE id = ?", (profile_id,))
            prof = cursor.fetchone()
            if not prof:
                return {}
            
            cursor.execute("SELECT field_key, field_value, category FROM profile_fields WHERE profile_id = ?", (profile_id,))
            rows = cursor.fetchall()
            
            profile_data = {
                "id": profile_id,
                "name": prof['profile_name'],
                "fields": {}
            }
            
            for row in rows:
                profile_data["fields"][row['field_key']] = {
                    "value": self.decrypt(row['field_value']),
                    "category": row['category']
                }
            return profile_data
        finally:
            conn.close()

    def list_profiles(self) -> List[Dict[str, Any]]:
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT id, profile_name, updated_at FROM profiles ORDER BY updated_at DESC")
            rows = cursor.fetchall()
            return [{"id": row['id'], "name": row['profile_name'], "updated_at": row['updated_at']} for row in rows]
        finally:
            conn.close()

    def delete_profile(self, profile_id: int):
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))
            conn.commit()
        finally:
            conn.close()

    def delete_field(self, profile_id: int, field_key: str):
        conn = profile_schema.get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("DELETE FROM profile_fields WHERE profile_id = ? AND field_key = ?", (profile_id, field_key))
            conn.commit()
        finally:
            conn.close()

if __name__ == "__main__":
    # Smoke test
    mgr = ProfileManager()
    pid = mgr.create_profile("Default User")
    mgr.save_profile_data(pid, {
        "full_name": "John Doe",
        "email": "john@example.com",
        "phone_number": "1234567890",
        "custom_note": "A custom field"
    })
    print("Profiles:", mgr.list_profiles())
    print("Profile Data:", mgr.get_profile(pid))
