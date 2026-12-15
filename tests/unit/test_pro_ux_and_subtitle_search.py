"""Unit and contract tests for Deep URL Routing, Lazy Subtitle Search, Pro Player Comfort Pack & Portability."""

import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server
from backend import config as cfg
from backend.library import (
    MediaLibraryService,
    SubtitleSearchIndex,
    _fold_subtitle_search_text,
    _parse_subtitle_cues_for_search,
)


class _DummyLibForSearch:
    def __init__(self, library_root: str, scan_payload: dict):
        self.library_root = library_root
        self._scan_payload = scan_payload
        self._subtitle_index = SubtitleSearchIndex(self)

    def scan(self):
        return self._scan_payload

    def search_subtitles(self, query: str, anime_id: str = "", limit: int = 40):
        return self._subtitle_index.search(query=query, anime_id=anime_id, limit=limit)


class TestPortablePathsAndRootHygiene(unittest.TestCase):
    def test_root_cleanup_artifacts_removed(self):
        self.assertFalse(os.path.exists(os.path.join(PROJECT_ROOT, ".agents")))
        self.assertFalse(os.path.exists(os.path.join(PROJECT_ROOT, "OPUS_CODE_AUDIT.md")))
        self.assertFalse(os.path.exists(os.path.join(PROJECT_ROOT, "ARSIV_EKSIK_DENETIMI.md")))

    def test_config_dynamic_path_env_overrides(self):
        code = (
            "import os\n"
            "os.environ['ALCHEIRE_LIBRARY_ROOT'] = '/tmp/custom_lib'\n"
            "os.environ['ALCHEIRE_DB_PATH'] = '/tmp/custom_lib/c.db'\n"
            "from backend import config as c\n"
            "assert c.DEFAULT_LIBRARY_ROOT.endswith('custom_lib'), c.DEFAULT_LIBRARY_ROOT\n"
            "assert c.DEFAULT_DB_PATH.endswith('c.db'), c.DEFAULT_DB_PATH\n"
        )
        res = subprocess.run([sys.executable, "-B", "-c", code], cwd=PROJECT_ROOT, capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)


class TestLazySubtitleSearchAndDeepRoutes(unittest.TestCase):
    def setUp(self):
        self._tmp_dir = tempfile.TemporaryDirectory()
        self.root = self._tmp_dir.name
        s1_dir = os.path.join(self.root, "Steins Gate", "Sezon 1")
        s2_dir = os.path.join(self.root, "Frieren", "Sezon 1")
        os.makedirs(s1_dir, exist_ok=True)
        os.makedirs(s2_dir, exist_ok=True)

        self.vtt_path = os.path.join(s1_dir, "01.vtt")
        with open(self.vtt_path, "w", encoding="utf-8") as fh:
            fh.write(
                "WEBVTT\n\n"
                "00:01:05.200 --> 00:01:08.500\n"
                "<i>El Psy Kongroo</i> — şifreyi çözdük!\n\n"
                "00:02:10.000 --> 00:02:13.000\n"
                "Zaman makinesi deneyi başlıyor.\n"
            )

        self.srt_path = os.path.join(s1_dir, "02.srt")
        with open(self.srt_path, "w", encoding="utf-8") as fh:
            fh.write(
                "1\n"
                "00:03:20,500 --> 00:03:24,000\n"
                "İğne ucu kadar ışık kaldı.\n"
            )

        self.ass_path = os.path.join(s2_dir, "01.ass")
        with open(self.ass_path, "w", encoding="utf-8") as fh:
            fh.write(
                "[Script Info]\nTitle: Frieren\n\n[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 0,0:04:12.40,0:04:15.00,Default,,0,0,0,,{\\i1}Yolculuk{\\i0} devam ediyor.\\NŞafağı bekle.\n"
            )

        self.scan_payload = {
            "animes": [
                {
                    "id": "steins-gate",
                    "title": "Steins;Gate",
                    "coverImage": "/posters/sg.jpg",
                    "episodes": [
                        {
                            "id": "sg-ep1",
                            "animeId": "steins-gate",
                            "seasonNumber": 1,
                            "episodeNumber": 1,
                            "subtitles": [{"lang": "tr", "label": "Türkçe", "url": "/api/subtitle?file=Steins%20Gate/Sezon%201/01.vtt"}],
                        },
                        {
                            "id": "sg-ep2",
                            "animeId": "steins-gate",
                            "seasonNumber": 1,
                            "episodeNumber": 2,
                            "subtitles": [{"lang": "tr", "label": "Türkçe", "url": "/api/subtitle?file=Steins%20Gate/Sezon%201/02.srt"}],
                        },
                    ],
                },
                {
                    "id": "frieren",
                    "title": "Frieren",
                    "coverImage": "/posters/fr.jpg",
                    "episodes": [
                        {
                            "id": "fr-ep1",
                            "animeId": "frieren",
                            "seasonNumber": 1,
                            "episodeNumber": 1,
                            "subtitles": [{"lang": "tr", "label": "Türkçe", "url": "/api/subtitle?file=Frieren/Sezon%201/01.ass"}],
                        }
                    ],
                },
            ]
        }

    def tearDown(self):
        self._tmp_dir.cleanup()

    def test_turkish_folding_and_cue_parsing(self):
        self.assertEqual(_fold_subtitle_search_text("Işık ÇÖZÜLDÜ Şafak ĞÜ"), "isik cozuldu safak gu")
        vtt_cues = _parse_subtitle_cues_for_search(self.vtt_path)
        self.assertEqual(len(vtt_cues), 2)
        self.assertAlmostEqual(vtt_cues[0][0], 65.2, places=1)
        self.assertIn("El Psy Kongroo", vtt_cues[0][1])

        ass_cues = _parse_subtitle_cues_for_search(self.ass_path)
        self.assertEqual(len(ass_cues), 1)
        self.assertAlmostEqual(ass_cues[0][0], 252.4, places=1)
        self.assertNotIn("{\\i1}", ass_cues[0][1])
        self.assertIn("Yolculuk devam ediyor.", ass_cues[0][1])

    def test_lazy_index_does_not_scan_at_init_and_filters_accurately(self):
        svc = MediaLibraryService(self.root, os.path.join(self.root, "missing.db"), self.root)
        self.assertFalse(svc._subtitle_index._ready)
        self.assertEqual(svc._subtitle_index._indexed_files, 0)

        dummy_lib = _DummyLibForSearch(self.root, self.scan_payload)
        self.assertFalse(dummy_lib._subtitle_index._ready)
        self.assertEqual(dummy_lib._subtitle_index._indexed_files, 0)

        # Short query skipped without building index
        short_res = dummy_lib.search_subtitles("a")
        self.assertEqual(short_res["results"], [])

        # Search builds lazily in background thread and finds Turkish folded match
        res_tr = dummy_lib.search_subtitles("cozduk")
        self.assertGreaterEqual(res_tr["indexedFiles"], 3)
        self.assertEqual(len(res_tr["results"]), 1)
        self.assertEqual(res_tr["results"][0]["animeId"], "steins-gate")
        self.assertEqual(res_tr["results"][0]["episodeId"], "sg-ep1")

        # SRT match
        res_srt = dummy_lib.search_subtitles("igne ucu")
        self.assertEqual(len(res_srt["results"]), 1)
        self.assertEqual(res_srt["results"][0]["episodeId"], "sg-ep2")

        # Series filter isolates Frieren only
        res_ass = dummy_lib.search_subtitles("safagi bekle", anime_id="frieren")
        self.assertEqual(len(res_ass["results"]), 1)
        self.assertEqual(res_ass["results"][0]["animeId"], "frieren")

        res_wrong_series = dummy_lib.search_subtitles("safagi bekle", anime_id="steins-gate")
        self.assertEqual(res_wrong_series["results"], [])

    def test_http_subtitle_search_and_spa_deep_routes(self):
        dummy_lib = _DummyLibForSearch(self.root, self.scan_payload)
        httpd = server.CustomThreadingHTTPServer(
            ("127.0.0.1", 0),
            server.StreamingRequestHandler,
            library_service=dummy_lib,
            library_root=self.root,
            posters_dir=self.root,
        )
        port = httpd.server_address[1]
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        try:
            def get_raw(path):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    conn.request("GET", path)
                    r = conn.getresponse()
                    return r.status, r.getheader("Content-Type", ""), r.read().decode("utf-8", errors="replace")
                finally:
                    conn.close()

            st, ctype, body = get_raw("/api/subtitles/search?q=kongroo&animeId=steins-gate")
            self.assertEqual(st, 200)
            self.assertIn("application/json", ctype)
            payload = json.loads(body)
            self.assertEqual(payload["results"][0]["episodeId"], "sg-ep1")
            self.assertAlmostEqual(payload["results"][0]["startSec"], 65.2, places=1)

            st_series, ctype_s, html_s = get_raw("/series/steins-gate")
            self.assertEqual(st_series, 200)
            self.assertIn("text/html", ctype_s)
            self.assertIn("Alcheire", html_s)

            st_watch, ctype_w, html_w = get_raw("/watch/steins-gate/sg-ep1")
            self.assertEqual(st_watch, 200)
            self.assertIn("text/html", ctype_w)
            self.assertIn("page-watch", html_w)
        finally:
            httpd.shutdown()
            httpd.server_close()


