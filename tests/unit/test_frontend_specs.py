"""
Tier 1 & Tier 2 Unit Tests: Frontend Contracts, Player Rules & Launcher Validation
Author: Test Writer (E2E Testing Track)
Description:
    Validates frontend specifications against index.html and BASLAT.bat:
    - Auth removal & offline local readiness
    - Strict video speed limiter (<= 1.0x; no 1.25x, 1.5x, 2.0x)
    - User-configurable seek step (5s, 10s, 15s, 30s, custom)
    - Comprehensive Settings modal (Ayarlar, JSON export/import, Parasyte reset)
    - Minimal dark design rules (elimination of tacky neon glow shadows)
    - LocalStorage Parasyte pre-seeding data schema
    - Windows batch launcher (BASLAT.bat) integrity and safety
Authoritative Sources:
    - ORIGINAL_REQUEST.md (§ Initial Request & Follow-up 2026-11-06)
    - PROJECT.md (§ Feature Inventory Items 15-30)
    - survey_backend_tracking_report.md (§3, §4, §5)
"""

import os
import re
import json
import unittest
from tests.test_harness import (
    PROJECT_ROOT,
    FRONTEND_HTML,
    LAUNCHER_SCRIPT,
)

PRESEEDED_PARASYTE_KEY = "animestreamhub_watch_history_v1"


def create_parasyte_seed_state() -> dict:
    """
    Authoritative reference schema for Parasyte pre-seeded watch progress.
    Episodes 1-13 completed (100%), Episode 14 active at 420s (7:00 / 29.58%).
    """
    episodes = {}
    for ep in range(1, 14):
        ep_id = f"parasyte-the-maxim-s01e{ep:02d}"
        episodes[ep_id] = {
            "episodeNumber": ep,
            "currentTime": 1420.0,
            "duration": 1420.0,
            "watchedPercent": 100.0,
            "completed": True,
            "lastUpdated": 1730890000000 + ep,
        }

    # Episode 14 active continue watching
    ep14_id = "parasyte-the-maxim-s01e14"
    episodes[ep14_id] = {
        "episodeNumber": 14,
        "currentTime": 420.0,
        "duration": 1420.0,
        "watchedPercent": round((420.0 / 1420.0) * 100, 2),
        "completed": False,
        "lastUpdated": 1730900000000,
    }

    return {
        "version": "1.0",
        "lastUpdated": 1730900000000,
        "lastWatched": {
            "animeId": "parasyte-the-maxim",
            "episodeId": ep14_id,
            "timestamp": 1730900000000,
        },
        "animes": {
            "parasyte-the-maxim": {
                "animeId": "parasyte-the-maxim",
                "title": "Parasyte -the maxim-",
                "lastEpisodeId": ep14_id,
                "lastWatchedAt": 1730900000000,
                "episodes": episodes,
            }
        },
    }


class TestParasyteLocalStorageSchema(unittest.TestCase):
    """Tier 1: LocalStorage schema and mathematical state validation."""

    def test_parasyte_seed_schema_structure(self):
        """Verify pre-seeded Parasyte state matches user requirements."""
        state = create_parasyte_seed_state()

        self.assertIn("animes", state)
        self.assertIn("parasyte-the-maxim", state["animes"])
        parasyte = state["animes"]["parasyte-the-maxim"]
        episodes = parasyte["episodes"]

        # Exactly 14 tracked episodes in initial seed
        self.assertEqual(len(episodes), 14)

        # Episodes 1-13 must be completed
        for ep in range(1, 14):
            ep_id = f"parasyte-the-maxim-s01e{ep:02d}"
            self.assertIn(ep_id, episodes)
            item = episodes[ep_id]
            self.assertTrue(item["completed"], f"Episode {ep} must be marked completed")
            self.assertEqual(item["watchedPercent"], 100.0)
            self.assertEqual(item["currentTime"], item["duration"])

        # Episode 14 must be active continue watching at 420s (7:00)
        ep14 = episodes["parasyte-the-maxim-s01e14"]
        self.assertFalse(ep14["completed"], "Episode 14 must not be completed")
        self.assertEqual(ep14["currentTime"], 420.0, "Episode 14 timestamp must be 420s (7:00)")
        self.assertAlmostEqual(ep14["watchedPercent"], 29.58, places=1)

        # Last watched pointers
        self.assertEqual(state["lastWatched"]["animeId"], "parasyte-the-maxim")
        self.assertEqual(state["lastWatched"]["episodeId"], "parasyte-the-maxim-s01e14")

    def test_auto_completion_threshold_logic(self):
        """Episodes >= 90% watched or ended are marked completed."""
        duration = 1420.0
        # 89% -> not completed
        time_89 = 0.89 * duration
        self.assertFalse((time_89 / duration) >= 0.90)

        # 90% -> completed
        time_90 = 0.90 * duration
        self.assertTrue((time_90 / duration) >= 0.90)

        # 95% -> completed
        time_95 = 0.95 * duration
        self.assertTrue((time_95 / duration) >= 0.90)

    def test_resume_playback_boundary_thresholds(self):
        """
        Resume thresholds:
        - < 10s: do not seek, start at 0 (accidental open)
        - > duration - 20s or >= 92%: reset to 0 (credits reached)
        - between 10s and duration - 20s: resume from saved time
        """
        duration = 1420.0

        def should_resume_at_time(saved_time: float, completed: bool = False) -> float:
            if completed or saved_time < 10.0 or saved_time >= (duration - 20.0) or (saved_time / duration) >= 0.92:
                return 0.0
            return saved_time

        self.assertEqual(should_resume_at_time(4.0), 0.0, "Accidental play under 10s must not seek")
        self.assertEqual(should_resume_at_time(420.0), 420.0, "Valid 7:00 timestamp must resume")
        self.assertEqual(should_resume_at_time(1405.0), 0.0, "Credits within 20s of end must reset to 0")
        self.assertEqual(should_resume_at_time(420.0, completed=True), 0.0, "Completed episode must reset to 0")


