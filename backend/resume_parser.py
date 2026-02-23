import os
import pdfplumber
import docx
import pytesseract
from PIL import Image
import io
import logging

logger = logging.getLogger(__name__)

class ResumeParser:
    """
    Handles extraction of raw text from various file formats.
    """
    
    @staticmethod
    def extract_text(file_path: str) -> str:
        ext = os.path.splitext(file_path)[1].lower()
        
        if ext == '.pdf':
            return ResumeParser._extract_from_pdf(file_path)
        elif ext in ['.docx', '.doc']:
            return ResumeParser._extract_from_docx(file_path)
        elif ext in ['.jpg', '.jpeg', '.png']:
            return ResumeParser._extract_from_image(file_path)
        elif ext == '.txt':
            return ResumeParser._extract_from_txt(file_path)
        else:
            raise ValueError(f"Unsupported file format: {ext}")

    @staticmethod
    def _extract_from_pdf(file_path: str) -> str:
        text = ""
        try:
            with pdfplumber.open(file_path) as pdf:
                for page in pdf.pages:
                    page_text = page.extract_text()
                    if page_text:
                        text += page_text + "\n"
            
            # Fallback to OCR if text is empty (scanned PDF)
            if not text.strip():
                logger.info("PDF appears to be scanned, falling back to OCR")
                # In a real production environment, we'd convert PDF pages to images for OCR
                # For now, we'll try to extract any hidden text or log the need for better OCR processing
                pass
        except Exception as e:
            logger.error(f"Error extracting from PDF: {e}")
        return text

    @staticmethod
    def _extract_from_docx(file_path: str) -> str:
        try:
            doc = docx.Document(file_path)
            full_text = []
            for para in doc.paragraphs:
                full_text.append(para.text)
            return '\n'.join(full_text)
        except Exception as e:
            logger.error(f"Error extracting from DOCX: {e}")
            return ""

    @staticmethod
    def _extract_from_image(file_path: str) -> str:
        try:
            # Requires Tesseract OCR installed on the system
            return pytesseract.image_to_string(Image.open(file_path))
        except Exception as e:
            logger.error(f"Error extracting from image: {e}")
            return ""

    @staticmethod
    def _extract_from_txt(file_path: str) -> str:
        try:
            with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
                return f.read()
        except Exception as e:
            logger.error(f"Error reading TXT file: {e}")
            return ""

if __name__ == "__main__":
    # Quick test
    import sys
    if len(sys.argv) > 1:
        print(ResumeParser.extract_text(sys.argv[1]))
