import os
import json
import logging
from typing import Dict, Any, Optional
from openai import OpenAI
import google.generativeai as genai
from groq import Groq
import requests

logger = logging.getLogger(__name__)

class ProfileBuilder:
    """
    Uses LLMs to transform raw resume text into structured profile data.
    """
    
    SYSTEM_PROMPT = """
    You are an expert Resume Parser and Data Scientist. 
    Your task is to take raw text extracted from a resume and convert it into a valid, highly structured JSON profile.
    
    Normalization Rules:
    - Normalize job titles (e.g., "Sr. Dev" -> "Senior Developer").
    - Detect dates and normalize to "MM/YYYY" or "Month YYYY".
    - Separate city, state, and country if possible.
    - Split full names into 'first_name' and 'last_name' explicitly.
    - Capitalize names correctly (e.g. "JOHN DOE" -> "John Doe").
    - Extract multiple experiences, educations, and projects into arrays.
    - Ensure all links (LinkedIn, GitHub, Portfolio) are accurately captured.
    - If a field is not found, use an empty string or empty array as appropriate.
    
    The output MUST be valid JSON with the following structure:
    {
      "full_name": "",
      "first_name": "",
      "last_name": "",
      "email": "",
      "phone": "",
      "address": {
          "street": "",
          "city": "",
          "state": "",
          "country": "",
          "postal_code": ""
      },
      "linkedin": "",
      "github": "",
      "portfolio": "",
      "summary": "",
      "education": [
        {
          "institution": "",
          "degree": "",
          "field_of_study": "",
          "start_date": "",
          "end_date": "",
          "gpa": ""
        }
      ],
      "experience": [
        {
          "company": "",
          "title": "",
          "location": "",
          "start_date": "",
          "end_date": "",
          "description": "",
          "bullets": []
        }
      ],
      "projects": [
        {
          "name": "",
          "description": "",
          "link": "",
          "technologies": []
        }
      ],
      "skills": [],
      "certifications": []
    }
    """

    def __init__(self):
        # API Keys should be loaded from environment or passed in configuration
        self.openai_key = os.getenv("OPENAI_API_KEY")
        self.google_key = os.getenv("GEMINI_API_KEY")
        self.groq_key = os.getenv("GROQ_API_KEY")
        self.ollama_url = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434/api/generate")

    def build_with_llm(self, raw_text: str, provider: str = "ollama", model: Optional[str] = None, api_key: Optional[str] = None) -> Dict[str, Any]:
        """
        Structures the raw_text using the specified LLM provider.
        """
        prompt = f"Raw Resume Text:\n{raw_text}\n\nStrictly output the JSON profile based on the system prompt rules."

        try:
            logger.info(f"Processing resume with {provider} model: {model}")
            if provider == "openai":
                structured_data = self._call_openai(prompt, model or "gpt-4o", api_key or self.openai_key)
            elif provider == "gemini":
                structured_data = self._call_gemini(prompt, model or "gemini-1.5-pro", api_key or self.google_key)
            elif provider == "groq":
                structured_data = self._call_groq(prompt, model or "llama-3.3-70b-versatile", api_key or self.groq_key)
            elif provider == "ollama":
                structured_data = self._call_ollama(prompt, model or "llama3.1")
            else:
                raise ValueError(f"Unknown provider: {provider}")
            
            # Post-processing for names
            if "full_name" in structured_data and structured_data["full_name"]:
                fn = structured_data["full_name"]
                if not structured_data.get("first_name") or not structured_data.get("last_name"):
                    parts = fn.split()
                    if parts:
                        structured_data["first_name"] = parts[0]
                        structured_data["last_name"] = " ".join(parts[1:]) if len(parts) > 1 else ""
            
            return structured_data
        except Exception as e:
            logger.error(f"Error in ProfileBuilder with {provider}: {str(e)}")
            return {"error": str(e)}

    def _call_openai(self, prompt: str, model: str, api_key: str) -> Dict[str, Any]:
        if not api_key: raise ValueError("OpenAI API key is missing")
        client = OpenAI(api_key=api_key)
        response = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": self.SYSTEM_PROMPT},
                {"role": "user", "content": prompt}
            ],
            response_format={"type": "json_object"}
        )
        return json.loads(response.choices[0].message.content)

    def _call_gemini(self, prompt: str, model: str, api_key: str) -> Dict[str, Any]:
        if not api_key: raise ValueError("Gemini API key is missing")
        genai.configure(api_key=api_key)
        model_instance = genai.GenerativeModel(model)
        full_prompt = f"{self.SYSTEM_PROMPT}\n\n{prompt}"
        response = model_instance.generate_content(full_prompt)
        
        # Extract JSON from potential markdown blocks
        text = response.text
        if "```json" in text:
            text = text.split("```json")[1].split("```")[0].strip()
        elif "```" in text:
             text = text.split("```")[1].split("```")[0].strip()
             
        return json.loads(text)

    def _call_groq(self, prompt: str, model: str, api_key: str) -> Dict[str, Any]:
        if not api_key: raise ValueError("Groq API key is missing")
        client = Groq(api_key=api_key)
        completion = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": self.SYSTEM_PROMPT},
                {"role": "user", "content": prompt}
            ],
            response_format={"type": "json_object"}
        )
        return json.loads(completion.choices[0].message.content)

    def _call_ollama(self, prompt: str, model: str) -> Dict[str, Any]:
        headers = {'Content-Type': 'application/json'}
        payload = {
            "model": model,
            "prompt": f"{self.SYSTEM_PROMPT}\n\n{prompt}",
            "stream": True,
            "format": "json"
        }
        
        # Use streaming to prevent read timeouts on slow models
        try:
            full_response = ""
            with requests.post(self.ollama_url, headers=headers, json=payload, stream=True, timeout=600) as response:
                response.raise_for_status()
                for line in response.iter_lines():
                    if line:
                        try:
                            chunk = json.loads(line)
                            if not chunk.get("done"):
                                full_response += chunk.get("response", "")
                        except:
                            pass
                            
            return json.loads(full_response)
        except Exception as e:
            logger.error(f"Ollama streaming failed: {e}")
            raise e

if __name__ == "__main__":
    # Test with mockup text
    builder = ProfileBuilder()
    test_text = "John Doe, Software Engineer at Tech Corp. jdoe@example.com. Graduated from MIT in 2020."
    print(json.dumps(builder.build_with_llm(test_text, provider="ollama"), indent=2))