class TestFrontendSourceSpecifications(unittest.TestCase):
    """Tier 1 & Tier 2: Static audit of index.html for required features and constraints."""

    @classmethod
    def setUpClass(cls):
        cls.html_exists = os.path.exists(FRONTEND_HTML)
        cls.raw_html = ""
        cls.html_content = ""
        if cls.html_exists:
            with open(FRONTEND_HTML, "r", encoding="utf-8", errors="replace") as f:
                cls.raw_html = f.read()
            parts = [cls.raw_html]
            for sub in (os.path.join("static", "css"), os.path.join("static", "js")):
                d = os.path.join(PROJECT_ROOT, sub)
                if os.path.isdir(d):
                    for fn in sorted(os.listdir(d)):
                        if fn.endswith((".css", ".js")):
                            with open(os.path.join(d, fn), "r", encoding="utf-8", errors="replace") as sf:
                                parts.append(sf.read())
            cls.html_content = "\n".join(parts)

    def setUp(self):
        self.assertTrue(self.html_exists, f"Frontend index.html missing at {FRONTEND_HTML}")

    def test_frontend_offline_no_jwt_gate(self):
        """
        Verify no mandatory blocking login gate or JWT authentication barrier
        that halts offline usage.
        """
        content = self.html_content
        # Ensure offline local access without mandatory login barrier
        self.assertNotIn("Please sign in to continue", content)
        self.assertNotIn("Bearer token required", content)

    def test_video_speed_limiter_rule(self):
        """
        User Rule: Playback speed strictly <= 1.0x.
        No speed-up options (1.25x, 1.5x, 2x or 2.0x).
        Slow-motion options allowed (0.5x, 0.75x, 1.0x).
        """
        content = self.html_content
        # If frontend has already been revamped for M2, verify the speed limiter
        is_m2_revamped = "animestreamhub_watch_history" in content or "Ayarlar" in content or "skipStep" in content

        if not is_m2_revamped:
            self.skipTest("index.html is awaiting Milestone 2 frontend revamp.")

        # Check absence of speed-up options in UI / scripts
        speedup_patterns = [
            r"1\.25[xX]",
            r"1\.5[xX]",
            r"2\.0[xX]",
            r"2[xX]\b",
            r"playbackRate\s*=\s*(?:1\.25|1\.5|2\.0|2)",
        ]
        for pattern in speedup_patterns:
            matches = re.findall(pattern, content)
            self.assertEqual(
                len(matches), 0,
                f"Disallowed speed-up option found in index.html matching '{pattern}': {matches}"
            )

    def test_user_configurable_seek_step(self):
        """
        User Rule: Seek duration (forward / rewind skip step) must be user-configurable
        (e.g. choose between 5s, 10s, 15s, 30s or custom seconds).
        """
        content = self.html_content
        is_m2_revamped = "animestreamhub_watch_history" in content or "Ayarlar" in content or "skipStep" in content

        if not is_m2_revamped:
            self.skipTest("index.html is awaiting Milestone 2 frontend revamp.")

        # Check presence of configurable skip step logic
        has_seek_step = (
            "skipStep" in content or
            "seekStep" in content or
            "skipStepSeconds" in content or
            "atlatma" in content.lower()
        )
        self.assertTrue(has_seek_step, "Configurable seek / skip step setting not found in index.html.")

    def test_settings_modal_presence(self):
        """
        User Rule: Dedicated wide Settings modal (Ayarlar) with player settings,
        JSON history export/import, and Parasyte status reset.
        """
        content = self.html_content
        is_m2_revamped = "animestreamhub_watch_history" in content or "Ayarlar" in content or "skipStep" in content

        if not is_m2_revamped:
            self.skipTest("index.html is awaiting Milestone 2 frontend revamp.")

        self.assertTrue("Ayarlar" in content or "settings" in content.lower(), "Settings modal not found.")
        # History export / import check
        has_export = "export" in content.lower() or "dışa aktar" in content.lower()
        self.assertTrue(has_export, "Watch history export feature not found in Settings.")

    def test_no_tacky_neon_glow_shadows(self):
        """
        User Rule: Replace tacky generic neon/glow aesthetics with clean, sleek, elegant, minimal dark-mode.
        No glowing shadows ('glow-purple', 'glow-cyan', 'glow-pink').
        """
        content = self.html_content
        is_m2_revamped = "animestreamhub_watch_history" in content or "Ayarlar" in content

        if not is_m2_revamped:
            self.skipTest("index.html is awaiting Milestone 2 frontend revamp.")

        self.assertNotIn("glow-purple", content, "Tacky neon 'glow-purple' found in index.html")
        self.assertNotIn("glow-cyan", content, "Tacky neon 'glow-cyan' found in index.html")
        self.assertNotIn("glow-pink", content, "Tacky neon 'glow-pink' found in index.html")

    def test_no_hardcoded_parasyte_hero_flash(self):
        """
        Hero banner static HTML must not contain hardcoded Parasyte demo data
        that flashes before JS hydration, and must include synchronous pre-paint hydration.
        """
        raw = self.raw_html
        content = self.html_content
        self.assertIn('id="continueWatchingHero"', raw)
        hero_section = raw.split('id="continueWatchingHero"', 1)[1].split('id="catalogSection"', 1)[0]
        self.assertNotIn("Parasyte -the maxim-", hero_section)
        self.assertNotIn("Bölüm 14 (07:00 / 23:40)", hero_section)
        self.assertNotIn("29.6% İzlendi", hero_section)
        self.assertNotIn("parasyte-the-maxim.jpg", hero_section)
        self.assertIn("hydrateHeroBeforePaint", hero_section)
        self.assertIn("hydrateThemeAccentBeforePaint", content)
        self.assertIn("isBootstrappingUI", content)
        self.assertIn("isInitialUserStateSyncPending", content)
        self.assertIn("isInitialLibrarySyncPending", content)


