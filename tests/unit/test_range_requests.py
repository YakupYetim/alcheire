"""
Tier 1 & Tier 2 Unit Tests: RFC 7233 HTTP Byte-Range Streaming
Author: Test Writer (E2E Testing Track)
Description:
    Validates byte-range specification parsing, slicing mathematics, and live
    HTTP Range header behaviors against real video files (206, 200, 416, HEAD).
Authoritative Sources:
    - RFC 7233 Section 2.1 (Byte Ranges)
    - RFC 7233 Section 3.1 (Content-Range)
    - RFC 7233 Section 4.1 (206 Partial Content)
    - RFC 7233 Section 4.4 (416 Range Not Satisfiable)
    - survey_backend_tracking_report.md (§2.2, §5 Features 1-7, §6 Edge Cases 1-6)
    - PROJECT.md (§ Feature Inventory Items 1-6)
"""

import os
import unittest
import urllib.parse
from backend.streaming import DEFAULT_CHUNK_SIZE, StreamingMixin
from tests.test_harness import (
    request_range,
    request_head,
    http_request,
)

SAMPLE_FILE_SIZE = 228371733


class _DummyRangeParser(StreamingMixin):
    pass


_RANGE_PARSER = _DummyRangeParser()


class TestRangeRequestsSpecification(unittest.TestCase):
    """Tier 1 & Tier 2: Mathematical and Specification tests for real backend.streaming.StreamingMixin.parse_byte_range."""

    def test_explicit_byte_range_math(self):
        """bytes=0-1023 -> 1024 bytes, start=0, end=1023."""
        parsed = _RANGE_PARSER.parse_byte_range("bytes=0-1023", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed, (0, 1023))
        start, end = parsed
        self.assertEqual(end - start + 1, 1024)

    def test_explicit_byte_range_clamps_end_to_eof(self):
        """bytes=0-999999999 clamps end to file_size - 1."""
        parsed = _RANGE_PARSER.parse_byte_range("bytes=0-999999999", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed, (0, SAMPLE_FILE_SIZE - 1))

    def test_single_byte_range_math(self):
        """bytes=0-0 (first byte) and final byte -> length=1."""
        parsed = _RANGE_PARSER.parse_byte_range("bytes=0-0", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed, (0, 0))
        self.assertEqual(parsed[1] - parsed[0] + 1, 1)

        final_offset = SAMPLE_FILE_SIZE - 1
        parsed_end = _RANGE_PARSER.parse_byte_range(f"bytes={final_offset}-{final_offset}", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed_end, (final_offset, final_offset))
        self.assertEqual(parsed_end[1] - parsed_end[0] + 1, 1)

    def test_open_ended_range_math(self):
        """bytes=1048576- -> starts at 1 MB, capped by DEFAULT_CHUNK_SIZE when cap_open_ended=True."""
        parsed_capped = _RANGE_PARSER.parse_byte_range("bytes=1048576-", SAMPLE_FILE_SIZE, cap_open_ended=True)
        self.assertEqual(parsed_capped, (1048576, 1048576 + DEFAULT_CHUNK_SIZE - 1))
        self.assertEqual(parsed_capped[1] - parsed_capped[0] + 1, DEFAULT_CHUNK_SIZE)

        parsed_full = _RANGE_PARSER.parse_byte_range("bytes=1048576-", SAMPLE_FILE_SIZE, cap_open_ended=False)
        self.assertEqual(parsed_full, (1048576, SAMPLE_FILE_SIZE - 1))

    def test_suffix_range_math(self):
        """bytes=-500 -> last 500 bytes of the file."""
        parsed = _RANGE_PARSER.parse_byte_range("bytes=-500", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed, (SAMPLE_FILE_SIZE - 500, SAMPLE_FILE_SIZE - 1))
        self.assertEqual(parsed[1] - parsed[0] + 1, 500)

    def test_suffix_larger_than_file_clamps_to_zero(self):
        """bytes=-999999999 when file is smaller clamps start to 0."""
        parsed = _RANGE_PARSER.parse_byte_range("bytes=-999999999", SAMPLE_FILE_SIZE)
        self.assertEqual(parsed, (0, SAMPLE_FILE_SIZE - 1))

    def test_out_of_bounds_range_returns_none(self):
        """bytes=999999999- and exact EOF index beyond file size return None (RFC 7233 416)."""
        self.assertIsNone(_RANGE_PARSER.parse_byte_range("bytes=999999999-", SAMPLE_FILE_SIZE))
        self.assertIsNone(_RANGE_PARSER.parse_byte_range(f"bytes={SAMPLE_FILE_SIZE}-", SAMPLE_FILE_SIZE))
        self.assertIsNone(_RANGE_PARSER.parse_byte_range("bytes=0-10", 0))

    def test_inverted_range_returns_none(self):
        """bytes=2048-1024 (start > end) returns None."""
        self.assertIsNone(_RANGE_PARSER.parse_byte_range("bytes=2048-1024", SAMPLE_FILE_SIZE))

    def test_malformed_range_headers_return_none(self):
        """Non-numeric, missing prefix, multi-range, or empty spec return None."""
        for bad in ("invalid-header", "bytes=abc-def", "bytes=", "bytes=-0", "bytes=0-10,20-30"):
            with self.subTest(header=bad):
                self.assertIsNone(_RANGE_PARSER.parse_byte_range(bad, SAMPLE_FILE_SIZE))


