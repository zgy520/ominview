"""Regression checks for the build/runtime PDFium pin gate (stdlib only)."""
import unittest

from check_architecture import ROOT, check_pdfium_pin_values, check_pdfium_pins


class PdfiumPinTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fetch = (ROOT / "scripts/fetch_pdfium.py").read_text(encoding="utf-8")
        self.descriptor = (ROOT / "crates/omniview-plugin-host/src/descriptor.rs").read_text(encoding="utf-8")

    def test_current_pins_agree(self) -> None:
        self.assertEqual(check_pdfium_pins(), [])

    def test_one_sided_upgrade_is_rejected(self) -> None:
        import re
        changed = re.sub(r'chromium/[0-9]+', 'chromium/999999', self.descriptor)
        self.assertTrue(check_pdfium_pin_values(self.fetch, changed))

    def test_missing_pin_is_rejected(self) -> None:
        changed = self.descriptor.replace("PDFIUM_WINDOWS_X64_SHA256", "REMOVED_PIN")
        self.assertTrue(check_pdfium_pin_values(self.fetch, changed))

    def test_floating_url_is_rejected_even_when_pins_agree(self) -> None:
        changed = self.descriptor.replace("/releases/download/", "/releases/latest/download/")
        self.assertTrue(check_pdfium_pin_values(self.fetch, changed))


if __name__ == "__main__":
    unittest.main()
