from profile_manager import ProfileManager
import json

def debug_profile(pid):
    mgr = ProfileManager()
    profile = mgr.get_profile(pid)
    print(f"DEBUG PROFILE ID: {pid}")
    print(f"NAME: {profile.get('name')}")
    print("FIELDS KEYS:")
    for k, v in profile.get('fields', {}).items():
        val = v.get('value')
        val_type = type(val).__name__
        # Truncate large values like arrays/dicts
        display_val = str(val)[:50] + "..." if len(str(val)) > 50 else str(val)
        print(f"  - {k} ({v.get('category')}): {display_val} [{val_type}]")

if __name__ == "__main__":
    import sqlite3
    import os
    DB_PATH = os.path.join(os.path.dirname(__file__), "profiles.db")
    if os.path.exists(DB_PATH):
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM profiles ORDER BY updated_at DESC LIMIT 1")
        row = cursor.fetchone()
        if row:
            debug_profile(row['id'])
        else:
            print("No profiles found.")
        conn.close()
    else:
        print("Database not found.")
