from flask import Flask, request, jsonify
from flask_cors import CORS
from profile_manager import ProfileManager
from resume_parser import ResumeParser
from profile_builder import ProfileBuilder
from form_engine import FormEngine
import traceback
import os
import requests
import tempfile
from werkzeug.utils import secure_filename

app = Flask(__name__)
# Enable CORS for the Chrome extension
CORS(app)

mgr = ProfileManager()
builder = ProfileBuilder()
engine = FormEngine(mgr)

@app.route('/api/list_ollama_models', methods=['GET'])
def list_ollama_models():
    try:
        resp = requests.get('http://127.0.0.1:11434/api/tags', timeout=2)
        if resp.status_code == 200:
            models = [m['name'] for m in resp.json().get('models', [])]
            return jsonify({"models": models})
        return jsonify({"models": []})
    except:
        return jsonify({"models": []})

@app.route('/api/health', methods=['GET'])
def health():
    return jsonify({"status": "healthy", "service": "PRISM Intelligence Engine"})

@app.route('/api/profiles', methods=['GET'])
def list_profiles():
    try:
        profiles = mgr.list_profiles()
        return jsonify(profiles)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/profiles', methods=['POST'])
def create_profile():
    try:
        data = request.json
        name = data.get('name')
        if not name:
            return jsonify({"error": "Profile name is required"}), 400
        pid = mgr.create_profile(name)
        return jsonify({"id": pid, "name": name}), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 400

@app.route('/api/profiles/<int:pid>', methods=['GET'])
def get_profile(pid):
    try:
        data = mgr.get_profile(pid)
        if not data:
            return jsonify({"error": "Profile not found"}), 404
        return jsonify(data)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/profiles/<int:pid>', methods=['POST', 'PUT'])
def update_profile_data(pid):
    try:
        data = request.json
        fields = data.get('fields', {})
        mgr.save_profile_data(pid, fields)
        return jsonify({"success": True})
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/profiles/<int:pid>', methods=['DELETE'])
def delete_profile(pid):
    try:
        mgr.delete_profile(pid)
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# --- Resume & Intelligence Endpoints ---

@app.route('/api/resume/upload', methods=['POST'])
def upload_resume():
    if 'file' not in request.files:
        return jsonify({"error": "No file part"}), 400
    
    file = request.files['file']
    profile_name = request.form.get('profile_name', 'New Profile')
    provider = request.form.get('provider', 'ollama')
    model = request.form.get('model')

    if file.filename == '':
        return jsonify({"error": "No selected file"}), 400

    try:
        # Save to temp file
        temp_dir = tempfile.gettempdir()
        filename = secure_filename(file.filename)
        temp_path = os.path.join(temp_dir, filename)
        file.save(temp_path)

        # 1. Extract raw text
        raw_text = ResumeParser.extract_text(temp_path)
        if not raw_text.strip():
            return jsonify({"error": "Could not extract text from resume"}), 400

        # 2. Structure with LLM
        api_key = request.form.get('api_key')
        structured_data = builder.build_with_llm(raw_text, provider=provider, model=model, api_key=api_key)
        
        # Check for extraction errors
        if "error" in structured_data:
            return jsonify({"error": f"LLM Extraction failed: {structured_data['error']}"}), 500
        
        # 3. Create profile and save
        extracted_name = structured_data.get('full_name') or structured_data.get('first_name', '') + ' ' + structured_data.get('last_name', '')
        actual_name = extracted_name.strip() or profile_name
        
        # If it's still a generic name, use the file name
        if actual_name in ['New Profile', 'Resume']:
             actual_name = file.filename.rsplit('.', 1)[0]
             
        pid = mgr.create_profile(actual_name)
        mgr.save_profile_data(pid, structured_data)

        # Cleanup
        os.remove(temp_path)

        return jsonify({
            "success": True,
            "profile_id": pid,
            "data": structured_data
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/forms/map', methods=['POST'])
def map_form():
    try:
        data = request.json
        profile_id = data.get('profile_id')
        snapshot = data.get('snapshot', [])
        
        if not profile_id:
            return jsonify({"error": "profile_id is required"}), 400
            
        result = engine.analyze_and_map(profile_id, snapshot)
        return jsonify(result)
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/profile/field/delete', methods=['POST'])
def delete_profile_field():
    try:
        data = request.json
        profile_id = data.get('profile_id')
        field_key = data.get('field_key')
        
        if not profile_id or not field_key:
            return jsonify({"error": "profile_id and field_key are required"}), 400
            
        mgr.delete_field(profile_id, field_key)
        return jsonify({"success": True})
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    print("PRISM Intelligence Backend starting on http://127.0.0.1:5001")
    app.run(host='0.0.0.0', port=5001, debug=False)
