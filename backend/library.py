"""Media library scanner, SQLite/disk indexer, ASS/SRT->VTT converter, and SVG poster generator."""

import os
import sys
import re
import html
import time
import hashlib
import sqlite3
import threading
import urllib.parse
from typing import Dict, List, Optional, Any, Tuple, Set, Union
from backend.config import (
    ALLOWED_VIDEO_EXTS,
    FOLDER_TO_TITLE_ID,
    IGNORED_LIBRARY_DIRS,
    INCOMPLETE_EXTENSIONS,
    METADATA_REGISTRY,
    SLUG_TO_TITLE_ID,
    _anilist_account_cache_lock,
    _enrich_cache_lock,
    _read_json_dict,
    load_custom_metadata,
    resolve_runtime_path,
)

_TR_SLUG_TRANS = str.maketrans({
    "ç": "c", "Ç": "c",
    "ğ": "g", "Ğ": "g",
    "ı": "i", "İ": "i",
    "ö": "o", "Ö": "o",
    "ş": "s", "Ş": "s",
    "ü": "u", "Ü": "u",
})


def _slugify(name: str, fallback_seed: str = "") -> str:
    """Transliterates Turkish characters to ASCII kebab-case slug with hash fallback."""
    raw = str(name or "").strip()
    translit = raw.translate(_TR_SLUG_TRANS).lower()
    ascii_slug = re.sub(r"[^a-z0-9]+", "-", translit).strip("-")
    if ascii_slug and ascii_slug != "unknown":
        return ascii_slug
    seed = raw or str(fallback_seed or "unknown")
    return f"series-{hashlib.sha1(seed.encode('utf-8')).hexdigest()[:8]}"


_SEASON_PREFIX_PATTERNS = (
    # "2nd Season", "3rd Season", "4th Season" (check before "Season N" so "2nd Season - 04" isn't misread)
    re.compile(r"(?:^|[^a-zA-Z0-9])0*(?P<season>\d{1,2})(?:st|nd|rd|th)[\s._-]+(?:season|sezon)(?:$|[^a-zA-Z0-9])", re.IGNORECASE),
    # "Season 2", "Sezon 02"
    re.compile(r"(?:^|[^a-zA-Z0-9])(?:season|sezon)[\s._]*0*(?P<season>\d{1,2})(?!\d)", re.IGNORECASE),
    # Standalone "S02 - 05", "S2 Ep 3" (when not S02E05)
    re.compile(r"(?:^|[^a-zA-Z0-9])[sS]0*(?P<season>\d{1,2})(?=[\s._-]+(?:ep?|episode|b[oö]l[uü]m|\d)|$)"),
)

_FOLDER_SEASON_PATTERNS = (
    re.compile(r"(?:^|[^a-zA-Z0-9])0*(?P<season>\d{1,2})(?:st|nd|rd|th)[\s._-]+(?:season|sezon)(?:$|[^a-zA-Z0-9])", re.IGNORECASE),
    re.compile(r"(?:^|[^a-zA-Z0-9])(?:season|sezon)[\s._-]*0*(?P<season>\d{1,2})(?!\d)", re.IGNORECASE),
    re.compile(r"(?:^|[^a-zA-Z0-9])[sS]0*(?P<season>\d{1,2})(?:$|[^a-zA-Z0-9])"),
)

_SPECIAL_OVA_RE = re.compile(r"(?:^|[^a-zA-Z0-9])(?:ova|oad)s?(?:$|[^a-zA-Z0-9\.]|\d)", re.IGNORECASE)
_SPECIAL_SP_RE = re.compile(r"(?:^|[^a-zA-Z0-9])(?:specials?|sp(?=\s*\d|[\]\)\s._-]|$)|extras?)(?:$|[^a-zA-Z0-9])", re.IGNORECASE)
_SPECIAL_MOVIE_RE = re.compile(r"(?:^|[^a-zA-Z0-9])(?:movies?|films?)(?:$|[^a-zA-Z0-9])", re.IGNORECASE)

EPISODE_REGEX_PATTERNS = [
    # Standard: S01E01, s1e4, S01E1089, S01E12.5
    re.compile(r"(?:^|[^a-zA-Z0-9])[sS]0*(?P<season>\d{1,2})[\s._-]*[eE]0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)"),
    # 1x02, 1x12.5 notation
    re.compile(r"(?:^|[^a-zA-Z0-9])(?P<season>\d{1,2})[xX]0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)"),
    # Turkish Bölüm: S01 B08, s1 b8
    re.compile(r"(?:^|[^a-zA-Z0-9])[sS]0*(?P<season>\d{1,2})[\s._-]*[bB]0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)"),
    # Turkish ordinal Bölüm: "12. Bölüm", "12. Bolum"
    re.compile(r"(?:^|[^a-zA-Z0-9])0*(?P<episode>\d{1,4}(?:\.5)?)\.\s*b[oö]l[uü]m(?:$|[^a-zA-Z0-9])", re.IGNORECASE),
    # Bölüm notation: Bölüm 08, bolum 1
    re.compile(r"(?:^|[^a-zA-Z0-9])b[oö]l[uü]m[\s._-]*0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)", re.IGNORECASE),
    # Japanese episode notation: 第12話, 第01話
    re.compile(r"第\s*0*(?P<episode>\d{1,4}(?:\.5)?)\s*話"),
    # Explicit Episode / Ep / E notation with word boundary (won't match SteinsGate0 / Re0 / Fate2014)
    re.compile(r"(?:^|[^a-zA-Z0-9])(?:episode|ep|e)[\s._-]*0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)", re.IGNORECASE),
    # Numbered OVA / OAD / SP marker: "OVA 02", "SP01"
    re.compile(r"(?:^|[^a-zA-Z0-9])(?:ova|oad|sp)[\s._-]*0*(?P<episode>\d{1,4}(?:\.5)?)(?!\d)", re.IGNORECASE),
    # Separator + episode number (supports 1..4 digits and .5, excluding resolutions like 720p/1080p, years, and decimal .5)
    re.compile(
        r"(?:[\s_-]+|(?<!\d)\.)0*(?P<episode>(?!\d{3,4}[pP])(?!(?:19|20)\d{2}(?:[^\d.]|$))\d{1,4}(?:\.5)?)(?=(?:\s*[\[\(]|[\s._-]*(?:v\d+|end|final|\d{3,4}p)|\s*$))",
        re.IGNORECASE,
    ),
    # Leading episode number: "01 - Pilot", "1089 - Title", "12.5 - Recap"
    re.compile(r"^0*(?P<episode>(?!\d{3,4}[pP])(?!(?:19|20)\d{2}(?:[^\d.]|$))\d{1,4}(?:\.5)?)(?:[\s._-]+|$)"),
]


def _parse_numeric_episode(raw_ep: Optional[str]) -> Union[int, float]:
    """Converts matched episode string to int when whole, or float for interim .5 episodes."""
    if not raw_ep:
        return 1
    try:
        val = float(raw_ep)
        if val.is_integer():
            return int(val)
        return val
    except (TypeError, ValueError):
        return 1


def _format_episode_code(ep_num: Union[int, float]) -> str:
    """Formats episode number for IDs (zero-padded 2+ digits, preserving .5 suffix cleanly)."""
    try:
        val = float(ep_num)
    except (TypeError, ValueError):
        return "01"
    if val.is_integer():
        return f"{int(val):02d}"
    whole = int(val)
    frac = str(ep_num).split(".", 1)[1]
    return f"{whole:02d}.{frac}"


def _detect_special_type(text: str) -> Optional[str]:
    if not text:
        return None
    if _SPECIAL_OVA_RE.search(text):
        return "ova"
    if _SPECIAL_SP_RE.search(text):
        return "special"
    if _SPECIAL_MOVIE_RE.search(text):
        return "movie"
    return None


