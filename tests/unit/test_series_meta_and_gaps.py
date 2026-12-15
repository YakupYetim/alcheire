import os
import sys
import unittest

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server


class TestSeriesMetaAndGapDetection(unittest.TestCase):
    def test_library_missing_episodes_offline_and_trailing_expected(self):
        # 1. Pure offline local gap detection (1..76 missing 12, 16)
        eps = [{"seasonNumber": 1, "episodeNumber": n} for n in range(1, 77) if n not in (12, 16)]
        res = server.MediaLibraryService.compute_season_missing_episodes(eps)
        self.assertEqual(res["missing_episodes"].get("1"), [12, 16])
        self.assertEqual(res["expected_episodes"].get("1"), 76)
        self.assertEqual(res["missing_sequels"], [])

        # 2. Trailing missing episodes when expected_by_season > max_local + missing sequels
        eps2 = [{"seasonNumber": 1, "episodeNumber": n} for n in range(1, 13)]
        res2 = server.MediaLibraryService.compute_season_missing_episodes(
            eps2,
            expected_by_season={1: 13},
            missing_sequels=["Sezon 2", "Film"],
        )
        self.assertEqual(res2["missing_episodes"].get("1"), [13])
        self.assertEqual(res2["expected_episodes"].get("1"), 13)
        self.assertEqual(res2["missing_sequels"], ["Sezon 2", "Film"])

        # 3. Complete series -> zero missing
        eps3 = [{"seasonNumber": 1, "episodeNumber": n} for n in range(1, 13)]
        res3 = server.MediaLibraryService.compute_season_missing_episodes(eps3, expected_by_season={1: 12})
        self.assertEqual(res3["missing_episodes"], {})
        self.assertEqual(res3["missing_episodes_list"], [])


if __name__ == "__main__":
    unittest.main()
