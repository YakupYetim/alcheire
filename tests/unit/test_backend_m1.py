"""Isolated Milestone 1 backend API integration tests (library scan, sorting, posters, subtitles, range & unknown API 404)."""

import http.client
import json
import os
import sys
import tempfile
import threading
import unittest

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server


class TestBackendM1Endpoints(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.lib_root = os.path.join(self._tmp.name, "library")
        self.posters_dir = os.path.join(self._tmp.name, "posters")
        os.makedirs(self.lib_root, exist_ok=True)
        os.makedirs(self.posters_dir, exist_ok=True)

        anime_a = os.path.join(self.lib_root, "Parasyte -the maxim-")
        anime_b = os.path.join(self.lib_root, "Kaiji")
        os.makedirs(anime_a, exist_ok=True)
        os.makedirs(anime_b, exist_ok=True)

        self.sample_video_bytes = b"\x00\x00\x00\x18ftypmp42" + (b"\x00" * 2048)
        for ep_num in (1, 2, 10):
            with open(os.path.join(anime_a, f"Parasyte -the maxim- - S01E{ep_num:02d}.mp4"), "wb") as f:
                f.write(self.sample_video_bytes)
        with open(os.path.join(anime_a, "Parasyte -the maxim- - S01E01.srt"), "w", encoding="utf-8") as f:
            f.write("1\n00:00:01,000 --> 00:00:03,500\nMerhaba Migi!\n")

        with open(os.path.join(anime_b, "Kaiji - S01E01.mp4"), "wb") as f:
            f.write(self.sample_video_bytes)
        with open(os.path.join(anime_b, "Kaiji - S01E02.mp4.part3"), "wb") as f:
            f.write(b"partial")

        self.lib_svc = server.MediaLibraryService(
            self.lib_root,
            os.path.join(self._tmp.name, "missing.db"),
            self.posters_dir,
        )
        self.httpd = server.CustomThreadingHTTPServer(
            ("127.0.0.1", 0),
            server.StreamingRequestHandler,
            library_service=self.lib_svc,
            library_root=self.lib_root,
            posters_dir=self.posters_dir,
        )
        self.port = self.httpd.server_address[1]
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self._tmp.cleanup()

    def _get(self, path: str, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", path, headers=headers or {})
            resp = conn.getresponse()
            hdrs = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, hdrs, resp.read()
        finally:
            conn.close()

    def test_health_and_library_scan_filters_incomplete_parts(self):
        st, _, body = self._get("/api/health")
        self.assertEqual(st, 200)
        health = json.loads(body.decode("utf-8"))
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["totalAnimes"], 2)

        st2, _, body2 = self._get("/api/library")
        self.assertEqual(st2, 200)
        animes = json.loads(body2.decode("utf-8"))
        self.assertEqual(len(animes), 2)
        kaiji = next((a for a in animes if "kaiji" in a["id"]), None)
        self.assertIsNotNone(kaiji)
        self.assertEqual(kaiji["totalEpisodes"], 1)

    def test_anime_detail_natural_sort_subtitles_svg_poster_and_range(self):
        st, _, body = self._get("/api/anime?id=parasyte-the-maxim")
        self.assertEqual(st, 200)
        data = json.loads(body.decode("utf-8"))
        eps = data.get("episodes", [])
        self.assertEqual([e["episodeNumber"] for e in eps], [1, 2, 10])
        self.assertTrue(eps[0].get("subtitles"))

        sub_url = eps[0]["subtitles"][0]["url"]
        st_sub, hdr_sub, body_sub = self._get(sub_url)
        self.assertEqual(st_sub, 200)
        self.assertIn("text/vtt", hdr_sub.get("content-type", ""))
        self.assertIn("WEBVTT", body_sub.decode("utf-8"))
        self.assertIn("Merhaba Migi!", body_sub.decode("utf-8"))

        st_svg, hdr_svg, body_svg = self._get("/api/posters/parasyte-the-maxim.svg")
        self.assertEqual(st_svg, 200)
        self.assertIn("image/svg+xml", hdr_svg.get("content-type", ""))
        self.assertIn(b"<svg", body_svg)

        stream_url = eps[0].get("streamUrl") or eps[0].get("url")
        self.assertTrue(stream_url)
        st_rng, hdr_rng, body_rng = self._get(stream_url, headers={"Range": "bytes=0-15"})
        self.assertEqual(st_rng, 206)
        self.assertEqual(len(body_rng), 16)
        self.assertTrue(hdr_rng.get("content-range", "").startswith("bytes 0-15/"))

    def test_unknown_api_route_returns_404_json_not_html(self):
        st, hdrs, body = self._get("/api/nonexistent-endpoint")
        self.assertEqual(st, 404)
        self.assertIn("application/json", hdrs.get("content-type", ""))
        payload = json.loads(body.decode("utf-8"))
        self.assertIn("error", payload)


if __name__ == "__main__":
    unittest.main()