def _parse_episode_details(
    filename: str,
    subfolder_parts: Optional[List[str]] = None,
) -> Tuple[int, Union[int, float], Optional[str]]:
    """
    Extracts (season, episode, special_type) from a video filename and optional relative subfolder chain.
    Subfolder season hints apply when the filename itself lacks an explicit season marker.
    """
    folder_season: Optional[int] = None
    folder_special: Optional[str] = None
    for part in subfolder_parts or ():
        for f_pat in _FOLDER_SEASON_PATTERNS:
            fm = f_pat.search(part)
            if fm:
                try:
                    folder_season = max(1, int(fm.group("season")))
                except (TypeError, ValueError):
                    pass
                break
        sp = _detect_special_type(part)
        if sp:
            folder_special = sp

    name_without_ext = os.path.splitext(filename)[0]
    file_special = _detect_special_type(name_without_ext)
    special_type = file_special or folder_special

    # Combined season+episode patterns first (patterns 0..2)
    for pattern in EPISODE_REGEX_PATTERNS[:3]:
        match = pattern.search(name_without_ext)
        if match:
            gd = match.groupdict()
            season = int(gd["season"]) if gd.get("season") else (folder_season or 1)
            episode = _parse_numeric_episode(gd.get("episode"))
            return max(1, season), episode, special_type

    # Extract standalone season prefix ("Season 2", "2nd Season", "S02") and mask it before episode match
    file_season: Optional[int] = None
    ep_search_text = name_without_ext
    for s_pat in _SEASON_PREFIX_PATTERNS:
        sm = s_pat.search(ep_search_text)
        if sm:
            try:
                file_season = max(1, int(sm.group("season")))
                ep_search_text = ep_search_text[:sm.start()] + " " + ep_search_text[sm.end():]
            except (TypeError, ValueError):
                pass
            break

    resolved_season = file_season if file_season is not None else (folder_season or 1)

    for pattern in EPISODE_REGEX_PATTERNS[3:]:
        match = pattern.search(ep_search_text)
        if match:
            gd = match.groupdict()
            episode = _parse_numeric_episode(gd.get("episode"))
            return resolved_season, episode, special_type

    return resolved_season, 1, special_type


def parse_season_episode(filename: str) -> Tuple[int, Union[int, float]]:
    """Extracts (season, episode) tuple from a video filename."""
    season, episode, _ = _parse_episode_details(filename)
    return season, episode


def _format_ass_time(ass_ts: str) -> str:
    """Converts ASS timestamp (H:MM:SS.cc) into WebVTT timestamp (HH:MM:SS.mmm)."""
    parts = ass_ts.strip().split(":")
    if len(parts) != 3:
        return "00:00:00.000"
    h = int(parts[0]) if parts[0].isdigit() else 0
    m = int(parts[1]) if parts[1].isdigit() else 0
    sec_parts = parts[2].split(".")
    s = int(sec_parts[0]) if sec_parts[0].isdigit() else 0
    cs = int(sec_parts[1][:2].ljust(2, "0")) if len(sec_parts) > 1 and sec_parts[1][:2].isdigit() else 0
    return f"{h:02d}:{m:02d}:{s:02d}.{cs * 10:03d}"


def convert_ass_to_vtt(content: str) -> str:
    """Converts SSA/ASS subtitle content into clean WebVTT."""
    cues: List[str] = []
    in_events = False
    start_idx, end_idx, text_idx = 1, 2, 9
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            in_events = (line.lower() == "[events]")
            continue
        if in_events and line.lower().startswith("format:"):
            cols = [c.strip().lower() for c in line.split(":", 1)[1].split(",")]
            if "start" in cols:
                start_idx = cols.index("start")
            if "end" in cols:
                end_idx = cols.index("end")
            if "text" in cols:
                text_idx = cols.index("text")
            continue
        if not line.startswith("Dialogue:"):
            continue
        payload = line[len("Dialogue:"):].strip()
        fields = payload.split(",", text_idx)
        if len(fields) <= max(start_idx, end_idx, text_idx):
            continue
        raw_text = fields[text_idx]
        # Skip ASS vector drawing commands ({\p1}..{\p9})
        if re.search(r"\{[^}]*\\p[1-9]\d*(?![a-zA-Z0-9])", raw_text):
            continue
        start_vtt = _format_ass_time(fields[start_idx])
        end_vtt = _format_ass_time(fields[end_idx])
        text = re.sub(r"\{[^}]*\}", "", raw_text)
        text = text.replace(r"\N", "\n").replace(r"\n", "\n").replace(r"\h", " ").strip()
        if text:
            text = text.replace("-->", "--&gt;")
            cues.append(f"{start_vtt} --> {end_vtt}\n{text}")
    return "WEBVTT\n\n" + "\n\n".join(cues)


_SUB_LANG_ALIASES: Dict[str, Tuple[str, str]] = {
    "tr": ("tr", "Türkçe"),
    "tur": ("tr", "Türkçe"),
    "turkish": ("tr", "Türkçe"),
    "turkce": ("tr", "Türkçe"),
    "türkçe": ("tr", "Türkçe"),
    "en": ("en", "English"),
    "eng": ("en", "English"),
    "english": ("en", "English"),
    "ja": ("ja", "日本語"),
    "jp": ("ja", "日本語"),
    "jpn": ("ja", "日本語"),
    "japanese": ("ja", "日本語"),
    "de": ("de", "Deutsch"),
    "deu": ("de", "Deutsch"),
    "ger": ("de", "Deutsch"),
    "german": ("de", "Deutsch"),
    "deutsch": ("de", "Deutsch"),
    "fr": ("fr", "Français"),
    "fra": ("fr", "Français"),
    "fre": ("fr", "Français"),
    "french": ("fr", "Français"),
    "es": ("es", "Español"),
    "spa": ("es", "Español"),
    "spanish": ("es", "Español"),
    "pt": ("pt", "Português"),
    "por": ("pt", "Português"),
    "it": ("it", "Italiano"),
    "ita": ("it", "Italiano"),
    "ru": ("ru", "Русский"),
    "rus": ("ru", "Русский"),
    "ar": ("ar", "العربية"),
    "ara": ("ar", "العربية"),
    "ko": ("ko", "한국어"),
    "kor": ("ko", "한국어"),
    "zh": ("zh", "中文"),
    "chi": ("zh", "中文"),
    "zho": ("zh", "中文"),
}

_SUB_EXTRA_TOKENS = frozenset({
    "ai", "sdh", "cc", "forced", "full", "signs", "songs", "sub", "subs", "default", "und",
})


def _match_subtitles_in_dir(
    video_path: str,
    dir_path: str,
    real_root: str,
    dir_sub_names: List[str],
) -> List[Dict[str, str]]:
    """Matches pre-collected subtitle filenames in a directory against a video file stem."""
    stem = os.path.splitext(os.path.basename(video_path))[0].lower()
    if not stem:
        return []
    subs: List[Dict[str, str]] = []

    for fname in dir_sub_names:
        lower = fname.lower()
        if not lower.endswith((".vtt", ".srt", ".ass")):
            continue
        if not lower.startswith(stem):
            continue
        rest = lower[len(stem):]
        if not rest or rest[0] not in (".", "_", "-", " ", "[", "("):
            continue

        rest_no_ext = os.path.splitext(rest)[0]
        tokens = [tok for tok in re.split(r"[._\-\s\[\]()]+", rest_no_ext) if tok]
        if rest_no_ext and rest[0] != ".":
            if not all((tok in _SUB_LANG_ALIASES or tok in _SUB_EXTRA_TOKENS) for tok in tokens):
                continue

        full_sub = os.path.join(dir_path, fname)
        real_sub = os.path.realpath(full_sub)
        if not (real_sub == real_root or real_sub.startswith(real_root + os.sep)):
            continue
        try:
            rel_sub = os.path.relpath(real_sub, real_root).replace("\\", "/")
        except ValueError:
            continue

        lang = "und"
        label = "Altyazı"
        for tok in tokens:
            if tok in _SUB_LANG_ALIASES:
                lang, label = _SUB_LANG_ALIASES[tok]
                break

        is_ai = "ai" in tokens
        if lang == "tr":
            if not is_ai and lower.endswith(".tr.vtt"):
                try:
                    with open(full_sub, "r", encoding="utf-8", errors="ignore") as sf:
                        head_txt = sf.read(160)
                    if ("AnimeStreamHub" in head_txt or "Alcheire" in head_txt) and "AI Translation" in head_txt:
                        is_ai = True
                except OSError:
                    pass
            label = "Türkçe (AI)" if is_ai else "Türkçe"
        elif lang == "und" and is_ai:
            label = "Altyazı (AI)"

        subs.append({
            "lang": lang,
            "label": label,
            "url": f"/api/subtitle?file={urllib.parse.quote(rel_sub)}",
        })

    subs.sort(key=lambda s: (
        0 if s.get("lang") == "tr" else (1 if s.get("lang") == "en" else (2 if s.get("lang") == "und" else 3)),
        s.get("label", ""),
    ))
    return subs


