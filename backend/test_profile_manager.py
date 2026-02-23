import unittest
import os
import sqlite3
from profile_manager import ProfileManager
import profile_schema

class TestProfileManager(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Use a separate test database
        cls.db_file = 'test_profiles.db'
        cls.key_file = '.test.profile.key'
        
        # Monkeypatch Schema to use test DB
        profile_schema.DB_PATH = os.path.join(os.path.dirname(__file__), cls.db_file)
        profile_schema.init_db()
        
        if os.path.exists(cls.db_file): os.remove(cls.db_file)
        if os.path.exists(cls.key_file): os.remove(cls.key_file)

    def setUp(self):
        self.mgr = ProfileManager()
        # Ensure we use the test key file (ProfileManager uses a hardcoded .profile.key usually)
        # For tests, we'll just let it create a new one or we could mock get_or_create_key
        pass

    def tearDown(self):
        # Cleanup
        if os.path.exists(self.db_file):
            try:
                os.remove(self.db_file)
            except:
                pass

    def test_create_and_get_profile(self):
        pid = self.mgr.create_profile("Test User")
        self.assertIsInstance(pid, int)
        
        data = self.mgr.get_profile(pid)
        self.assertEqual(data['name'], "Test User")
        self.assertEqual(data['fields'], {})

        # Test duplicate (should return existing)
        pid2 = self.mgr.create_profile("Test User")
        self.assertEqual(pid, pid2)

    def test_save_and_retrieve_data(self):
        pid = self.mgr.create_profile("Data User")
        test_fields = {
            "full_name": "John Doe",
            "email": "john@example.com",
            "custom_field": "Secret Value"
        }
        self.mgr.save_profile_data(pid, test_fields)
        
        profile = self.mgr.get_profile(pid)
        fields = profile['fields']
        
        self.assertEqual(fields['full_name']['value'], "John Doe")
        self.assertEqual(fields['full_name']['category'], "basic")
        self.assertEqual(fields['email']['value'], "john@example.com")
        self.assertEqual(fields['email']['category'], "contact")
        self.assertEqual(fields['custom_field']['value'], "Secret Value")
        self.assertEqual(fields['custom_field']['category'], "custom")

    def test_encryption_at_rest(self):
        pid = self.mgr.create_profile("Secure User")
        self.mgr.save_profile_data(pid, {"email": "secret@mail.com"})
        
        # Directly query DB to see encrypted value
        conn = sqlite3.connect(profile_schema.DB_PATH)
        cursor = conn.cursor()
        cursor.execute("SELECT field_value FROM profile_fields WHERE profile_id = ?", (pid,))
        val = cursor.fetchone()[0]
        conn.close()
        
        self.assertIsInstance(val, bytes)
        self.assertNotEqual(val.decode(errors='ignore'), "secret@mail.com")

if __name__ == '__main__':
    unittest.main()
