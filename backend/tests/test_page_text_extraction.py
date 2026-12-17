import os
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf

from app.services.page_text_extraction import (
    extract_page_text,
    get_native_text,
    page_needs_ocr,
)


def find_tessdata_dir() -> Path | None:
    configured = os.getenv("OCR_TEST_TESSDATA_DIR") or os.getenv("OCR_TESSDATA_DIR")
    if configured:
        return Path(configured)
    windows_install = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Tesseract-OCR" / "tessdata"
    if windows_install.is_dir():
        return windows_install
    try:
        return Path(pymupdf.get_tessdata())
    except RuntimeError:
        return None


def make_scan(text: str, *, render_dpi: int = 180, font_size: int = 20) -> bytes:
    source = pymupdf.open()
    source_page = source.new_page(width=612, height=792)
    source_page.insert_text((72, 120), text, fontsize=font_size, fontname="helv")
    pixmap = source_page.get_pixmap(dpi=render_dpi, alpha=False)
    image = pixmap.tobytes("png")
    source.close()

    scan = pymupdf.open()
    scan_page = scan.new_page(width=612, height=792)
    scan_page.insert_image(scan_page.rect, stream=image)
    data = scan.tobytes()
    scan.close()
    return data


def make_mixed_pdf() -> bytes:
    mixed = pymupdf.open()
    first = mixed.new_page(width=612, height=792)
    first.insert_text((72, 100), "Native page with searchable text and reliable content.", fontsize=16)

    scanned_bytes = make_scan("Scanned page two is searchable with OCR.")
    scanned = pymupdf.open(stream=scanned_bytes, filetype="pdf")
    mixed.insert_pdf(scanned)
    scanned.close()
    mixed.new_page(width=612, height=792)
    data = mixed.tobytes()
    mixed.close()
    return data


class PageTextExtractionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tessdata_dir = find_tessdata_dir()

    def extract_pdf(self, data: bytes):
        pdf = pymupdf.open(stream=data, filetype="pdf")
        results = []
        for page in pdf:
            native_text = get_native_text(page)
            should_ocr = page_needs_ocr(page, native_text, minimum_characters=40)
            result = extract_page_text(
                page,
                native_text=native_text,
                should_ocr=should_ocr,
                language="eng",
                dpi=180,
                tessdata_dir=self.tessdata_dir,
            )
            results.append((page.number + 1, result))
        pdf.close()
        return results

    def require_ocr_data(self) -> None:
        if self.tessdata_dir is None or not (self.tessdata_dir / "eng.traineddata").is_file():
            self.skipTest("Tesseract English traineddata is not installed/configured.")

    def test_native_text_page_skips_ocr(self) -> None:
        pdf = pymupdf.open()
        page = pdf.new_page()
        page.insert_text((72, 72), "This normal searchable page has enough native content to skip OCR.")
        result = self.extract_pdf(pdf.tobytes())[0][1]
        pdf.close()
        self.assertEqual(result.text_source, "native")
        self.assertFalse(result.ocr_attempted)
        self.assertIn("searchable page", result.text)

    def test_fully_scanned_page_is_ocr_extracted(self) -> None:
        self.require_ocr_data()
        page_number, result = self.extract_pdf(make_scan("Scanned page one has searchable OCR text."))[0]
        self.assertEqual(page_number, 1)
        self.assertEqual(result.text_source, "ocr")
        self.assertTrue(result.ocr_attempted)
        self.assertIn("searchable OCR text", result.text)

    def test_mixed_pdf_preserves_original_page_numbers_and_sources(self) -> None:
        self.require_ocr_data()
        results = self.extract_pdf(make_mixed_pdf())
        self.assertEqual([page_number for page_number, _ in results], [1, 2, 3])
        self.assertEqual([result.text_source for _, result in results], ["native", "ocr", "none"])
        self.assertIn("Native page", results[0][1].text)
        self.assertIn("Scanned page two", results[1][1].text)
        self.assertFalse(results[2][1].has_text)

    def test_blank_page_skips_ocr(self) -> None:
        pdf = pymupdf.open()
        pdf.new_page()
        result = self.extract_pdf(pdf.tobytes())[0][1]
        pdf.close()
        self.assertEqual(result.text_source, "none")
        self.assertFalse(result.ocr_attempted)
        self.assertFalse(result.has_text)

    def test_low_resolution_scan_recovers_key_text(self) -> None:
        self.require_ocr_data()
        low_quality_scan = make_scan("Low quality scan remains readable.", render_dpi=72, font_size=15)
        result = self.extract_pdf(low_quality_scan)[0][1]
        self.assertEqual(result.text_source, "ocr")
        self.assertIn("Low quality", result.text)

    def test_ocr_error_is_returned_without_raising(self) -> None:
        pdf = pymupdf.open(stream=make_scan("Scanned page fallback text."), filetype="pdf")
        page = pdf[0]
        native_text = get_native_text(page)
        with patch("app.services.page_text_extraction._run_ocr", side_effect=RuntimeError("OCR engine unavailable")):
            result = extract_page_text(
                page,
                native_text=native_text,
                should_ocr=True,
                language="eng",
                dpi=180,
                tessdata_dir=self.tessdata_dir,
            )
        pdf.close()
        self.assertTrue(result.ocr_attempted)
        self.assertEqual(result.text_source, "none")
        self.assertEqual(result.ocr_error, "OCR engine unavailable")


if __name__ == "__main__":
    unittest.main()