class TestProUxFrontendContracts(unittest.TestCase):
    def test_pwa_cache_bumped_and_web_audio_single_attach_contract(self):
        with open(os.path.join(PROJECT_ROOT, "backend", "pwa.py"), "r", encoding="utf-8") as fh:
            pwa_src = fh.read()
        self.assertRegex(pwa_src, r"SHELL_CACHE = 'ash-offline-shell-v4[6-9]'")

        with open(os.path.join(PROJECT_ROOT, "backend", "config.py"), "r", encoding="utf-8") as fh:
            cfg_src = fh.read()
        self.assertIn("def safe_os_replace(", cfg_src)

        with open(os.path.join(PROJECT_ROOT, "static", "js", "player.js"), "r", encoding="utf-8") as fh:
            player_src = fh.read()
        self.assertEqual(player_src.count("createMediaElementSource("), 1)
        self.assertIn("_ashAudioBoostGraph.attachedVideo === video", player_src)
        self.assertIn("commandPaletteModal", player_src)
        self.assertNotIn("`${renderIcon('undo'", player_src)
        self.assertIn("function setAbLoopPoint(", player_src)
        self.assertIn("function checkAbLoopPlaybackTick(", player_src)
        self.assertIn("function setVideoAspectMode(", player_src)

        with open(os.path.join(PROJECT_ROOT, "static", "js", "catalog.js"), "r", encoding="utf-8") as fh:
            cat_src = fh.read()
        self.assertIn("function openCommandPalette(", cat_src)
        self.assertIn("function switchSeriesDetailTab(", cat_src)
        self.assertIn("function onSeriesSubSearchInput(", cat_src)

        with open(os.path.join(PROJECT_ROOT, "index.html"), "r", encoding="utf-8") as fh:
            html_src = fh.read()
        for marker in (
            'id="commandPaletteModal"',
            'id="toolsVolumeBoostSlider"',
            'id="toolsAbSetABtn"',
            'id="seriesTabBtnCast"',
            'id="seriesSubSearchInput"',
            'src="/static/js/app.js"',
        ):
            self.assertIn(marker, html_src)


if __name__ == "__main__":
    unittest.main()
