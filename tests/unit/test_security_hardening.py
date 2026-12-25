"""
Tier 1 Security & Regression Hardening Tests for Alcheire
Verifies CORS/Origin guards, CSRF checks, static JSON protection, SSRF fail-closed guards,
purge-files safety, SW route fixes, concurrent HTTP stress, and XSS prevention.
"""

import ast
import base64
import http.client
import io
import json
import os
import re
import shutil
import socket
import tempfile
import threading
import unittest
import urllib.request
from unittest.mock import patch

import server
from backend import integrations as b_int
from backend import security as b_sec
from tests.test_harness import PROJECT_ROOT, FRONTEND_HTML, SERVER_SCRIPT


class TestSecurityHardening(unittest.TestCase):
    """Comprehensive security, AST safety, SW routing, and XSS verification."""

    @classmethod
    def setUpClass(cls):
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.lib_dir = os.path.join(cls.tmp_dir.name, "library")
        cls.posters_dir = os.path.join(cls.tmp_dir.name, "posters")
        os.makedirs(cls.lib_dir, exist_ok=True)
        os.makedirs(cls.posters_dir, exist_ok=True)

        # Create a disposable anime folder for isolated purge tests
        cls.sample_anime_dir = os.path.join(cls.lib_dir, "Test Anime")
        os.makedirs(cls.sample_anime_dir, exist_ok=True)
        with open(os.path.join(cls.sample_anime_dir, "Test Anime - S01E01.mp4"), "wb") as f:
            f.write(b"\x00" * 1024)

        cls.orig_custom_meta = server.CUSTOM_METADATA_PATH
        server.CUSTOM_METADATA_PATH = os.path.join(cls.tmp_dir.name, "custom_metadata.json")
        cls.orig_news_cache = server.NEWS_CACHE_PATH
        server.NEWS_CACHE_PATH = os.path.join(cls.tmp_dir.name, "news_cache.json")
        cls.orig_user_state = server.USER_STATE_PATH
        server.USER_STATE_PATH = os.path.join(cls.tmp_dir.name, "user_state.json")
        import backend.config as b_cfg
        cls.b_cfg = b_cfg
        cls.orig_cfg_paths = {}
        for attr, fname in (
            ("AI_CONFIG_PATH", "ai_config.json"),
            ("ANILIST_CONFIG_PATH", "anilist_config.json"),
            ("LAN_AUTH_CONFIG_PATH", "lan_auth.json"),
            ("ANILIST_ACCOUNT_CACHE_PATH", "anilist_account_cache.json"),
            ("ENRICH_CACHE_PATH", "enriched_cache.json"),
            ("ANISKIP_CACHE_PATH", "aniskip_cache.json"),
            ("LIBRARY_CONFIG_PATH", "library_config.json"),
            ("CUSTOM_METADATA_PATH", "custom_metadata.json"),
            ("NEWS_CACHE_PATH", "news_cache.json"),
            ("USER_STATE_PATH", "user_state.json"),
        ):
            if hasattr(b_cfg, attr):
                cls.orig_cfg_paths[attr] = getattr(b_cfg, attr)
                setattr(b_cfg, attr, os.path.join(cls.tmp_dir.name, fname))

        db_missing = os.path.join(cls.tmp_dir.name, "nonexistent.db")
        cls.lib_service = server.MediaLibraryService(cls.lib_dir, db_missing, cls.posters_dir)
        cls.httpd = server.CustomThreadingHTTPServer(
            ("127.0.0.1", 0),
            server.StreamingRequestHandler,
            library_service=cls.lib_service,
            library_root=cls.lib_dir,
            posters_dir=cls.posters_dir,
        )
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        try:
            cls.httpd.shutdown()
            cls.httpd.server_close()
        finally:
            server.CUSTOM_METADATA_PATH = cls.orig_custom_meta
            server.NEWS_CACHE_PATH = cls.orig_news_cache
            server.USER_STATE_PATH = cls.orig_user_state
            for attr, orig_val in cls.orig_cfg_paths.items():
                setattr(cls.b_cfg, attr, orig_val)
            cls.tmp_dir.cleanup()

    def _request(self, method: str, path: str, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            if body is None:
                payload = None
            elif isinstance(body, bytes):
                payload = body
            elif isinstance(body, str):
                payload = body.encode("utf-8")
            else:
                payload = json.dumps(body).encode("utf-8")
            req_headers = dict(headers or {})
            try:
                conn.request(method, path, body=payload, headers=req_headers)
            except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError) as send_err:
                # Server may immediately write 403 and close socket before reading POST body (WinError 10053)
                if payload is None:
                    raise
                try:
                    resp = conn.getresponse()
                    raw = resp.read()
                    resp_headers = {k.lower(): v for k, v in resp.getheaders()}
                    return resp.status, resp_headers, raw
                except Exception:
                    raise send_err
            resp = conn.getresponse()
            raw = resp.read()
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, raw
        finally:
            conn.close()

    def test_cors_blocks_external_origin(self):
        """External Origin receives no ACAO header on GET and 403 on OPTIONS/POST."""
        status, headers, _ = self._request("GET", "/api/health", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", headers)
        self.assertEqual(headers.get("vary"), "Origin")

        opt_status, opt_headers, _ = self._request("OPTIONS", "/api/library", headers={"Origin": "https://evil.example"})
        self.assertEqual(opt_status, 403)
        self.assertNotIn("access-control-allow-origin", opt_headers)

        post_status, post_headers, _ = self._request(
            "POST",
            "/api/metadata",
            body={"id": "x"},
            headers={"Origin": "https://evil.example", "Content-Type": "application/json"},
        )
        self.assertEqual(post_status, 403)
        self.assertNotIn("access-control-allow-origin", post_headers)

    def test_cors_allows_localhost_origin_on_active_port(self):
        """Allowed localhost Origin on active server port echoes exact ACAO + Vary."""
        origin = f"http://127.0.0.1:{self.port}"
        status, headers, _ = self._request("GET", "/api/health", headers={"Origin": origin})
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("access-control-allow-origin"), origin)
        self.assertEqual(headers.get("vary"), "Origin")

    def test_post_requires_json_content_type_and_rejects_cross_site(self):
        """POST rejects non-JSON Content-Type and Sec-Fetch-Site: cross-site."""
        status_txt, _, _ = self._request(
            "POST",
            "/api/metadata",
            body='{"id":"x"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status_txt, 400)

        status_cs, _, _ = self._request(
            "POST",
            "/api/metadata",
            body={"id": "x"},
            headers={"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(status_cs, 403)

    def test_static_blocks_sensitive_json(self):
        """Static handler blocks .json files such as ai_config.json and user_state.json."""
        for path in ("/ai_config.json", "/user_state.json", "/custom_metadata.json"):
            with self.subTest(path=path):
                status, _, _ = self._request("GET", path)
                self.assertEqual(status, 403)

    def test_backend_asts_have_no_exec_or_eval(self):
        """Ensure server.py and all backend/*.py ASTs have zero exec() or eval() calls."""
        py_targets = [SERVER_SCRIPT]
        backend_dir = os.path.join(PROJECT_ROOT, "backend")
        if os.path.isdir(backend_dir):
            for fn in sorted(os.listdir(backend_dir)):
                if fn.endswith(".py"):
                    py_targets.append(os.path.join(backend_dir, fn))
        for py_path in py_targets:
            with open(py_path, "r", encoding="utf-8") as f:
                srv_src = f.read()
            tree = ast.parse(srv_src, filename=py_path)
            dynamic_calls = [
                node.func.id
                for node in ast.walk(tree)
                if isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id in ("exec", "eval")
            ]
            self.assertEqual(dynamic_calls, [], f"Dynamic exec/eval found in {py_path}")

    def test_purge_files_requires_confirm_then_purges_temp_media(self):
        """POST /api/anime/purge-files requires confirm=true before deleting files."""
        status_no_confirm, _, _ = self._request(
            "POST",
            "/api/anime/purge-files",
            body={"animeId": "test-anime"},
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status_no_confirm, 400)
        self.assertTrue(os.path.isfile(os.path.join(self.sample_anime_dir, "Test Anime - S01E01.mp4")))

        status_ok, _, raw = self._request(
            "POST",
            "/api/anime/purge-files",
            body={"animeId": "test-anime", "confirm": True},
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status_ok, 200)
        data = json.loads(raw.decode("utf-8"))
        self.assertEqual(data.get("deletedFiles"), 1)
        self.assertFalse(os.path.isfile(os.path.join(self.sample_anime_dir, "Test Anime - S01E01.mp4")))

    def test_service_worker_contains_corrected_routes(self):
        """GET /sw.js must match actual /api/subtitle and /api/subtitles/ endpoints without downloader routes."""
        status, _, raw = self._request("GET", "/sw.js")
        self.assertEqual(status, 200)
        sw_src = raw.decode("utf-8")
        self.assertIn("'/api/subtitle'", sw_src)
        self.assertIn("'/api/subtitles/'", sw_src)
        self.assertNotIn("'/api/downloader'", sw_src)

    def test_frontend_show_floating_toast_uses_text_content(self):
        """showFloatingToast in modular static/js/* and standalone HTML must use textContent instead of innerHTML."""
        js_dir = os.path.join(PROJECT_ROOT, "static", "js")
        js_parts = []
        for fn in sorted(os.listdir(js_dir)):
            if fn.endswith(".js"):
                with open(os.path.join(js_dir, fn), "r", encoding="utf-8") as fh:
                    js_parts.append(fh.read())
        js_combined = "\n".join(js_parts)
        standalone = os.path.join(PROJECT_ROOT, "standalone.html")
        with open(standalone, "r", encoding="utf-8") as fh:
            standalone_src = fh.read()
        for label, src in (("static/js/*", js_combined), ("standalone.html", standalone_src)):
            m = re.search(r"function\s+showFloatingToast\s*\([^)]*\)\s*\{([\s\S]*?)\n\s*\}", src)
            self.assertIsNotNone(m, f"showFloatingToast function not found in {label}")
            body = m.group(1)
            self.assertNotIn("innerHTML", body)
            self.assertIn("textContent", body)

    def test_news_endpoint_returns_items_and_matches_library(self):
        """GET /api/news returns valid items and matches library titles 100% offline via mocked safe_urlopen."""
        sample_rss = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Test Anime Gets New Sequel Trailer</title>
            <link>https://www.animenewsnetwork.com/news/test-anime</link>
            <description>&lt;p&gt;Promo video reveals new cast.&lt;/p&gt;</description>
            <pubDate>Tue, 17 Nov 2026 10:00:00 +0000</pubDate>
          </item>
        </channel></rss>"""
        parsed = server.AnimeNewsService._parse_rss_feed("Anime News Network", sample_rss)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["category"], "duyuru")
        self.assertEqual(parsed[0]["summary"], "Promo video reveals new cast.")

        class _FakeRssResp:
            def __init__(self, payload: bytes):
                self._buf = io.BytesIO(payload)

            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        if os.path.isfile(server.NEWS_CACHE_PATH):
            os.remove(server.NEWS_CACHE_PATH)
        self.lib_service.scan(force_refresh=True)

        with patch.object(b_int, "safe_urlopen", side_effect=lambda *a, **kw: _FakeRssResp(sample_rss)):
            status, _, raw = self._request("GET", "/api/news?force=1")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode("utf-8"))
        self.assertEqual(data.get("status"), "ok")
        self.assertFalse(data.get("offline"))
        self.assertIsInstance(data.get("items"), list)
        self.assertGreater(len(data["items"]), 0)
        first = data["items"][0]
        for key in ("id", "title", "summary", "source", "category", "link"):
            self.assertIn(key, first)
        self.assertTrue(first.get("inLibrary"))
        self.assertEqual(first.get("matchedAnimeId"), "test-anime")
        self.assertEqual(first.get("matchedAnimeTitle"), "Test Anime")

    def test_news_page_and_home_strip_present_in_html(self):
        """Both modular frontend (index.html + static/js/*) and standalone HTML must include News UI & /api/news hook."""
        standalone = os.path.join(PROJECT_ROOT, "standalone.html")
        for path in (FRONTEND_HTML, standalone):
            with open(path, "r", encoding="utf-8") as f:
                src = f.read()
            self.assertIn('id="page-news"', src)
            self.assertIn('id="homeNewsStripSection"', src)
            self.assertIn('id="mobileBottomNav"', src)
            self.assertIn('id="watchDetailTabBar"', src)
        js_combined = ""
        js_dir = os.path.join(PROJECT_ROOT, "static", "js")
        for fn in sorted(os.listdir(js_dir)):
            if fn.endswith(".js"):
                with open(os.path.join(js_dir, fn), "r", encoding="utf-8") as jf:
                    js_combined += jf.read()
        self.assertIn("/api/news", js_combined)
        with open(standalone, "r", encoding="utf-8") as sf:
            self.assertIn("/api/news", sf.read())

    def test_sanitize_filename_blocks_traversal_and_pwa_icon_sky_blue(self):
        """sanitize_filename strips traversal dots; PWA icon SVG uses sky-blue #38bdf8 theme."""
        self.assertEqual(server.sanitize_filename(".."), "")
        self.assertEqual(server.sanitize_filename("."), "")
        self.assertEqual(server.sanitize_filename("../foo.bar."), "foo.bar")

        status, _, raw = self._request("GET", "/api/pwa-icon.svg")
        self.assertEqual(status, 200)
        self.assertIn(b"#38bdf8", raw)
        self.assertNotIn(b"#6366f1", raw)

    def test_screenshots_api_saves_to_library_folder_and_updates_note(self):
        """POST/GET /api/screenshots saves to library_root/Ekran Görüntüleri, updates notes, and scan() ignores it."""
        import base64
        st_png, _, png_bytes = self._request("GET", "/api/pwa-icon-192.png")
        self.assertEqual(st_png, 200)
        b64_data = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")

        json_hdr = {"Content-Type": "application/json"}
        status, _, raw = self._request("POST", "/api/screenshots", {
            "action": "save",
            "imageData": b64_data,
            "animeId": "demo-anime",
            "animeTitle": "Demo Anime",
            "episodeId": "demo-anime-s01e01",
            "episodeNumber": 1,
            "seasonNumber": 1,
            "timestamp": 85,
            "note": "İlk sahne notu",
            "width": 4,
            "height": 4,
        }, headers=json_hdr)
        self.assertEqual(status, 200)
        saved = json.loads(raw.decode("utf-8"))
        shot = saved["item"]
        shots_dir = os.path.join(self.lib_dir, "Ekran Görüntüleri")
        self.assertTrue(os.path.isdir(shots_dir))
        self.assertTrue(os.path.isfile(os.path.join(shots_dir, shot["filename"])))

        # MediaLibraryService.scan must not treat Ekran Görüntüleri as an anime series
        scan_res = self.lib_service.scan(force_refresh=True)
        slugs = [a["id"] for a in scan_res.get("animes", [])]
        self.assertNotIn("ekran-g-r-nt-leri", slugs)
        self.assertEqual(scan_res["totalAnimes"], 1)

        # Update note
        status, _, raw = self._request("POST", "/api/screenshots", {
            "action": "update_note",
            "id": shot["id"],
            "note": "Güncellenmiş sahne notu",
        }, headers=json_hdr)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw.decode("utf-8"))["item"]["note"], "Güncellenmiş sahne notu")

        # GET listing and image file
        status, _, raw = self._request("GET", "/api/screenshots")
        self.assertEqual(status, 200)
        listed = json.loads(raw.decode("utf-8"))["items"]
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["note"], "Güncellenmiş sahne notu")

        status, _, raw_img = self._request("GET", shot["imageUrl"])
        self.assertEqual(status, 200)
        self.assertEqual(raw_img, png_bytes)

        # Delete screenshot
        status, _, raw = self._request("POST", "/api/screenshots", {"action": "delete", "id": shot["id"]}, headers=json_hdr)
        self.assertEqual(status, 200)
        self.assertFalse(os.path.isfile(os.path.join(shots_dir, shot["filename"])))

        # Frontend HTML checks
        with open(FRONTEND_HTML, "r", encoding="utf-8") as f:
            src = f.read()
        for token in ('id="capturePopover"', 'id="screenshotsModal"', 'id="screenshotLightbox"', 'id="watchTabScreenshotsBtn"'):
            self.assertIn(token, src)

    def test_audit_fixes_subtitles_ssrf_stream_ext_and_balanced_lan_locks(self):
        """Regression tests for subtitle matching/ASS escaping, SSRF/image/video checks, enqueue limits, and balanced LAN locks."""
        import shutil
        import urllib.parse
        from unittest.mock import patch
        ep_dir = os.path.join(self.lib_dir, "PrefixTest")
        try:
            # 1. Subtitle prefix boundary (Bolum 1 vs Bolum 10)
            os.makedirs(ep_dir, exist_ok=True)
            v1 = os.path.join(ep_dir, "Bolum 1.mp4")
            s1 = os.path.join(ep_dir, "Bolum 1.tr.srt")
            s10 = os.path.join(ep_dir, "Bolum 10.tr.srt")
            for p in (v1, s1, s10):
                with open(p, "wb") as f:
                    f.write(b"1\n00:00:01,000 --> 00:00:02,000\nok\n")
            subs = server.discover_episode_subtitles(v1, self.lib_dir)
            urls = [urllib.parse.unquote(s["url"]) for s in subs]
            self.assertTrue(any("Bolum 1.tr.srt" in u for u in urls))
            self.assertFalse(any("Bolum 10.tr.srt" in u for u in urls))

            # 2. ASS drawing command skip, --> escape, and dynamic Format order
            ass_sample = (
                "[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 100{\\p0}\n"
                "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Ok --> Ileri\n"
            )
            vtt_out = server.convert_ass_to_vtt(ass_sample)
            self.assertNotIn("m 0 0 l 100 100", vtt_out)
            self.assertIn("Ok --&gt; Ileri", vtt_out)

            # 3. SSRF private/loopback URL block + magic bytes check
            for bad_url in ("http://127.0.0.1:5000/a.jpg", "http://localhost/test.png", "http://192.168.1.1/p.jpg"):
                with self.assertRaises(ValueError):
                    server._validate_public_http_url(bad_url)
            self.assertTrue(server._is_valid_image_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 16))
            self.assertFalse(server._is_valid_image_bytes(b"<html>not an image</html>"))

            # 4. /api/stream rejects non-video files inside library_root
            non_video = os.path.join(ep_dir, "secret.json")
            with open(non_video, "w", encoding="utf-8") as f:
                f.write('{"x": 1}')
            st, _, _ = self._request("GET", "/api/stream?file=" + urllib.parse.quote("PrefixTest/secret.json"))
            self.assertEqual(st, 403)

            # 5. Strict LAN lock: non-localhost rejected on mutations/account controls
            json_hdr = {"Content-Type": "application/json"}
            with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
                st_meta, _, _ = self._request("POST", "/api/metadata", {"animeId": "demo", "title": "X"}, headers=json_hdr)
                self.assertEqual(st_meta, 403)
                st_al, _, _ = self._request("POST", "/api/anilist/account", {"username": "test"}, headers=json_hdr)
                self.assertEqual(st_al, 403)
                st_del, _, _ = self._request("POST", "/api/screenshots", {"action": "delete", "id": "shot_x"}, headers=json_hdr)
                self.assertEqual(st_del, 403)
        finally:
            shutil.rmtree(ep_dir, ignore_errors=True)
            self.lib_service.invalidate_cache()

    def test_service_worker_static_cache_and_navigation_fallback(self):
        """Service Worker captures /static/ and falls back to index.html only on navigate."""
        st, _, raw = self._request("GET", "/sw.js")
        self.assertEqual(st, 200)
        sw_src = raw.decode("utf-8")
        self.assertIn("pathname.startsWith('/static/')", sw_src)
        self.assertIn("req.mode === 'navigate'", sw_src)

    def test_user_extras_updated_at_preserved_across_load(self):
        """userExtras.updatedAt is preserved across save_user_state_patch and load_user_state."""
        orig_us = server.USER_STATE_PATH
        server.USER_STATE_PATH = os.path.join(self.tmp_dir.name, "user_state_test.json")
        try:
            saved = server.save_user_state_patch({
                "userExtras": {"favorites": ["test-anime"], "updatedAt": 1764000123456},
                "replace": True,
            })
            self.assertGreaterEqual(saved["userExtras"]["updatedAt"], 1764000123456)
            reloaded = server.load_user_state()
            self.assertEqual(reloaded["userExtras"]["updatedAt"], saved["userExtras"]["updatedAt"])
        finally:
            server.USER_STATE_PATH = orig_us

    def test_parse_season_episode_edge_cases_and_svg_xml_escape(self):
        """parse_season_episode avoids title digits and generate_svg_poster escapes XML."""
        import xml.etree.ElementTree as ET

        self.assertEqual(server.parse_season_episode("SteinsGate0_04.mp4"), (1, 4))
        self.assertEqual(server.parse_season_episode("Re0_05.mp4"), (1, 5))
        self.assertEqual(server.parse_season_episode("Fate2014 - 05.mp4"), (1, 5))
        self.assertEqual(server.parse_season_episode("Anime Episode 05.mp4"), (1, 5))
        svg_xml = server.generate_svg_poster("Spice & Wolf", "Studio <A&B>")
        ET.fromstring(svg_xml)

    def test_duplicate_episode_id_dedup_and_non_ascii_slug_fallback(self):
        """Non-ASCII folder falls back to series-hash slug and duplicate episode IDs are deduplicated."""
        dup_dir = os.path.join(self.lib_dir, "進撃の巨人")
        os.makedirs(dup_dir, exist_ok=True)
        try:
            with open(os.path.join(dup_dir, "Ep 01.mp4"), "wb") as f:
                f.write(b"\x00" * 16)
            with open(os.path.join(dup_dir, "Ep 01 (OVA).mp4"), "wb") as f:
                f.write(b"\x00" * 16)
            scan = self.lib_service.scan(force_refresh=True)
            jp_anime = next((a for a in scan["animes"] if a["folderName"] == "進撃の巨人"), None)
            self.assertIsNotNone(jp_anime)
            self.assertTrue(jp_anime["id"].startswith("series-"))
            self.assertFalse(jp_anime["coverImage"].endswith("/default.svg"))
            ep_ids = [e["id"] for e in jp_anime["episodes"]]
            self.assertEqual(len(ep_ids), 2)
            self.assertEqual(len(set(ep_ids)), 2)
        finally:
            shutil.rmtree(dup_dir, ignore_errors=True)
            self.lib_service.invalidate_cache()

    def test_poster_whitelist_blocks_non_image_and_head_returns_empty_body(self):
        """Poster whitelist blocks non-image files; HEAD requests return empty body on 200 and 404."""
        evil_txt = os.path.join(self.posters_dir, "evil.txt")
        with open(evil_txt, "w", encoding="utf-8") as f:
            f.write("secret")
        try:
            st_evil, _, _ = self._request("GET", "/api/posters/evil.txt")
            self.assertEqual(st_evil, 403)
        finally:
            if os.path.isfile(evil_txt):
                os.remove(evil_txt)

        st_head_ok, _, raw_head_ok = self._request("HEAD", "/api/health")
        self.assertEqual(st_head_ok, 200)
        self.assertEqual(raw_head_ok, b"")
        st_head_err, _, raw_head_err = self._request("HEAD", "/api/anime/nonexistent-series-xyz")
        self.assertEqual(st_head_err, 404)
        self.assertEqual(raw_head_err, b"")

    def test_percent_filename_and_metadata_cover_scheme_validation(self):
        """Percent characters in filenames resolve cleanly and metadata rejects javascript: coverImage."""
        import urllib.parse

        pct_dir = os.path.join(self.lib_dir, "100% Pure")
        os.makedirs(pct_dir, exist_ok=True)
        try:
            with open(os.path.join(pct_dir, "100%20Pure - S01E01.mp4"), "wb") as f:
                f.write(b"\x00" * 64)
            with open(os.path.join(pct_dir, "100%20Pure - S01E01.vtt"), "w", encoding="utf-8") as f:
                f.write("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n")
            self.lib_service.invalidate_cache()
            scan_pct = self.lib_service.scan(force_refresh=True)
            pct_anime = next((a for a in scan_pct["animes"] if a["folderName"] == "100% Pure"), None)
            self.assertIsNotNone(pct_anime)
            st_sub, _, _ = self._request("GET", pct_anime["episodes"][0]["subtitles"][0]["url"])
            self.assertEqual(st_sub, 200)
            st_space, _, _ = self._request("GET", "/api/anime/" + urllib.parse.quote("100% Pure"))
            self.assertEqual(st_space, 200)
        finally:
            shutil.rmtree(pct_dir, ignore_errors=True)
            self.lib_service.invalidate_cache()

        st_bad_img, _, _ = self._request(
            "POST",
            "/api/metadata",
            {"animeId": "test-anime", "coverImage": "javascript:alert(1)"},
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st_bad_img, 400)

    def test_multimodal_ai_chat_image_validation(self):
        """GeminiAIService._parse_chat_image_data enforces image MIME and magic bytes."""
        import base64

        valid_png_b64 = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").decode("ascii")
        parsed_ok = server.GeminiAIService._parse_chat_image_data(valid_png_b64)
        self.assertIsNotNone(parsed_ok)
        self.assertEqual(parsed_ok[0], "image/png")
        self.assertIsNone(server.GeminiAIService._parse_chat_image_data(""))
        with self.assertRaises(ValueError):
            server.GeminiAIService._parse_chat_image_data("data:text/plain;base64,SGVsbG8=")
        with self.assertRaises(ValueError):
            server.GeminiAIService._parse_chat_image_data("data:image/png;base64," + base64.b64encode(b"not-a-png").decode("ascii"))

    def test_ssrf_fail_closed_on_dns_oserror(self):
        """_validate_public_http_url fails closed with SecurityValidationError when DNS resolution fails."""
        with patch.object(b_sec.socket, "getaddrinfo", side_effect=OSError("DNS lookup failed")):
            with self.assertRaises(b_sec.SecurityValidationError):
                b_sec._validate_public_http_url("https://nonexistent.anilist.co/graphql", "testUrl")

    def test_safe_public_opener_disables_env_proxies(self):
        """_SAFE_PUBLIC_OPENER strips proxy handling (ProxyHandler({})) even when HTTP_PROXY is set."""
        import inspect
        import urllib.request

        sec_src = inspect.getsource(b_sec)
        self.assertIn("ProxyHandler({})", sec_src)
        with patch.dict(os.environ, {"HTTP_PROXY": "http://127.0.0.1:9999", "HTTPS_PROXY": "http://127.0.0.1:9999"}):
            default_opener = urllib.request.build_opener()
            self.assertTrue(any(isinstance(h, urllib.request.ProxyHandler) for h in default_opener.handlers))
            self.assertFalse(any(isinstance(h, urllib.request.ProxyHandler) for h in b_sec._SAFE_PUBLIC_OPENER.handlers))

    def test_screenshots_index_json_blocked_with_403(self):
        """Screenshot file route blocks screenshots_index.json with 403 and API root does not expose it."""
        shots_dir = os.path.join(self.lib_dir, "Ekran Görüntüleri")
        os.makedirs(shots_dir, exist_ok=True)
        index_path = os.path.join(shots_dir, "screenshots_index.json")
        with open(index_path, "w", encoding="utf-8") as fh:
            json.dump({"version": 1, "items": []}, fh)
        try:
            st_file, _, _ = self._request("GET", "/api/screenshots/file/screenshots_index.json")
            self.assertEqual(st_file, 403)
            st_direct, _, _ = self._request("GET", "/api/screenshots/screenshots_index.json")
            self.assertIn(st_direct, (403, 404))
        finally:
            if os.path.isfile(index_path):
                os.remove(index_path)

    def test_browser_context_post_requires_csrf_header(self):
        """Browser-context POST /api/user-state with localhost Origin requires X-Requested-With header."""
        origin = f"http://127.0.0.1:{self.port}"
        payload = {"userExtras": {"favorites": ["test-anime"]}}

        st_no_csrf, _, _ = self._request(
            "POST",
            "/api/user-state",
            body=payload,
            headers={"Origin": origin, "Content-Type": "application/json"},
        )
        self.assertEqual(st_no_csrf, 403)

        st_with_csrf, _, raw = self._request(
            "POST",
            "/api/user-state",
            body=payload,
            headers={
                "Origin": origin,
                "Content-Type": "application/json",
                "X-Requested-With": "Alcheire",
            },
        )
        self.assertEqual(st_with_csrf, 200)
        parsed = json.loads(raw.decode("utf-8"))
        self.assertEqual(parsed.get("status"), "ok")
        self.assertIn("userExtras", parsed.get("state") or {})

    def test_concurrent_user_state_and_range_stream_stress(self):
        """6 parallel threads executing POST /api/user-state and GET /api/stream Range requests see zero 5xx errors."""
        import urllib.parse

        stress_dir = os.path.join(self.lib_dir, "StressAnime")
        os.makedirs(stress_dir, exist_ok=True)
        video_path = os.path.join(stress_dir, "StressAnime - S01E01.mp4")
        video_bytes = b"\x00\x00\x00\x18ftypmp42" + (b"S" * 8192)
        with open(video_path, "wb") as fh:
            fh.write(video_bytes)

        barrier = threading.Barrier(6)
        errors = []
        err_lock = threading.Lock()
        stream_path = "/api/stream?file=" + urllib.parse.quote("StressAnime/StressAnime - S01E01.mp4")

        def worker(tid: int):
            try:
                barrier.wait(timeout=5)
                for step in range(4):
                    if tid % 2 == 0:
                        st, _, raw = self._request(
                            "POST",
                            "/api/user-state",
                            body={"userExtras": {"favorites": [f"stress-{tid}-{step}"]}},
                            headers={"Content-Type": "application/json"},
                        )
                        if st >= 500 or st != 200:
                            with err_lock:
                                errors.append(f"t{tid} POST status={st}")
                        else:
                            data = json.loads(raw.decode("utf-8"))
                            state_obj = data.get("state") if isinstance(data, dict) else None
                            if (
                                data.get("status") != "ok"
                                or not isinstance(state_obj, dict)
                                or "userExtras" not in state_obj
                                or "watchHistory" not in state_obj
                            ):
                                with err_lock:
                                    errors.append(f"t{tid} invalid JSON shape: {data!r}")
                    else:
                        st, hdrs, raw = self._request(
                            "GET",
                            stream_path,
                            headers={"Range": "bytes=0-511"},
                        )
                        if st >= 500 or st != 206 or len(raw) != 512:
                            with err_lock:
                                errors.append(f"t{tid} GET stream status={st} len={len(raw)} hdr={hdrs}")
            except Exception as exc:
                with err_lock:
                    errors.append(f"t{tid} exception: {exc!r}")

        try:
            threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=15)
                self.assertFalse(t.is_alive(), "Stress worker thread timed out")
            self.assertEqual(errors, [], f"Concurrent stress failures: {errors}")
            reloaded = server.load_user_state()
            self.assertIsInstance(reloaded.get("userExtras"), dict)
            self.assertIn("watchHistory", reloaded)
            self.assertTrue(
                reloaded.get("watchHistory") is None or isinstance(reloaded.get("watchHistory"), dict)
            )
            self.assertIsInstance(reloaded["userExtras"].get("favorites"), list)
        finally:
            shutil.rmtree(stress_dir, ignore_errors=True)
            self.lib_service.invalidate_cache()

    def test_redirect_strips_sensitive_headers_on_cross_host(self):
        """3xx redirects to a different host strip Authorization, x-goog-api-key, and Cookie."""
        handler = b_sec._SafePublicRedirectHandler()
        orig_req = urllib.request.Request(
            "https://api.example.com/v1/resource",
            headers={
                "Authorization": "Bearer secret-token",
                "x-goog-api-key": "AIza-secret-key",
                "Cookie": "sid=abc123",
                "User-Agent": "Alcheire/Test",
            },
        )
        with patch.object(b_sec, "_validate_public_http_url", side_effect=lambda u, *a, **kw: u):
            cross_req = handler.redirect_request(
                orig_req, None, 302, "Found", {}, "https://cdn.other-host.org/file"
            )
            cross_hdrs = {k.lower(): v for k, v in cross_req.header_items()}
            self.assertNotIn("authorization", cross_hdrs)
            self.assertNotIn("x-goog-api-key", cross_hdrs)
            self.assertNotIn("cookie", cross_hdrs)
            self.assertIn("user-agent", cross_hdrs)

            same_req = handler.redirect_request(
                orig_req, None, 302, "Found", {}, "https://api.example.com/v2/resource"
            )
            same_hdrs = {k.lower(): v for k, v in same_req.header_items()}
            self.assertEqual(same_hdrs.get("authorization"), "Bearer secret-token")
            self.assertEqual(same_hdrs.get("x-goog-api-key"), "AIza-secret-key")

    def test_metadata_rejects_nan_infinity_and_out_of_range_rating(self):
        """POST /api/metadata rejects NaN, Infinity, and out-of-range ratings with 400."""
        json_hdr = {"Content-Type": "application/json"}
        for bad_rating in ("NaN", "Infinity", "-Infinity", -0.5, 10.5):
            st, _, _ = self._request(
                "POST",
                "/api/metadata",
                {"animeId": "rating-guard-test", "rating": bad_rating},
                headers=json_hdr,
            )
            self.assertEqual(st, 400, f"Expected 400 for rating={bad_rating!r}, got {st}")

    def test_screenshots_save_and_update_note_lan_lock_and_magic_bytes(self):
        """POST /api/screenshots save/update_note require localhost or LAN PIN and derive ext from magic bytes."""
        json_hdr = {"Content-Type": "application/json"}
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        spoofed_data_url = "data:image/jpeg;base64," + base64.b64encode(png_bytes).decode("ascii")

        with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False), \
             patch.dict(os.environ, {"ALCHEIRE_LAN_PIN": ""}, clear=False):
            st_save, _, _ = self._request(
                "POST",
                "/api/screenshots",
                {"action": "save", "animeId": "lan-test", "imageData": spoofed_data_url},
                headers=json_hdr,
            )
            self.assertEqual(st_save, 403)
            st_upd, _, _ = self._request(
                "POST",
                "/api/screenshots",
                {"action": "update_note", "id": "shot_1", "note": "hi"},
                headers=json_hdr,
            )
            self.assertEqual(st_upd, 403)

        # On localhost, PNG bytes with image/jpeg data URL header must be saved with .png extension
        st_ok, _, raw_ok = self._request(
            "POST",
            "/api/screenshots",
            {"action": "save", "animeId": "magic-ext-test", "imageData": spoofed_data_url},
            headers=json_hdr,
        )
        self.assertEqual(st_ok, 200)
        saved_item = json.loads(raw_ok.decode("utf-8"))["item"]
        self.assertTrue(saved_item["filename"].endswith(".png"), f"Expected .png from magic bytes, got {saved_item['filename']}")
        # Clean up saved screenshot
        self._request("POST", "/api/screenshots", {"action": "delete", "id": saved_item["id"]}, headers=json_hdr)

    def test_library_expected_episodes_matches_anilist_id_key(self):
        """MediaLibraryService._lookup_cached_expected_and_sequels matches entry['anilistId'] as well as mediaId."""
        anime = {"id": "orb-test", "title": "Different Local Title", "episodes": [{"seasonNumber": 1}]}
        al_cache = {
            "localAniListIdMap": {"orb-test": 151514},
            "allEntries": [
                {"anilistId": 151514, "title": "Chi. Chikyuu no Undou ni Tsuite", "episodes": 25},
            ],
        }
        expected_map, _ = server.MediaLibraryService._lookup_cached_expected_and_sequels(anime, {}, al_cache)
        self.assertEqual(expected_map.get(1), 25)

    def test_peer_ip_fail_closed_ntfs_ads_and_rss_utf16(self):
        """Fail-closed peer IP check, NTFS ADS rejection, Windows reserved sanitize_filename, and RSS UTF-16 rejection."""
        class _BrokenSock:
            def getpeername(self):
                raise OSError("socket disconnected")

        class _LoopbackSock:
            def getpeername(self):
                return ("127.0.0.1", 8080)

        class _FakeResp:
            def __init__(self, sock):
                self.sock = sock
                self.closed = False
            def close(self):
                self.closed = True

        r_err = _FakeResp(_BrokenSock())
        with self.assertRaises(b_sec.SecurityValidationError):
            b_sec._check_connected_peer_ip(r_err, "test")
        self.assertTrue(r_err.closed)

        r_lb = _FakeResp(_LoopbackSock())
        with self.assertRaises(b_sec.SecurityValidationError):
            b_sec._check_connected_peer_ip(r_lb, "test")
        self.assertTrue(r_lb.closed)

        with self.assertRaises(PermissionError):
            b_sec.resolve_safe_subpath(self.tmp_dir.name, "show/ep01.mp4:ads")
        self.assertEqual(b_sec.sanitize_filename("CON.png"), "")

        utf16_payload = "<!DOCTYPE x><rss></rss>".encode("utf-16")
        with self.assertRaises(ValueError):
            b_int.AnimeNewsService._parse_rss_feed("test", utf16_payload)

    def test_service_worker_js_valid_syntax(self):
        """Generated /sw.js must pass node --check without syntax errors."""
        import subprocess
        from backend.pwa import build_service_worker_js
        sw = build_service_worker_js()
        sw_bytes = sw if isinstance(sw, bytes) else sw.encode("utf-8")
        proc = subprocess.run(["node", "--check"], input=sw_bytes, capture_output=True)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))

    def test_sanitize_anime_for_remote_strips_paths(self):
        """LAN sanitization must strip videoPath, folderName, and other local OS path fields."""
        raw = {
            "id": "demo",
            "libraryRoot": "C:\\Users\\alice\\Videos",
            "folder": "C:\\Users\\alice\\Videos\\Demo",
            "folderPath": "C:\\Users\\alice\\Videos\\Demo",
            "folderName": "Demo",
            "episodes": [{"id": "demo-s01e01", "videoPath": "C:\\Users\\alice\\Videos\\Demo\\ep1.mp4", "title": "Ep 1"}],
        }
        cleaned = server.StreamingRequestHandler._sanitize_anime_for_remote(raw)
        for key in ("libraryRoot", "folder", "folderPath", "folderName"):
            self.assertNotIn(key, cleaned)
        self.assertNotIn("videoPath", cleaned["episodes"][0])
        self.assertEqual(cleaned["episodes"][0]["title"], "Ep 1")

    def test_server_heartbeat_restricted_to_localhost(self):
        """POST /api/server/heartbeat must return 403 for non-localhost clients."""
        with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
            st, _, _ = self._request(
                "POST",
                "/api/server/heartbeat",
                {"clientId": "attacker-1", "event": "ping"},
                headers={"Content-Type": "application/json"},
            )
            self.assertEqual(st, 403)

    def test_is_path_within_handles_drive_root(self):
        """is_path_within must accept files directly under a drive root like D:\\."""
        if os.name == "nt":
            self.assertTrue(b_sec.is_path_within(r"D:\Anime\ep1.mp4", "D:\\"))
            self.assertFalse(b_sec.is_path_within(r"C:\Windows\System32", "D:\\"))
        else:
            self.assertTrue(b_sec.is_path_within("/Anime/ep1.mp4", "/"))
        self.assertFalse(b_sec.is_path_within(os.path.join(self.tmp_dir.name, "..", "outside.mp4"), self.tmp_dir.name))

    def test_ai_chat_non_scalar_episode_number_returns_400(self):
        """POST /api/ai/chat with non-scalar episodeNumber must return 400 (not drop connection)."""
        st, _, _ = self._request(
            "POST",
            "/api/ai/chat",
            {"animeId": "demo", "episodeNumber": [1], "message": "hi"},
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 400)

    def test_metadata_rejects_encoded_slash_in_poster_url(self):
        """POST /api/metadata must reject percent-encoded slashes in /api/posters/ URLs."""
        st, _, _ = self._request(
            "POST",
            "/api/metadata",
            {"animeId": "demo", "posterUrl": "/api/posters/foo%2fbar.jpg"},
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 400)

    def test_screenshots_get_does_not_create_dir_when_absent(self):
        """GET /api/screenshots must not create Ekran Görüntüleri folder on disk when missing."""
        shots_dir = os.path.join(self.lib_dir, "Ekran Görüntüleri")
        if os.path.isdir(shots_dir):
            shutil.rmtree(shots_dir)
        st, _, raw = self._request("GET", "/api/screenshots")
        self.assertEqual(st, 200)
        data = json.loads(raw.decode("utf-8"))
        self.assertEqual(data["totalCount"], 0)
        self.assertFalse(os.path.exists(shots_dir))

    def test_lan_user_state_patch_without_timestamp_preserves_extras(self):
        """save_user_state_patch with is_localhost=False and no updatedAt must not wipe userExtras."""
        import backend.config as b_cfg
        orig_us = b_cfg.save_user_state_patch(
            {"replace": True, "userExtras": {"ratings": {"demo": 9}, "favorites": ["demo"], "updatedAt": 1000}},
            is_localhost=True,
        )
        self.assertEqual(orig_us["userExtras"]["ratings"].get("demo"), 9)
        after = b_cfg.save_user_state_patch(
            {"userExtras": {"ratings": {}, "favorites": []}},
            is_localhost=False,
        )
        self.assertEqual(after["userExtras"]["ratings"].get("demo"), 9)
        self.assertIn("demo", after["userExtras"]["favorites"])

    def test_lan_pin_full_security_lifecycle(self):
        """End-to-end verification of PBKDF2 storage, LAN gate, cookie session, rotation, lockout, logout, and defaults."""
        import time
        import backend.config as b_cfg
        import backend.http_handler as b_hh
        json_hdr = {"Content-Type": "application/json"}

        with patch.dict(os.environ, {"ALCHEIRE_LAN_PIN": ""}, clear=False):
            # 1. Validation & PBKDF2 storage (no plaintext PIN on disk)
            for bad_pin in ("123", "a" * 33, "12\r\n34", "12\x0034"):
                with self.assertRaises(ValueError):
                    b_cfg.save_lan_auth_pin(bad_pin)
            st_set = b_cfg.save_lan_auth_pin("myPin99")
            self.assertTrue(st_set["pinEnabled"])
            with open(b_cfg.LAN_AUTH_CONFIG_PATH, "r", encoding="utf-8") as fh:
                raw_cfg = fh.read()
            self.assertNotIn("myPin99", raw_cfg)
            self.assertIn("pinHash", raw_cfg)
            self.assertIn("salt", raw_cfg)

            try:
                # Clear brute-force buckets
                with b_hh._lan_auth_fail_lock:
                    b_hh._lan_auth_fail_buckets.clear()

                # 2. Non-localhost blocked with 401 when PIN enabled; shell & status remain 200
                with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
                    for method, path, body in (
                        ("GET", "/api/library", None),
                        ("GET", "/api/user-state", None),
                        ("GET", "/api/stream?id=demo", None),
                        ("POST", "/api/user-state", {"userExtras": {}}),
                        ("POST", "/api/ai/chat", {"animeId": "demo", "message": "hi"}),
                    ):
                        st, _, raw = self._request(method, path, body, headers=json_hdr if body is not None else None)
                        self.assertEqual(st, 401, f"Expected 401 for {method} {path}, got {st}")
                        self.assertEqual(json.loads(raw.decode("utf-8")).get("errorCode"), "LAN_PIN_REQUIRED")

                    st_status, _, raw_status = self._request("GET", "/api/lan-auth/status")
                    self.assertEqual(st_status, 200)
                    st_data = json.loads(raw_status.decode("utf-8"))
                    self.assertTrue(st_data["pinEnabled"])
                    self.assertFalse(st_data["authenticated"])

                    # 3. Valid PIN login returns HttpOnly SameSite=Strict cookie
                    st_ok, hdrs_ok, _ = self._request("POST", "/api/lan-auth/verify", {"pin": "myPin99"}, headers=json_hdr)
                    self.assertEqual(st_ok, 200)
                    set_cookie = hdrs_ok.get("Set-Cookie") or hdrs_ok.get("set-cookie") or ""
                    self.assertIn("alcheire_lan_session=", set_cookie)
                    self.assertIn("HttpOnly", set_cookie)
                    self.assertIn("SameSite=Strict", set_cookie)
                    cookie_pair = set_cookie.split(";", 1)[0]
                    auth_hdr = {"Content-Type": "application/json", "Cookie": cookie_pair}

                    # Authenticated LAN can read library, write user-state, and save screenshots
                    st_lib, _, _ = self._request("GET", "/api/library", headers={"Cookie": cookie_pair})
                    self.assertEqual(st_lib, 200)
                    st_us, _, _ = self._request("POST", "/api/user-state", {"userExtras": {"favorites": ["demo"], "updatedAt": int(time.time() * 1000)}}, headers=auth_hdr)
                    self.assertEqual(st_us, 200)
                    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
                    st_shot, _, raw_shot = self._request(
                        "POST",
                        "/api/screenshots",
                        {"action": "save", "animeId": "pin-shot", "imageData": "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")},
                        headers=auth_hdr,
                    )
                    self.assertEqual(st_shot, 200)
                    shot_id = json.loads(raw_shot.decode("utf-8"))["item"]["id"]

                    # PC-only endpoints remain 403 even WITH valid LAN session cookie
                    for pc_path, pc_body in (
                        ("/api/lan-auth/config", {"action": "clear"}),
                        ("/api/server/shutdown", {}),
                        ("/api/anime/purge-files", {"animeId": "demo", "confirm": True}),
                        ("/api/metadata", {"animeId": "demo", "title": "Hack"}),
                    ):
                        st_pc, _, _ = self._request("POST", pc_path, pc_body, headers=auth_hdr)
                        self.assertEqual(st_pc, 403, f"Expected 403 for PC-only {pc_path}, got {st_pc}")

                # Clean up shot on localhost
                self._request("POST", "/api/screenshots", {"action": "delete", "id": shot_id}, headers=json_hdr)

                # 4. Rotating PIN on localhost invalidates previous cookie immediately
                st_rot, _, _ = self._request("POST", "/api/lan-auth/config", {"action": "set", "pin": "newPin42"}, headers=json_hdr)
                self.assertEqual(st_rot, 200)
                with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
                    st_stale, _, _ = self._request("GET", "/api/library", headers={"Cookie": cookie_pair})
                    self.assertEqual(st_stale, 401)

                    # 5. Brute-force lockout after 5 wrong attempts
                    for _ in range(5):
                        st_bad, _, _ = self._request("POST", "/api/lan-auth/verify", {"pin": "wrong"}, headers=json_hdr)
                        self.assertEqual(st_bad, 401)
                    st_lock, _, raw_lock = self._request("POST", "/api/lan-auth/verify", {"pin": "newPin42"}, headers=json_hdr)
                    self.assertEqual(st_lock, 429)
                    lock_json = json.loads(raw_lock.decode("utf-8"))
                    self.assertEqual(lock_json.get("errorCode"), "LAN_PIN_LOCKED")
                    self.assertGreater(lock_json.get("retryAfter", 0), 0)

                    # 6. Logout clears cookie
                    st_out, hdrs_out, _ = self._request("POST", "/api/lan-auth/logout", {}, headers=json_hdr)
                    self.assertEqual(st_out, 200)
                    out_cookie = hdrs_out.get("Set-Cookie") or hdrs_out.get("set-cookie") or ""
                    self.assertIn("Max-Age=0", out_cookie)

                # 7. When PIN is cleared, LAN library & user-state work, AI/screenshot save stay 403
                st_clr, _, _ = self._request("POST", "/api/lan-auth/config", {"action": "clear"}, headers=json_hdr)
                self.assertEqual(st_clr, 200)
                with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
                    st_lib2, _, _ = self._request("GET", "/api/library")
                    self.assertEqual(st_lib2, 200)
                    st_us2, _, _ = self._request("POST", "/api/user-state", {"userExtras": {"favorites": ["demo"], "updatedAt": int(time.time() * 1000)}}, headers=json_hdr)
                    self.assertEqual(st_us2, 200)
                    st_ai2, _, _ = self._request("POST", "/api/ai/chat", {"animeId": "demo", "message": "hi"}, headers=json_hdr)
                    self.assertEqual(st_ai2, 403)
                    st_shot2, _, _ = self._request("POST", "/api/screenshots", {"action": "save", "animeId": "demo"}, headers=json_hdr)
                    self.assertEqual(st_shot2, 403)
            finally:
                b_cfg.clear_lan_auth_pin()
                with b_hh._lan_auth_fail_lock:
                    b_hh._lan_auth_fail_buckets.clear()


if __name__ == "__main__":
    unittest.main()