def discover_episode_subtitles(video_path: str, library_root: str) -> List[Dict[str, str]]:
    """Finds sibling .vtt/.srt/.ass subtitle files for a video file."""
    if not video_path:
        return []
    dir_path = os.path.dirname(video_path)
    if not os.path.isdir(dir_path):
        return []
    real_root = os.path.realpath(library_root)
    try:
        sub_names = sorted(
            (
                entry.name
                for entry in os.scandir(dir_path)
                if not entry.is_symlink() and entry.name.lower().endswith((".vtt", ".srt", ".ass"))
            ),
            key=str.lower,
        )
    except OSError:
        return []
    return _match_subtitles_in_dir(video_path, dir_path, real_root, sub_names)


def _fold_subtitle_search_text(text: str) -> str:
    """Turkish-aware case & diacritic folding for tolerant subtitle quote search."""
    s = str(text or "")
    if not s:
        return ""
    tr_map = str.maketrans({
        "İ": "i", "I": "i", "ı": "i",
        "Ş": "s", "ş": "s",
        "Ğ": "g", "ğ": "g",
        "Ü": "u", "ü": "u",
        "Ö": "o", "ö": "o",
        "Ç": "c", "ç": "c",
    })
    s = s.translate(tr_map).lower()
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _parse_vtt_ts_seconds(raw_ts: str) -> float:
    """Parses HH:MM:SS.mmm / MM:SS.mmm / HH:MM:SS,mmm timestamp string into float seconds."""
    ts = str(raw_ts or "").strip().replace(",", ".")
    parts = ts.split(":")
    try:
        if len(parts) == 3:
            return max(0.0, int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2]))
        if len(parts) == 2:
            return max(0.0, int(parts[0]) * 60 + float(parts[1]))
    except (TypeError, ValueError):
        return 0.0
    return 0.0


_SUB_CUE_ARROW_RE = re.compile(r"^\s*([0-9:. ,]+?)\s*-->\s*([0-9:. ,]+)")
_SUB_HTML_TAG_RE = re.compile(r"<[^>]+>")
_SUB_ASS_TAG_RE = re.compile(r"\{[^}]*\}")


def _parse_subtitle_cues_for_search(sub_path: str, max_bytes: int = 5 * 1024 * 1024) -> List[Tuple[float, str, str]]:
    """Extracts (start_sec, clean_text, folded_text) cues from .vtt/.srt/.ass safely."""
    try:
        if not os.path.isfile(sub_path) or os.path.getsize(sub_path) > max_bytes:
            return []
        with open(sub_path, "r", encoding="utf-8", errors="ignore") as f:
            raw = f.read()
    except OSError:
        return []

    lower = sub_path.lower()
    if lower.endswith(".ass"):
        raw = convert_ass_to_vtt(raw)

    cues: List[Tuple[float, str, str]] = []
    lines = raw.splitlines()
    n = len(lines)
    i = 0
    while i < n:
        m = _SUB_CUE_ARROW_RE.match(lines[i])
        if not m:
            i += 1
            continue
        start_sec = _parse_vtt_ts_seconds(m.group(1))
        i += 1
        text_lines: List[str] = []
        while i < n and lines[i].strip() != "":
            text_lines.append(lines[i].strip())
            i += 1
        joined = " ".join(text_lines)
        joined = _SUB_ASS_TAG_RE.sub("", joined)
        joined = _SUB_HTML_TAG_RE.sub("", joined)
        joined = html.unescape(joined)
        clean = re.sub(r"\s+", " ", joined).strip()
        if clean and not clean.startswith("NOTE "):
            folded = _fold_subtitle_search_text(clean)
            if folded:
                cues.append((round(start_sec, 1), clean[:240], folded))
    return cues


