import logging
from dataclasses import dataclass
from pathlib import Path

import pymupdf

logger = logging.getLogger("pagewise.page_text_extraction")
MAX_OCR_PIXELS = 8_000_000
MIN_OCR_DPI = 60


@dataclass(frozen=True)
class PageTextResult:
    text: str
    text_source: str
    has_text: bool
    ocr_attempted: bool = False
    ocr_error: str | None = None


def get_native_text(page: pymupdf.Page) -> str:
    return page.get_text("text", sort=True).strip()


def page_needs_ocr(page: pymupdf.Page, native_text: str, minimum_characters: int) -> bool:
    meaningful_characters = sum(character.isalnum() for character in native_text)
    if meaningful_characters >= minimum_characters:
        return False

    # Images cover normal scans; drawings also cover vectorized/outlined page content.
    return bool(page.get_image_info(xrefs=True) or page.get_drawings())


def _run_ocr(
    page: pymupdf.Page,
    *,
    language: str,
    dpi: int,
    tessdata_dir: Path | None,
) -> str:
    page_area = page.rect.width * page.rect.height
    max_safe_dpi = int(72 * (MAX_OCR_PIXELS / page_area) ** 0.5) if page_area > 0 else dpi
    if max_safe_dpi < MIN_OCR_DPI:
        raise ValueError("Page dimensions are too large for memory-safe OCR.")
    effective_dpi = min(dpi, max_safe_dpi)
    text_page = page.get_textpage_ocr(
        language=language,
        dpi=effective_dpi,
        full=True,
        tessdata=str(tessdata_dir) if tessdata_dir else None,
    )
    try:
        return page.get_text("text", textpage=text_page, sort=True).strip()
    finally:
        del text_page


def extract_page_text(
    page: pymupdf.Page,
    *,
    native_text: str,
    should_ocr: bool,
    language: str,
    dpi: int,
    tessdata_dir: Path | None = None,
) -> PageTextResult:
    if not should_ocr:
        source = "native" if native_text else "none"
        return PageTextResult(native_text, source, bool(native_text))

    try:
        text = _run_ocr(page, language=language, dpi=dpi, tessdata_dir=tessdata_dir)
        return PageTextResult(text, "ocr", bool(text), ocr_attempted=True)
    except Exception as error:
        # A missing language model or one corrupt page must not stop the document job.
        message = str(error).strip() or error.__class__.__name__
        logger.warning("OCR failed for page %s: %s", page.number + 1, message)
        source = "native" if native_text else "none"
        return PageTextResult(native_text, source, bool(native_text), ocr_attempted=True, ocr_error=message[:400])
