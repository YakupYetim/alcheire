"""Unit and frontend contract tests for persistent subtitle UX, missing-episode dismissal, and Series Detail view."""

import os
import re
import sys
import time
import tempfile
import unittest
from unittest.mock import patch

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server
from backend import config as cfg


class TestUserExtrasPersistence(unittest.TestCase):
    def setUp(self):
        self._tmp_dir = tempfile.TemporaryDirectory()
        self._state_path = os.path.join(self._tmp_dir.name, "user_state.json")

    def tearDown(self):
        self._tmp_dir.cleanup()

    def test_subtitle_style_offsets_and_dismissed_missing_roundtrip_and_sanitize(self):
        with patch.object(server, "USER_STATE_PATH", self._state_path), patch.object(cfg, "USER_STATE_PATH", self._state_path):
            saved = cfg.save_user_state_patch({
                "userExtras": {
                    "updatedAt": 1000,
                    "subtitleStyle": {
                        "size": "xl",
                        "color": "amber",
                        "bgOpacity": "soft",
                        "outline": "strong",
                        "bottomOffset": 9,  # clamped to 2
                    },
                    "subtitleOffsets": {
                        "series": {"steins-gate": 1.24, "zero-key": 0.0, "huge": 999},
                        "episodes": {"steins-gate-s01e01": -0.36, "bad": "nan"},
                    },
                    "dismissedMissing": {
                        "86": "eps:1:12|seq:",
                        "baccano": True,
                        "empty": "",
                    },
                }
            })
            loaded = cfg.load_user_state()
            extras = loaded["userExtras"]

            self.assertEqual(extras["subtitleStyle"], {
                "size": "xl",
                "color": "amber",
                "bgOpacity": "soft",
                "outline": "strong",
                "bottomOffset": 2,
            })
            self.assertEqual(extras["subtitleOffsets"]["series"], {
                "steins-gate": 1.2,
                "huge": 60.0,
            })
            self.assertEqual(extras["subtitleOffsets"]["episodes"], {
                "steins-gate-s01e01": -0.4,
            })
            self.assertEqual(extras["dismissedMissing"], {
                "86": "eps:1:12|seq:",
                "baccano": "1",
            })
            self.assertGreaterEqual(saved["userExtras"]["updatedAt"], 1000)

    def test_stale_client_extras_cannot_overwrite_newer_server_state(self):
        with patch.object(server, "USER_STATE_PATH", self._state_path), patch.object(cfg, "USER_STATE_PATH", self._state_path):
            first = cfg.save_user_state_patch({
                "userExtras": {
                    "updatedAt": 5000000,
                    "subtitleStyle": {"size": "lg", "color": "cream", "bgOpacity": "dark", "outline": "soft", "bottomOffset": 1},
                    "dismissedMissing": {"86": "eps:1:12|seq:"},
                }
            })
            server_ts = first["userExtras"]["updatedAt"]

            # Stale client with older timestamp tries to clobber
            cfg.save_user_state_patch({
                "userExtras": {
                    "updatedAt": max(1, server_ts - 10000),
                    "subtitleStyle": {"size": "sm", "color": "white", "bgOpacity": "none", "outline": "none", "bottomOffset": 0},
                    "dismissedMissing": {},
                }
            })
            loaded = cfg.load_user_state()["userExtras"]
            self.assertEqual(loaded["subtitleStyle"]["size"], "lg")
            self.assertEqual(loaded["subtitleStyle"]["color"], "cream")
            self.assertEqual(loaded["dismissedMissing"], {"86": "eps:1:12|seq:"})

    def test_language_and_auto_stop_persistence_and_localhost_guard(self):
        with patch.object(server, "USER_STATE_PATH", self._state_path), patch.object(cfg, "USER_STATE_PATH", self._state_path):
            # Non-localhost cannot enable autoStopOnBrowserClose
            now_ms = int(time.time() * 1000)
            cfg.save_user_state_patch(
                {"userExtras": {"language": "de", "autoStopOnBrowserClose": True, "updatedAt": now_ms}},
                is_localhost=False,
            )
            loaded = cfg.load_user_state()["userExtras"]
            self.assertEqual(loaded["language"], "de")
            self.assertFalse(loaded["autoStopOnBrowserClose"])

            # Localhost can enable autoStopOnBrowserClose and persist language
            cfg.save_user_state_patch(
                {"userExtras": {"language": "en", "autoStopOnBrowserClose": True}},
                is_localhost=True,
            )
            loaded = cfg.load_user_state()["userExtras"]
            self.assertEqual(loaded["language"], "en")
            self.assertTrue(loaded["autoStopOnBrowserClose"])

            # Non-localhost cannot flip autoStopOnBrowserClose back to False; invalid lang sanitizes to ""
            cfg.save_user_state_patch(
                {"userExtras": {"language": "fr", "autoStopOnBrowserClose": False, "updatedAt": now_ms + 1000}},
                is_localhost=False,
            )
            loaded_after = cfg.load_user_state()["userExtras"]
            self.assertEqual(loaded_after["language"], "")
            self.assertTrue(loaded_after["autoStopOnBrowserClose"])