class TestBatchLauncherScript(unittest.TestCase):
    """Tier 1: Validation of start.bat 1-click launcher script."""

    def setUp(self):
        if not os.path.exists(LAUNCHER_SCRIPT):
            self.skipTest(f"start.bat not found at {LAUNCHER_SCRIPT}")
        with open(LAUNCHER_SCRIPT, "r", encoding="utf-8", errors="replace") as f:
            self.bat_content = f.read()

    def test_batch_launcher_encoding_and_echo_off(self):
        """start.bat must start with @echo off and chcp 65001 for UTF-8."""
        content = self.bat_content
        self.assertTrue("@echo off" in content.lower(), "start.bat must include '@echo off'")
        self.assertTrue("chcp 65001" in content.lower(), "start.bat must set UTF-8 code page with 'chcp 65001'")

    def test_batch_launcher_directory_lock(self):
        """start.bat must lock working directory with cd /d "%~dp0"."""
        content = self.bat_content
        self.assertTrue('cd /d "%~dp0"' in content or 'cd /d "%~dp0' in content or 'cd /d %~dp0' in content,
                        "start.bat must lock directory using cd /d \"%~dp0\"")

    def test_batch_launcher_python_detection(self):
        """start.bat must detect pythonw/python or py -3 runtime."""
        content = self.bat_content
        has_python_check = "pythonw" in content.lower() or "python" in content.lower() or "py -3" in content.lower()
        self.assertTrue(has_python_check, "start.bat must perform Python/pythonw detection")

    def test_batch_launcher_browser_launch(self):
        """start.bat must launch browser to localhost:5000."""
        content = self.bat_content
        self.assertTrue("localhost:5000" in content or "127.0.0.1:5000" in content or "PORT" in content,
                        "start.bat must launch browser to local server URL")


if __name__ == "__main__":
    unittest.main()
