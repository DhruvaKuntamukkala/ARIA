import os
import sys

# Add current directory to path so imports work
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

from server import app

if __name__ == "__main__":
    print("Starting ARIA Profile Manager Backend...")
    print("Address: http://localhost:5001")
    app.run(host='127.0.0.1', port=5001, debug=False)