class TestSeriesUxAndSubtitleContracts(unittest.TestCase):
    def _read(self, *parts):
        with open(os.path.join(PROJECT_ROOT, *parts), encoding="utf-8") as f:
            return f.read()

    def test_series_detail_and_missing_bridge_contracts(self):
        html = self._read("index.html")
        catalog_js = self._read("static", "js", "catalog.js")
        app_js = self._read("static", "js", "app.js")
        al_js = self._read("static", "js", "anilist_ui.js")

        self.assertFalse(os.path.exists(os.path.join(PROJECT_ROOT, "static", "js", "downloader_ui.js")))
        self.assertIn('id="page-series"', html)
        self.assertIn('id="seriesDetailHero"', html)
        self.assertIn('id="seriesMissingBanner"', html)
        self.assertIn('id="seriesDismissMissingBtn"', html)
        self.assertIn('id="seriesEpisodeList"', html)
        self.assertIn('id="watchBackToSeriesBtn"', html)

        self.assertIn("openSeriesDetail(", catalog_js)
        self.assertIn("quickPlayCatalogAnime(", catalog_js)
        self.assertIn("renderSeriesMissingAndRelations(", catalog_js)
        self.assertIn("dismissSeriesMissingWarning(", catalog_js)
        self.assertIn("_buildSeriesRelationButtonHtml(", catalog_js)
        self.assertNotIn("downloadSpecificMissingEpisode", catalog_js)
        self.assertNotIn("openDownloaderFor", catalog_js)
        self.assertIn("viewName === 'series'", app_js)
        self.assertIn("function openAniListSearch(", al_js)

    def test_subtitle_studio_and_shortcuts_and_sw_bump(self):
        html = self._read("index.html")
        player_js = self._read("static", "js", "player.js")
        settings_js = self._read("static", "js", "settings.js")
        pwa_py = self._read("backend", "pwa.py")

        self.assertIn('id="subStylePreviewStage"', html)
        self.assertIn('id="subStylePreviewText"', html)
        self.assertIn("setSubtitleOffsetScope('series')", html)

        self.assertIn("applySubtitleStyle()", player_js)
        self.assertIn("_resolveSavedSubtitleOffset(", player_js)
        self.assertIn("_persistCurrentSubtitleOffset()", player_js)
        self.assertIn("applySubtitleCuePositionToTracks()", player_js)

        self.assertIn("id: 'subOffsetMinus'", settings_js)
        self.assertIn("defaultCombo: 'KeyG'", settings_js)
        self.assertIn("id: 'subOffsetPlus'", settings_js)
        self.assertIn("defaultCombo: 'KeyH'", settings_js)

        m = re.search(r"ash-offline-shell-v(\d+)", pwa_py)
        self.assertIsNotNone(m)
        self.assertGreaterEqual(int(m.group(1)), 41)

    def test_backend_watch_history_cross_anime_sanitization(self):
        from backend.config import _is_episode_id_belonging_to_anime, _sanitize_watch_history, _merge_watch_history

        self.assertTrue(_is_episode_id_belonging_to_anime("86", "86-s01e01"))
        self.assertFalse(_is_episode_id_belonging_to_anime("86", "86-part-2-s01e01"))
        self.assertFalse(_is_episode_id_belonging_to_anime("86", "chi-chikyuu-no-undou-ni-tsuite-s01e11"))
        self.assertFalse(_is_episode_id_belonging_to_anime("parasyte-the-maxim", "chi-chikyuu-no-undou-ni-tsuite-s01e20"))
        self.assertFalse(_is_episode_id_belonging_to_anime("heavenly-delusion", "chi-chikyuu-no-undou-ni-tsuite-s01e08"))

        corrupt = {
            "version": "1.0",
            "lastUpdated": 5000,
            "lastWatched": {
                "animeId": "86",
                "episodeId": "chi-chikyuu-no-undou-ni-tsuite-s01e11",
                "timestamp": 5000,
            },
            "animes": {
                "86": {
                    "animeId": "86",
                    "lastEpisodeId": "chi-chikyuu-no-undou-ni-tsuite-s01e11",
                    "lastWatchedAt": 5000,
                    "episodes": {
                        "chi-chikyuu-no-undou-ni-tsuite-s01e11": {"episodeNumber": 11, "lastUpdated": 5000},
                    },
                },
                "parasyte-the-maxim": {
                    "animeId": "parasyte-the-maxim",
                    "lastEpisodeId": "chi-chikyuu-no-undou-ni-tsuite-s01e20",
                    "lastWatchedAt": 4500,
                    "episodes": {
                        "parasyte-the-maxim-s01e14": {"episodeNumber": 14, "lastUpdated": 3000, "completed": True},
                        "chi-chikyuu-no-undou-ni-tsuite-s01e20": {"episodeNumber": 20, "lastUpdated": 4500},
                    },
                },
                "heavenly-delusion": {
                    "animeId": "heavenly-delusion",
                    "lastEpisodeId": "chi-chikyuu-no-undou-ni-tsuite-s01e08",
                    "lastWatchedAt": 4000,
                    "episodes": {
                        "chi-chikyuu-no-undou-ni-tsuite-s01e08": {"episodeNumber": 8, "lastUpdated": 4000},
                    },
                },
            },
        }
        cleaned, modified = _sanitize_watch_history(corrupt)
        self.assertTrue(modified)
        self.assertEqual(cleaned["animes"]["86"]["episodes"], {})
        self.assertIsNone(cleaned["animes"]["86"]["lastEpisodeId"])
        self.assertEqual(list(cleaned["animes"]["parasyte-the-maxim"]["episodes"].keys()), ["parasyte-the-maxim-s01e14"])
        self.assertEqual(cleaned["animes"]["parasyte-the-maxim"]["lastEpisodeId"], "parasyte-the-maxim-s01e14")
        self.assertEqual(cleaned["animes"]["heavenly-delusion"]["episodes"], {})
        self.assertIsNone(cleaned["animes"]["heavenly-delusion"]["lastEpisodeId"])
        self.assertEqual(cleaned["lastWatched"]["animeId"], "parasyte-the-maxim")
        self.assertEqual(cleaned["lastWatched"]["episodeId"], "parasyte-the-maxim-s01e14")

        merged = _merge_watch_history(cleaned, corrupt)
        self.assertEqual(merged["animes"]["86"]["episodes"], {})
        self.assertEqual(list(merged["animes"]["parasyte-the-maxim"]["episodes"].keys()), ["parasyte-the-maxim-s01e14"])

    def test_frontend_cross_anime_guards_and_single_source_backup(self):
        state_js = self._read("static", "js", "state.js")
        player_js = self._read("static", "js", "player.js")
        catalog_js = self._read("static", "js", "catalog.js")
        api_js = self._read("static", "js", "api.js")
        settings_js = self._read("static", "js", "settings.js")

        self.assertIn("function isEpisodeBelongingToAnime(", state_js)
        self.assertIn("function sanitizeWatchHistory(", state_js)
        self.assertIn("_activePlaybackSession", state_js)
        self.assertIn("isEpisodeBelongingToAnime(currentAnime.id, currentEpisode.id", player_js)
        self.assertIn("isEpisodeBelongingToAnime(currentAnime.id, episode.id", player_js)
        self.assertIn("isEpisodeBelongingToAnime(currentAnime.id, epId)", player_js)
        self.assertIn("sanitizeWatchHistory(watchHistory)", api_js)
        self.assertIn("sanitizeWatchHistory(incomingHist)", settings_js)

        # Series detail must flush/navigate BEFORE assigning currentAnime to avoid bleeding previous episode
        idx_nav = catalog_js.find("navigateTo('series'")
        idx_assign = catalog_js.find("currentAnime = anime;", idx_nav - 400 if idx_nav > 400 else 0)
        self.assertGreater(idx_nav, 0)
        self.assertGreater(idx_assign, idx_nav)

        # Backup export must use watchHistory as single source (no duplicated root animes/lastWatched/lastUpdated)
        m_build = re.search(r"function buildFullSystemBackupPayload\(\)\s*\{(.*?)\n    \}", settings_js, re.S)
        self.assertIsNotNone(m_build)
        body = m_build.group(1)
        self.assertIn("watchHistory: hist", body)
        self.assertNotIn("animes: hist.animes", body)
        self.assertNotIn("lastWatched: hist.lastWatched", body)

    def test_crimson_lightning_only_and_ai_spoiler_off_mode(self):
        import tempfile
        from unittest import mock
        import backend.config as bcfg
        from backend.integrations import GeminiAIService

        crimson_js = self._read("static", "js", "crimson_theme.js")
        index_html = self._read("index.html")
        ai_panel_js = self._read("static", "js", "ai_panel.js")
        i18n_js = self._read("static", "js", "i18n.js")

        # Crimson forward transition must NOT create shock flash/rings or impact shake; only fractal lightning
        m_shock = re.search(r"function triggerAlcheireShockwave\(isReverse,\s*onApplyTheme\)\s*\{(.*?)\n    \}", crimson_js, re.S)
        self.assertIsNotNone(m_shock)
        shock_body = m_shock.group(1)
        idx_rev = shock_body.find("if (isReverse)")
        idx_flash = shock_body.find("alcheire-shock-flash")
        self.assertGreater(idx_rev, 0)
        self.assertGreater(idx_flash, idx_rev)
        self.assertIn("alcheireArcCanvas", shock_body)
        self.assertNotIn("alcheire-impact-shake", shock_body)

        # AI Spoiler Guard Off option, dynamic UI badges & i18n
        self.assertIn("off", bcfg.AI_SPOILER_LEVELS)
        self.assertIn('<option value="off">', index_html)
        self.assertIn("function syncAiSpoilerStatusBadges()", ai_panel_js)
        self.assertIn("ai.spoiler_off_badge", i18n_js)

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_ai_path = os.path.join(tmpdir, "ai_config.json")
            with mock.patch.object(bcfg, "resolve_runtime_path", return_value=tmp_ai_path):
                saved = bcfg.save_ai_config({"spoilerGuardLevel": "off"})
                self.assertEqual(saved["spoilerGuardLevel"], "off")
                loaded = bcfg.load_ai_config()
                self.assertEqual(loaded["spoilerGuardLevel"], "off")
                sys_prompt = GeminiAIService._build_alcheire_system_prompt("")
                self.assertIn("SPOILER KALKANI KAPALI", sys_prompt)
                self.assertNotIn("KESİN SPOILER KALKANI AKTİF", sys_prompt)

    def test_smart_purge_remove_mode_and_partial_anilist_modal(self):
        index_html = self._read("index.html")
        player_js = self._read("static", "js", "player.js")
        catalog_js = self._read("static", "js", "catalog.js")
        i18n_js = self._read("static", "js", "i18n.js")
        handler_py = self._read("backend", "http_handler.py")

        # Smart delete modal & AniList PAUSED/CURRENT/DROPPED selector
        self.assertIn('id="animePurgeModal"', index_html)
        self.assertIn('id="animePurgeAniListStatus"', index_html)
        self.assertIn('<option value="PAUSED"', index_html)
        self.assertIn('<option value="CURRENT"', index_html)
        self.assertIn('<option value="DROPPED"', index_html)

        # Player smart purge helpers & remove mode support
        self.assertIn("function openAnimePurgeModal(", player_js)
        self.assertIn("async function _syncPartialAnimeToAniListBeforeRemove(", player_js)
        self.assertIn("function _cleanupRemovedAnimeClientState(", player_js)
        self.assertIn("body: JSON.stringify({ animeId: anime.id, confirm: true, mode })", player_js)
        self.assertIn("if (mode === 'remove')", player_js)

        # Archived series permanent removal entry points & i18n keys
        self.assertIn("purge.btn_remove_archived", catalog_js)
        self.assertIn("purge.btn_archive_remove", catalog_js)
        self.assertIn("purge.btn_archive_remove", player_js)
        self.assertIn("'purge.anilist_status_paused'", i18n_js)

        # Backend remove mode deletes folder & removes custom metadata entry
        self.assertIn('if mode not in ("archive", "remove"):', handler_py)
        self.assertIn('if mode == "remove":', handler_py)
        self.assertIn('"removed": True', handler_py)


if __name__ == "__main__":
    unittest.main()
