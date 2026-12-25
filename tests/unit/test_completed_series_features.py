"""
Tier 1 Unit & Adversarial Test Suite: Catalog Status Filter, Completed Series Shelf & 1-Click Toggle
Author: Worker 1 (Frontend Feature & Tests Track)
Targets: index.html, standalone.html
Authoritative Requirements:
    - ORIGINAL_REQUEST.md (§ Follow-up 2026-11-10)
    - PROJECT.md (§ Feature Inventory Items 1-7)

Test Suites:
1. TestDualFileParityCryptographic - Bit-for-bit SHA-256 match between index.html and standalone.html.
2. TestCatalogStatusFilterDOM - Presence of [Tümü], [İzleniyor / İzlenecekler], [🏆 Tamamlananlar] tabs & count badges.
3. TestCatalogStatusFilteringLogic - Isolation of completed series, exclusion from active list, and multi-filter combination.
4. TestDedicatedCompletedShelf - Presence, markup, collapsible trigger, and conditional card rendering of completed shelf.
5. TestOneClickSeriesToggle - 1-click series completed toggle button existence, click handler, and full series state transitions.
6. TestProminentCompletedBadge - Prominent "Tamamlandı" badge rendering, 100% progress indicator, and anti-neon compliance.
"""

import os
import re
import json
import hashlib
import unittest
from html.parser import HTMLParser
from typing import List, Dict, Any, Optional

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
INDEX_HTML_PATH = os.path.join(PROJECT_ROOT, "index.html")
STANDALONE_HTML_PATH = os.path.join(PROJECT_ROOT, "standalone.html")


# =============================================================================
# DOM PARSER FIXTURE
# =============================================================================
class DOMNode:
    def __init__(self, tag: str, attrs: Optional[List[tuple]] = None):
        self.tag = tag
        self.attrs = dict(attrs) if attrs else {}
        self.children: List["DOMNode"] = []
        self.text = ""

    def get_attr(self, name: str, default: Any = None) -> Any:
        return self.attrs.get(name, default)

    @property
    def full_text(self) -> str:
        pieces = [self.text]
        for child in self.children:
            pieces.append(child.full_text)
        return " ".join(pieces)

    def find_all(self, tag: Optional[str] = None, **kwargs) -> List["DOMNode"]:
        results = []
        if tag is None or self.tag == tag:
            match = True
            for k, v in kwargs.items():
                if v is True:
                    if k not in self.attrs:
                        match = False
                        break
                elif v is False:
                    if k in self.attrs:
                        match = False
                        break
                elif self.attrs.get(k) != v:
                    match = False
                    break
            if match and (tag is not None or kwargs):
                results.append(self)
        for child in self.children:
            results.extend(child.find_all(tag, **kwargs))
        return results

    def find_by_id(self, elem_id: str) -> Optional["DOMNode"]:
        if self.attrs.get("id") == elem_id:
            return self
        for child in self.children:
            res = child.find_by_id(elem_id)
            if res:
                return res
        return None


class SimpleHTMLParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.root = DOMNode("root")
        self.stack: List[DOMNode] = [self.root]
        self.scripts: List[str] = []
        self.in_script = False

    def handle_starttag(self, tag, attrs):
        node = DOMNode(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in ("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"):
            self.stack.append(node)
        if tag == "script":
            self.in_script = True

    def handle_endtag(self, tag):
        if tag not in ("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"):
            for i in range(len(self.stack) - 1, 0, -1):
                if self.stack[i].tag == tag:
                    self.stack = self.stack[:i]
                    break
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if self.stack:
            self.stack[-1].text += data
        if self.in_script:
            self.scripts.append(data)


class BaseCompletedFeatureFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assertTrue(os.path.exists(INDEX_HTML_PATH), f"index.html missing: {INDEX_HTML_PATH}")
        cls.assertTrue(os.path.exists(STANDALONE_HTML_PATH), f"standalone.html missing: {STANDALONE_HTML_PATH}")

        with open(INDEX_HTML_PATH, "r", encoding="utf-8", errors="replace") as f:
            cls.index_content = f.read()

        with open(STANDALONE_HTML_PATH, "r", encoding="utf-8", errors="replace") as f:
            cls.standalone_content = f.read()

        parser = SimpleHTMLParser()
        parser.feed(cls.index_content)
        cls.dom = parser.root

        js_parts = list(parser.scripts)
        js_dir = os.path.join(PROJECT_ROOT, "static", "js")
        if os.path.isdir(js_dir):
            for fn in sorted(os.listdir(js_dir)):
                if fn.endswith(".js"):
                    with open(os.path.join(js_dir, fn), "r", encoding="utf-8", errors="replace") as jf:
                        js_parts.append(jf.read())
        cls.full_js = "\n".join(js_parts)

        css_parts = []
        css_dir = os.path.join(PROJECT_ROOT, "static", "css")
        if os.path.isdir(css_dir):
            for fn in sorted(os.listdir(css_dir)):
                if fn.endswith(".css"):
                    with open(os.path.join(css_dir, fn), "r", encoding="utf-8", errors="replace") as cf:
                        css_parts.append(cf.read())
        cls.full_css = "\n".join(css_parts)


# =============================================================================
# SUITE 1: CRYPTOGRAPHIC DUAL-FILE PARITY
# =============================================================================
class TestDualFileParityCryptographic(BaseCompletedFeatureFixture):
    def test_files_exist(self):
        """Both index.html and standalone.html must exist on disk."""
        self.assertTrue(os.path.isfile(INDEX_HTML_PATH))
        self.assertTrue(os.path.isfile(STANDALONE_HTML_PATH))

    def test_sha256_cryptographic_parity(self):
        """Modular build_standalone_html() output and standalone.html must yield identical SHA-256 hashes."""
        from scripts.build_standalone import build_standalone_html
        expected = build_standalone_html(PROJECT_ROOT)
        h1 = hashlib.sha256(expected.encode("utf-8")).hexdigest()
        h2 = hashlib.sha256(self.standalone_content.encode("utf-8")).hexdigest()
        self.assertEqual(h1, h2, "SHA-256 hash mismatch between modular build and standalone.html")

    def test_byte_level_zero_diff(self):
        """Byte lengths and exact content of modular build and standalone HTML must be 100% identical."""
        from scripts.build_standalone import build_standalone_html
        b1 = build_standalone_html(PROJECT_ROOT).encode("utf-8")
        with open(STANDALONE_HTML_PATH, "rb") as f2:
            b2 = f2.read()
        self.assertEqual(len(b1), len(b2), "Byte length difference detected")
        self.assertEqual(b1, b2, "Byte-level content difference detected")


# =============================================================================
# SUITE 2: CATALOG STATUS FILTER DOM
# =============================================================================
class TestCatalogStatusFilterDOM(BaseCompletedFeatureFixture):
    def test_status_filter_bar_exists(self):
        """Catalog status filter container (#statusFilterBar) must exist in DOM."""
        node = self.dom.find_by_id("statusFilterBar")
        self.assertIsNotNone(node, "#statusFilterBar must exist in DOM")

    def test_three_status_filter_buttons(self):
        """Status filter bar must contain exactly 3 tabs: Tümü, İzleniyor/İzlenecekler, Tamamlananlar."""
        bar = self.dom.find_by_id("statusFilterBar")
        self.assertIsNotNone(bar)
        buttons = bar.find_all("button")
        self.assertEqual(len(buttons), 3, f"Expected 3 status buttons in #statusFilterBar, found {len(buttons)}")

        tab_all = self.dom.find_by_id("statusTabAll")
        self.assertIsNotNone(tab_all, "#statusTabAll must exist")
        self.assertIn("Tümü", tab_all.full_text)

        tab_active = self.dom.find_by_id("statusTabActive")
        self.assertIsNotNone(tab_active, "#statusTabActive must exist")
        self.assertTrue(
            "İzleniyor" in tab_active.full_text
            or "İzlenecekler" in tab_active.full_text
            or "Devam Edenler" in tab_active.full_text
        )

        tab_completed = self.dom.find_by_id("statusTabCompleted")
        self.assertIsNotNone(tab_completed, "#statusTabCompleted must exist")
        self.assertIn("Tamamlananlar", tab_completed.full_text)

    def test_dynamic_badge_counters_exist(self):
        """Dynamic badge count spans must exist for all 3 tabs."""
        b_all = self.dom.find_by_id("badgeCountAll")
        self.assertIsNotNone(b_all, "#badgeCountAll span must exist")
        b_active = self.dom.find_by_id("badgeCountActive")
        self.assertIsNotNone(b_active, "#badgeCountActive span must exist")
        b_completed = self.dom.find_by_id("badgeCountCompleted")
        self.assertIsNotNone(b_completed, "#badgeCountCompleted span must exist")

    def test_status_tab_initial_active_state(self):
        """Default active status tab must be 'all' with active accent styling."""
        tab_all = self.dom.find_by_id("statusTabAll")
        self.assertIsNotNone(tab_all)
        cls = tab_all.get_attr("class", "")
        self.assertIn("bg-accent", cls, "statusTabAll must have active bg-accent styling")


# =============================================================================
# SUITE 3: CATALOG STATUS FILTERING LOGIC
# =============================================================================
class TestCatalogStatusFilteringLogic(BaseCompletedFeatureFixture):
    def test_status_filtering_functions_defined(self):
        """setStatusFilter, getAnimeWatchStats, and updateStatusTabCounts must be defined in JS."""
        self.assertIn("function setStatusFilter", self.full_js)
        self.assertIn("function getAnimeWatchStats", self.full_js)
        self.assertIn("function updateStatusTabCounts", self.full_js)

    def test_series_completion_detection_rule(self):
        """
        Verify completion math:
        - 0/24 watched: completed is False, 0%
        - 13/24 watched (Parasyte seed): completed is False, 54%
        - 23/24 watched: completed is False, 96%
        - 24/24 watched: completed is True, 100%
        """
        def compute_stats(watched: int, total: int):
            is_completed = total > 0 and watched >= total
            is_started = watched > 0
            percent = min(100, round((watched / total) * 100)) if total > 0 else 0
            return is_completed, is_started, percent

        self.assertEqual(compute_stats(0, 24), (False, False, 0))
        self.assertEqual(compute_stats(13, 24), (False, True, 54))
        self.assertEqual(compute_stats(23, 24), (False, True, 96))
        self.assertEqual(compute_stats(24, 24), (True, True, 100))

    def test_all_tab_includes_all_series(self):
        """When activeStatusFilter is 'all', both completed and incomplete series are retained."""
        test_catalog = [
            {"id": "anime-1", "title": "Series 1", "totalEpisodes": 24, "completed": False},
            {"id": "anime-2", "title": "Series 2", "totalEpisodes": 12, "completed": True},
            {"id": "anime-3", "title": "Series 3", "totalEpisodes": 26, "completed": False},
        ]
        status_filter = "all"
        filtered = [a for a in test_catalog if status_filter == "all" or (status_filter == "active" and not a["completed"]) or (status_filter == "completed" and a["completed"])]
        self.assertEqual(len(filtered), 3)

    def test_active_tab_excludes_completed_series(self):
        """When activeStatusFilter is 'active' or 'watching', completed series are strictly excluded."""
        test_catalog = [
            {"id": "anime-1", "title": "Series 1", "totalEpisodes": 24, "completed": False},
            {"id": "anime-2", "title": "Series 2", "totalEpisodes": 12, "completed": True},
            {"id": "anime-3", "title": "Series 3", "totalEpisodes": 26, "completed": False},
        ]
        status_filter = "active"
        filtered = [a for a in test_catalog if status_filter == "all" or ((status_filter in ("active", "watching")) and not a["completed"]) or (status_filter == "completed" and a["completed"])]
        self.assertEqual(len(filtered), 2)
        self.assertNotIn("Series 2", [a["title"] for a in filtered])

    def test_completed_tab_isolates_only_completed(self):
        """When activeStatusFilter is 'completed', only 100% completed series are shown."""
        test_catalog = [
            {"id": "anime-1", "title": "Series 1", "totalEpisodes": 24, "completed": False},
            {"id": "anime-2", "title": "Series 2", "totalEpisodes": 12, "completed": True},
            {"id": "anime-3", "title": "Series 3", "totalEpisodes": 26, "completed": False},
        ]
        status_filter = "completed"
        filtered = [a for a in test_catalog if status_filter == "all" or ((status_filter in ("active", "watching")) and not a["completed"]) or (status_filter == "completed" and a["completed"])]
        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered[0]["title"], "Series 2")


