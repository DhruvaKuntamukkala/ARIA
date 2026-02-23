import sqlite3
import os

DB_PATH = os.path.join(os.path.dirname(__file__), "profiles.db")

def migrate():
    if not os.path.exists(DB_PATH):
        print("Database does not exist yet.")
        return

    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # Check profiles table
    cursor.execute("PRAGMA table_info(profiles)")
    columns = [row[1] for row in cursor.fetchall()]
    
    if 'created_at' not in columns:
        print("Adding created_at to profiles...")
        cursor.execute("ALTER TABLE profiles ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP")
    
    if 'updated_at' not in columns:
        print("Adding updated_at to profiles...")
        cursor.execute("ALTER TABLE profiles ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP")

    # Check profile_fields table
    cursor.execute("PRAGMA table_info(profile_fields)")
    columns = [row[1] for row in cursor.fetchall()]
    
    if 'updated_at' not in columns:
        print("Adding updated_at to profile_fields...")
        # Use a constant default or no default for ALTER TABLE
        cursor.execute("ALTER TABLE profile_fields ADD COLUMN updated_at TIMESTAMP")
        cursor.execute("UPDATE profile_fields SET updated_at = CURRENT_TIMESTAMP")
    
    if 'category' not in columns:
        print("Adding category to profile_fields...")
        cursor.execute("ALTER TABLE profile_fields ADD COLUMN category TEXT DEFAULT 'custom'")
        
    if 'metadata' not in columns:
        print("Adding metadata to profile_fields...")
        cursor.execute("ALTER TABLE profile_fields ADD COLUMN metadata TEXT")

    conn.commit()
    conn.close()
    print("Migration complete.")

if __name__ == "__main__":
    migrate()