class TestRangeRequestsLiveHTTP(unittest.TestCase):
    """Tier 1 & Tier 2: Live HTTP Range requests against an isolated fixture streaming server."""

    @classmethod
    def setUpClass(cls):
        cls._temp_dir = None
        cls._temp_server = None
        cls._temp_thread = None
        cls.sample_rel_path = None
        cls.sample_size = 0
        cls.second_rel_path = None
        cls.second_size = 0

        # Spin up an isolated local streaming server with temp fixture files
        import sys
        import tempfile
        import threading
        project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        if project_root not in sys.path:
            sys.path.insert(0, project_root)
        import server as srv_mod

        cls._temp_dir = tempfile.TemporaryDirectory()
        anime_dir = os.path.join(cls._temp_dir.name, "FixtureAnime")
        os.makedirs(anime_dir, exist_ok=True)
        ep1 = os.path.join(anime_dir, "FixtureAnime - S01E01.mp4")
        ep2 = os.path.join(anime_dir, "FixtureAnime - S01E02.mp4")
        payload1 = b"\x00\x00\x00\x18ftypmp42" + (b"A" * (2 * 1024 * 1024))
        payload2 = b"\x00\x00\x00\x18ftypmp42" + (b"B" * (2 * 1024 * 1024 + 4096))
        with open(ep1, "wb") as f:
            f.write(payload1)
        with open(ep2, "wb") as f:
            f.write(payload2)

        lib_svc = srv_mod.MediaLibraryService(cls._temp_dir.name, os.path.join(cls._temp_dir.name, "none.db"), cls._temp_dir.name)
        cls._temp_server = srv_mod.CustomThreadingHTTPServer(
            ("127.0.0.1", 0),
            srv_mod.StreamingRequestHandler,
            library_service=lib_svc,
            library_root=cls._temp_dir.name,
            posters_dir=cls._temp_dir.name,
        )
        port = cls._temp_server.server_address[1]
        cls._temp_thread = threading.Thread(target=cls._temp_server.serve_forever, daemon=True)
        cls._temp_thread.start()
        cls.server_url = f"http://127.0.0.1:{port}"
        cls.server_available = True
        cls.sample_rel_path = "FixtureAnime/FixtureAnime - S01E01.mp4"
        cls.sample_size = len(payload1)
        cls.second_rel_path = "FixtureAnime/FixtureAnime - S01E02.mp4"
        cls.second_size = len(payload2)

    @classmethod
    def tearDownClass(cls):
        if cls._temp_server is not None:
            cls._temp_server.shutdown()
            cls._temp_server.server_close()
        if cls._temp_dir is not None:
            cls._temp_dir.cleanup()

    def setUp(self):
        if not self.server_available or not self.sample_rel_path:
            self.skipTest(f"Streaming server or sample media not available at {self.server_url}.")

    def _get_stream_url(self, rel_path: str) -> str:
        encoded = urllib.parse.quote(rel_path)
        return f"{self.server_url}/api/stream?file={encoded}"

    def test_explicit_byte_range_http_206(self):
        """GET with Range: bytes=0-1023 returns HTTP 206, Content-Range, Content-Length: 1024."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_range(url, "bytes=0-1023")

        self.assertEqual(resp.status, 206, f"Expected 206, got {resp.status}")
        self.assertEqual(len(resp.body), 1024, f"Expected 1024 bytes body, got {len(resp.body)}")
        self.assertEqual(resp.get_header("content-length"), "1024")
        self.assertEqual(resp.get_header("content-range"), f"bytes 0-1023/{self.sample_size}")
        self.assertEqual(resp.get_header("accept-ranges"), "bytes")

    def test_single_byte_range_http_206(self):
        """GET with Range: bytes=0-0 returns HTTP 206 with exactly 1 byte."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_range(url, "bytes=0-0")

        self.assertEqual(resp.status, 206)
        self.assertEqual(len(resp.body), 1)
        self.assertEqual(resp.get_header("content-length"), "1")
        self.assertEqual(resp.get_header("content-range"), f"bytes 0-0/{self.sample_size}")

    def test_open_ended_range_http_206(self):
        """GET with Range: bytes=1048576- returns HTTP 206."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_range(url, "bytes=1048576-")

        self.assertEqual(resp.status, 206)
        content_range = resp.get_header("content-range")
        self.assertIsNotNone(content_range)
        self.assertTrue(content_range.startswith("bytes 1048576-"))
        self.assertTrue(content_range.endswith(f"/{self.sample_size}"))
        self.assertGreater(len(resp.body), 0)

    def test_suffix_range_http_206(self):
        """GET with Range: bytes=-1024 returns HTTP 206 with final 1024 bytes."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_range(url, "bytes=-1024")

        self.assertEqual(resp.status, 206)
        self.assertEqual(len(resp.body), 1024)
        expected_start = self.sample_size - 1024
        expected_end = self.sample_size - 1
        self.assertEqual(resp.get_header("content-range"), f"bytes {expected_start}-{expected_end}/{self.sample_size}")

    def test_full_file_fallback_no_range_returns_200(self):
        """HEAD without Range returns HTTP 200 and Accept-Ranges: bytes."""
        url = self._get_stream_url(self.second_rel_path)
        resp = request_head(url)

        self.assertEqual(resp.status, 200)
        self.assertEqual(resp.get_header("accept-ranges"), "bytes")
        self.assertEqual(resp.get_header("content-length"), str(self.second_size))

    def test_head_metadata_request_has_zero_body(self):
        """HEAD request returns HTTP 200, Content-Length reflecting file size, but exactly 0 bytes body."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_head(url)

        self.assertEqual(resp.status, 200)
        self.assertEqual(resp.get_header("content-length"), str(self.sample_size))
        self.assertEqual(len(resp.body), 0, "HEAD response body must be 0 bytes.")

    def test_out_of_bounds_range_http_416(self):
        """GET with Range past EOF returns HTTP 416 Range Not Satisfiable with Content-Range: bytes */size."""
        url = self._get_stream_url(self.sample_rel_path)
        oob_start = self.sample_size + 100000
        resp = request_range(url, f"bytes={oob_start}-")

        self.assertEqual(resp.status, 416, f"Expected 416, got {resp.status}")
        content_range = resp.get_header("content-range")
        self.assertIsNotNone(content_range)
        self.assertEqual(content_range, f"bytes */{self.sample_size}")

    def test_inverted_range_http_416(self):
        """GET with Range: bytes=2048-1024 returns HTTP 416."""
        url = self._get_stream_url(self.sample_rel_path)
        resp = request_range(url, "bytes=2048-1024")

        self.assertEqual(resp.status, 416, f"Expected 416 for inverted range, got {resp.status}")


if __name__ == "__main__":
    unittest.main()
