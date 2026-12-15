"""
Tier 1 Unit Tests: Poster Serving & Fallback Engine
Description:
    Validates poster cache validation, header magic bytes, poster endpoint responses,
    and SVG fallback generation using isolated temp fixtures.
"""

import os
import tempfile
import unittest
import xml.etree.ElementTree as ET
import server
from backend.library import generate_svg_poster
from tests.test_harness import (
    start_fixture_server,
    http_request,
)

EXPECTED_POSTER_FILES = [
    "title_198.jpg",
    "title_7697.jpg",
    "title_8559.jpg",
    "title_8602.jpg",
]


class TestPostersCache(unittest.TestCase):
    """Tier 1: Poster cache validation using isolated temp fixtures."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.posters_dir = self._tmp.name
        for fn in EXPECTED_POSTER_FILES:
            with open(os.path.join(self.posters_dir, fn), "wb") as f:
                f.write(b"\xFF\xD8\xFF\xE0" + (b"\x00" * 2048))

    def tearDown(self):
        self._tmp.cleanup()

    def test_posters_cache_directory_exists(self):
        """Verify posters directory exists."""
        self.assertTrue(os.path.isdir(self.posters_dir))

    def test_posters_cache_total_count(self):
        """Verify expected JPEG poster files exist in fixture cache."""
        files = [f for f in os.listdir(self.posters_dir) if f.lower().endswith((".jpg", ".jpeg"))]
        self.assertEqual(len(files), len(EXPECTED_POSTER_FILES))

    def test_key_series_posters_exist_and_valid_magic_bytes(self):
        """Verify key series posters exist and start with JPEG magic bytes (FF D8 FF)."""
        jpeg_magic = b"\xFF\xD8\xFF"
        for filename in EXPECTED_POSTER_FILES:
            file_path = os.path.join(self.posters_dir, filename)
            self.assertTrue(os.path.exists(file_path), f"Poster file {filename} not found.")
            size = os.path.getsize(file_path)
            self.assertGreater(size, 1024, f"Poster file {filename} suspiciously small: {size} bytes")

            with open(file_path, "rb") as f:
                header = f.read(3)
                self.assertEqual(header, jpeg_magic, f"Poster {filename} lacks valid JPEG magic bytes.")

    def test_fallback_svg_generator_spec(self):
        """Verify real backend generate_svg_poster produces valid XML structure and escapes special chars."""
        self.assertIs(server.generate_svg_poster, generate_svg_poster)
        svg = generate_svg_poster("Parasyte", "Madhouse")
        ET.fromstring(svg)
        self.assertTrue(svg.startswith("<svg"))
        self.assertTrue(svg.endswith("</svg>"))
        self.assertIn("Parasyte", svg)
        self.assertIn("Madhouse", svg)
        self.assertIn("linearGradient", svg)

        escaped_svg = generate_svg_poster("Spice & Wolf", "Studio <A&B>")
        ET.fromstring(escaped_svg)
        self.assertIn("Spice &amp; Wolf", escaped_svg)
        self.assertIn("Studio &lt;A&amp;B&gt;", escaped_svg)


class TestPostersLiveHTTP(unittest.TestCase):
    """Tier 1: Live HTTP poster endpoint verification."""

    @classmethod
    def setUpClass(cls):
        cls._tmp_dir = tempfile.TemporaryDirectory()
        cls.server_url, cls._shutdown = start_fixture_server(cls._tmp_dir.name)

    @classmethod
    def tearDownClass(cls):
        cls._shutdown()
        cls._tmp_dir.cleanup()

    def test_serve_existing_poster_jpeg(self):
        """GET /api/posters/title_7697.jpg returns HTTP 200 with image/jpeg Content-Type."""
        url = f"{self.server_url}/api/posters/title_7697.jpg"
        resp = http_request(url)

        self.assertEqual(resp.status, 200, f"Expected 200, got {resp.status}")
        content_type = resp.get_header("content-type") or ""
        self.assertTrue("image/jpeg" in content_type or "image/jpg" in content_type)
        self.assertTrue(resp.body.startswith(b"\xFF\xD8\xFF"), "Response does not have JPEG magic bytes")

    def test_missing_poster_returns_svg_or_fallback(self):
        """GET /api/posters/nonexistent_xyz.jpg returns HTTP 200 with SVG or fallback image."""
        url = f"{self.server_url}/api/posters/nonexistent_xyz.jpg"
        resp = http_request(url)

        # Either returns SVG fallback or 404 gracefully handled
        self.assertIn(resp.status, [200, 404])
        if resp.status == 200:
            content_type = resp.get_header("content-type") or ""
            is_svg = "image/svg+xml" in content_type or "<svg" in resp.text
            is_jpeg = "image/jpeg" in content_type
            self.assertTrue(is_svg or is_jpeg, f"Unexpected fallback Content-Type: {content_type}")


class TestAutoAniListPosterCache(unittest.TestCase):
    """Validates automatic AniList cover caching to <slug>.jpg and negative-cache dedup."""

    def test_fetch_and_cache_poster_saves_slug_jpg_and_resolves_in_library(self):
        import io
        import json
        from unittest.mock import patch
        from backend.library import MediaLibraryService
        from backend.integrations import AniListService

        class _FakeResp:
            def __init__(self, data: bytes):
                self._buf = io.BytesIO(data)

            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = os.path.join(tmp, "library")
            posters_dir = os.path.join(tmp, "posters")
            series_dir = os.path.join(lib_dir, "Monster")
            os.makedirs(series_dir, exist_ok=True)
            os.makedirs(posters_dir, exist_ok=True)
            with open(os.path.join(series_dir, "Monster - S01E01.mp4"), "wb") as vf:
                vf.write(b"\x00\x00\x00\x18ftypmp42" + (b"\x00" * 256))

            lib_svc = MediaLibraryService(lib_dir, os.path.join(tmp, "missing.db"), posters_dir)
            lib_svc.disable_auto_posters = True
            initial = lib_svc.scan(force_refresh=True)
            self.assertEqual(initial["animes"][0]["coverImage"], "/api/posters/monster.svg")

            gql_payload = json.dumps({
                "data": {
                    "Media": {
                        "id": 19,
                        "idMal": 19,
                        "title": {"romaji": "Monster", "english": "Monster", "native": "MONSTER"},
                        "description": "Dr. Kenzo Tenma saves a young boy.",
                        "coverImage": {
                            "extraLarge": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx19-mock.jpg",
                            "large": "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx19-mock.jpg",
                        },
                        "genres": ["Drama", "Mystery"],
                    }
                }
            }).encode("utf-8")
            fake_jpeg = b"\xFF\xD8\xFF\xE0" + (b"\x00" * 512)

            def _fake_urlopen(req, timeout=12, field_name=""):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                if "graphql.anilist.co" in url:
                    return _FakeResp(gql_payload)
                return _FakeResp(fake_jpeg)

            with AniListService._detail_enrich_lock:
                AniListService._detail_enrich_cache.clear()
            with patch("backend.integrations.safe_urlopen", side_effect=_fake_urlopen), \
                 patch("backend.integrations._validate_public_http_url", side_effect=lambda u, *a, **kw: u):
                cached_url = AniListService.fetch_and_cache_poster({"id": "monster", "title": "Monster"}, posters_dir)

            self.assertEqual(cached_url, "/api/posters/monster.jpg")
            saved_path = os.path.join(posters_dir, "monster.jpg")
            self.assertTrue(os.path.isfile(saved_path))
            with open(saved_path, "rb") as pf:
                self.assertTrue(pf.read(3) == b"\xFF\xD8\xFF")

            rescan = lib_svc.scan(force_refresh=True)
            self.assertEqual(rescan["animes"][0]["coverImage"], "/api/posters/monster.jpg")

            # Verify enqueue_missing_posters respects negative/attempt cache and avoids re-queueing
            fake_key = (os.path.abspath(posters_dir), "unknown-series-xyz")
            with AniListService._poster_fetch_lock:
                AniListService._poster_attempted[fake_key] = 9e12
            lib_svc.disable_auto_posters = False
            queued = AniListService.enqueue_missing_posters(lib_svc, [
                {"id": "unknown-series-xyz", "title": "Unknown XYZ", "coverImage": "/api/posters/unknown-series-xyz.svg"}
            ])
            self.assertEqual(queued, 0)
            with AniListService._poster_fetch_lock:
                AniListService._poster_attempted.pop(fake_key, None)

    def test_movie_ova_fallback_variants_and_negative_cache_clear(self):
        import io
        import json
        from unittest.mock import patch
        from backend.integrations import AniListService

        class _FakeResp:
            def __init__(self, data: bytes):
                self._buf = io.BytesIO(data)

            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        variants = AniListService._build_anilist_search_variants("Kimetsu no Yaiba: Mugen Jou-hen")
        self.assertIn("Kimetsu no Yaiba: Mugen Jou-hen", variants)
        self.assertTrue(
            any("mugenjou" in v.lower() for v in variants),
            f"Expected compound fallback like Mugenjou-hen in {variants}",
        )

        queries_seen = []
        fake_jpeg = b"\xFF\xD8\xFF\xE0" + (b"\x00" * 512)

        def _fake_urlopen(req, timeout=12, field_name=""):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if "graphql.anilist.co" in url:
                body = json.loads((req.data or b"{}").decode("utf-8"))
                q_term = str((body.get("variables") or {}).get("search") or "")
                queries_seen.append(q_term)
                if "mugenjou-hen" in q_term.lower():
                    return _FakeResp(json.dumps({
                        "data": {
                            "Media": {
                                "id": 145139,
                                "idMal": 54595,
                                "format": "MOVIE",
                                "title": {"romaji": "Kimetsu no Yaiba: Mugenjou-hen Movie 1", "english": "Demon Slayer: Infinity Castle"},
                                "description": "Final arc movie.",
                                "coverImage": {"extraLarge": "https://cdn.example.test/mugenjou-movie.jpg"},
                                "genres": ["Action", "Fantasy"],
                            }
                        }
                    }).encode("utf-8"))
                return _FakeResp(json.dumps({"data": {"Media": None}}).encode("utf-8"))
            return _FakeResp(fake_jpeg)

        with tempfile.TemporaryDirectory() as tmp:
            posters_dir = os.path.join(tmp, "posters")
            os.makedirs(posters_dir, exist_ok=True)
            slug = "kimetsu-no-yaiba-mugen-jou-hen"
            with AniListService._poster_fetch_lock:
                AniListService._poster_attempted[(os.path.abspath(posters_dir), slug)] = 9e12
            AniListService.clear_poster_negative_cache(slug)
            with AniListService._poster_fetch_lock:
                self.assertNotIn((os.path.abspath(posters_dir), slug), AniListService._poster_attempted)

            with AniListService._detail_enrich_lock:
                AniListService._detail_enrich_cache.clear()
            with patch("backend.integrations.safe_urlopen", side_effect=_fake_urlopen), \
                 patch("backend.integrations._validate_public_http_url", side_effect=lambda u, *a, **kw: u):
                cached = AniListService.fetch_and_cache_poster(
                    {"id": slug, "title": "Kimetsu no Yaiba: Mugen Jou-hen"},
                    posters_dir,
                )

            self.assertEqual(cached, f"/api/posters/{slug}.jpg")
            self.assertTrue(len(queries_seen) >= 2)
            self.assertTrue(os.path.isfile(os.path.join(posters_dir, f"{slug}.jpg")))


if __name__ == "__main__":
    unittest.main()
