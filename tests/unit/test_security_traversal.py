"""
Tier 1 & Tier 2 Unit Tests: Path Traversal Security Guards
Author: Test Writer (E2E Testing Track)
Description:
    Validates path sanitization, root containment, and HTTP 403 Forbidden enforcement
    against adversarial directory traversal payloads (.., URL-encoded, backslashes, absolute paths).
Authoritative Sources:
    - survey_backend_tracking_report.md (§2.4 Item 4, §6 Edge Case 7)
    - PROJECT.md (§ Feature Inventory Item 7)
"""

import os
import unittest
import urllib.parse
import tempfile
from tests.test_harness import (
    LIBRARY_ROOT,
    start_fixture_server,
    http_request,
)


from backend.security import resolve_safe_subpath


def validate_safe_library_path(rel_path: str, root_dir: str = LIBRARY_ROOT) -> str:
    """
    Delegates to backend.security.resolve_safe_subpath for cross-platform
    path traversal validation (Windows & POSIX/Linux).
    """
    return resolve_safe_subpath(root_dir, rel_path)


def re_has_drive_letter(path: str) -> bool:
    """Check if path starts with a Windows drive letter (e.g. C:)."""
    return len(path) >= 2 and path[0].isalpha() and path[1] == ":"


class TestSecurityTraversalSanitizer(unittest.TestCase):
    """Tier 1 & Tier 2: Path traversal resolution and security checks."""

    def test_valid_in_library_path_succeeds(self):
        """Valid relative path inside library resolves correctly."""
        rel = "Parasyte -the maxim-/Parasyte -the maxim- - S01E01.mp4"
        resolved = validate_safe_library_path(rel)
        expected = os.path.realpath(os.path.join(LIBRARY_ROOT, "Parasyte -the maxim-", "Parasyte -the maxim- - S01E01.mp4"))
        self.assertEqual(resolved, expected)

    def test_parent_directory_traversal_blocked(self):
        """Payloads using .. to escape root are rejected."""
        payloads = [
            "../Windows/win.ini",
            "../../Windows/System32",
            "../../../Program Files",
            "Parasyte -the maxim-/../../Windows",
            "91 Days/../../../autoexec.bat",
        ]
        for p in payloads:
            with self.subTest(payload=p):
                with self.assertRaises(PermissionError):
                    validate_safe_library_path(p)

    def test_url_encoded_traversal_blocked(self):
        """Payloads using URL-encoded %2e%2e%2f or ..%2f are rejected."""
        payloads = [
            "..%2f..%2fWindows",
            "%2e%2e%2f%2e%2e%2fWindows",
            "..%5c..%5cWindows",
            "%2e%2e%5c%2e%2e%5cWindows",
        ]
        for p in payloads:
            with self.subTest(payload=p):
                with self.assertRaises(PermissionError):
                    validate_safe_library_path(p)

    def test_backslash_traversal_blocked(self):
        """Windows backslash patterns are rejected."""
        payloads = [
            r"..\..\Windows\System32",
            r"..\..\..\..\Boot",
        ]
        for p in payloads:
            with self.subTest(payload=p):
                with self.assertRaises(PermissionError):
                    validate_safe_library_path(p)

    def test_absolute_drive_letter_paths_blocked(self):
        """Direct absolute paths pointing to external drives/folders are rejected."""
        payloads = [
            r"C:\Windows\System32\cmd.exe",
            "C:/Windows/win.ini",
            r"D:\SomeOtherDir\secret.txt",
        ]
        for p in payloads:
            with self.subTest(payload=p):
                with self.assertRaises(PermissionError):
                    validate_safe_library_path(p)

    def test_null_byte_injection_blocked(self):
        """Null byte injection is rejected."""
        p = "Parasyte -the maxim-/Parasyte -the maxim- - S01E01.mp4\x00../../Windows"
        with self.assertRaises(PermissionError):
            validate_safe_library_path(p)


class TestSecurityTraversalLiveHTTP(unittest.TestCase):
    """Tier 1 & Tier 2: Live HTTP security guard tests against /api/stream."""

    @classmethod
    def setUpClass(cls):
        cls._tmp_dir = tempfile.TemporaryDirectory()
        cls.server_url, cls._shutdown = start_fixture_server(cls._tmp_dir.name)

    @classmethod
    def tearDownClass(cls):
        cls._shutdown()
        cls._tmp_dir.cleanup()

    def _get_stream_url(self, file_param: str) -> str:
        return f"{self.server_url}/api/stream?file={file_param}"

    def test_http_403_on_dot_dot_slash(self):
        """GET /api/stream?file=../../Windows/win.ini returns HTTP 403 Forbidden."""
        url = self._get_stream_url("../../Windows/win.ini")
        resp = http_request(url)
        self.assertEqual(resp.status, 403, f"Expected 403 Forbidden, got {resp.status}")

    def test_http_403_on_encoded_traversal(self):
        """GET /api/stream?file=..%2F..%2FWindows%2FSystem32 returns HTTP 403 Forbidden."""
        url = self._get_stream_url("..%2F..%2FWindows%2FSystem32")
        resp = http_request(url)
        self.assertEqual(resp.status, 403, f"Expected 403 Forbidden, got {resp.status}")

    def test_http_403_on_backslash_traversal(self):
        """GET /api/stream?file=..%5C..%5CWindows returns HTTP 403 Forbidden."""
        url = self._get_stream_url("..%5C..%5CWindows")
        resp = http_request(url)
        self.assertEqual(resp.status, 403, f"Expected 403 Forbidden, got {resp.status}")

    def test_http_403_on_absolute_external_path(self):
        """GET /api/stream?file=C%3A%2FWindows%2Fwin.ini returns HTTP 403 Forbidden."""
        url = self._get_stream_url("C%3A%2FWindows%2Fwin.ini")
        resp = http_request(url)
        self.assertEqual(resp.status, 403, f"Expected 403 Forbidden, got {resp.status}")

    def test_http_404_on_missing_file_inside_library(self):
        """
        Requesting a non-existent file inside library directory returns HTTP 404
        (distinguished from HTTP 403 security block).
        """
        url = self._get_stream_url("Parasyte%20-the%20maxim-%2Fnonexistent_episode_9999.mp4")
        resp = http_request(url)
        self.assertEqual(resp.status, 404, f"Expected 404 Not Found for missing file, got {resp.status}")


if __name__ == "__main__":
    unittest.main()