class SubtitleSearchIndex:
    """Lazy, background-built in-memory subtitle index for instant quote/scene search."""

    def __init__(self, library_service: "MediaLibraryService"):
        self.library_service = library_service
        self._lock = threading.Lock()
        self._ready_event = threading.Event()
        self._entries: Dict[str, Dict[str, Any]] = {}
        self._building: bool = False
        self._ready: bool = False
        self._last_built_ts: float = 0.0
        self._indexed_files: int = 0
        self._generation: int = 0
        self._active_build_gen: int = 0

    def invalidate(self) -> None:
        with self._lock:
            self._generation += 1
            self._ready = False
            self._ready_event.clear()

    def ensure_index_async(self, force: bool = False) -> None:
        with self._lock:
            now = time.time()
            stale = (now - self._last_built_ts) > 300.0
            if not force and self._ready and not stale:
                return
            if self._building and not force and self._active_build_gen == self._generation:
                return
            self._generation += 1
            build_gen = self._generation
            self._active_build_gen = build_gen
            self._building = True
            self._ready_event.clear()
        t = threading.Thread(
            target=self._build_worker,
            args=(build_gen,),
            name="alcheire-sub-index",
            daemon=True,
        )
        t.start()

    def _build_worker(self, build_gen: int) -> None:
        try:
            scan_data = self.library_service.scan()
            real_root = os.path.realpath(self.library_service.library_root)
            animes = scan_data.get("animes") if isinstance(scan_data, dict) else []
            with self._lock:
                if build_gen != self._generation:
                    return
                prev_entries = dict(self._entries)

            new_entries: Dict[str, Dict[str, Any]] = {}
            for anime in animes or []:
                if not isinstance(anime, dict) or anime.get("filesPurged"):
                    continue
                anime_id = str(anime.get("id") or "").strip()
                anime_title = str(anime.get("title") or anime_id).strip()
                poster_url = str(anime.get("coverImage") or "").strip()
                for ep in anime.get("episodes") or []:
                    if not isinstance(ep, dict) or ep.get("purged"):
                        continue
                    ep_id = str(ep.get("id") or "").strip()
                    ep_num = _parse_numeric_episode(str(ep.get("episodeNumber") or 1))
                    s_num = int(ep.get("seasonNumber") or 1)
                    for sub in ep.get("subtitles") or []:
                        sub_url = str(sub.get("url") or "")
                        qs = urllib.parse.parse_qs(urllib.parse.urlparse(sub_url).query)
                        rel_sub = qs.get("file", [""])[0]
                        if not rel_sub:
                            continue
                        cand = os.path.realpath(os.path.join(real_root, *rel_sub.split("/")))
                        if not (cand == real_root or cand.startswith(real_root + os.sep)) or not os.path.isfile(cand):
                            continue
                        try:
                            mtime = float(os.path.getmtime(cand))
                        except OSError:
                            continue
                        prev = prev_entries.get(cand)
                        if prev and prev.get("mtime") == mtime and prev.get("animeId") == anime_id and prev.get("episodeId") == ep_id:
                            new_entries[cand] = prev
                            continue
                        cues = _parse_subtitle_cues_for_search(cand)
                        new_entries[cand] = {
                            "mtime": mtime,
                            "animeId": anime_id,
                            "animeTitle": anime_title,
                            "posterUrl": poster_url,
                            "episodeId": ep_id,
                            "episodeNumber": ep_num,
                            "seasonNumber": s_num,
                            "lang": str(sub.get("lang") or "und"),
                            "label": str(sub.get("label") or "Altyazı"),
                            "cues": cues,
                        }

            with self._lock:
                if build_gen == self._generation:
                    self._entries = new_entries
                    self._indexed_files = len(new_entries)
                    self._last_built_ts = time.time()
                    self._ready = True
        except Exception as exc:
            sys.stderr.write(f"[WARN] Subtitle index build failed: {exc}\n")
        finally:
            with self._lock:
                if build_gen == self._active_build_gen:
                    self._building = False
                    self._ready_event.set()

    def search(self, query: str, anime_id: str = "", limit: int = 40, wait_timeout: float = 2.0) -> Dict[str, Any]:
        q_raw = str(query or "").strip()
        q_folded = _fold_subtitle_search_text(q_raw)
        if len(q_folded) < 2:
            return {"query": q_raw, "indexing": False, "indexedFiles": self._indexed_files, "results": []}

        self.ensure_index_async()
        with self._lock:
            is_ready = self._ready
        if not is_ready:
            self._ready_event.wait(timeout=max(0.0, float(wait_timeout)))

        with self._lock:
            is_ready_now = self._ready
            is_building_now = self._building
            indexed_files = self._indexed_files
            entries_snap = list(self._entries.values())

        if not entries_snap and is_building_now and not is_ready_now:
            return {"query": q_raw, "indexing": True, "indexedFiles": indexed_files, "results": []}

        aid_filter = str(anime_id or "").strip().lower()
        max_hits = max(1, min(80, int(limit or 40)))
        hits: List[Dict[str, Any]] = []
        seen_ep_buckets = set()

        for entry in entries_snap:
            if aid_filter and entry["animeId"].lower() != aid_filter:
                continue
            for start_sec, clean_txt, folded_txt in entry["cues"]:
                if q_folded not in folded_txt:
                    continue
                bucket = (entry["episodeId"], int(start_sec // 3))
                if bucket in seen_ep_buckets:
                    continue
                seen_ep_buckets.add(bucket)
                hits.append({
                    "animeId": entry["animeId"],
                    "animeTitle": entry["animeTitle"],
                    "posterUrl": entry["posterUrl"],
                    "episodeId": entry["episodeId"],
                    "episodeNumber": entry["episodeNumber"],
                    "seasonNumber": entry["seasonNumber"],
                    "startSec": start_sec,
                    "text": clean_txt,
                    "lang": entry["lang"],
                    "label": entry["label"],
                })
                if len(hits) >= max_hits:
                    break
            if len(hits) >= max_hits:
                break

        return {
            "query": q_raw,
            "indexing": bool(is_building_now and not is_ready_now),
            "indexedFiles": indexed_files,
            "results": hits,
        }


class MediaLibraryService:
    """
    Scans the media library using an optional SQLite index
    with dynamic filesystem fallback and reconciliation for complete offline resilience.
    """
    def __init__(self, library_root: str, db_path: str, posters_dir: str):
        self.library_root = os.path.abspath(library_root)
        self.db_path = os.path.abspath(db_path)
        self.posters_dir = os.path.abspath(posters_dir)
        self._cache: Optional[Dict[str, Any]] = None
        self._cache_time: float = 0.0
        self._cache_ttl: float = 15.0  # 15-second dynamic cache
        self._episodes_by_id: Dict[str, Dict[str, Any]] = {}
        self._health_snapshot: Dict[str, Any] = {"totalAnimes": 0, "totalEpisodes": 0}
        self._has_health_snapshot: bool = False
        self._scan_lock = threading.RLock()
        self._subtitle_index = SubtitleSearchIndex(self)

    def invalidate_cache(self) -> None:
        with self._scan_lock:
            self._cache = None
            self._cache_time = 0.0
            self._episodes_by_id = {}
            self._has_health_snapshot = False
        self._subtitle_index.invalidate()

    def search_subtitles(self, query: str, anime_id: str = "", limit: int = 40) -> Dict[str, Any]:
        return self._subtitle_index.search(query, anime_id=anime_id, limit=limit)

    def get_episode_by_id(self, ep_id: str) -> Optional[Dict[str, Any]]:
        """Resolves an episode dict by id, dbEpisodeId, or filename in O(1) time."""
        key = str(ep_id or "").strip()
        if not key:
            return None
        with self._scan_lock:
            self._scan_unlocked()
            return self._episodes_by_id.get(key)

    def scan(self, force_refresh: bool = False) -> Dict[str, Any]:
        with self._scan_lock:
            return self._scan_unlocked(force_refresh=force_refresh)

    @staticmethod
    def _build_descriptions(meta: Dict[str, Any]) -> Dict[str, str]:
        descs: Dict[str, str] = {}
        if isinstance(meta.get("descriptions"), dict):
            for lang_k in ("en", "tr", "de"):
                dv = str(meta["descriptions"].get(lang_k) or "").strip()
                if dv:
                    descs[lang_k] = dv
        elif meta.get("synopsis"):
            descs["tr"] = str(meta["synopsis"]).strip()
        return descs

    @staticmethod
    def _allocate_unique_slug(
        base_slug: str,
        folder_name: str,
        title_id: Optional[str],
        animes_by_slug: Dict[str, Dict[str, Any]],
    ) -> str:
        """Resolves an existing matching series slug or guarantees collision-free slug allocation."""
        if base_slug in animes_by_slug:
            existing = animes_by_slug[base_slug]
            if (
                (folder_name and existing.get("folderName", "").lower() == folder_name.lower())
                or (title_id and existing.get("titleId") == title_id)
            ):
                return base_slug
            suffix = hashlib.sha1((folder_name or base_slug).encode("utf-8")).hexdigest()[:6]
            candidate = f"{base_slug}-{suffix}"
            counter = 2
            while candidate in animes_by_slug:
                existing_cand = animes_by_slug[candidate]
                if folder_name and existing_cand.get("folderName", "").lower() == folder_name.lower():
                    return candidate
                candidate = f"{base_slug}-{suffix}-{counter}"
                counter += 1
            return candidate
        return base_slug

    @staticmethod
    def _format_episode_title(ep_num: Union[int, float], special_type: Optional[str]) -> str:
        if special_type == "ova":
            return f"OVA {ep_num}"
        if special_type == "special":
            return f"Özel Bölüm {ep_num}"
        if special_type == "movie":
            return f"Film {ep_num}" if ep_num != 1 else "Film"
        return f"Bölüm {ep_num}"

    def _collect_posters_cache(self) -> Tuple[Optional[Set[str]], Optional[Dict[str, str]], Optional[Dict[str, str]]]:
        """Scans posters_dir once per library scan into O(1) lookup structures."""
        if not os.path.isdir(self.posters_dir):
            return None, None, None
        files_exact: Set[str] = set()
        files_lower: Dict[str, str] = {}
        prefix_jpg: Dict[str, str] = {}
        try:
            with os.scandir(self.posters_dir) as it:
                names = []
                for entry in it:
                    try:
                        if entry.is_file(follow_symlinks=True):
                            names.append(entry.name)
                    except OSError:
                        continue
            names.sort()
            for name in names:
                files_exact.add(name)
                low = name.lower()
                files_lower.setdefault(low, name)
                if low.endswith(".jpg") and "_" in name:
                    tid_prefix = name.split("_", 1)[0]
                    if tid_prefix and tid_prefix != "title" and tid_prefix != "custom":
                        prefix_jpg.setdefault(tid_prefix, name)
        except OSError:
            pass
        return files_exact, files_lower, prefix_jpg

    def _scan_unlocked(self, force_refresh: bool = False) -> Dict[str, Any]:
        now = time.time()
        if not force_refresh and self._cache is not None and (now - self._cache_time < self._cache_ttl):
            return self._cache

        animes_by_id: Dict[str, Dict[str, Any]] = {}
        animes_by_slug: Dict[str, Dict[str, Any]] = {}
        all_episodes: List[Dict[str, Any]] = []
        existing_rel_paths: Set[str] = set()
        subs_by_dir: Dict[str, List[str]] = {}

        posters_exact, posters_lower, posters_prefix_jpg = self._collect_posters_cache()
        real_root = os.path.realpath(self.library_root)

        # 1. Primary Scan via SQLite DB (if available)
        if os.path.exists(self.db_path):
            try:
                conn = None
                try:
                    conn = sqlite3.connect(self.db_path)
                    cur = conn.cursor()
                    cur.execute(
                        "SELECT episode_id, anime_title, season_number, episode_number, "
                        "translator, poster_path, size_bytes, video_path "
                        "FROM episode_metadata ORDER BY episode_id"
                    )
                    rows = cur.fetchall()
                finally:
                    if conn is not None:
                        try:
                            conn.close()
                        except Exception:
                            pass

                for row in rows:
                    ep_id, anime_title, s_num, e_num, translator, poster_path, size_bytes, video_path = row

                    if not video_path or not os.path.exists(video_path):
                        continue

                    real_vp = os.path.realpath(video_path)
                    if not (real_vp == real_root or real_vp.startswith(real_root + os.sep)):
                        continue

                    # Filter incomplete downloads (.part, .tmp, etc.)
                    file_name = os.path.basename(real_vp)
                    lower_name = file_name.lower()
                    if any(lower_name.endswith(ext) for ext in INCOMPLETE_EXTENSIONS) or ".part" in lower_name:
                        continue

                    try:
                        rel_path = os.path.relpath(real_vp, real_root).replace("\\", "/")
                    except ValueError:
                        continue

                    title_id = ep_id.split("_")[0] if "_" in ep_id else "unknown"
                    meta = METADATA_REGISTRY.get(title_id, {})

                    season = int(s_num) if str(s_num).isdigit() else 1
                    episode = _parse_numeric_episode(str(e_num)) if e_num is not None else 1

                    top_folder = rel_path.split("/")[0] if "/" in rel_path else os.path.splitext(file_name)[0]
                    folder_name = meta.get("folderName", top_folder)
                    default_slug = _slugify(folder_name, fallback_seed=title_id)
                    raw_slug = meta.get("slug", default_slug)
                    slug = self._allocate_unique_slug(raw_slug, folder_name, title_id if title_id != "unknown" else None, animes_by_slug)

                    if slug not in animes_by_slug:
                        cover_image = self.resolve_poster_url(
                            title_id,
                            poster_path,
                            fallback_slug=slug,
                            _posters_files=posters_exact,
                            _posters_lower=posters_lower,
                            _posters_prefix_jpg=posters_prefix_jpg,
                        )
                        anime_entry = {
                            "id": slug,
                            "titleId": title_id,
                            "title": meta.get("title", anime_title),
                            "originalTitle": meta.get("originalTitle", anime_title),
                            "folderName": folder_name,
                            "coverImage": cover_image,
                            "genres": meta.get("genres", ["Anime"]),
                            "studio": meta.get("studio", ""),
                            "year": meta.get("year", 2020),
                            "rating": meta.get("rating", 8.0),
                            "status": "Completed",
                            "synopsis": meta.get("synopsis", f"{anime_title} serisi."),
                            "synopsisLang": "tr" if meta.get("synopsis") else "",
                            "descriptions": self._build_descriptions(meta),
                            "bannerTheme": meta.get("bannerTheme", "from-zinc-900 via-zinc-950 to-black"),
                            "totalEpisodes": 0,
                            "availableEpisodes": 0,
                            "episodes": [],
                        }
                        animes_by_slug[slug] = anime_entry
                        if title_id != "unknown":
                            animes_by_id[title_id] = anime_entry
                    else:
                        cover_image = animes_by_slug[slug]["coverImage"]

                    ep_poster = (
                        self.resolve_poster_url(
                            title_id,
                            poster_path,
                            fallback_slug=slug,
                            _posters_files=posters_exact,
                            _posters_lower=posters_lower,
                            _posters_prefix_jpg=posters_prefix_jpg,
                        )
                        if poster_path
                        else cover_image
                    )
                    stream_url = f"/api/stream?file={urllib.parse.quote(rel_path)}"
                    ep_entry = {
                        "id": f"{slug}-s{season:02d}e{_format_episode_code(episode)}",
                        "dbEpisodeId": ep_id,
                        "animeId": slug,
                        "titleId": title_id,
                        "episodeNumber": episode,
                        "seasonNumber": season,
                        "title": self._format_episode_title(episode, None),
                        "filename": file_name,
                        "relPath": rel_path,
                        "videoPath": video_path,
                        "sizeBytes": size_bytes,
                        "duration": 1372,
                        "streamUrl": stream_url,
                        "translator": translator or "Local",
                        "posterUrl": ep_poster,
                    }
                    animes_by_slug[slug]["episodes"].append(ep_entry)
                    all_episodes.append(ep_entry)
                    existing_rel_paths.add(rel_path.lower())
            except Exception as e:
                sys.stderr.write(f"[WARN] Error reading SQLite database: {e}. Falling back to disk scan.\n")

        # 2. Controlled Recursive Filesystem Scan (one-pass scandir per directory)
        if os.path.isdir(self.library_root):
            try:
                visited_inodes: Set[Tuple[int, int]] = set()
                visited_realpaths: Set[str] = {real_root}
                try:
                    st_root = os.stat(self.library_root, follow_symlinks=False)
                    if (st_root.st_dev, st_root.st_ino) != (0, 0):
                        visited_inodes.add((st_root.st_dev, st_root.st_ino))
                except OSError:
                    pass

                root_videos: List[Tuple[str, str, int]] = []
                root_sub_names: List[str] = []
                series_dirs: List[Tuple[str, str]] = []

                with os.scandir(self.library_root) as root_it:
                    for root_entry in root_it:
                        name = root_entry.name
                        if name.startswith((".", "_")):
                            continue
                        try:
                            if root_entry.is_symlink():
                                continue
                            if root_entry.is_dir(follow_symlinks=False):
                                if name.lower() in IGNORED_LIBRARY_DIRS:
                                    continue
                                real_sub = os.path.realpath(root_entry.path)
                                if not (real_sub == real_root or real_sub.startswith(real_root + os.sep)):
                                    continue
                                if real_sub in visited_realpaths:
                                    continue
                                st_sub = os.stat(root_entry.path, follow_symlinks=False)
                                dev_ino = (st_sub.st_dev, st_sub.st_ino)
                                if dev_ino != (0, 0):
                                    if dev_ino in visited_inodes:
                                        continue
                                    visited_inodes.add(dev_ino)
                                visited_realpaths.add(real_sub)
                                series_dirs.append((name, root_entry.path))
                            elif root_entry.is_file(follow_symlinks=False):
                                lower_fn = name.lower()
                                if lower_fn.endswith((".vtt", ".srt", ".ass")):
                                    root_sub_names.append(name)
                                elif not (any(lower_fn.endswith(ext) for ext in INCOMPLETE_EXTENSIONS) or ".part" in lower_fn):
                                    if lower_fn.endswith(tuple(ALLOWED_VIDEO_EXTS)):
                                        real_f = os.path.realpath(root_entry.path)
                                        if real_f == real_root or real_f.startswith(real_root + os.sep):
                                            size_b = root_entry.stat(follow_symlinks=False).st_size
                                            root_videos.append((name, root_entry.path, size_b))
                        except OSError:
                            continue

                subs_by_dir[real_root] = sorted(root_sub_names, key=str.lower)

                def _ensure_series_entry(folder_name: str, is_standalone: bool = False) -> Tuple[str, Optional[str]]:
                    tid = FOLDER_TO_TITLE_ID.get(folder_name.lower())
                    meta = METADATA_REGISTRY.get(tid, {}) if tid else {}
                    base_slug = meta.get("slug", _slugify(folder_name, fallback_seed=folder_name))
                    slug_res = self._allocate_unique_slug(base_slug, folder_name, tid, animes_by_slug)

                    if slug_res not in animes_by_slug:
                        matched = next(
                            (a for a in animes_by_slug.values() if a.get("folderName", "").lower() == folder_name.lower()),
                            None,
                        )
                        if matched:
                            slug_res = matched["id"]
                            tid = tid or matched.get("titleId")

                    if slug_res not in animes_by_slug:
                        cover_image = self.resolve_poster_url(
                            tid,
                            None,
                            fallback_slug=slug_res,
                            _posters_files=posters_exact,
                            _posters_lower=posters_lower,
                            _posters_prefix_jpg=posters_prefix_jpg,
                        )
                        anime_entry = {
                            "id": slug_res,
                            "titleId": tid or slug_res,
                            "title": meta.get("title", folder_name),
                            "originalTitle": meta.get("originalTitle", folder_name),
                            "folderName": folder_name,
                            "coverImage": cover_image,
                            "genres": meta.get("genres", ["Film"] if is_standalone else ["Anime"]),
                            "studio": meta.get("studio", ""),
                            "year": meta.get("year", 2020),
                            "rating": meta.get("rating", 8.0),
                            "status": "Completed",
                            "synopsis": meta.get("synopsis", f"{folder_name} serisi."),
                            "synopsisLang": "tr" if meta.get("synopsis") else "",
                            "descriptions": self._build_descriptions(meta),
                            "bannerTheme": meta.get("bannerTheme", "from-zinc-900 via-zinc-950 to-black"),
                            "totalEpisodes": 0,
                            "availableEpisodes": 0,
                            "episodes": [],
                        }
                        animes_by_slug[slug_res] = anime_entry
                        if tid:
                            animes_by_id[tid] = anime_entry
                    return slug_res, tid

                def _append_video_episode(
                    slug_res: str,
                    tid: Optional[str],
                    cur_dir: str,
                    fname: str,
                    file_path: str,
                    size_bytes: int,
                    rel_subfolders: List[str],
                    dir_sub_names: List[str],
                    standalone_movie: bool = False,
                ) -> None:
                    real_f = os.path.realpath(file_path)
                    try:
                        rel_path = os.path.relpath(real_f, real_root).replace("\\", "/")
                    except ValueError:
                        return
                    if rel_path.lower() in existing_rel_paths:
                        return

                    season, episode, special_type = _parse_episode_details(fname, rel_subfolders)
                    if standalone_movie and special_type is None:
                        special_type = "movie"
                    stream_url = f"/api/stream?file={urllib.parse.quote(rel_path)}"
                    db_ep_id = f"{tid}_{season}_{episode}" if tid else f"{slug_res}_{season}_{episode}"
                    series_cover = animes_by_slug[slug_res]["coverImage"]

                    ep_entry: Dict[str, Any] = {
                        "id": f"{slug_res}-s{season:02d}e{_format_episode_code(episode)}",
                        "dbEpisodeId": db_ep_id,
                        "animeId": slug_res,
                        "titleId": tid or slug_res,
                        "episodeNumber": episode,
                        "seasonNumber": season,
                        "title": self._format_episode_title(episode, special_type),
                        "filename": fname,
                        "relPath": rel_path,
                        "videoPath": file_path,
                        "sizeBytes": size_bytes,
                        "duration": 1372,
                        "streamUrl": stream_url,
                        "translator": "Local",
                        "posterUrl": series_cover,
                        "subtitles": _match_subtitles_in_dir(file_path, cur_dir, real_root, dir_sub_names),
                    }
                    if special_type:
                        ep_entry["episodeType"] = special_type
                        ep_entry["specialType"] = special_type
                    animes_by_slug[slug_res]["episodes"].append(ep_entry)
                    all_episodes.append(ep_entry)
                    existing_rel_paths.add(rel_path.lower())

                # 2a. Standalone video files directly under library_root
                for fname, file_path, size_bytes in sorted(root_videos, key=lambda x: x[0].lower()):
                    stem = os.path.splitext(fname)[0]
                    slug_res, tid = _ensure_series_entry(stem, is_standalone=True)
                    _append_video_episode(
                        slug_res,
                        tid,
                        self.library_root,
                        fname,
                        file_path,
                        size_bytes,
                        [],
                        subs_by_dir[real_root],
                        standalone_movie=True,
                    )

                # 2b. Recursive scan (max_depth=3) inside each top-level series directory
                max_depth = 3
                for series_name, series_dir_path in series_dirs:
                    slug_res, tid = _ensure_series_entry(series_name, is_standalone=False)
                    stack: List[Tuple[str, int, List[str]]] = [(series_dir_path, 0, [])]
                    while stack:
                        cur_dir, depth, rel_subfolders = stack.pop()
                        real_cur = os.path.realpath(cur_dir)
                        if not (real_cur == real_root or real_cur.startswith(real_root + os.sep)):
                            continue

                        dir_videos: List[Tuple[str, str, int]] = []
                        dir_subs: List[str] = []
                        child_dirs: List[Tuple[str, int, List[str]]] = []

                        try:
                            with os.scandir(cur_dir) as dir_it:
                                for d_entry in dir_it:
                                    d_name = d_entry.name
                                    if d_name.startswith((".", "_")):
                                        continue
                                    try:
                                        if d_entry.is_symlink():
                                            continue
                                        if d_entry.is_dir(follow_symlinks=False):
                                            if depth < max_depth and d_name.lower() not in IGNORED_LIBRARY_DIRS:
                                                real_child = os.path.realpath(d_entry.path)
                                                if not (real_child == real_root or real_child.startswith(real_root + os.sep)):
                                                    continue
                                                if real_child in visited_realpaths:
                                                    continue
                                                st_child = os.stat(d_entry.path, follow_symlinks=False)
                                                dev_ino = (st_child.st_dev, st_child.st_ino)
                                                if dev_ino != (0, 0):
                                                    if dev_ino in visited_inodes:
                                                        continue
                                                    visited_inodes.add(dev_ino)
                                                visited_realpaths.add(real_child)
                                                child_dirs.append((d_entry.path, depth + 1, rel_subfolders + [d_name]))
                                        elif d_entry.is_file(follow_symlinks=False):
                                            lower_fn = d_name.lower()
                                            if lower_fn.endswith((".vtt", ".srt", ".ass")):
                                                dir_subs.append(d_name)
                                            elif not (any(lower_fn.endswith(ext) for ext in INCOMPLETE_EXTENSIONS) or ".part" in lower_fn):
                                                if lower_fn.endswith(tuple(ALLOWED_VIDEO_EXTS)):
                                                    real_f = os.path.realpath(d_entry.path)
                                                    if real_f == real_root or real_f.startswith(real_root + os.sep):
                                                        size_b = d_entry.stat(follow_symlinks=False).st_size
                                                        dir_videos.append((d_name, d_entry.path, size_b))
                                    except OSError:
                                        continue
                        except OSError:
                            continue

                        dir_subs.sort(key=str.lower)
                        subs_by_dir[real_cur] = dir_subs

                        for fname, file_path, size_bytes in dir_videos:
                            _append_video_episode(
                                slug_res,
                                tid,
                                cur_dir,
                                fname,
                                file_path,
                                size_bytes,
                                rel_subfolders,
                                dir_subs,
                                standalone_movie=False,
                            )

                        for child_item in reversed(child_dirs):
                            stack.append(child_item)
            except Exception as e:
                sys.stderr.write(f"[WARN] Error scanning directory tree: {e}\n")

        # 3. Sort episodes naturally + attach subtitles (using cached directory listings) & custom metadata
        custom_overrides = load_custom_metadata()
        _enrich_cache_snap = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        _al_cache_snap = _read_json_dict(resolve_runtime_path("ANILIST_ACCOUNT_CACHE_PATH"), _anilist_account_cache_lock)
        library_list = []
        for slug, anime in animes_by_slug.items():
            for ep in anime["episodes"]:
                if "subtitles" not in ep:
                    vp = ep.get("videoPath", "")
                    if vp:
                        v_dir = os.path.dirname(vp)
                        real_v_dir = os.path.realpath(v_dir)
                        if real_v_dir not in subs_by_dir:
                            try:
                                subs_by_dir[real_v_dir] = sorted(
                                    (
                                        e.name
                                        for e in os.scandir(v_dir)
                                        if not e.is_symlink() and e.name.lower().endswith((".vtt", ".srt", ".ass"))
                                    ),
                                    key=str.lower,
                                )
                            except OSError:
                                subs_by_dir[real_v_dir] = []
                        ep["subtitles"] = _match_subtitles_in_dir(vp, v_dir, real_root, subs_by_dir[real_v_dir])
                    else:
                        ep["subtitles"] = []

            anime["episodes"].sort(key=lambda x: (
                x["seasonNumber"],
                0 if not x.get("specialType") else 1,
                float(x["episodeNumber"]),
                x.get("filename", ""),
            ))

            used_ep_ids: Set[str] = set()
            for ep in anime["episodes"]:
                base_ep_id = str(
                    ep.get("id") or f"{slug}-s{ep['seasonNumber']:02d}e{_format_episode_code(ep['episodeNumber'])}"
                )
                if base_ep_id in used_ep_ids:
                    suffix_idx = 2
                    cand_id = f"{base_ep_id}-{suffix_idx}"
                    while cand_id in used_ep_ids:
                        suffix_idx += 1
                        cand_id = f"{base_ep_id}-{suffix_idx}"
                    ep["id"] = cand_id
                used_ep_ids.add(ep["id"])

            disk_bytes = sum(ep.get("sizeBytes", 0) for ep in anime["episodes"] if not ep.get("purged"))
            anime["diskSizeBytes"] = disk_bytes
            anime["diskSizeMb"] = round(disk_bytes / (1024 * 1024), 1)

            enr_entry = (
                _enrich_cache_snap.get(slug)
                or (_enrich_cache_snap.get(str(anime.get("titleId") or "")) if anime.get("titleId") else None)
            )
            if isinstance(enr_entry, dict):
                if not isinstance(anime.get("descriptions"), dict):
                    anime["descriptions"] = {}
                enr_en_desc = str(enr_entry.get("description") or "").strip()
                if enr_en_desc and "en" not in anime["descriptions"]:
                    anime["descriptions"]["en"] = enr_en_desc
                if isinstance(enr_entry.get("descriptions"), dict):
                    for lang_k in ("en", "tr", "de"):
                        val = str(enr_entry["descriptions"].get(lang_k) or "").strip()
                        if val:
                            anime["descriptions"][lang_k] = val

            override = (
                custom_overrides.get(slug)
                or custom_overrides.get(str(anime.get("titleId", "")))
                or custom_overrides.get(anime.get("folderName", "").lower())
            )
            if isinstance(override, dict):
                for key in ("title", "originalTitle", "studio", "year", "rating", "genres", "synopsis", "synopsisLang", "coverImage", "anilistId"):
                    if key in override and override[key] not in (None, "", []):
                        anime[key] = override[key]
                if not isinstance(anime.get("descriptions"), dict):
                    anime["descriptions"] = {}
                if isinstance(override.get("descriptions"), dict):
                    for lang_k in ("en", "tr", "de"):
                        val = str(override["descriptions"].get(lang_k) or "").strip()
                        if val:
                            anime["descriptions"][lang_k] = val
                ov_syn = str(override.get("synopsis") or "").strip()
                ov_lang = str(override.get("synopsisLang") or "").strip().lower()
                if ov_syn and ov_lang in ("en", "tr", "de"):
                    anime["descriptions"][ov_lang] = ov_syn

            if len(anime["episodes"]) == 0 and isinstance(override, dict) and override.get("filesPurged"):
                anime["filesPurged"] = True
                anime["availableEpisodes"] = 0
                archived_total = int(override.get("archivedTotalEpisodes") or 24)
                archived_eps = override.get("archivedEpisodes")
                if isinstance(archived_eps, list) and len(archived_eps) > 0:
                    anime["episodes"] = [
                        {
                            **ep,
                            "animeId": slug,
                            "purged": True,
                            "streamUrl": "",
                            "sizeBytes": 0,
                            "subtitles": [],
                        }
                        for ep in archived_eps
                    ]
                else:
                    anime["episodes"] = [
                        {
                            "id": f"{slug}-s01e{ep_num:02d}",
                            "dbEpisodeId": f"{anime.get('titleId', slug)}_1_{ep_num}",
                            "animeId": slug,
                            "titleId": anime.get("titleId", slug),
                            "episodeNumber": ep_num,
                            "seasonNumber": 1,
                            "title": f"Bölüm {ep_num}",
                            "filename": "",
                            "videoPath": "",
                            "duration": 1372,
                            "streamUrl": "",
                            "sizeBytes": 0,
                            "purged": True,
                            "translator": "Arşiv",
                            "posterUrl": anime["coverImage"],
                            "subtitles": [],
                        }
                        for ep_num in range(1, archived_total + 1)
                    ]
                anime["totalEpisodes"] = max(archived_total, len(anime["episodes"]))
            else:
                anime["filesPurged"] = False
                anime["totalEpisodes"] = len(anime["episodes"])
                anime["availableEpisodes"] = len(anime["episodes"])

            if isinstance(override, dict):
                ep_prefix = str(override.get("episodePrefix") or "").strip()
                if ep_prefix:
                    anime["episodePrefix"] = ep_prefix
                    for ep in anime["episodes"]:
                        ep["title"] = f"{ep_prefix} {ep['episodeNumber']}"

            if not anime.get("filesPurged"):
                expected_map, cached_sequels = self._lookup_cached_expected_and_sequels(anime, _enrich_cache_snap, _al_cache_snap)
                miss_info = self.compute_season_missing_episodes(
                    anime.get("episodes") or [],
                    expected_by_season=expected_map,
                    missing_sequels=cached_sequels,
                )
                anime["missing_episodes"] = miss_info["missing_episodes"]
                anime["missing_episodes_list"] = miss_info["missing_episodes_list"]
                anime["expected_episodes"] = miss_info["expected_episodes"]
                anime["missing_sequels"] = miss_info["missing_sequels"]
            else:
                anime["missing_episodes"] = {}
                anime["missing_episodes_list"] = []
                anime["expected_episodes"] = {}
                anime["missing_sequels"] = []

            library_list.append(anime)

        # Sort anime list alphabetically by title
        library_list.sort(key=lambda x: x["title"].lower())

        # Build O(1) episode lookup dict (priority: id > dbEpisodeId > filename)
        episodes_by_id: Dict[str, Dict[str, Any]] = {}
        for anime in library_list:
            for ep in anime.get("episodes") or []:
                eid = ep.get("id")
                if eid:
                    episodes_by_id.setdefault(str(eid), ep)
        for anime in library_list:
            for ep in anime.get("episodes") or []:
                db_id = ep.get("dbEpisodeId")
                if db_id:
                    episodes_by_id.setdefault(str(db_id), ep)
        for anime in library_list:
            for ep in anime.get("episodes") or []:
                fname = ep.get("filename")
                if fname:
                    episodes_by_id.setdefault(str(fname), ep)

        self._episodes_by_id = episodes_by_id
        self._cache = {
            "animes": library_list,
            "animes_by_slug": animes_by_slug,
            "animes_by_id": animes_by_id,
            "totalAnimes": len(library_list),
            "totalEpisodes": len(all_episodes),
        }
        self._health_snapshot = {
            "totalAnimes": len(library_list),
            "totalEpisodes": len(all_episodes),
        }
        self._has_health_snapshot = True
        self._cache_time = time.time()
        return self._cache

    def resolve_poster_url(
        self,
        title_id: Optional[str],
        db_poster_path: Optional[str],
        fallback_slug: Optional[str] = None,
        _posters_files: Optional[Set[str]] = None,
        _posters_lower: Optional[Dict[str, str]] = None,
        _posters_prefix_jpg: Optional[Dict[str, str]] = None,
    ) -> str:
        """Finds the best matching poster on disk or provides dynamic SVG fallback."""
        if db_poster_path and os.path.exists(db_poster_path):
            filename = os.path.basename(db_poster_path)
            return f"/api/posters/{filename}"

        use_cache = _posters_files is not None
        has_posters_dir = use_cache or os.path.exists(self.posters_dir)

        if title_id and has_posters_dir:
            t_file = f"title_{title_id}.jpg"
            if use_cache:
                if t_file in _posters_files:
                    return f"/api/posters/{t_file}"
                if _posters_lower and t_file.lower() in _posters_lower:
                    return f"/api/posters/{_posters_lower[t_file.lower()]}"
            elif os.path.exists(os.path.join(self.posters_dir, t_file)):
                return f"/api/posters/{t_file}"

            for ep in (1, 8):
                ep_file = f"{title_id}_1_{ep}.jpg"
                if use_cache:
                    if ep_file in _posters_files:
                        return f"/api/posters/{ep_file}"
                    if _posters_lower and ep_file.lower() in _posters_lower:
                        return f"/api/posters/{_posters_lower[ep_file.lower()]}"
                elif os.path.exists(os.path.join(self.posters_dir, ep_file)):
                    return f"/api/posters/{ep_file}"

            if use_cache:
                if _posters_prefix_jpg and str(title_id) in _posters_prefix_jpg:
                    return f"/api/posters/{_posters_prefix_jpg[str(title_id)]}"
            else:
                try:
                    for f in os.listdir(self.posters_dir):
                        if f.startswith(f"{title_id}_") and f.lower().endswith(".jpg"):
                            return f"/api/posters/{f}"
                except OSError:
                    pass

        slug = METADATA_REGISTRY.get(title_id, {}).get("slug", fallback_slug or title_id or "default")
        safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(slug or "").strip().lower()).strip("-")
        if safe_slug and has_posters_dir:
            for ext in (".jpg", ".jpeg", ".png", ".webp"):
                slug_file = f"{safe_slug}{ext}"
                if use_cache:
                    if slug_file in _posters_files:
                        return f"/api/posters/{slug_file}"
                    if _posters_lower and slug_file.lower() in _posters_lower:
                        return f"/api/posters/{_posters_lower[slug_file.lower()]}"
                elif os.path.exists(os.path.join(self.posters_dir, slug_file)):
                    return f"/api/posters/{slug_file}"
            safe_custom_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(slug or "")).strip("_")
            if safe_custom_slug:
                custom_file = f"custom_{safe_custom_slug}.jpg"
                if use_cache:
                    if custom_file in _posters_files:
                        return f"/api/posters/{custom_file}"
                    if _posters_lower and custom_file.lower() in _posters_lower:
                        return f"/api/posters/{_posters_lower[custom_file.lower()]}"
                elif os.path.exists(os.path.join(self.posters_dir, custom_file)):
                    return f"/api/posters/{custom_file}"

        return f"/api/posters/{slug}.svg"

    def get_anime(self, identifier: str) -> Optional[Dict[str, Any]]:
        """Look up anime by slug, Title ID, or folder name."""
        data = self.scan()
        ident_lower = identifier.lower().strip()

        if ident_lower in data["animes_by_slug"]:
            return data["animes_by_slug"][ident_lower]

        if ident_lower in data["animes_by_id"]:
            return data["animes_by_id"][ident_lower]

        if ident_lower in SLUG_TO_TITLE_ID:
            tid = SLUG_TO_TITLE_ID[ident_lower]
            if tid in data["animes_by_id"]:
                return data["animes_by_id"][tid]

        for anime in data["animes"]:
            if (anime["title"].lower() == ident_lower or
                anime["folderName"].lower() == ident_lower or
                anime["id"].lower() == ident_lower):
                return anime

        return None

    @staticmethod
    def compute_season_missing_episodes(
        episodes: List[Dict[str, Any]],
        expected_by_season: Optional[Dict[int, int]] = None,
        missing_sequels: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """
        Pure offline-safe gap detector for a series' episode list.
        Computes per-season internal gaps (1..max_local) plus trailing missing episodes
        whenever expected_by_season[s] > max_local, skipping special/interim episodes and
        capping anomaly gaps at <= 200 per season.
        """
        by_season: Dict[int, Set[int]] = {}
        for ep in episodes or []:
            if not isinstance(ep, dict) or ep.get("purged"):
                continue
            sp_type = str(ep.get("specialType") or ep.get("episodeType") or "").strip().lower()
            if sp_type in ("ova", "special", "movie"):
                continue
            try:
                s_num = max(1, int(ep.get("seasonNumber") or ep.get("season") or 1))
                e_raw = ep.get("episodeNumber")
                if e_raw is None:
                    e_raw = ep.get("episode")
                if e_raw is None:
                    continue
                e_val = float(e_raw)
            except (TypeError, ValueError):
                continue
            if e_val > 0 and e_val.is_integer():
                by_season.setdefault(s_num, set()).add(int(e_val))

        exp_norm: Dict[int, int] = {}
        if isinstance(expected_by_season, dict):
            for sk, ev in expected_by_season.items():
                try:
                    si = int(sk)
                    ei = int(ev)
                    if si >= 1 and ei > 0:
                        exp_norm[si] = ei
                except (TypeError, ValueError):
                    continue

        missing_by_season: Dict[str, List[int]] = {}
        missing_flat: List[Dict[str, int]] = []
        expected_out: Dict[str, Optional[int]] = {}

        max_gap_cap = 200
        all_seasons = sorted(set(by_season.keys()) | set(exp_norm.keys()))
        for s_num in all_seasons:
            present = by_season.get(s_num, set())
            max_local = max(present) if present else 0
            exp_total = exp_norm.get(s_num)
            if exp_total and exp_total > max_local and (present or s_num == 1):
                upper = exp_total
            else:
                upper = max_local
            expected_out[str(s_num)] = exp_total if exp_total else (max_local if max_local > 0 else None)
            if upper > 0:
                gaps: List[int] = []
                for n in range(1, upper + 1):
                    if n not in present:
                        gaps.append(n)
                        if len(gaps) >= max_gap_cap:
                            break
                if gaps:
                    missing_by_season[str(s_num)] = gaps
                    for n in gaps:
                        missing_flat.append({"seasonNumber": s_num, "episodeNumber": n})

        clean_sequels: List[str] = []
        if isinstance(missing_sequels, list):
            seen_sq = set()
            for sq in missing_sequels:
                s_val = str(sq or "").strip()
                if s_val and s_val.lower() not in seen_sq:
                    seen_sq.add(s_val.lower())
                    clean_sequels.append(s_val)

        return {
            "missing_episodes": missing_by_season,
            "missing_episodes_list": missing_flat,
            "expected_episodes": expected_out,
            "missing_sequels": clean_sequels,
        }

    @staticmethod
    def _lookup_cached_expected_and_sequels(
        anime: Dict[str, Any],
        enrich_all: Optional[Dict[str, Any]],
        al_cache: Optional[Dict[str, Any]],
    ) -> Tuple[Dict[int, int], List[str]]:
        """Non-blocking offline lookup of multi-season expected episode counts & missing sequels from local caches."""
        expected_map: Dict[int, int] = {}
        missing_sequels: List[str] = []
        slug = str(anime.get("id") or anime.get("slug") or "").strip()
        tid = str(anime.get("titleId") or "").strip()
        title_low = re.sub(r"[^a-z0-9]+", "", str(anime.get("title") or "").lower())

        local_seasons = sorted({
            max(1, int(ep.get("seasonNumber") or 1))
            for ep in (anime.get("episodes") or [])
            if isinstance(ep, dict) and not ep.get("purged")
        })

        def _merge_expected_by_season(raw_map: Any) -> None:
            if not isinstance(raw_map, dict):
                return
            for sk, ev in raw_map.items():
                try:
                    si = int(sk)
                    ei = int(ev)
                    if si >= 1 and ei > 0 and si not in expected_map:
                        expected_map[si] = ei
                except (TypeError, ValueError):
                    continue

        enr = None
        if isinstance(enrich_all, dict):
            enr = enrich_all.get(slug) or (enrich_all.get(tid) if tid else None)
        if isinstance(enr, dict):
            _merge_expected_by_season(enr.get("expectedBySeason"))
            al_eps = enr.get("episodes") or enr.get("totalEpisodes")
            try:
                al_eps_i = int(al_eps) if al_eps else 0
            except (TypeError, ValueError):
                al_eps_i = 0
            if al_eps_i > 0 and 1 not in expected_map:
                expected_map[1] = al_eps_i

            if len(local_seasons) > 1 and isinstance(enr.get("sequels"), list):
                seq_entries = [
                    sq for sq in enr["sequels"]
                    if isinstance(sq, dict)
                    and str(sq.get("relationType") or "").upper() == "SEQUEL"
                    and _detect_special_type(str(sq.get("title") or "")) is None
                ]
                unmapped_seq_eps: List[int] = []
                for sq in seq_entries:
                    try:
                        sq_eps = int(sq.get("episodes") or 0)
                    except (TypeError, ValueError):
                        sq_eps = 0
                    if sq_eps <= 0:
                        continue
                    sq_title = str(sq.get("title") or sq.get("romajiTitle") or "")
                    matched_s: Optional[int] = None
                    for s_pat in _FOLDER_SEASON_PATTERNS:
                        sm = s_pat.search(sq_title)
                        if sm:
                            try:
                                matched_s = int(sm.group("season"))
                            except (TypeError, ValueError):
                                matched_s = None
                            break
                    if matched_s and matched_s >= 2 and matched_s not in expected_map:
                        expected_map[matched_s] = sq_eps
                    else:
                        unmapped_seq_eps.append(sq_eps)

                remaining_seasons = [s for s in local_seasons if s >= 2 and s not in expected_map]
                for s_num, sq_eps in zip(remaining_seasons, unmapped_seq_eps):
                    expected_map[s_num] = sq_eps

            if isinstance(enr.get("missingSequels"), list):
                for sq in enr["missingSequels"]:
                    s = str(sq or "").strip()
                    if s:
                        missing_sequels.append(s)

        if isinstance(al_cache, dict):
            id_map = al_cache.get("localAniListIdMap") if isinstance(al_cache.get("localAniListIdMap"), dict) else {}
            mapped_al_id = id_map.get(slug) or (id_map.get(tid) if tid else None)
            entries = al_cache.get("allEntries") if isinstance(al_cache.get("allEntries"), list) else []
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                matched = False
                if mapped_al_id and str(entry.get("anilistId") or entry.get("mediaId") or "") == str(mapped_al_id):
                    matched = True
                elif title_low:
                    et = re.sub(r"[^a-z0-9]+", "", str(entry.get("title") or "").lower())
                    if et and et == title_low:
                        matched = True
                if matched:
                    _merge_expected_by_season(entry.get("expectedBySeason"))
                    try:
                        tot = int(entry.get("totalEpisodes") or entry.get("episodes") or 0)
                    except (TypeError, ValueError):
                        tot = 0
                    if tot > 0 and 1 not in expected_map:
                        expected_map[1] = tot
                    break

        return expected_map, missing_sequels


def generate_svg_poster(title: str, studio: str = "Alcheire") -> str:
    """Generates an elegant, minimalist dark SVG poster with clean typography."""
    words = [w for w in title.split() if w]
    initials = "".join(w[0].upper() for w in words[:3]) if words else "ASH"
    escaped_initials = html.escape(initials, quote=True)
    escaped_title = html.escape(title, quote=True)
    escaped_studio = html.escape(studio, quote=True)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="100%" height="100%">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#18181b"/>
      <stop offset="50%" stop-color="#09090b"/>
      <stop offset="100%" stop-color="#030712"/>
    </linearGradient>
    <radialGradient id="centerGlow" cx="50%" cy="35%" r="55%">
      <stop offset="0%" stop-color="#e4e4e7" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bgGrad)"/>
  <rect width="400" height="600" fill="url(#centerGlow)"/>
  <rect x="20" y="20" width="360" height="560" rx="16" fill="none" stroke="#27272a" stroke-width="1.5" stroke-dasharray="4 4"/>
  <circle cx="200" cy="240" r="64" fill="#18181b" stroke="#3f3f46" stroke-width="2"/>
  <text x="200" y="254" text-anchor="middle" fill="#f4f4f5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="34" font-weight="700" letter-spacing="1">{escaped_initials}</text>
  <text x="200" y="356" text-anchor="middle" fill="#f8fafc" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="20" font-weight="700">{escaped_title}</text>
  <text x="200" y="388" text-anchor="middle" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="14" font-weight="500">{escaped_studio}</text>
  <rect x="135" y="420" width="130" height="26" rx="13" fill="#27272a"/>
  <text x="200" y="437" text-anchor="middle" fill="#cbd5e1" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="11" font-weight="600" letter-spacing="1">ALCHEIRE</text>
</svg>"""
