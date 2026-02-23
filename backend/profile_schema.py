import sqlite3
import os
import datetime

DB_PATH = os.path.join(os.path.dirname(__file__), "profiles.db")

def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_connection()
    cursor = conn.cursor()
    
    # Profiles main table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_name TEXT NOT NULL UNIQUE,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    
    # Profile fields table (Encrypted values)
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS profile_fields (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id INTEGER,
            field_key TEXT NOT NULL,
            field_value BLOB NOT NULL, -- Encrypted binary data (can be JSON string)
            category TEXT NOT NULL, -- basic, contact, address, professional, education, experience, project, custom
            metadata TEXT, -- Optional JSON metadata
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
        )
    ''');
    
    # Unique constraint on profile_id and field_key
    cursor.execute('''
        CREATE UNIQUE INDEX IF NOT EXISTS idx_profile_field ON profile_fields(profile_id, field_key)
    ''')
    
    conn.commit()
    conn.close()

if __name__ == "__main__":
    init_db()
    print(f"Database initialized at {DB_PATH}")