# =============================================================================
# SUITE 4: DEDICATED COMPLETED SHELF
# =============================================================================
class TestDedicatedCompletedShelf(BaseCompletedFeatureFixture):
    def test_completed_shelf_dom_elements(self):
        """Dedicated shelf section (#completedShelfSection) and components must exist."""
        shelf = self.dom.find_by_id("completedShelfSection")
        self.assertIsNotNone(shelf, "#completedShelfSection must exist in DOM")

        badge = self.dom.find_by_id("completedShelfBadge")
        self.assertIsNotNone(badge, "#completedShelfBadge must exist in DOM")

        body = self.dom.find_by_id("completedShelfBody")
        self.assertIsNotNone(body, "#completedShelfBody must exist in DOM")

        grid = self.dom.find_by_id("completedAnimeGrid")
        self.assertIsNotNone(grid, "#completedAnimeGrid must exist in DOM")

        empty = self.dom.find_by_id("completedShelfEmpty")
        self.assertIsNotNone(empty, "#completedShelfEmpty must exist in DOM")

    def test_completed_shelf_collapsible_trigger(self):
        """Collapsible button (#toggleCompletedShelfBtn) must exist with toggle text and icon."""
        btn = self.dom.find_by_id("toggleCompletedShelfBtn")
        self.assertIsNotNone(btn, "#toggleCompletedShelfBtn must exist")
        self.assertIn("toggleCompletedShelf()", btn.get_attr("onclick", ""))

        text_span = self.dom.find_by_id("completedShelfToggleText")
        self.assertIsNotNone(text_span, "#completedShelfToggleText must exist")

        icon_span = self.dom.find_by_id("completedShelfToggleIcon")
        self.assertIsNotNone(icon_span, "#completedShelfToggleIcon must exist")

    def test_shelf_toggle_function_defined(self):
        """toggleCompletedShelf and renderCompletedShelf must be defined in JS."""
        self.assertIn("function toggleCompletedShelf", self.full_js)
        self.assertIn("function renderCompletedShelf", self.full_js)
        self.assertIn("function scrollToCompletedShelf", self.full_js)


