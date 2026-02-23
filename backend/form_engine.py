from typing import Dict, Any, List
from field_mapper import FieldMapper
import logging

logger = logging.getLogger(__name__)

class FormEngine:
    """
    Orchestrates the form filling process, handling session state and multi-part forms.
    """
    
    def __init__(self, profile_manager):
        self.profile_manager = profile_manager
        self.active_sessions = {}

    def analyze_and_map(self, profile_id: int, form_snapshot: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        Takes a snapshot of a form (from content script) and returns a mapping of element IDs to values.
        """
        profile = self.profile_manager.get_profile(profile_id)
        if not profile:
            raise ValueError(f"Profile {profile_id} not found")
            
        mapping = FieldMapper.map_form(form_snapshot, profile)
        
        # Identify missing required fields (if we have a way to know they are required)
        missing_fields = []
        for field in form_snapshot:
            fid = field.get('elementId')
            if field.get('required') and fid not in mapping:
                missing_fields.append({
                    "elementId": fid,
                    "label": field.get('label') or field.get('name') or "Unknown Field",
                    "type": field.get('type')
                })
        
        return {
            "mapping": mapping,
            "missing": missing_fields,
            "profile_name": profile.get('name')
        }

    def update_profile_with_missing(self, profile_id: int, new_data: Dict[str, str]):
        """
        Updates the profile with data provided by the user for missing fields.
        """
        self.profile_manager.save_profile_data(profile_id, new_data)
        return True
