"""
Unit Tests: Library Scanner & Media Inventory (Isolated Temp Fixtures)
Validates folder discovery, incomplete file filtering (.part3, .tmp),
episode numbering parsers (SxxExx and Turkish Sxx Bxx notation), natural sorting,
and SQLite-absent filesystem scan fallback.
"""

import os
import re
import sys
import tempfile
import unittest

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server

VALID_VIDEO_EXTENSIONS = {".mp4", ".mkv", ".webm", ".avi", ".mov"}
INCOMPLETE_EXTENSIONS_PATTERN = re.compile(r"\.(part\d*|tmp|crdownload|download)$", re.IGNORECASE)


class TestLibraryScanning(unittest.TestCase):
    """Isolated unit tests for Alcheire library scanner."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.lib_root = os.path.join(self._tmp.name, "library")
        self.posters_dir = os.path.join(self._tmp.name, "posters")
        os.makedirs(self.lib_root, exist_ok=True)
        os.makedirs(self.posters_dir, exist_ok=True)

        self.orig_custom_meta = server.CUSTOM_METADATA_PATH
        server.CUSTOM_METADATA_PATH = os.path.join(self._tmp.name, "custom_metadata.json")
        self.orig_enrich_cache = server.ENRICH_CACHE_PATH
        server.ENRICH_CACHE_PATH = os.path.join(self._tmp.name, "enriched_cache.json")
        self.orig_anilist_cache = server.ANILIST_ACCOUNT_CACHE_PATH
        server.ANILIST_ACCOUNT_CACHE_PATH = os.path.join(self._tmp.name, "anilist_account_cache.json")

        # Parasyte 24-episode fixture
        parasyte_dir = os.path.join(self.lib_root, "Parasyte -the maxim-")
        os.makedirs(parasyte_dir, exist_ok=True)
        for idx in range(1, 25):
            with open(os.path.join(parasyte_dir, f"Parasyte -the maxim- - S01E{idx:02d}.mp4"), "wb") as f:
                f.write(b"ftypmp42" + (b"X" * (idx * 512)))

        # Kaiji fixture with incomplete .part3 artifact
        kaiji_dir = os.path.join(self.lib_root, "Kaiji - Ultimate Survivor")
        os.makedirs(kaiji_dir, exist_ok=True)
        for idx in range(1, 5):
            with open(os.path.join(kaiji_dir, f"Kaiji - Ultimate Survivor - S01E{idx:02d}.mp4"), "wb") as f:
                f.write(b"ftypmp42" + (b"K" * 512))
        with open(os.path.join(kaiji_dir, "Kaiji - Ultimate Survivor - S01E04.mp4.part3"), "wb") as f:
            f.write(b"partial")
        with open(os.path.join(kaiji_dir, "Kaiji - Ultimate Survivor - S01E05.tmp"), "wb") as f:
            f.write(b"temp")

        # Odd Taxi mixed Turkish 'B' and standard 'E' notation fixture
        odd_dir = os.path.join(self.lib_root, "Odd Taxi")
        os.makedirs(odd_dir, exist_ok=True)
        for fn in (
            "Odd Taxi S01 B08.mp4",
            "Odd Taxi S01 B09.mp4",
            "Odd Taxi S01 B10.mp4",
            "Odd Taxi - S01E11.mp4",
            "Odd Taxi - S01E12.mp4",
            "Odd Taxi - S01E13.mp4",
        ):
            with open(os.path.join(odd_dir, fn), "wb") as f:
                f.write(b"ftypmp42" + (b"O" * 512))

    def tearDown(self):
        server.CUSTOM_METADATA_PATH = self.orig_custom_meta
        server.ENRICH_CACHE_PATH = self.orig_enrich_cache
        server.ANILIST_ACCOUNT_CACHE_PATH = self.orig_anilist_cache
        self._tmp.cleanup()

    def test_missing_db_falls_back_to_disk_scan(self):
        """When SQLite DB path does not exist, MediaLibraryService scans folders from disk."""
        missing_db = os.path.join(self._tmp.name, "nonexistent_library.db")
        svc = server.MediaLibraryService(self.lib_root, missing_db, self.posters_dir)
        res = svc.scan()
        self.assertEqual(res["totalAnimes"], 3)
        self.assertEqual(res["totalEpisodes"], 34)

    def test_incomplete_file_filtering(self):
        """Verify that incomplete artifacts (.part3, .tmp) are excluded from playable episodes."""
        svc = server.MediaLibraryService(self.lib_root, os.path.join(self._tmp.name, "none.db"), self.posters_dir)
        res = svc.scan()
        kaiji = next(a for a in res["animes"] if a["id"] == "kaiji-ultimate-survivor")
        self.assertEqual(len(kaiji["episodes"]), 4)
        self.assertFalse(any(".part" in ep["filename"] or ".tmp" in ep["filename"] for ep in kaiji["episodes"]))

    def test_parasyte_all_24_episodes_present_and_sized(self):
        """Verify 24-episode fixture inventory and deterministic byte sizes."""
        svc = server.MediaLibraryService(self.lib_root, os.path.join(self._tmp.name, "none.db"), self.posters_dir)
        res = svc.scan()
        parasyte = next(a for a in res["animes"] if a["id"] == "parasyte-the-maxim")
        self.assertEqual(len(parasyte["episodes"]), 24)
        self.assertEqual(parasyte["episodes"][0]["sizeBytes"], 8 + 512)
        self.assertEqual(parasyte["episodes"][13]["sizeBytes"], 8 + 14 * 512)

    def test_odd_taxi_naming_resolution(self):
        """Verify Odd Taxi Turkish 'B' notation (B08-B10) and standard 'E' notation (E11-E13)."""
        svc = server.MediaLibraryService(self.lib_root, os.path.join(self._tmp.name, "none.db"), self.posters_dir)
        res = svc.scan()
        odd = next(a for a in res["animes"] if a["id"] == "odd-taxi")
        ep_nums = [ep["episodeNumber"] for ep in odd["episodes"]]
        self.assertEqual(ep_nums, [8, 9, 10, 11, 12, 13])

    def test_natural_sorting_order(self):
        """Verify that natural sorting orders numeric episodes correctly (e.g. 2 before 10)."""
        sample_files = [
            "Ergo Proxy - S01E10.mp4",
            "Ergo Proxy - S01E02.mp4",
            "Ergo Proxy - S01E01.mp4",
            "Ergo Proxy - S01E20.mp4",
            "Ergo Proxy - S01E09.mp4",
        ]

        def natural_key(filename):
            return [int(text) if text.isdigit() else text.lower() for text in re.split(r"(\d+)", filename)]

        sorted_files = sorted(sample_files, key=natural_key)
        expected_order = [
            "Ergo Proxy - S01E01.mp4",
            "Ergo Proxy - S01E02.mp4",
            "Ergo Proxy - S01E09.mp4",
            "Ergo Proxy - S01E10.mp4",
            "Ergo Proxy - S01E20.mp4",
        ]
        self.assertEqual(sorted_files, expected_order)

    def test_episode_edge_formats_subfolders_standalone_and_o1_lookup(self):
        """Verify 4-digit, .5 decimal, Turkish ordinal, Japanese, OVA, season subfolders, standalone movie, and get_episode_by_id."""
        with tempfile.TemporaryDirectory() as tmp:
            lib = os.path.join(tmp, "library")
            posters = os.path.join(tmp, "posters")
            os.makedirs(os.path.join(lib, "One Piece"), exist_ok=True)
            os.makedirs(os.path.join(lib, "Mob Psycho", "2nd Season"), exist_ok=True)
            os.makedirs(os.path.join(lib, "Mob Psycho", "Season 3"), exist_ok=True)
            os.makedirs(os.path.join(lib, "Frieren"), exist_ok=True)
            os.makedirs(posters, exist_ok=True)

            sample_files = [
                os.path.join(lib, "One Piece", "One Piece - 1089.mp4"),
                os.path.join(lib, "One Piece", "One Piece - 1089.5.mp4"),
                os.path.join(lib, "Mob Psycho", "2nd Season", "Mob Psycho - 04.mp4"),
                os.path.join(lib, "Mob Psycho", "Season 3", "Mob Psycho - 4. Bölüm.mp4"),
                os.path.join(lib, "Frieren", "Frieren 第05話.mp4"),
                os.path.join(lib, "Frieren", "Frieren - OVA 02.mp4"),
                os.path.join(lib, "Spirited Away Movie.mp4"),
            ]
            for fp in sample_files:
                with open(fp, "wb") as fh:
                    fh.write(b"ftypmp42" + (b"M" * 64))

            svc = server.MediaLibraryService(lib, os.path.join(tmp, "missing.db"), posters)
            res = svc.scan(force_refresh=True)
            by_id = {a["id"]: a for a in res["animes"]}

            # 4-digit & .5 decimal episodes
            op_eps = {e["id"]: e for e in by_id["one-piece"]["episodes"]}
            self.assertIn("one-piece-s01e1089", op_eps)
            self.assertEqual(op_eps["one-piece-s01e1089"]["episodeNumber"], 1089)
            self.assertIn("one-piece-s01e1089.5", op_eps)
            self.assertEqual(op_eps["one-piece-s01e1089.5"]["episodeNumber"], 1089.5)

            # 2nd Season & Season 3 subfolder inference + Turkish "4. Bölüm"
            mob_eps = {e["id"]: e for e in by_id["mob-psycho"]["episodes"]}
            self.assertIn("mob-psycho-s02e04", mob_eps)
            self.assertEqual(mob_eps["mob-psycho-s02e04"]["seasonNumber"], 2)
            self.assertEqual(mob_eps["mob-psycho-s02e04"]["episodeNumber"], 4)
            self.assertIn("mob-psycho-s03e04", mob_eps)
            self.assertEqual(mob_eps["mob-psycho-s03e04"]["seasonNumber"], 3)
            self.assertEqual(mob_eps["mob-psycho-s03e04"]["episodeNumber"], 4)

            # Japanese 第05話 and OVA detection
            fr_eps = {e["id"]: e for e in by_id["frieren"]["episodes"]}
            self.assertIn("frieren-s01e05", fr_eps)
            self.assertEqual(fr_eps["frieren-s01e05"]["episodeNumber"], 5)
            self.assertIn("frieren-s01e02", fr_eps)
            self.assertEqual(fr_eps["frieren-s01e02"]["specialType"], "ova")

            # Standalone movie directly in library_root
            self.assertIn("spirited-away-movie", by_id)
            movie_ep = by_id["spirited-away-movie"]["episodes"][0]
            self.assertEqual(movie_ep["specialType"], "movie")
            self.assertEqual(movie_ep["filename"], "Spirited Away Movie.mp4")

            # O(1) get_episode_by_id lookup by id and filename
            found_by_id = svc.get_episode_by_id("one-piece-s01e1089.5")
            self.assertIsNotNone(found_by_id)
            self.assertEqual(found_by_id["episodeNumber"], 1089.5)
            found_by_fn = svc.get_episode_by_id("Frieren 第05話.mp4")
            self.assertIsNotNone(found_by_fn)
            self.assertEqual(found_by_fn["id"], "frieren-s01e05")
            self.assertIsNone(svc.get_episode_by_id("does-not-exist"))
            self.assertIsNone(svc.get_episode_by_id(""))


if __name__ == "__main__":
    unittest.main()