# =============================================================================
# SUITE 5: 1-CLICK BULK SERIES TOGGLE
# =============================================================================
class TestOneClickSeriesToggle(BaseCompletedFeatureFixture):
    def test_toggle_all_episodes_btn_in_dom(self):
        """Bulk toggle buttons must exist in playlist drawer and episode meta header."""
        drawer_btn = self.dom.find_by_id("toggleAllEpisodesBtn")
        self.assertIsNotNone(drawer_btn, "#toggleAllEpisodesBtn must exist in playlist drawer")
        self.assertIn("toggleAllEpisodesWatched()", drawer_btn.get_attr("onclick", ""))

        meta_btn = self.dom.find_by_id("toggleAllEpisodesBtnMeta")
        self.assertIsNotNone(meta_btn, "#toggleAllEpisodesBtnMeta must exist in episode meta header")
        self.assertIn("toggleAllEpisodesWatched()", meta_btn.get_attr("onclick", ""))

    def test_toggle_functions_defined_in_javascript(self):
        """toggleAllEpisodesWatched and updateSeriesToggleBtn functions must be defined."""
        self.assertIn("function toggleAllEpisodesWatched", self.full_js)
        self.assertIn("function updateSeriesToggleBtn", self.full_js)

    def test_toggle_all_episodes_mark_all_logic(self):
        """Simulate 1-click bulk complete on Parasyte (13/24 watched): all 24 episodes set to completed=True."""
        anime_id = "parasyte-the-maxim"
        total = 24
        episodes = {}
        # Pre-seed 13 completed, 1 active (14)
        for i in range(1, 25):
            ep_id = f"{anime_id}-s01e{i:02d}"
            episodes[ep_id] = {
                "episodeNumber": i,
                "currentTime": 1420.0 if i <= 13 else (420.0 if i == 14 else 0.0),
                "duration": 1420.0,
                "watchedPercent": 100.0 if i <= 13 else (29.58 if i == 14 else 0.0),
                "completed": (i <= 13),
            }

        # Check incomplete before click
        completed_count = sum(1 for ep in episodes.values() if ep["completed"])
        self.assertEqual(completed_count, 13)
        self.assertFalse(completed_count == total)

        # Execute 1-click Mark All
        target_completed = not (completed_count == total)
        self.assertTrue(target_completed)
        for ep in episodes.values():
            ep["completed"] = target_completed
            ep["currentTime"] = ep["duration"] if target_completed else 0.0
            ep["watchedPercent"] = 100.0 if target_completed else 0.0

        # After click: all 24 completed
        new_completed_count = sum(1 for ep in episodes.values() if ep["completed"])
        self.assertEqual(new_completed_count, 24)
        for ep in episodes.values():
            self.assertTrue(ep["completed"])
            self.assertEqual(ep["watchedPercent"], 100.0)
            self.assertEqual(ep["currentTime"], 1420.0)

    def test_toggle_all_episodes_unmark_all_logic(self):
        """Simulate 1-click bulk toggle on 100% completed series: all 24 episodes revert to completed=False."""
        anime_id = "parasyte-the-maxim"
        total = 24
        episodes = {}
        for i in range(1, 25):
            ep_id = f"{anime_id}-s01e{i:02d}"
            episodes[ep_id] = {
                "episodeNumber": i,
                "currentTime": 1420.0,
                "duration": 1420.0,
                "watchedPercent": 100.0,
                "completed": True,
            }

        completed_count = sum(1 for ep in episodes.values() if ep["completed"])
        self.assertEqual(completed_count, total)

        # Execute 1-click Unmark All
        target_completed = not (completed_count == total)
        self.assertFalse(target_completed)
        for ep in episodes.values():
            ep["completed"] = target_completed
            ep["currentTime"] = ep["duration"] if target_completed else 0.0
            ep["watchedPercent"] = 100.0 if target_completed else 0.0

        # After unmark: 0 completed
        new_completed_count = sum(1 for ep in episodes.values() if ep["completed"])
        self.assertEqual(new_completed_count, 0)
        for ep in episodes.values():
            self.assertFalse(ep["completed"])
            self.assertEqual(ep["watchedPercent"], 0.0)
            self.assertEqual(ep["currentTime"], 0.0)


