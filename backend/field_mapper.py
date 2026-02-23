import re
from typing import Dict, Any, List, Optional
import logging

logger = logging.getLogger(__name__)

class FieldMapper:
    """
    Intelligently maps web form fields to profile data using fuzzy matching and heuristics.
    """
    
    # Mapping of common field names/labels to profile keys
    MAPPING_RULES = {
        'full_name': [r'^full\s*name$', r'^name$', r'^your\s*name$', r'^display\s*name$'],
        'first_name': [r'first\s*name', r'given\s*name', r'^fname$', r'^first$'],
        'last_name': [r'last\s*name', r'surname', r'family\s*name', r'^lname$', r'^last$'],
        'email': [r'email', r'e-mail', r'email\s*address', r'mail'],
        'phone': [r'phone', r'mobile', r'cell', r'contact\s*no', r'telephone', r'mobile\s*number'],
        'linkedin': [r'linkedin', r'linked\s*in', r'social'],
        'github': [r'github', r'git\s*hub'],
        'portfolio': [r'portfolio', r'website', r'personal\s*site', r'blog', r'link'],
        'address_street': [r'address', r'street', r'location', r'addr'],
        'address_city': [r'city', r'town', r'location'],
        'address_state': [r'state', r'province', r'region'],
        'address_postal_code': [r'zip', r'postal', r'post\s*code', r'pincode'],
        'address_country': [r'country', r'nation'],
        'summary': [r'summary', r'about\s*me', r'bio', r'objective', r'description'],
        'skills': [r'skills', r'technologies', r'expertise', r'tools'],
        'salary': [r'salary', r'expected\s*pay', r'remuneration', r'ctc'],
        'notice_period': [r'notice', r'join\s*date', r'availability', r'joining']
    }

    @staticmethod
    def find_match(field_info: Dict[str, Any], profile_fields: Dict[str, Any]) -> Optional[str]:
        """
        Matches a single web field to a profile value.
        """
        targets = [
            field_info.get('name', ''),
            field_info.get('id', ''),
            field_info.get('placeholder', ''),
            field_info.get('label', ''),
            field_info.get('ariaLabel', ''),
            field_info.get('surroundingText', '')
        ]
        targets = [t.lower().replace('-', ' ').replace('_', ' ').strip() for t in targets if t]
        
        # 1. Direct Pattern Matching (Fast)
        for profile_key, patterns in FieldMapper.MAPPING_RULES.items():
            for pattern in patterns:
                for target in targets:
                    if re.search(pattern, target, re.IGNORECASE):
                        # Try exact key first
                        val_obj = profile_fields.get(profile_key)
                        if val_obj: return val_obj.get('value') if isinstance(val_obj, dict) else val_obj
                        
                        # Try stripping prefix (e.g. address_city -> city)
                        if '_' in profile_key:
                            short_key = profile_key.split('_')[-1]
                            val_obj = profile_fields.get(short_key)
                            if val_obj: return val_obj.get('value') if isinstance(val_obj, dict) else val_obj
        
        # 2. Universal Key Search (Fuzzy)
        # Check if ANY key in profile_fields appears in the element's metadata
        for p_key, p_val in profile_fields.items():
            if len(p_key) < 3: continue
            clean_p_key = p_key.lower().replace('_', ' ')
            for target in targets:
                if clean_p_key in target or target in clean_p_key:
                    return p_val.get('value') if isinstance(p_val, dict) else p_val
                    
        return None

        return None

    @staticmethod
    def map_form(fields: List[Dict[str, Any]], profile_data: Dict[str, Any]) -> Dict[str, Any]:
        """
        Maps an entire list of form fields to profile values.
        """
        matches = {}
        profile_fields = profile_data.get('fields', {})
        
        for field in fields:
            field_id = field.get('elementId') # Unique ID from content script
            match = FieldMapper.find_match(field, profile_fields)
            if match:
                print(f"DEBUG: Matched field '{field.get('label') or field.get('name')}' to value '{str(match)[:20]}...'")
                matches[field_id] = match
            else:
                # Log non-matches for debug
                targets = [field.get('name'), field.get('id'), field.get('label'), field.get('placeholder')]
                print(f"DEBUG: No match for field: {list(filter(None, targets))}")
                
        return matches