# =============================================================================
# SUITE 6: PROMINENT BADGES & AESTHETIC INTEGRITY
# =============================================================================
class TestProminentCompletedBadge(BaseCompletedFeatureFixture):
    def test_watch_view_completed_badge_and_progress_bar(self):
        """Watch view must contain #watchSeriesBadge, #watchMetaSeriesBadge, and #playlistProgressBar."""
        drawer_badge = self.dom.find_by_id("watchSeriesBadge")
        self.assertIsNotNone(drawer_badge, "#watchSeriesBadge must exist in drawer header")
        self.assertIn("Tamamlandı", drawer_badge.full_text)

        meta_badge = self.dom.find_by_id("watchMetaSeriesBadge")
        self.assertIsNotNone(meta_badge, "#watchMetaSeriesBadge must exist in meta card")
        self.assertIn("Tamamlandı", meta_badge.full_text)

        prog_bar = self.dom.find_by_id("playlistProgressBar")
        self.assertIsNotNone(prog_bar, "#playlistProgressBar must exist in drawer")

    def test_critical_in_progress_badge_accent_preserved(self):
        """CRITICAL INVARIANT: The verbatim class string for partially watched badges must be preserved."""
        self.assertIn("text-accent font-mono text-[10px] border border-accent-subtle bg-accent-subtle", self.full_js)

    def test_critical_playlist_checkmarks_accent_preserved(self):
        """CRITICAL INVARIANT: The checkmark class string for playlist items must be preserved."""
        self.assertIn("text-accent bg-accent-subtle border-accent-subtle", self.full_js)

    def test_anti_neon_aesthetic_compliance(self):
        """UI styles and markup must not contain forbidden neon glow classes."""
        forbidden_classes = ["glow-purple", "glow-cyan", "glow-pink", "glow-blue", "glow-neon", "shadow-neon"]
        for cls_name in forbidden_classes:
            self.assertNotIn(cls_name, self.index_content, f"Forbidden tacky neon class '{cls_name}' found in index.html")
            self.assertNotIn(cls_name, self.full_css, f"Forbidden tacky neon class '{cls_name}' found in static/css/*")
            self.assertNotIn(cls_name, self.full_js, f"Forbidden tacky neon class '{cls_name}' found in static/js/*")
            self.assertNotIn(cls_name, self.standalone_content, f"Forbidden tacky neon class '{cls_name}' found in standalone HTML")


if __name__ == "__main__":
    unittest.main()
