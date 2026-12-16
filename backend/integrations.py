"""External integrations: AniList GraphQL, AniSkip, AnimeNews RSS, and Google Gemini AI."""

import os
import re
import html
import json
import math
import time
import base64
import random
import hashlib
import logging
import threading
import email.utils
import urllib.parse
import urllib.request
import urllib.error
import xml.etree.ElementTree as ET
from typing import Dict, List, Optional, Any, Set, Tuple
from backend.config import (
    AI_EXCLUDED_MODEL_TOKENS,
    DEFAULT_LIBRARY_ROOT,
    MAX_POSTER_DOWNLOAD_BYTES,
    SERVER_VERSION,
    _anilist_account_cache_lock,
    _aniskip_cache_lock,
    _enrich_cache_lock,
    _is_ep_completed,
    _is_supported_gemini_model,
    _news_cache_lock,
    _read_json_dict,
    _sanitize_watchlist_url,
    _screenshots_lock,
    _write_json_atomic,
    load_ai_config,
    load_user_state,
    resolve_runtime_path,
    safe_os_replace,
)
from backend.library import MediaLibraryService, convert_ass_to_vtt, discover_episode_subtitles
from backend.security import _is_valid_image_bytes, _validate_public_http_url, safe_urlopen

logger = logging.getLogger(__name__)


def _read_bounded(resp: Any, max_bytes: int, label: str = "response") -> bytes:
    """Reads up to max_bytes from an HTTP response, raising ValueError if exceeded."""
    try:
        data = resp.read(max_bytes + 1)
    except TypeError:
        data = resp.read()
    if len(data) > max_bytes:
        raise ValueError(f"{label} exceeded maximum allowed size ({max_bytes} bytes)")
    return data


def _parse_retry_after_seconds(headers: Any, default: float = 1.0) -> float:
    """Parses Retry-After header (seconds or HTTP date) and clamps to a safe bounded delay."""
    if headers is None:
        return default
    try:
        raw = str(headers.get("Retry-After") or "").strip()
    except Exception:
        raw = ""
    if not raw:
        return default
    try:
        return max(0.1, min(5.0, float(raw)))
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(raw)
        delta = dt.timestamp() - time.time()
        return max(0.1, min(5.0, delta))
    except Exception:
        return default


def _urlopen_with_429_retry(
    req: Any,
    timeout: float = 12,
    field_name: str = "URL",
    max_retries: int = 2,
) -> Any:
    """Opens URL via safe_urlopen, retrying HTTP 429 with clamped Retry-After + jitter."""
    attempt = 0
    while True:
        try:
            return safe_urlopen(req, timeout=timeout, field_name=field_name)
        except urllib.error.HTTPError as exc:
            if int(getattr(exc, "code", 0) or 0) == 429 and attempt < max_retries:
                base_wait = _parse_retry_after_seconds(getattr(exc, "headers", None), default=0.4 * (2 ** attempt))
                delay = min(5.0, base_wait) + random.uniform(0.05, 0.2)
                logger.warning("HTTP 429 on %s; retrying in %.2fs (attempt %d/%d)", field_name, delay, attempt + 1, max_retries)
                time.sleep(delay)
                attempt += 1
                continue
            raise

class _AniListHTTPError(RuntimeError):
    """Sanitized AniList GraphQL HTTP error (never embeds OAuth tokens)."""
    def __init__(self, status: int, message: str, retry_after: float = 0.0):
        super().__init__(message)
        self.status = int(status)
        self.message = str(message)
        self.retry_after = float(retry_after or 0.0)


class AniListService:
    """Bi-directional AniList GraphQL integration (Public/Token read, cache, & Token write-back)."""
    ENDPOINT = "https://graphql.anilist.co"
    _search_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
    _search_cache_lock = threading.Lock()
    _detail_enrich_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
    _detail_enrich_lock = threading.Lock()
    _poster_fetch_lock = threading.Lock()
    _poster_attempted: Dict[Tuple[str, str], float] = {}
    _poster_queue: List[Tuple[Dict[str, Any], Any]] = []
    _poster_queued_keys: Set[Tuple[str, str]] = set()
    _poster_worker_running: bool = False

    @staticmethod
    def _clean_anilist_description(raw_desc: Any) -> str:
        s = str(raw_desc or "")
        s = re.sub(r"<br\s*/?>", "\n", s, flags=re.IGNORECASE)
        s = re.sub(r"<[^>]+>", "", s)
        s = html.unescape(s)
        s = re.sub(r"[ \t]+\n", "\n", s)
        return re.sub(r"\n{3,}", "\n\n", s).strip()

    @classmethod
    def _download_poster_to_disk(cls, poster_url: str, slug: str, posters_dir: str) -> Optional[str]:
        safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(slug or "").strip().lower()).strip("-")
        if not poster_url or not safe_slug or not posters_dir:
            return None
        try:
            safe_url = _validate_public_http_url(str(poster_url).strip(), "posterUrl")
            req = urllib.request.Request(
                safe_url,
                headers={"User-Agent": f"Alcheire/{SERVER_VERSION} (+http://127.0.0.1:5000)"},
            )
            with safe_urlopen(req, timeout=12, field_name="posterUrl") as resp:
                img_bytes = _read_bounded(resp, MAX_POSTER_DOWNLOAD_BYTES, "poster image")
            if not _is_valid_image_bytes(img_bytes):
                return None
            os.makedirs(posters_dir, exist_ok=True)
            dest_path = os.path.join(posters_dir, f"{safe_slug}.jpg")
            tmp_path = f"{dest_path}.tmp.{os.getpid()}.{threading.get_ident()}"
            try:
                with open(tmp_path, "wb") as fh:
                    fh.write(img_bytes)
                safe_os_replace(tmp_path, dest_path)
                return f"/api/posters/{safe_slug}.jpg"
            finally:
                if os.path.exists(tmp_path):
                    try:
                        os.unlink(tmp_path)
                    except OSError:
                        pass
        except Exception as exc:
            logger.debug("Poster download failed for %s: %s", safe_slug, exc)
            return None

    @staticmethod
    def _build_anilist_search_variants(title: str, original_title: str = "") -> List[str]:
        """Builds clean fallback search variants (colon/hyphen normalization & simplified forms) for movies/OVAs."""
        candidates: List[str] = []
        seen: Set[str] = set()

        def _add(val: str) -> None:
            cleaned = re.sub(r"\s+", " ", str(val or "").strip())
            if len(cleaned) < 2:
                return
            key = cleaned.lower()
            if key not in seen:
                seen.add(key)
                candidates.append(cleaned)

        for raw in (title, original_title):
            base = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", str(raw or "")).strip()
            base = re.sub(r"\s+", " ", base)
            if not base:
                continue
            _add(base)

            # Join split compound Japanese syllables before -hen/-arc/hyphenated suffixes (e.g. "Mugen Jou-hen" -> "Mugenjou-hen")
            joined = re.sub(
                r"\b([A-Za-z]{2,})\s+([A-Za-z]{2,}-[A-Za-z]+)\b",
                lambda m: f"{m.group(1)}{m.group(2).lower()}",
                base,
            )
            _add(joined)

            # Extract subtitle segment after ':' / ' - ' / ' – ' for movies & sequel arcs
            for sep_pat in (r":\s+", r"\s+[-–—]\s+"):
                parts = re.split(sep_pat, base, maxsplit=1)
                if len(parts) == 2:
                    sub = parts[1].strip()
                    sub_joined = re.sub(
                        r"\b([A-Za-z]{2,})\s+([A-Za-z]{2,}-[A-Za-z]+)\b",
                        lambda m: f"{m.group(1)}{m.group(2).lower()}",
                        sub,
                    )
                    _add(sub_joined)
                    _add(sub)
                    _add(re.sub(r"[-–—]+", " ", sub_joined))

            # Punctuation-stripped normalization (preserve original & joined forms)
            for form in (joined, base):
                no_punct = re.sub(r"[:\-–—_]+", " ", form)
                _add(no_punct)
                words = [w for w in no_punct.split() if w]
                if len(words) >= 4:
                    _add(" ".join(words[:-1]))
                    if len(words) >= 5:
                        _add(" ".join(words[:-2]))

        return candidates[:6]

    @classmethod
    def clear_poster_negative_cache(cls, slug: str = "") -> None:
        """Clears poster attempt/negative cache entries for a specific slug or all series."""
        norm_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(slug or "").strip().lower()).strip("-")
        with cls._poster_fetch_lock:
            if not norm_slug:
                cls._poster_attempted.clear()
            else:
                for k in list(cls._poster_attempted.keys()):
                    if k[1] == norm_slug:
                        cls._poster_attempted.pop(k, None)

    @classmethod
    def fetch_and_cache_poster(cls, anime: Dict[str, Any], posters_dir: str) -> Optional[str]:
        """Fetches missing poster artwork (TV/Movie/OVA/ONA) from public AniList GraphQL and caches `<slug>.jpg`."""
        safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(anime.get("id") or "").strip().lower()).strip("-")
        if not safe_slug or not posters_dir:
            return None
        dest_path = os.path.join(posters_dir, f"{safe_slug}.jpg")
        if os.path.isfile(dest_path):
            cls.clear_poster_negative_cache(safe_slug)
            return f"/api/posters/{safe_slug}.jpg"
        search_title = str(anime.get("title") or anime.get("folderName") or "").strip()
        orig_title = str(anime.get("originalTitle") or "").strip()
        enr = cls.fetch_title_enrichment(
            title=search_title,
            original_title=orig_title,
            anilist_id=anime.get("anilistId"),
        )
        poster_url = str(enr.get("poster") or "").strip() if isinstance(enr, dict) else ""
        if not poster_url:
            return None
        cached = cls._download_poster_to_disk(poster_url, safe_slug, posters_dir)
        if cached:
            cls.clear_poster_negative_cache(safe_slug)
        return cached

    @classmethod
    def _poster_worker_loop(cls) -> None:
        while True:
            with cls._poster_fetch_lock:
                if not cls._poster_queue:
                    cls._poster_worker_running = False
                    return
                anime_stub, library_service = cls._poster_queue.pop(0)
                posters_dir = os.path.abspath(str(getattr(library_service, "posters_dir", "") or ""))
                slug = str(anime_stub.get("id") or "").strip().lower()
                key = (posters_dir, slug)
                cls._poster_queued_keys.discard(key)
                cls._poster_attempted[key] = time.time()

            try:
                cached_url = cls.fetch_and_cache_poster(anime_stub, posters_dir)
                if cached_url:
                    with cls._poster_fetch_lock:
                        cls._poster_attempted.pop(key, None)
                    if hasattr(library_service, "invalidate_cache"):
                        library_service.invalidate_cache()
            except Exception:
                pass
            time.sleep(0.6)

    @classmethod
    def enqueue_missing_posters(cls, library_service: Any, animes: List[Dict[str, Any]]) -> int:
        """Queues background AniList cover downloads for series currently using `.svg` fallbacks."""
        if os.environ.get("ALCHEIRE_DISABLE_AUTO_POSTERS") == "1" or getattr(library_service, "disable_auto_posters", False):
            return 0
        posters_dir_raw = str(getattr(library_service, "posters_dir", "") or "").strip()
        if not posters_dir_raw:
            return 0
        posters_dir = os.path.abspath(posters_dir_raw)
        now = time.time()
        added = 0
        with cls._poster_fetch_lock:
            for anime in animes or []:
                if not isinstance(anime, dict):
                    continue
                if not str(anime.get("coverImage") or "").endswith(".svg"):
                    continue
                slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(anime.get("id") or "").strip().lower()).strip("-")
                if not slug:
                    continue
                key = (posters_dir, slug)
                last_try = cls._poster_attempted.get(key)
                if last_try is not None and (now - last_try) < 86400.0:
                    continue
                if key in cls._poster_queued_keys:
                    continue
                if os.path.isfile(os.path.join(posters_dir, f"{slug}.jpg")):
                    cls._poster_attempted[key] = now
                    continue
                cls._poster_queued_keys.add(key)
                cls._poster_queue.append((
                    {
                        "id": slug,
                        "title": anime.get("title") or anime.get("folderName") or slug,
                        "originalTitle": anime.get("originalTitle") or "",
                        "anilistId": anime.get("anilistId"),
                    },
                    library_service,
                ))
                added += 1
            if cls._poster_queue and not cls._poster_worker_running:
                cls._poster_worker_running = True
                threading.Thread(target=cls._poster_worker_loop, daemon=True, name="alcheire-auto-poster").start()
        return added

    @classmethod
    def search_anime(cls, query_text: str, limit: int = 8) -> List[Dict[str, Any]]:
        """Live AniList GraphQL anime search returning posters, genres, episode counts & metadata."""
        q = str(query_text or "").strip()
        if len(q) < 2:
            return []
        per_page = max(1, min(15, int(limit or 8)))
        cache_key = f"{q.lower()}|{per_page}"
        now = time.time()
        with cls._search_cache_lock:
            cached = cls._search_cache.get(cache_key)
            if cached and (now - cached[0]) < 300:
                return cached[1]

        gql = """
        query ($search: String, $perPage: Int) {
          Page(page: 1, perPage: $perPage) {
            media(search: $search, type: ANIME, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
              id
              episodes
              seasonYear
              averageScore
              format
              status
              isAdult
              genres
              title { romaji english native }
              coverImage { large medium }
            }
          }
        }"""
        res = cls._graphql(gql, {"search": q, "perPage": per_page})
        media_list = ((res.get("data") or {}).get("Page") or {}).get("media") or []
        results: List[Dict[str, Any]] = []
        for m in media_list:
            if not isinstance(m, dict) or m.get("isAdult"):
                continue
            t_obj = m.get("title") or {}
            romaji = str(t_obj.get("romaji") or "").strip()
            english = str(t_obj.get("english") or "").strip()
            native = str(t_obj.get("native") or "").strip()
            title = romaji or english or native
            if not title:
                continue
            cover_obj = m.get("coverImage") or {}
            cover = _sanitize_watchlist_url(cover_obj.get("large") or cover_obj.get("medium") or "")
            avg_score = m.get("averageScore")
            score_10 = round(float(avg_score) / 10.0, 1) if avg_score else None
            results.append({
                "anilistId": m.get("id"),
                "title": title,
                "englishTitle": english,
                "nativeTitle": native,
                "coverImage": cover,
                "genres": [str(g) for g in (m.get("genres") or []) if g][:6],
                "totalEpisodes": m.get("episodes"),
                "year": m.get("seasonYear"),
                "score": score_10,
                "format": str(m.get("format") or ""),
                "status": str(m.get("status") or ""),
            })

        with cls._search_cache_lock:
            if len(cls._search_cache) >= 100:
                oldest_key = min(cls._search_cache.items(), key=lambda kv: kv[1][0])[0]
                cls._search_cache.pop(oldest_key, None)
            cls._search_cache[cache_key] = (now, results)
        return results

    @classmethod
    def _graphql(cls, query: str, variables: Dict[str, Any], token: Optional[str] = None) -> Dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": f"Alcheire/{SERVER_VERSION}",
        }
        if token:
            headers["Authorization"] = f"Bearer {token.strip()}"
        body = json.dumps({"query": query, "variables": variables}).encode("utf-8")
        last_err: Optional[Exception] = None
        for attempt in range(2):
            try:
                req = urllib.request.Request(cls.ENDPOINT, data=body, headers=headers, method="POST")
                with _urlopen_with_429_retry(req, timeout=15, field_name="anilistEndpoint", max_retries=2) as resp:
                    raw_body = _read_bounded(resp, 8 * 1024 * 1024, "AniList GraphQL response")
                    return json.loads(raw_body.decode("utf-8"))
            except urllib.error.HTTPError as exc:
                status = int(getattr(exc, "code", 502) or 502)
                raw_err = ""
                try:
                    raw_err = _read_bounded(exc, 1024 * 1024, "AniList error response").decode("utf-8", errors="replace")
                except Exception:
                    raw_err = ""
                err_msg = ""
                try:
                    parsed_err = json.loads(raw_err)
                    if isinstance(parsed_err, dict) and parsed_err.get("errors"):
                        err_msg = str(parsed_err["errors"][0].get("message") or "").strip()
                except Exception:
                    pass
                if status == 429:
                    retry_hdr = ""
                    try:
                        retry_hdr = str(exc.headers.get("Retry-After") or "").strip()
                    except Exception:
                        retry_hdr = ""
                    try:
                        retry_sec = max(1.0, min(15.0, float(retry_hdr))) if retry_hdr else 2.5
                    except ValueError:
                        retry_sec = 2.5
                    raise _AniListHTTPError(429, err_msg or "AniList hız sınırına (429) ulaşıldı", retry_after=retry_sec)
                if status in (401, 403):
                    raise _AniListHTTPError(status, err_msg or "AniList OAuth token geçersiz veya süresi dolmuş")
                raise _AniListHTTPError(status, err_msg or f"AniList HTTP {status} hatası")
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_err = exc
                if attempt == 0:
                    time.sleep(0.5)
                    continue
                raise
        raise last_err or RuntimeError("AniList isteği başarısız")

    @staticmethod
    def _norm(s: str) -> str:
        return re.sub(r"[^a-z0-9]+", "", (s or "").lower())

    @classmethod
    def load_account_cache(cls) -> Dict[str, Any]:
        cached = _read_json_dict(resolve_runtime_path("ANILIST_ACCOUNT_CACHE_PATH"), _anilist_account_cache_lock)
        if not isinstance(cached, dict) or not cached.get("fetchedAt"):
            return {}
        return cached

    @classmethod
    def save_account_cache(cls, snapshot: Dict[str, Any]) -> Dict[str, Any]:
        clean = dict(snapshot or {})
        clean.pop("token", None)
        with _anilist_account_cache_lock:
            _write_json_atomic(resolve_runtime_path("ANILIST_ACCOUNT_CACHE_PATH"), clean, _anilist_account_cache_lock)
        return clean

    @classmethod
    def _build_local_match_index(cls, library_service: MediaLibraryService) -> Tuple[List[Dict[str, Any]], List[Tuple[set, Optional[int], Dict[str, Any]]]]:
        lib_animes = library_service.scan()["animes"]
        enrich_all = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        local_index: List[Tuple[set, Optional[int], Dict[str, Any]]] = []
        for a in lib_animes:
            aid = str(a.get("id") or "")
            enriched = enrich_all.get(aid) if isinstance(enrich_all, dict) else None
            resolved_al_id = a.get("anilistId") or (enriched.get("anilistId") if isinstance(enriched, dict) else None)
            try:
                resolved_al_id = int(resolved_al_id) if resolved_al_id else None
            except (TypeError, ValueError):
                resolved_al_id = None
            keys = {
                cls._norm(a.get("title", "")),
                cls._norm(a.get("originalTitle", "")),
                cls._norm(a.get("folderName", "")),
                cls._norm(aid),
            }
            if isinstance(enriched, dict):
                keys.add(cls._norm(enriched.get("title", "")))
                keys.add(cls._norm(enriched.get("romajiTitle", "")))
                keys.add(cls._norm(enriched.get("englishTitle", "")))
            keys.discard("")
            local_index.append((keys, resolved_al_id, a))
        return lib_animes, local_index

    @classmethod
    def _attach_local_matches_to_snapshot(cls, snapshot: Dict[str, Any], library_service: MediaLibraryService) -> Dict[str, Any]:
        _, local_index = cls._build_local_match_index(library_service)
        local_id_map: Dict[str, int] = {}
        matched: List[Dict[str, Any]] = []

        def _find_local(entry_obj: Dict[str, Any]) -> Optional[Dict[str, Any]]:
            mid = entry_obj.get("anilistId")
            m_keys = {
                cls._norm(entry_obj.get("title", "")),
                cls._norm(entry_obj.get("englishTitle", "")),
                cls._norm(entry_obj.get("nativeTitle", "")),
            }
            m_keys.discard("")
            if mid:
                for _lk, r_id, local_a in local_index:
                    if r_id and int(r_id) == int(mid):
                        return local_a
            for l_keys, _rid, local_a in local_index:
                if m_keys & l_keys:
                    return local_a
            return None

        all_entries = snapshot.get("allEntries") if isinstance(snapshot.get("allEntries"), list) else []
        for entry in all_entries:
            if not isinstance(entry, dict):
                continue
            loc = _find_local(entry)
            if loc:
                entry["localAnimeId"] = loc["id"]
                entry["localTitle"] = loc["title"]
                entry["localEpisodes"] = loc["totalEpisodes"]
                if entry.get("anilistId"):
                    local_id_map[loc["id"]] = int(entry["anilistId"])
                matched.append(dict(entry))
            else:
                entry.pop("localAnimeId", None)
                entry.pop("localTitle", None)
                entry.pop("localEpisodes", None)

        favs = snapshot.get("favorites") if isinstance(snapshot.get("favorites"), list) else []
        for fv in favs:
            if not isinstance(fv, dict):
                continue
            loc = _find_local(fv)
            if loc:
                fv["localAnimeId"] = loc["id"]
                fv["localTitle"] = loc["title"]
                if fv.get("anilistId") and loc["id"] not in local_id_map:
                    local_id_map[loc["id"]] = int(fv["anilistId"])
            else:
                fv.pop("localAnimeId", None)
                fv.pop("localTitle", None)

        for _lk, r_id, local_a in local_index:
            if r_id and local_a["id"] not in local_id_map:
                local_id_map[local_a["id"]] = int(r_id)

        snapshot["matched"] = matched
        snapshot["localAniListIdMap"] = local_id_map
        return snapshot

    @classmethod
    def fetch_account_snapshot(
        cls,
        library_service: MediaLibraryService,
        token: str = "",
        username: str = "",
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        clean_token = str(token or "").strip()
        clean_user = str(username or "").strip()

        if not clean_token and not clean_user:
            cached = cls.load_account_cache()
            if cached:
                out = cls._attach_local_matches_to_snapshot(dict(cached), library_service)
                out["fromCache"] = True
                out["offline"] = False
                return out
            raise ValueError("AniList kullanıcı adı veya OAuth Token gerekli")

        if not force_refresh:
            cached = cls.load_account_cache()
            if cached and (int(time.time() * 1000) - int(cached.get("fetchedAt") or 0)) < 120000:
                cached_user = str((cached.get("profile") or {}).get("name") or cached.get("username") or "").strip().lower()
                if not clean_user or cached_user == clean_user.lower():
                    out = cls._attach_local_matches_to_snapshot(dict(cached), library_service)
                    out["fromCache"] = True
                    out["offline"] = False
                    return out

        try:
            viewer_or_user: Dict[str, Any] = {}
            fav_nodes: List[Dict[str, Any]] = []

            if clean_token:
                gql_viewer = """
                query ($favPage: Int) {
                  Viewer {
                    id
                    name
                    siteUrl
                    avatar { large medium }
                    statistics {
                      anime {
                        count
                        episodesWatched
                        meanScore
                        minutesWatched
                      }
                    }
                    favourites {
                      anime(page: $favPage, perPage: 50) {
                        pageInfo { hasNextPage }
                        nodes {
                          id
                          episodes
                          seasonYear
                          averageScore
                          format
                          status
                          title { romaji english native }
                          coverImage { large medium }
                        }
                      }
                    }
                  }
                }"""
                v_res = cls._graphql(gql_viewer, {"favPage": 1}, token=clean_token)
                if v_res.get("errors"):
                    raise _AniListHTTPError(400, str(v_res["errors"][0].get("message") or "AniList profil hatası"))
                viewer_or_user = (v_res.get("data") or {}).get("Viewer") or {}
                if not viewer_or_user:
                    raise _AniListHTTPError(401, "AniList OAuth token ile profil çözümlenemedi")
                fav_conn = ((viewer_or_user.get("favourites") or {}).get("anime")) or {}
                fav_nodes.extend(fav_conn.get("nodes") or [])
                if (fav_conn.get("pageInfo") or {}).get("hasNextPage"):
                    time.sleep(0.25)
                    v_res2 = cls._graphql(gql_viewer, {"favPage": 2}, token=clean_token)
                    v2 = (v_res2.get("data") or {}).get("Viewer") or {}
                    fav_nodes.extend((((v2.get("favourites") or {}).get("anime")) or {}).get("nodes") or [])
            else:
                gql_user = """
                query ($userName: String, $favPage: Int) {
                  User(name: $userName) {
                    id
                    name
                    siteUrl
                    avatar { large medium }
                    statistics {
                      anime {
                        count
                        episodesWatched
                        meanScore
                        minutesWatched
                      }
                    }
                    favourites {
                      anime(page: $favPage, perPage: 50) {
                        pageInfo { hasNextPage }
                        nodes {
                          id
                          episodes
                          seasonYear
                          averageScore
                          format
                          status
                          title { romaji english native }
                          coverImage { large medium }
                        }
                      }
                    }
                  }
                }"""
                u_res = cls._graphql(gql_user, {"userName": clean_user, "favPage": 1})
                if u_res.get("errors"):
                    raise _AniListHTTPError(404, str(u_res["errors"][0].get("message") or f"AniList kullanıcısı bulunamadı: {clean_user}"))
                viewer_or_user = (u_res.get("data") or {}).get("User") or {}
                if not viewer_or_user:
                    raise _AniListHTTPError(404, f"AniList kullanıcısı bulunamadı: {clean_user}")
                fav_conn = ((viewer_or_user.get("favourites") or {}).get("anime")) or {}
                fav_nodes.extend(fav_conn.get("nodes") or [])
                if (fav_conn.get("pageInfo") or {}).get("hasNextPage"):
                    time.sleep(0.25)
                    u_res2 = cls._graphql(gql_user, {"userName": clean_user, "favPage": 2})
                    u2 = (u_res2.get("data") or {}).get("User") or {}
                    fav_nodes.extend((((u2.get("favourites") or {}).get("anime")) or {}).get("nodes") or [])

            resolved_user_id = viewer_or_user.get("id")
            resolved_username = str(viewer_or_user.get("name") or clean_user).strip()
            stats_anime = ((viewer_or_user.get("statistics") or {}).get("anime")) or {}
            avatar_obj = viewer_or_user.get("avatar") or {}
            profile = {
                "id": resolved_user_id,
                "name": resolved_username,
                "siteUrl": _sanitize_watchlist_url(viewer_or_user.get("siteUrl") or f"https://anilist.co/user/{urllib.parse.quote(resolved_username)}"),
                "avatar": _sanitize_watchlist_url(avatar_obj.get("large") or avatar_obj.get("medium") or ""),
                "animeCount": int(stats_anime.get("count") or 0),
                "episodesWatched": int(stats_anime.get("episodesWatched") or 0),
                "meanScore": round(float(stats_anime.get("meanScore") or 0.0), 1),
                "minutesWatched": int(stats_anime.get("minutesWatched") or 0),
                "authenticated": bool(clean_token),
            }

            gql_lists = """
            query ($userId: Int, $userName: String) {
              MediaListCollection(userId: $userId, userName: $userName, type: ANIME) {
                lists {
                  name
                  status
                  isCustomList
                  entries {
                    id
                    status
                    progress
                    score(format: POINT_10_DECIMAL)
                    updatedAt
                    media {
                      id
                      episodes
                      seasonYear
                      averageScore
                      format
                      status
                      title { romaji english native }
                      coverImage { large medium }
                    }
                  }
                }
              }
            }"""
            list_vars: Dict[str, Any] = {"userId": int(resolved_user_id)} if resolved_user_id else {"userName": resolved_username}
            list_res = cls._graphql(gql_lists, list_vars, token=clean_token or None)
            if list_res.get("errors"):
                raise _AniListHTTPError(502, str(list_res["errors"][0].get("message") or "AniList listeleri alınamadı"))
            raw_lists = ((list_res.get("data") or {}).get("MediaListCollection") or {}).get("lists") or []

            seen_fav_ids: set = set()
            favorites: List[Dict[str, Any]] = []
            for fn in fav_nodes:
                if not isinstance(fn, dict) or not fn.get("id"):
                    continue
                fid = int(fn["id"])
                if fid in seen_fav_ids:
                    continue
                seen_fav_ids.add(fid)
                t_obj = fn.get("title") or {}
                cov_obj = fn.get("coverImage") or {}
                favorites.append({
                    "anilistId": fid,
                    "title": str(t_obj.get("romaji") or t_obj.get("english") or t_obj.get("native") or "").strip(),
                    "englishTitle": str(t_obj.get("english") or "").strip(),
                    "nativeTitle": str(t_obj.get("native") or "").strip(),
                    "episodes": int(fn.get("episodes") or 0),
                    "year": fn.get("seasonYear"),
                    "format": str(fn.get("format") or ""),
                    "mediaStatus": str(fn.get("status") or ""),
                    "averageScore": fn.get("averageScore"),
                    "cover": _sanitize_watchlist_url(cov_obj.get("large") or cov_obj.get("medium") or ""),
                    "isFavorite": True,
                })

            entries_by_media: Dict[int, Dict[str, Any]] = {}
            status_priority = {"CURRENT": 6, "REPEATING": 5, "COMPLETED": 4, "PAUSED": 3, "PLANNING": 2, "DROPPED": 1}

            for lst in raw_lists:
                if not isinstance(lst, dict):
                    continue
                is_custom = bool(lst.get("isCustomList"))
                for entry in lst.get("entries") or []:
                    if not isinstance(entry, dict):
                        continue
                    media = entry.get("media") or {}
                    mid = media.get("id")
                    if not mid:
                        continue
                    mid_int = int(mid)
                    t_obj = media.get("title") or {}
                    cov_obj = media.get("coverImage") or {}
                    raw_status = str(entry.get("status") or lst.get("status") or "CURRENT").upper()
                    norm_status = "CURRENT" if raw_status == "REPEATING" else raw_status
                    item = {
                        "entryId": entry.get("id"),
                        "anilistId": mid_int,
                        "title": str(t_obj.get("romaji") or t_obj.get("english") or t_obj.get("native") or "").strip(),
                        "englishTitle": str(t_obj.get("english") or "").strip(),
                        "nativeTitle": str(t_obj.get("native") or "").strip(),
                        "status": norm_status,
                        "rawStatus": raw_status,
                        "progress": int(entry.get("progress") or 0),
                        "episodes": int(media.get("episodes") or 0),
                        "score": round(float(entry.get("score") or 0.0), 1),
                        "year": media.get("seasonYear"),
                        "format": str(media.get("format") or ""),
                        "cover": _sanitize_watchlist_url(cov_obj.get("large") or cov_obj.get("medium") or ""),
                        "updatedAt": int(entry.get("updatedAt") or 0),
                        "isFavorite": mid_int in seen_fav_ids,
                        "_isCustom": is_custom,
                    }
                    prev = entries_by_media.get(mid_int)
                    if not prev:
                        entries_by_media[mid_int] = item
                    else:
                        # Prefer standard list entry over custom list duplicate
                        if prev.get("_isCustom") and not is_custom:
                            entries_by_media[mid_int] = item
                        elif prev.get("_isCustom") == is_custom and status_priority.get(norm_status, 0) > status_priority.get(prev.get("status", ""), 0):
                            entries_by_media[mid_int] = item

            all_entries: List[Dict[str, Any]] = []
            watching: List[Dict[str, Any]] = []
            completed: List[Dict[str, Any]] = []
            planning: List[Dict[str, Any]] = []
            paused: List[Dict[str, Any]] = []
            dropped: List[Dict[str, Any]] = []

            for item in sorted(entries_by_media.values(), key=lambda x: (-int(x.get("updatedAt") or 0), x.get("title", "").lower())):
                item.pop("_isCustom", None)
                all_entries.append(item)
                st = item.get("status")
                if st == "CURRENT":
                    watching.append(item)
                elif st == "COMPLETED":
                    completed.append(item)
                elif st == "PLANNING":
                    planning.append(item)
                elif st == "PAUSED":
                    paused.append(item)
                elif st == "DROPPED":
                    dropped.append(item)

            # Enrich favorite objects with list progress/score/status if present in user's lists
            for fv in favorites:
                e = entries_by_media.get(int(fv["anilistId"]))
                if e:
                    fv["status"] = e.get("status")
                    fv["progress"] = e.get("progress", 0)
                    fv["score"] = e.get("score", 0)
                    if not fv.get("episodes") and e.get("episodes"):
                        fv["episodes"] = e["episodes"]
                else:
                    fv["status"] = "FAVORITE"
                    fv["progress"] = 0
                    fv["score"] = 0

            snapshot: Dict[str, Any] = {
                "status": "ok",
                "username": resolved_username,
                "fetchedAt": int(time.time() * 1000),
                "fromCache": False,
                "offline": False,
                "profile": profile,
                "counts": {
                    "all": len(all_entries),
                    "CURRENT": len(watching),
                    "COMPLETED": len(completed),
                    "PLANNING": len(planning),
                    "PAUSED": len(paused),
                    "DROPPED": len(dropped),
                    "FAVORITES": len(favorites),
                },
                "completedCount": len(completed),
                "allEntries": all_entries,
                "watching": watching,
                "completed": completed,
                "planning": planning,
                "paused": paused,
                "dropped": dropped,
                "favorites": favorites,
                "favoriteIds": sorted(seen_fav_ids),
            }
            cls._attach_local_matches_to_snapshot(snapshot, library_service)
            cls.save_account_cache(snapshot)
            return snapshot
        except _AniListHTTPError as exc:
            if exc.status in (401, 403, 404, 429):
                raise
            cached = cls.load_account_cache()
            if cached:
                out = cls._attach_local_matches_to_snapshot(dict(cached), library_service)
                out["fromCache"] = True
                out["offline"] = True
                out["warning"] = f"Canlı bağlantı kurulamadı ({exc.message}) — önbellek gösteriliyor."
                return out
            raise
        except Exception as exc:
            cached = cls.load_account_cache()
            if cached:
                out = cls._attach_local_matches_to_snapshot(dict(cached), library_service)
                out["fromCache"] = True
                out["offline"] = True
                out["warning"] = f"Çevrimdışı mod — son önbellek gösteriliyor ({exc})."
                return out
            raise

    @classmethod
    def _update_cached_entry_after_push(
        cls,
        media_id: int,
        entry_data: Optional[Dict[str, Any]] = None,
        added_favorite: bool = False,
        title_hint: str = "",
    ) -> None:
        with _anilist_account_cache_lock:
            cached = _read_json_dict(resolve_runtime_path("ANILIST_ACCOUNT_CACHE_PATH"), _anilist_account_cache_lock)
            if not isinstance(cached, dict) or not cached.get("fetchedAt"):
                return
            all_entries = cached.get("allEntries") if isinstance(cached.get("allEntries"), list) else []
            fav_ids = set(int(x) for x in (cached.get("favoriteIds") or []) if str(x).isdigit())
            if added_favorite:
                fav_ids.add(int(media_id))
                cached["favoriteIds"] = sorted(fav_ids)

            target_entry = None
            for e in all_entries:
                if isinstance(e, dict) and int(e.get("anilistId") or 0) == int(media_id):
                    target_entry = e
                    break

            if entry_data and isinstance(entry_data, dict):
                if target_entry is None:
                    media_obj = entry_data.get("media") or {}
                    t_obj = media_obj.get("title") or {}
                    cov_obj = media_obj.get("coverImage") or {}
                    target_entry = {
                        "entryId": entry_data.get("id"),
                        "anilistId": int(media_id),
                        "title": str(t_obj.get("romaji") or t_obj.get("english") or title_hint or f"Anime #{media_id}"),
                        "englishTitle": str(t_obj.get("english") or ""),
                        "nativeTitle": str(t_obj.get("native") or ""),
                        "status": str(entry_data.get("status") or "CURRENT").upper(),
                        "rawStatus": str(entry_data.get("status") or "CURRENT").upper(),
                        "progress": int(entry_data.get("progress") or 0),
                        "episodes": int(media_obj.get("episodes") or 0),
                        "score": round(float(entry_data.get("score") or 0.0), 1),
                        "year": media_obj.get("seasonYear"),
                        "format": str(media_obj.get("format") or ""),
                        "cover": _sanitize_watchlist_url(cov_obj.get("large") or cov_obj.get("medium") or ""),
                        "updatedAt": int(time.time()),
                        "isFavorite": int(media_id) in fav_ids,
                    }
                    all_entries.insert(0, target_entry)
                else:
                    if entry_data.get("progress") is not None:
                        target_entry["progress"] = int(entry_data["progress"])
                    if entry_data.get("status"):
                        st = str(entry_data["status"]).upper()
                        target_entry["status"] = "CURRENT" if st == "REPEATING" else st
                        target_entry["rawStatus"] = st
                    if entry_data.get("score") is not None:
                        target_entry["score"] = round(float(entry_data["score"]), 1)
                    target_entry["updatedAt"] = int(time.time())
                    if added_favorite:
                        target_entry["isFavorite"] = True
            elif target_entry is not None and added_favorite:
                target_entry["isFavorite"] = True

            if added_favorite:
                favs = cached.get("favorites") if isinstance(cached.get("favorites"), list) else []
                if not any(int(f.get("anilistId") or 0) == int(media_id) for f in favs if isinstance(f, dict)):
                    if target_entry:
                        favs.insert(0, {
                            "anilistId": int(media_id),
                            "title": target_entry.get("title") or title_hint,
                            "englishTitle": target_entry.get("englishTitle") or "",
                            "nativeTitle": target_entry.get("nativeTitle") or "",
                            "episodes": target_entry.get("episodes") or 0,
                            "year": target_entry.get("year"),
                            "format": target_entry.get("format") or "",
                            "cover": target_entry.get("cover") or "",
                            "status": target_entry.get("status") or "CURRENT",
                            "progress": target_entry.get("progress") or 0,
                            "score": target_entry.get("score") or 0,
                            "isFavorite": True,
                        })
                    cached["favorites"] = favs

            # Rebuild bucketed lists & counts cleanly
            cached["allEntries"] = all_entries
            cached["watching"] = [e for e in all_entries if e.get("status") == "CURRENT"]
            cached["completed"] = [e for e in all_entries if e.get("status") == "COMPLETED"]
            cached["planning"] = [e for e in all_entries if e.get("status") == "PLANNING"]
            cached["paused"] = [e for e in all_entries if e.get("status") == "PAUSED"]
            cached["dropped"] = [e for e in all_entries if e.get("status") == "DROPPED"]
            cached["completedCount"] = len(cached["completed"])
            cached["counts"] = {
                "all": len(all_entries),
                "CURRENT": len(cached["watching"]),
                "COMPLETED": len(cached["completed"]),
                "PLANNING": len(cached["planning"]),
                "PAUSED": len(cached["paused"]),
                "DROPPED": len(cached["dropped"]),
                "FAVORITES": len(cached.get("favorites") or []),
            }
            _write_json_atomic(resolve_runtime_path("ANILIST_ACCOUNT_CACHE_PATH"), cached, _anilist_account_cache_lock)

    @classmethod
    def push_entry(
        cls,
        token: str,
        media_id: Optional[int],
        title: str = "",
        progress: Optional[int] = None,
        status: Optional[str] = None,
        score: Optional[float] = None,
        add_favorite: bool = False,
        current_is_favorite: bool = False,
    ) -> Dict[str, Any]:
        clean_token = str(token or "").strip()
        if not clean_token:
            raise ValueError("AniList OAuth Token gerekli")
        resolved_id = int(media_id) if media_id else None
        total_eps = None
        if not resolved_id and title:
            search_q = """query ($search: String) { Media(search: $search, type: ANIME) { id episodes } }"""
            sr = cls._graphql(search_q, {"search": title}, token=clean_token)
            m = (sr.get("data") or {}).get("Media")
            if m:
                resolved_id = int(m.get("id"))
                total_eps = m.get("episodes")
        if not resolved_id:
            raise ValueError(f"AniList üzerinde '{title}' bulunamadı")

        saved_entry = None
        should_save_list = (progress is not None) or (score is not None) or bool(status)
        if should_save_list:
            mut_vars: Dict[str, Any] = {"mediaId": resolved_id}
            arg_defs = ["$mediaId: Int"]
            arg_pass = ["mediaId: $mediaId"]

            if progress is not None:
                prog_int = max(0, int(progress))
                mut_vars["progress"] = prog_int
                arg_defs.append("$progress: Int")
                arg_pass.append("progress: $progress")

            eff_status = str(status).upper().strip() if status else None
            if not eff_status and progress is not None:
                eff_status = "COMPLETED" if (total_eps and int(progress) >= int(total_eps)) else "CURRENT"
            if eff_status in ("CURRENT", "PLANNING", "COMPLETED", "DROPPED", "PAUSED", "REPEATING"):
                mut_vars["status"] = eff_status
                arg_defs.append("$status: MediaListStatus")
                arg_pass.append("status: $status")

            if score is not None:
                sc_val = round(float(score), 1)
                if math.isfinite(sc_val) and 0.0 <= sc_val <= 10.0:
                    mut_vars["score"] = sc_val
                    arg_defs.append("$score: Float")
                    arg_pass.append("score: $score")

            mut = (
                f"mutation ({', '.join(arg_defs)}) {{ "
                f"SaveMediaListEntry({', '.join(arg_pass)}) {{ "
                "id status progress score(format: POINT_10_DECIMAL) mediaId "
                "media { id episodes seasonYear format title { romaji english native } coverImage { large medium } } "
                "} }"
            )
            res = cls._graphql(mut, mut_vars, token=clean_token)
            if res.get("errors"):
                raise _AniListHTTPError(400, str(res["errors"][0].get("message") or "AniList kayıt hatası"))
            saved_entry = (res.get("data") or {}).get("SaveMediaListEntry")

        fav_toggled = False
        if add_favorite and not current_is_favorite:
            cached = cls.load_account_cache()
            cached_fav_ids = set(int(x) for x in (cached.get("favoriteIds") or []) if str(x).isdigit())
            if resolved_id not in cached_fav_ids:
                if should_save_list:
                    time.sleep(0.3)
                fav_mut = """
                mutation ($animeId: Int) {
                  ToggleFavourite(animeId: $animeId) {
                    anime(page: 1, perPage: 1) { nodes { id } }
                  }
                }"""
                fres = cls._graphql(fav_mut, {"animeId": resolved_id}, token=clean_token)
                if fres.get("errors"):
                    raise _AniListHTTPError(400, str(fres["errors"][0].get("message") or "AniList favori ekleme hatası"))
                fav_toggled = True

        cls._update_cached_entry_after_push(
            resolved_id,
            entry_data=saved_entry,
            added_favorite=fav_toggled or bool(add_favorite),
            title_hint=title,
        )
        return {
            "status": "ok",
            "mediaId": resolved_id,
            "entry": saved_entry,
            "favoriteAdded": fav_toggled,
        }

    @classmethod
    def sync_profile(cls, username: str, library_service: MediaLibraryService) -> Dict[str, Any]:
        gql = """
        query ($userName: String) {
          MediaListCollection(userName: $userName, type: ANIME) {
            lists {
              name
              status
              entries {
                id
                status
                progress
                score(format: POINT_10_DECIMAL)
                media {
                  id
                  episodes
                  seasonYear
                  averageScore
                  genres
                  title { romaji english native }
                  coverImage { large extraLarge }
                }
              }
            }
          }
        }"""
        res = cls._graphql(gql, {"userName": username})
        lists = ((res.get("data") or {}).get("MediaListCollection") or {}).get("lists") or []
        lib_animes = library_service.scan()["animes"]

        local_index: List[Tuple[set, Dict[str, Any]]] = []
        for a in lib_animes:
            keys = {
                cls._norm(a.get("title", "")),
                cls._norm(a.get("originalTitle", "")),
                cls._norm(a.get("folderName", "")),
                cls._norm(a.get("id", "")),
            }
            keys.discard("")
            local_index.append((keys, a))

        matched: List[Dict[str, Any]] = []
        watching: List[Dict[str, Any]] = []
        planning: List[Dict[str, Any]] = []
        completed_count = 0

        for lst in lists:
            for entry in lst.get("entries") or []:
                media = entry.get("media") or {}
                t_obj = media.get("title") or {}
                entry_item = {
                    "anilistId": media.get("id"),
                    "title": t_obj.get("romaji") or t_obj.get("english") or "",
                    "englishTitle": t_obj.get("english") or "",
                    "status": entry.get("status"),
                    "progress": entry.get("progress") or 0,
                    "episodes": media.get("episodes") or 0,
                    "score": entry.get("score") or 0,
                    "year": media.get("seasonYear"),
                    "cover": _sanitize_watchlist_url((media.get("coverImage") or {}).get("large", "")),
                }
                if entry.get("status") == "COMPLETED":
                    completed_count += 1
                elif entry.get("status") == "CURRENT":
                    watching.append(entry_item)
                elif entry.get("status") == "PLANNING":
                    planning.append(entry_item)

                m_keys = {
                    cls._norm(t_obj.get("romaji", "")),
                    cls._norm(t_obj.get("english", "")),
                    cls._norm(t_obj.get("native", "")),
                }
                m_keys.discard("")
                for l_keys, local_a in local_index:
                    if m_keys & l_keys or (local_a.get("anilistId") and local_a["anilistId"] == media.get("id")):
                        matched.append({
                            **entry_item,
                            "localAnimeId": local_a["id"],
                            "localTitle": local_a["title"],
                            "localEpisodes": local_a["totalEpisodes"],
                        })
                        break

        return {
            "status": "ok",
            "username": username,
            "completedCount": completed_count,
            "matched": matched,
            "watching": watching,
            "planning": planning,
        }

    @classmethod
    def update_progress(cls, token: str, media_id: Optional[int], title: str, progress: int, status: Optional[str] = None) -> Dict[str, Any]:
        if not token:
            raise ValueError("AniList OAuth Token gerekli")
        resolved_id = media_id
        total_eps = None
        if not resolved_id and title:
            search_q = """query ($search: String) { Media(search: $search, type: ANIME) { id episodes } }"""
            sr = cls._graphql(search_q, {"search": title}, token=token)
            m = (sr.get("data") or {}).get("Media")
            if m:
                resolved_id = m.get("id")
                total_eps = m.get("episodes")
        if not resolved_id:
            raise ValueError(f"AniList üzerinde '{title}' bulunamadı")

        eff_status = status or ("COMPLETED" if (total_eps and progress >= total_eps) else "CURRENT")
        mut = """
        mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus) {
          SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status) {
            id
            status
            progress
            mediaId
          }
        }"""
        res = cls._graphql(mut, {"mediaId": int(resolved_id), "progress": int(progress), "status": eff_status}, token=token)
        if res.get("errors"):
            raise RuntimeError(res["errors"][0].get("message", "AniList API hatası"))
        return {"status": "ok", "entry": (res.get("data") or {}).get("SaveMediaListEntry")}

    @classmethod
    def enrich_anime(cls, anime: Dict[str, Any], force: bool = False, posters_dir: Optional[str] = None) -> Dict[str, Any]:
        """Fetches & caches description, episode titles, trailer, characters, relations & recommendations via AniList."""
        anime_id = str(anime.get("id") or "")
        cache = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        now = int(time.time())
        cached = cache.get(anime_id)
        if (
            not force
            and isinstance(cached, dict)
            and (now - int(cached.get("cachedAt") or 0)) < 604800
            and "malId" in cached
            and "descriptions" in cached
        ):
            if posters_dir and str(anime.get("coverImage") or "").endswith(".svg"):
                cover_url = str(cached.get("coverImageUrl") or "").strip()
                if cover_url:
                    local_url = cls._download_poster_to_disk(cover_url, anime_id, posters_dir)
                    if local_url:
                        res_copy = dict(cached)
                        res_copy["cachedPosterUrl"] = local_url
                        return res_copy
            return cached

        search_title = str(anime.get("originalTitle") or anime.get("title") or "").strip()
        anilist_id = anime.get("anilistId")
        fields = """
          id
          idMal
          title { romaji english native }
          description(asHtml: false)
          coverImage { extraLarge large }
          trailer { id site thumbnail }
          streamingEpisodes { title thumbnail url site }
          characters(sort: [ROLE, RELEVANCE], perPage: 10) {
            edges {
              role
              node { name { full } image { medium } }
              voiceActors(language: JAPANESE, sort: [RELEVANCE]) {
                name { full }
              }
            }
          }
          relations {
            edges {
              relationType
              node { id type title { romaji english } episodes status coverImage { large } }
            }
          }
          recommendations(sort: [RATING_DESC], perPage: 8) {
            nodes {
              rating
              mediaRecommendation {
                id
                type
                averageScore
                episodes
                seasonYear
                genres
                title { romaji english }
                coverImage { large }
              }
            }
          }
        """

        media = None
        if anilist_id:
            q_id = f"query ($id: Int) {{ Media(id: $id, type: ANIME) {{ {fields} }} }}"
            res = cls._graphql(q_id, {"id": int(anilist_id)})
            media = (res.get("data") or {}).get("Media")
        if not media:
            for term in cls._build_anilist_search_variants(
                str(anime.get("title") or ""),
                str(anime.get("originalTitle") or ""),
            ):
                q_s = f"query ($search: String) {{ Media(search: $search, type: ANIME) {{ {fields} }} }}"
                res = cls._graphql(q_s, {"search": term})
                media = (res.get("data") or {}).get("Media")
                if media:
                    break

        if not media:
            if isinstance(cached, dict):
                return cached
            return {
                "animeId": anime_id,
                "anilistId": anilist_id,
                "malId": None,
                "episodeTitles": {},
                "trailer": None,
                "characters": [],
                "sequels": [],
                "recommendations": [],
                "cachedAt": 0,
            }

        episode_titles: Dict[str, str] = {}
        for idx, se in enumerate(media.get("streamingEpisodes") or []):
            raw_t = str((se or {}).get("title") or "").strip()
            if not raw_t:
                continue
            m = re.match(r"^(?:Episode|Ep\.?|Bölüm)\s*(\d+)\s*(?:[-:–]\s*(.+))?$", raw_t, re.IGNORECASE)
            if m:
                ep_num = str(int(m.group(1)))
                clean_t = (m.group(2) or raw_t).strip()
            else:
                ep_num = str(idx + 1)
                clean_t = raw_t
            if clean_t and ep_num not in episode_titles:
                episode_titles[ep_num] = clean_t

        tr = media.get("trailer") or {}
        trailer = None
        if isinstance(tr, dict) and tr.get("id") and tr.get("site"):
            site = str(tr["site"]).lower().strip()
            vid = str(tr["id"]).strip()
            if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
                raw_tr_url = f"https://www.youtube.com/watch?v={vid}" if site == "youtube" else (
                    f"https://www.dailymotion.com/video/{vid}" if site == "dailymotion" else ""
                )
                tr_url = _sanitize_watchlist_url(raw_tr_url)
                if tr_url:
                    trailer = {
                        "site": site,
                        "id": vid,
                        "url": tr_url,
                        "thumbnail": _sanitize_watchlist_url(tr.get("thumbnail") or ""),
                    }

        characters: List[Dict[str, Any]] = []
        for edge in ((media.get("characters") or {}).get("edges") or []):
            node = (edge or {}).get("node") or {}
            vas = (edge or {}).get("voiceActors") or []
            name = ((node.get("name") or {}).get("full") or "").strip()
            if not name:
                continue
            characters.append({
                "name": name,
                "role": str(edge.get("role") or "SUPPORTING").title(),
                "image": _sanitize_watchlist_url((node.get("image") or {}).get("medium") or ""),
                "seiyuu": ((vas[0].get("name") or {}).get("full") if vas else "") or "",
            })

        sequels: List[Dict[str, Any]] = []
        for edge in ((media.get("relations") or {}).get("edges") or []):
            rel_type = str((edge or {}).get("relationType") or "")
            node = (edge or {}).get("node") or {}
            if node.get("type") != "ANIME" or rel_type not in ("SEQUEL", "PREQUEL", "SPIN_OFF", "SIDE_STORY"):
                continue
            t_obj = node.get("title") or {}
            t_disp = t_obj.get("english") or t_obj.get("romaji") or ""
            if t_disp:
                sequels.append({
                    "anilistId": node.get("id"),
                    "relationType": rel_type,
                    "title": t_disp,
                    "romajiTitle": t_obj.get("romaji") or t_disp,
                    "episodes": node.get("episodes"),
                    "coverImage": _sanitize_watchlist_url((node.get("coverImage") or {}).get("large") or ""),
                })

        recs: List[Dict[str, Any]] = []
        for rnode in ((media.get("recommendations") or {}).get("nodes") or []):
            mr = (rnode or {}).get("mediaRecommendation") or {}
            if mr.get("type") != "ANIME":
                continue
            t_obj = mr.get("title") or {}
            t_disp = t_obj.get("english") or t_obj.get("romaji") or ""
            if not t_disp:
                continue
            recs.append({
                "anilistId": mr.get("id"),
                "title": t_disp,
                "searchTitle": t_obj.get("romaji") or t_disp,
                "score": round((mr.get("averageScore") or 0) / 10.0, 1) if mr.get("averageScore") else None,
                "episodes": mr.get("episodes"),
                "year": mr.get("seasonYear"),
                "genres": (mr.get("genres") or [])[:4],
                "coverImage": _sanitize_watchlist_url((mr.get("coverImage") or {}).get("large") or ""),
                "votes": int(rnode.get("rating") or 0),
                "reasonTitle": anime.get("title") or search_title,
            })

        clean_desc = cls._clean_anilist_description(media.get("description") or "")
        cover_obj = media.get("coverImage") or {}
        cover_url = _sanitize_watchlist_url(cover_obj.get("extraLarge") or cover_obj.get("large") or "")

        cached_poster_url = None
        if posters_dir and cover_url and str(anime.get("coverImage") or "").endswith(".svg"):
            cached_poster_url = cls._download_poster_to_disk(cover_url, anime_id, posters_dir)

        with _enrich_cache_lock:
            fresh_cache = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock, raise_on_io_error=True)
            prev_entry = fresh_cache.get(anime_id) if isinstance(fresh_cache.get(anime_id), dict) else {}
            prev_descs = prev_entry.get("descriptions") if isinstance(prev_entry.get("descriptions"), dict) else {}
            merged_descs: Dict[str, str] = {}
            for lk in ("en", "tr", "de"):
                lv = str(prev_descs.get(lk) or "").strip()
                if lv:
                    merged_descs[lk] = lv
            if clean_desc:
                merged_descs["en"] = clean_desc

            enriched = {
                "animeId": anime_id,
                "anilistId": media.get("id"),
                "malId": media.get("idMal"),
                "description": clean_desc,
                "descriptions": merged_descs,
                "coverImageUrl": cover_url,
                "episodeTitles": episode_titles,
                "trailer": trailer,
                "characters": characters,
                "sequels": sequels,
                "recommendations": recs,
                "cachedAt": now,
            }
            fresh_cache[anime_id] = enriched
            _write_json_atomic(resolve_runtime_path("ENRICH_CACHE_PATH"), fresh_cache, _enrich_cache_lock)
        if cached_poster_url:
            enriched_out = dict(enriched)
            enriched_out["cachedPosterUrl"] = cached_poster_url
            return enriched_out
        return enriched

    @classmethod
    def get_recommendations(cls, library_service: MediaLibraryService, anime_id: str = "", force: bool = False) -> Dict[str, Any]:
        """Aggregates AniList recommendations excluding anime already in the local library."""
        lib_animes = library_service.scan().get("animes", [])
        local_keys = set()
        local_al_ids = set()
        for a in lib_animes:
            if a.get("anilistId"):
                local_al_ids.add(int(a["anilistId"]))
            for k in (a.get("title"), a.get("originalTitle"), a.get("folderName")):
                nk = cls._norm(str(k or ""))
                if nk:
                    local_keys.add(nk)

        cache = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        targets = []
        if anime_id:
            a = library_service.get_anime(anime_id)
            if a:
                targets = [a]
        else:
            # Prefer already cached entries first, plus top 3 uncached anime (rate-limit friendly)
            uncached_count = 0
            for a in sorted(lib_animes, key=lambda x: float(x.get("rating") or 0), reverse=True):
                aid = str(a.get("id") or "")
                if aid in cache and not force:
                    targets.append(a)
                elif uncached_count < 3:
                    targets.append(a)
                    uncached_count += 1

        by_al_id: Dict[int, Dict[str, Any]] = {}
        for a in targets[:6]:
            try:
                enr = cls.enrich_anime(a, force=force)
            except Exception:
                enr = cache.get(str(a.get("id") or "")) or {}
            for rec in (enr.get("recommendations") or []):
                rid = rec.get("anilistId")
                if not rid or rid in local_al_ids:
                    continue
                if cls._norm(rec.get("title", "")) in local_keys or cls._norm(rec.get("searchTitle", "")) in local_keys:
                    continue
                if rid not in by_al_id:
                    by_al_id[rid] = dict(rec)
                else:
                    by_al_id[rid]["votes"] = max(int(by_al_id[rid].get("votes") or 0), int(rec.get("votes") or 0))

        ranked = sorted(
            by_al_id.values(),
            key=lambda x: (int(x.get("votes") or 0), float(x.get("score") or 0)),
            reverse=True,
        )[:18]
        return {"status": "ok", "recommendations": ranked, "sourceCount": len(targets)}

    @classmethod
    def fetch_title_enrichment(
        cls,
        title: str,
        anilist_id: Optional[int] = None,
        mal_id: Optional[int] = None,
        original_title: str = "",
    ) -> Dict[str, Any]:
        """Fetches cached AniList metadata (synopsis, studio, trailer, genres, banner) via safe_urlopen."""
        clean_title = str(title or "").strip()
        clean_orig = str(original_title or "").strip()
        try:
            al_id_int = int(anilist_id) if anilist_id and int(anilist_id) > 0 else None
        except (TypeError, ValueError):
            al_id_int = None
        try:
            mal_id_int = int(mal_id) if mal_id and int(mal_id) > 0 else None
        except (TypeError, ValueError):
            mal_id_int = None

        if not (al_id_int or mal_id_int or len(clean_title) >= 2 or len(clean_orig) >= 2):
            return {}

        cache_key = f"{al_id_int or ''}|{mal_id_int or ''}|{clean_title.lower()}|{clean_orig.lower()}"
        now = time.time()
        with cls._detail_enrich_lock:
            cached = cls._detail_enrich_cache.get(cache_key)
            if cached and (now - cached[0]) < 600.0:
                return dict(cached[1])

        fields = """
          id
          idMal
          title { romaji english native }
          description(asHtml: false)
          seasonYear
          averageScore
          episodes
          format
          status
          genres
          bannerImage
          coverImage { extraLarge large }
          studios(isMain: true) { nodes { name } }
          trailer { id site thumbnail }
        """

        def _post_safe(query_str: str, variables: Dict[str, Any]) -> Optional[Dict[str, Any]]:
            body = json.dumps({"query": query_str, "variables": variables}).encode("utf-8")
            req = urllib.request.Request(
                cls.ENDPOINT,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": f"Alcheire/{SERVER_VERSION}",
                },
                method="POST",
            )
            with _urlopen_with_429_retry(req, timeout=12, field_name="anilistEndpoint", max_retries=2) as resp:
                raw_bytes = _read_bounded(resp, 8 * 1024 * 1024, "AniList enrichment response")
                parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
            return ((parsed.get("data") or {}) if isinstance(parsed, dict) else {}).get("Media")

        media = None
        try:
            if al_id_int:
                q_id = f"query ($id: Int) {{ Media(id: $id, type: ANIME) {{ {fields} }} }}"
                media = _post_safe(q_id, {"id": al_id_int})
            if not media and mal_id_int:
                q_mal = f"query ($idMal: Int) {{ Media(idMal: $idMal, type: ANIME) {{ {fields} }} }}"
                media = _post_safe(q_mal, {"idMal": mal_id_int})
            if not media and (clean_title or clean_orig):
                q_search = f"query ($search: String) {{ Media(search: $search, type: ANIME, isAdult: false) {{ {fields} }} }}"
                for term in cls._build_anilist_search_variants(clean_title, clean_orig):
                    media = _post_safe(q_search, {"search": term})
                    if media:
                        break
        except Exception:
            return {}

        if not isinstance(media, dict):
            return {}

        desc_text = cls._clean_anilist_description(media.get("description") or "")

        studios = ((media.get("studios") or {}).get("nodes") or []) if isinstance(media.get("studios"), dict) else []
        studio_name = ""
        for st in studios:
            if isinstance(st, dict) and str(st.get("name") or "").strip():
                studio_name = str(st["name"]).strip()
                break

        tr = media.get("trailer") or {}
        trailer_url = ""
        if isinstance(tr, dict) and tr.get("id") and tr.get("site"):
            site = str(tr["site"]).lower().strip()
            vid = re.sub(r"[^a-zA-Z0-9_-]", "", str(tr["id"]).strip())
            if vid:
                if site == "youtube":
                    trailer_url = _sanitize_watchlist_url(f"https://www.youtube.com/watch?v={vid}")
                elif site == "dailymotion":
                    trailer_url = _sanitize_watchlist_url(f"https://www.dailymotion.com/video/{vid}")

        cover_obj = media.get("coverImage") or {}
        poster_url = _sanitize_watchlist_url(cover_obj.get("extraLarge") or cover_obj.get("large") or "")
        backdrop_url = _sanitize_watchlist_url(media.get("bannerImage") or "")
        avg_score = media.get("averageScore")
        rating_val = round(float(avg_score) / 10.0, 1) if isinstance(avg_score, (int, float)) and avg_score > 0 else None
        ep_val = media.get("episodes")
        ep_int = int(ep_val) if isinstance(ep_val, int) and ep_val > 0 else None
        yr_val = media.get("seasonYear")
        yr_int = int(yr_val) if isinstance(yr_val, int) and yr_val > 0 else None

        res = {
            "anilistId": media.get("id"),
            "malId": media.get("idMal"),
            "synopsis": desc_text,
            "studio": studio_name,
            "trailer": trailer_url,
            "genres": [str(g).strip() for g in (media.get("genres") or []) if str(g or "").strip()][:6],
            "poster": poster_url,
            "backdrop": backdrop_url,
            "rating": rating_val,
            "episodes": ep_int,
            "year": yr_int,
            "format": str(media.get("format") or "").strip(),
        }
        with cls._detail_enrich_lock:
            if len(cls._detail_enrich_cache) >= 200:
                oldest_key = min(cls._detail_enrich_cache.items(), key=lambda kv: kv[1][0])[0]
                cls._detail_enrich_cache.pop(oldest_key, None)
            cls._detail_enrich_cache[cache_key] = (now, res)
        return dict(res)


class AniSkipService:
    """
    Fetches crowd-sourced OP/ED skip timestamps from AniSkip v2 API via MyAnimeList ID
    (mapped from AniList enrichment) with persistent 30-day local cache & offline fallback.
    """
    BASE_URL = "https://api.aniskip.com/v2/skip-times"
    CACHE_TTL_SECONDS = 2592000  # 30 days

    @staticmethod
    def _empty_result(anime_id: str, mal_id: Optional[int], ep_num: int, offline: bool = False) -> Dict[str, Any]:
        return {
            "status": "ok",
            "animeId": anime_id,
            "malId": int(mal_id) if mal_id else None,
            "episode": ep_num,
            "found": False,
            "op": None,
            "ed": None,
            "intervals": [],
            "offline": offline,
            "source": "aniskip",
        }

    @classmethod
    def get_skip_times(
        cls,
        library_service: Any,
        anime_id: str,
        episode_number: int,
        episode_length: float = 0.0,
    ) -> Dict[str, Any]:
        ep_num = max(1, int(episode_number or 1))
        anime = library_service.get_anime(anime_id) if anime_id else None
        if not anime:
            return cls._empty_result(anime_id, None, ep_num)

        canonical_id = str(anime.get("id") or anime_id)
        enrich_all = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        enrich_cache = enrich_all.get(canonical_id) or enrich_all.get(anime_id)
        mal_id = enrich_cache.get("malId") if isinstance(enrich_cache, dict) else None
        if not isinstance(enrich_cache, dict) or "malId" not in enrich_cache:
            try:
                enriched = AniListService.enrich_anime(anime, force=False)
                mal_id = enriched.get("malId")
            except Exception:
                mal_id = None

        if not mal_id:
            return cls._empty_result(anime_id, None, ep_num)

        cache_key = f"{int(mal_id)}:{ep_num}"
        cache = _read_json_dict(resolve_runtime_path("ANISKIP_CACHE_PATH"), _aniskip_cache_lock)
        now = int(time.time())
        cached = cache.get(cache_key)
        if isinstance(cached, dict) and (now - int(cached.get("cachedAt") or 0)) < cls.CACHE_TTL_SECONDS:
            return {
                "status": "ok",
                "animeId": anime_id,
                "malId": int(mal_id),
                "episode": ep_num,
                "found": bool(cached.get("found")),
                "op": cached.get("op"),
                "ed": cached.get("ed"),
                "intervals": cached.get("intervals") or [],
                "offline": False,
                "source": "aniskip-cache",
            }

        qs = (
            f"types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed"
            f"&episodeLength={int(max(0, round(float(episode_length or 0))))}"
        )
        url = f"{cls.BASE_URL}/{int(mal_id)}/{ep_num}?{qs}"
        req = urllib.request.Request(
            url,
            headers={"Accept": "application/json", "User-Agent": f"Alcheire/{SERVER_VERSION}"},
            method="GET",
        )
        data: Dict[str, Any] = {}
        try:
            with _urlopen_with_429_retry(req, timeout=6, field_name="aniskipEndpoint", max_retries=2) as resp:
                raw = _read_bounded(resp, 2 * 1024 * 1024, "AniSkip response").decode("utf-8", errors="replace")
                data = json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                data = {"found": False, "results": []}
            elif (exc.code == 429 or exc.code >= 500) and isinstance(cached, dict):
                return {
                    "status": "ok",
                    "animeId": anime_id,
                    "malId": int(mal_id),
                    "episode": ep_num,
                    "found": bool(cached.get("found")),
                    "op": cached.get("op"),
                    "ed": cached.get("ed"),
                    "intervals": cached.get("intervals") or [],
                    "offline": True,
                    "source": "aniskip-cache",
                }
            else:
                return cls._empty_result(anime_id, mal_id, ep_num)
        except Exception:
            if isinstance(cached, dict):
                return {
                    "status": "ok",
                    "animeId": anime_id,
                    "malId": int(mal_id),
                    "episode": ep_num,
                    "found": bool(cached.get("found")),
                    "op": cached.get("op"),
                    "ed": cached.get("ed"),
                    "intervals": cached.get("intervals") or [],
                    "offline": True,
                    "source": "aniskip-cache",
                }
            return cls._empty_result(anime_id, mal_id, ep_num, offline=True)

        intervals: List[Dict[str, Any]] = []
        op_best: Optional[Dict[str, float]] = None
        ed_best: Optional[Dict[str, float]] = None
        for item in data.get("results") or []:
            if not isinstance(item, dict):
                continue
            stype = str(item.get("skipType") or "").lower()
            iv = item.get("interval") or {}
            try:
                st = round(float(iv.get("startTime")), 3)
                en = round(float(iv.get("endTime")), 3)
            except (TypeError, ValueError):
                continue
            if en <= st or st < 0:
                continue
            entry = {
                "type": stype,
                "startTime": st,
                "endTime": en,
                "label": "Açılışı Atla (OP)" if "op" in stype else "Kapanışı Atla (ED)",
            }
            intervals.append(entry)
            if stype == "op" or (stype == "mixed-op" and op_best is None):
                op_best = {"startTime": st, "endTime": en}
            elif stype == "ed" or (stype == "mixed-ed" and ed_best is None):
                ed_best = {"startTime": st, "endTime": en}

        found = bool(intervals)
        skip_entry = {
            "found": found,
            "op": op_best,
            "ed": ed_best,
            "intervals": intervals,
            "cachedAt": now,
        }
        with _aniskip_cache_lock:
            fresh_skip = _read_json_dict(resolve_runtime_path("ANISKIP_CACHE_PATH"), _aniskip_cache_lock, raise_on_io_error=True)
            fresh_skip[cache_key] = skip_entry
            _write_json_atomic(resolve_runtime_path("ANISKIP_CACHE_PATH"), fresh_skip, _aniskip_cache_lock)
        return {
            "status": "ok",
            "animeId": anime_id,
            "malId": int(mal_id),
            "episode": ep_num,
            "found": found,
            "op": op_best,
            "ed": ed_best,
            "intervals": intervals,
            "offline": False,
            "source": "aniskip",
        }


class AnimeNewsService:
    """
    Zero-dependency RSS anime news aggregator (Anime News Network & MyAnimeList)
    with local disk caching, library title matching, offline fallbacks, and
    on-demand batch Turkish translation/summarization via GeminiAIService.
    """

    CACHE_TTL_SEC = 1800
    RSS_FEEDS: Tuple[Tuple[str, str], ...] = (
        ("Anime News Network", "https://www.animenewsnetwork.com/all/rss.xml"),
        ("MyAnimeList", "https://myanimelist.net/rss/news.xml"),
    )

    FALLBACK_NEWS_ITEMS: List[Dict[str, Any]] = [
        {
            "id": "fb_kimetsu_mugen",
            "title": "Demon Slayer: Kimetsu no Yaiba Infinity Castle Film Trilogy Reveals New Production Details",
            "summary": "ufotable highlights theatrical animation milestones and international screening momentum for the Infinity Castle arc adaptation.",
            "titleTr": "Kimetsu no Yaiba: Mugen Jou-hen Üçlemesinden Yeni Yapım Detayları",
            "summaryTr": "ufotable stüdyosu, Sonsuz Kale (Infinity Castle) film üçlemesinin sinema gösterimleri ve yapım süreciyle ilgili yeni ayrıntılar paylaştı.",
            "link": "https://www.animenewsnetwork.com/news/",
            "source": "Anime News Network",
            "category": "duyuru",
            "publishedAt": "2026-11-15T12:00:00+00:00",
            "publishedTs": 1794744000,
            "searchQuery": "Kimetsu no Yaiba",
        },
        {
            "id": "fb_steins_gate",
            "title": "Steins;Gate 15th Anniversary Retrospective & Blu-ray Archive Project Announced",
            "summary": "White Fox and MAGES celebrate the classic time-travel thriller with new commemorative artwork and orchestral concert dates.",
            "titleTr": "Steins;Gate İçin 15. Yıl Dönümü Özel Projesi ve Konser Duyurusu",
            "summaryTr": "White Fox ve MAGES, klasik zaman yolculuğu gerilimi Steins;Gate için yeni illüstrasyonlar ve özel orkestra etkinliği duyurdu.",
            "link": "https://myanimelist.net/news",
            "source": "MyAnimeList",
            "category": "duyuru",
            "publishedAt": "2026-11-14T15:30:00+00:00",
            "publishedTs": 1794670200,
            "searchQuery": "Steins;Gate",
        },
        {
            "id": "fb_cyberpunk_edgerunners",
            "title": "Studio Trigger Reflects on Cyberpunk: Edgerunners Success & Upcoming Night City Animation",
            "summary": "Directors discuss the visual pacing, soundtrack design, and enduring fan reception behind the Netflix sci-fi hit.",
            "titleTr": "Studio Trigger'dan Cyberpunk: Edgerunners ve Yeni Night City Projeleri Açıklaması",
            "summaryTr": "Yönetmen ekibi, Cyberpunk: Edgerunners'ın görsel dili ve yeni Night City animasyon projelerinin perde arkasını anlattı.",
            "link": "https://www.animenewsnetwork.com/news/",
            "source": "Anime News Network",
            "category": "anime",
            "publishedAt": "2026-11-13T10:15:00+00:00",
            "publishedTs": 1794564900,
            "searchQuery": "Cyberpunk: Edgerunners",
        },
        {
            "id": "fb_summertime_render",
            "title": "Summertime Render Creator Shares Behind-the-Scenes Mystery Storyboarding Insights",
            "summary": "Yasuki Tanaka and OLM staff revisit Hitogashima's time-loop suspense structure and key sound direction choices.",
            "titleTr": "Summertime Render Ekibinden Zaman Döngüsü Kurgusu ve Sahne Arkası Paylaşımı",
            "summaryTr": "Yazar Yasuki Tanaka ve OLM ekibi, Hitogashima adasında geçen zaman döngüsü geriliminin kurgu ve ses tasarımı detaylarını paylaştı.",
            "link": "https://myanimelist.net/news",
            "source": "MyAnimeList",
            "category": "anime",
            "publishedAt": "2026-11-12T09:00:00+00:00",
            "publishedTs": 1794474000,
            "searchQuery": "Summertime Render",
        },
        {
            "id": "fb_86_eighty_six",
            "title": "86: Eighty Six Novel & Anime Staff Spotlight Mechanical Design Archive",
            "summary": "A-1 Pictures releases curated production materials showcasing the Juggernaut and Reginleif combat choreography.",
            "titleTr": "86: Eighty Six İçin Özel Mekanik Tasarım ve Yapım Arşivi Yayınlandı",
            "summaryTr": "A-1 Pictures, serideki Juggernaut ve Reginleif savaş koreografilerinin sahne arkası tasarım arşivini paylaştı.",
            "link": "https://www.animenewsnetwork.com/news/",
            "source": "Anime News Network",
            "category": "anime",
            "publishedAt": "2026-11-11T14:20:00+00:00",
            "publishedTs": 1794406800,
            "searchQuery": "86: Eighty Six",
        },
        {
            "id": "fb_odd_taxi",
            "title": "Odd Taxi Scriptwriter Kazuya Konomoto Discusses Multi-Perspective Crime Storytelling",
            "summary": "An interview exploring how interconnected dialogue threads shaped the acclaimed mystery ensemble.",
            "titleTr": "Odd Taxi Senaristi Kazuya Konomoto Çok Katmanlı Gizem Anlatımını Değerlendirdi",
            "summaryTr": "Yeni röportajda serinin ödüllü diyalog yapısı ve birbirine bağlanan suç ağı kurgusunun nasıl tasarlandığı ele alındı.",
            "link": "https://myanimelist.net/news",
            "source": "MyAnimeList",
            "category": "anime",
            "publishedAt": "2026-11-10T11:00:00+00:00",
            "publishedTs": 1794308400,
            "searchQuery": "Odd Taxi",
        },
    ]

    @staticmethod
    def _strip_html(raw_text: str) -> str:
        if not raw_text:
            return ""
        txt = html.unescape(str(raw_text))
        txt = re.sub(r"<[^>]+>", " ", txt)
        txt = re.sub(r"\s+", " ", txt).strip()
        return txt

    @staticmethod
    def _classify_category(title: str, raw_cat: str = "") -> str:
        combined = f"{title} {raw_cat}".lower()
        if any(tok in combined for tok in ("trailer", "teaser", "pv", "key visual", "visual", "season", "sequel", "movie", "film", "announce", "premiere", "broadcast")):
            return "duyuru"
        if any(tok in combined for tok in ("manga", "light novel", "one-shot", "comic")):
            return "manga"
        return "anime"

    @staticmethod
    def _parse_pub_date(raw_date: str) -> Tuple[str, int]:
        raw = (raw_date or "").strip()
        if not raw:
            now = int(time.time())
            return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)), now
        try:
            dt = email.utils.parsedate_to_datetime(raw)
            ts = int(dt.timestamp())
            return dt.isoformat(), ts
        except Exception:
            pass
        try:
            clean = raw.replace("Z", "+00:00")
            from datetime import datetime
            dt = datetime.fromisoformat(clean)
            return dt.isoformat(), int(dt.timestamp())
        except Exception:
            now = int(time.time())
            return raw, now

    @staticmethod
    def _find_first_tag(node: ET.Element, *tags: str) -> Optional[ET.Element]:
        for tag in tags:
            el = node.find(tag)
            if el is not None:
                return el
        return None

    @classmethod
    def _parse_rss_feed(cls, source_name: str, xml_bytes: bytes) -> List[Dict[str, Any]]:
        if not xml_bytes:
            return []
        if xml_bytes.startswith((b"\xff\xfe", b"\xfe\xff")) or b"\x00" in xml_bytes:
            raise ValueError("Unsupported UTF-16/binary XML encoding rejected")
        try:
            xml_text = xml_bytes.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("RSS feed must be valid UTF-8") from exc
        xml_low = xml_text.lower()
        if "<!doctype" in xml_low or "<!entity" in xml_low:
            raise ValueError("Unsafe XML directive (DOCTYPE/ENTITY) rejected")
        items: List[Dict[str, Any]] = []
        root = ET.fromstring(xml_text)
        candidates = root.findall(".//item")
        if not candidates:
            candidates = root.findall(".//{http://www.w3.org/2005/Atom}entry")

        for node in candidates[:18]:
            title_el = cls._find_first_tag(node, "title", "{http://www.w3.org/2005/Atom}title")
            link_el = cls._find_first_tag(node, "link", "{http://www.w3.org/2005/Atom}link")
            desc_el = cls._find_first_tag(
                node,
                "description",
                "{http://www.w3.org/2005/Atom}summary",
                "{http://www.w3.org/2005/Atom}content",
            )
            date_el = cls._find_first_tag(
                node,
                "pubDate",
                "{http://www.w3.org/2005/Atom}updated",
                "{http://www.w3.org/2005/Atom}published",
            )
            cat_els = node.findall("category")

            title = cls._strip_html("".join(title_el.itertext()) if title_el is not None else "")
            if not title:
                continue
            link = ""
            if link_el is not None:
                link = _sanitize_watchlist_url((link_el.text or link_el.attrib.get("href") or "").strip())
            if link and not link.lower().startswith(("http://", "https://")):
                link = ""
            summary = cls._strip_html("".join(desc_el.itertext()) if desc_el is not None else "")
            if len(summary) > 360:
                summary = summary[:357].rsplit(" ", 1)[0] + "..."
            raw_cats = " ".join((c.text or c.attrib.get("term") or "") for c in cat_els)
            category = cls._classify_category(title, raw_cats)
            iso_date, ts = cls._parse_pub_date("".join(date_el.itertext()) if date_el is not None else "")
            item_hash = hashlib.sha256(f"{source_name}|{link or title}".encode("utf-8")).hexdigest()[:12]
            items.append({
                "id": f"rss_{item_hash}",
                "title": title,
                "summary": summary or title,
                "link": link,
                "source": source_name,
                "category": category,
                "publishedAt": iso_date,
                "publishedTs": ts,
                "searchQuery": title[:80],
            })
        return items

    @classmethod
    def _match_library_anime(cls, item: Dict[str, Any], animes: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        haystack = f"{item.get('title', '')} {item.get('summary', '')}".lower()
        for anime in animes:
            candidates: List[str] = []
            for key in ("title", "originalTitle", "folderName"):
                val = str(anime.get(key) or "").strip()
                if val:
                    candidates.append(val)
                    if ":" in val:
                        head = val.split(":", 1)[0].strip()
                        if len(head) >= 5:
                            candidates.append(head)
            for cand in candidates:
                low = cand.lower()
                if len(low) < 4:
                    if re.search(rf"\b{re.escape(low)}\b", haystack):
                        return anime
                elif low in haystack:
                    return anime
        return None

    @classmethod
    def _enrich_items(cls, raw_items: List[Dict[str, Any]], library_service: Any, translations: Dict[str, Any]) -> List[Dict[str, Any]]:
        animes: List[Dict[str, Any]] = []
        try:
            lib = library_service.scan()
            animes = lib.get("animes") or []
        except Exception:
            animes = []

        enriched: List[Dict[str, Any]] = []
        for raw in raw_items:
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            item_id = str(item.get("id") or "")
            matched = cls._match_library_anime(item, animes)
            item["inLibrary"] = bool(matched)
            item["matchedAnimeId"] = str(matched.get("id") or "") if matched else ""
            item["matchedAnimeTitle"] = str(matched.get("title") or "") if matched else ""
            if matched:
                item["searchQuery"] = str(matched.get("title") or item.get("searchQuery") or item.get("title") or "")
            else:
                item["searchQuery"] = str(item.get("searchQuery") or item.get("title") or "")[:80]

            tr = translations.get(item_id) if isinstance(translations.get(item_id), dict) else {}
            if tr.get("titleTr"):
                item["titleTr"] = str(tr["titleTr"])
            if tr.get("summaryTr"):
                item["summaryTr"] = str(tr["summaryTr"])
            item.setdefault("titleTr", "")
            item.setdefault("summaryTr", "")
            enriched.append(item)
        return enriched

    @classmethod
    def fetch_news(cls, library_service: Any, force_refresh: bool = False) -> Dict[str, Any]:
        cache = _read_json_dict(resolve_runtime_path("NEWS_CACHE_PATH"), _news_cache_lock)
        translations = cache.get("translations") if isinstance(cache.get("translations"), dict) else {}
        cached_items = cache.get("items") if isinstance(cache.get("items"), list) else []
        fetched_at = float(cache.get("fetchedAt") or 0)
        now = int(time.time())

        if not force_refresh and cached_items and (now - fetched_at) < cls.CACHE_TTL_SEC:
            enriched = cls._enrich_items(cached_items, library_service, translations)
            return {
                "status": "ok",
                "items": enriched,
                "fetchedAt": int(fetched_at),
                "cached": True,
                "offline": bool(cache.get("offline", False)),
            }

        live_items: List[Dict[str, Any]] = []
        seen_ids = set()
        for source_name, feed_url in cls.RSS_FEEDS:
            try:
                req = urllib.request.Request(
                    feed_url,
                    headers={"User-Agent": f"Alcheire/{SERVER_VERSION} (+local-reader)", "Accept": "application/rss+xml, application/xml, text/xml"},
                )
                with safe_urlopen(req, timeout=5, field_name="newsRssFeed") as resp:
                    xml_bytes = _read_bounded(resp, 2 * 1024 * 1024, "RSS feed")
                for entry in cls._parse_rss_feed(source_name, xml_bytes):
                    eid = entry["id"]
                    if eid not in seen_ids:
                        seen_ids.add(eid)
                        live_items.append(entry)
            except Exception as exc:
                logger.warning("RSS feed fetch/parse failed for %s: %s", source_name, exc)
                continue

        is_offline = False
        if live_items:
            live_items.sort(key=lambda x: int(x.get("publishedTs") or 0), reverse=True)
            final_raw = live_items[:24]
        else:
            is_offline = True
            final_raw = cached_items if cached_items else [dict(x) for x in cls.FALLBACK_NEWS_ITEMS]

        with _news_cache_lock:
            fresh_cache = _read_json_dict(resolve_runtime_path("NEWS_CACHE_PATH"), _news_cache_lock, raise_on_io_error=True)
            merged_translations = (
                dict(fresh_cache.get("translations") or {})
                if isinstance(fresh_cache.get("translations"), dict)
                else {}
            )
            for k, v in translations.items():
                if k not in merged_translations and isinstance(v, dict):
                    merged_translations[k] = v
            # Seed any built-in fallback Turkish translations cleanly without overwriting AI cache
            for raw_entry in final_raw:
                rid = str(raw_entry.get("id") or "")
                if rid and (raw_entry.get("titleTr") or raw_entry.get("summaryTr")) and rid not in merged_translations:
                    merged_translations[rid] = {
                        "titleTr": str(raw_entry.get("titleTr") or ""),
                        "summaryTr": str(raw_entry.get("summaryTr") or ""),
                    }
            _write_json_atomic(
                resolve_runtime_path("NEWS_CACHE_PATH"),
                {
                    "fetchedAt": now,
                    "offline": is_offline,
                    "items": final_raw,
                    "translations": merged_translations,
                },
                _news_cache_lock,
            )
            translations = merged_translations
        enriched = cls._enrich_items(final_raw, library_service, translations)
        return {
            "status": "ok",
            "items": enriched,
            "fetchedAt": now,
            "cached": False,
            "offline": is_offline,
        }

    @classmethod
    def translate_items(cls, library_service: Any, item_ids: Optional[List[str]] = None) -> Dict[str, Any]:
        news_data = cls.fetch_news(library_service, force_refresh=False)
        items = news_data.get("items") or []
        cache = _read_json_dict(resolve_runtime_path("NEWS_CACHE_PATH"), _news_cache_lock)
        translations = dict(cache.get("translations") or {}) if isinstance(cache.get("translations"), dict) else {}

        wanted_set = {str(x).strip() for x in (item_ids or []) if str(x).strip()}
        targets: List[Dict[str, str]] = []
        for item in items:
            iid = str(item.get("id") or "")
            if not iid:
                continue
            if wanted_set and iid not in wanted_set:
                continue
            existing = translations.get(iid) if isinstance(translations.get(iid), dict) else {}
            if existing.get("titleTr") and existing.get("summaryTr"):
                continue
            targets.append({
                "id": iid,
                "title": str(item.get("title") or ""),
                "summary": str(item.get("summary") or "")[:350],
            })
            if len(targets) >= 8:
                break

        if not targets:
            return {
                "status": "ok",
                "translations": translations,
                "translatedCount": 0,
                "usedModel": "cache",
                "alreadyTranslated": True,
            }

        system_prompt = (
            "Sen Alcheire platformunun Türkçe anime editörüsün. Verilen anime haberlerini doğal ve akıcı Türkçeye çevir.\n"
            "SADECE geçerli JSON döndür:\n"
            '{"translations": [{"id": "haber_id", "titleTr": "Türkçe haber başlığı", "summaryTr": "1-2 cümlelik net Türkçe haber özeti"}]}'
        )
        try:
            raw_text, used_model = GeminiAIService._call_gemini(
                "news_translate",
                [{"role": "user", "parts": [{"text": json.dumps({"items": targets}, ensure_ascii=False)}]}],
                system_prompt=system_prompt,
                temperature=0.35,
                max_tokens=2400,
                timeout=22,
            )
        except _MissingGeminiKeyError as exc:
            return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
        parsed = GeminiAIService._extract_json(raw_text)
        out_list = parsed.get("translations") if isinstance(parsed, dict) else None
        if not isinstance(out_list, list):
            raise ValueError("AI çeviri çıktısı beklenen biçimde değil")

        new_tr_map: Dict[str, Dict[str, str]] = {}
        for row in out_list:
            if not isinstance(row, dict):
                continue
            rid = str(row.get("id") or "").strip()
            t_tr = str(row.get("titleTr") or "").strip()
            s_tr = str(row.get("summaryTr") or "").strip()
            if rid and (t_tr or s_tr):
                new_tr_map[rid] = {"titleTr": t_tr, "summaryTr": s_tr}
        newly_added = len(new_tr_map)

        with _news_cache_lock:
            fresh_cache = _read_json_dict(resolve_runtime_path("NEWS_CACHE_PATH"), _news_cache_lock, raise_on_io_error=True)
            merged_tr = dict(fresh_cache.get("translations") or {}) if isinstance(fresh_cache.get("translations"), dict) else {}
            merged_tr.update(new_tr_map)
            fresh_cache["translations"] = merged_tr
            if "items" not in fresh_cache:
                fresh_cache["items"] = items
            if "fetchedAt" not in fresh_cache:
                fresh_cache["fetchedAt"] = int(time.time())
            _write_json_atomic(resolve_runtime_path("NEWS_CACHE_PATH"), fresh_cache, _news_cache_lock)
            translations = merged_tr

        return {
            "status": "ok",
            "translations": translations,
            "translatedCount": newly_added,
            "usedModel": used_model,
            "alreadyTranslated": False,
        }


class _GeminiHTTPError(Exception):
    """Sanitized Google Gemini HTTP error (never embeds API keys)."""
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class _GeminiNetworkError(RuntimeError):
    """Sanitized network/timeout error when calling Gemini API (triggers fail-fast)."""
    pass


class _MissingGeminiKeyError(ValueError):
    """Raised internally when no Google Gemini API key is configured."""
    pass


class GeminiAIService:
    """
    Cloud-only Google Gemini API integration via AI Studio REST (stdlib urllib only).
    Supports smart Auto model routing with 404/429 fallback across active Gemini 3.x & Gemma 4 text models.
    """
    BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
    _EXCLUDE_TOKENS = AI_EXCLUDED_MODEL_TOKENS
    _FAST_INTERACTIVE_CHAIN = (
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-3.1-flash-lite-preview",
        "gemini-flash-lite-latest",
        "gemini-3.8-flash",
        "gemini-3.5-flash",
        "gemini-3-flash-preview",
        "gemma-4-26b-a4b-it",
    )
    _SUBTITLE_CHAIN = (
        "gemini-3.8-flash",
        "gemini-3.5-flash",
        "gemini-3-flash-preview",
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-3.1-flash-lite-preview",
        "gemma-4-26b-a4b-it",
    )

    @classmethod
    def _http_json(
        cls,
        endpoint_path: str,
        api_key: str,
        method: str = "GET",
        payload: Optional[Dict[str, Any]] = None,
        timeout: int = 18,
    ) -> Dict[str, Any]:
        if not api_key:
            raise _MissingGeminiKeyError("Google AI Studio API anahtarı gerekli")
        url = f"{cls.BASE_URL}{endpoint_path}"
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        headers = {
            "x-goog-api-key": api_key,
            "Accept": "application/json",
            "User-Agent": f"Alcheire/{SERVER_VERSION}",
        }
        if body is not None:
            headers["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with safe_urlopen(req, timeout=timeout, field_name="geminiEndpoint") as resp:
                raw = _read_bounded(resp, 10 * 1024 * 1024, "Gemini API response").decode("utf-8", errors="replace")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            err_msg = f"HTTP {exc.code}"
            try:
                raw_err = _read_bounded(exc, 1024 * 1024, "Gemini API error response").decode("utf-8", errors="replace")
                parsed_err = json.loads(raw_err)
                msg = (parsed_err.get("error") or {}).get("message")
                if msg:
                    err_msg = str(msg).replace(api_key, "***")
            except Exception:
                pass
            raise _GeminiHTTPError(int(exc.code), err_msg)
        except urllib.error.URLError as exc:
            reason = str(getattr(exc, "reason", exc)).replace(api_key, "***")
            raise _GeminiNetworkError(f"Google Gemini bağlantı hatası (internet bağlantınızı kontrol edin): {reason}")
        except TimeoutError as exc:
            raise _GeminiNetworkError(f"Google Gemini bağlantı zaman aşımı: {exc}")

    @classmethod
    def _model_rank_key(cls, model_id: str) -> Tuple[int, str]:
        low = model_id.lower()
        if low in cls._FAST_INTERACTIVE_CHAIN:
            return (cls._FAST_INTERACTIVE_CHAIN.index(low), low)
        if "gemma-4-26b" in low:
            return (10, low)
        if "flash-lite" in low:
            return (11, low)
        if "flash" in low and low != "gemini-flash-latest":
            return (12, low)
        if "gemma-4" in low:
            return (13, low)
        if "gemma" in low:
            return (14, low)
        if "pro" not in low:
            return (15, low)
        return (20, low)

    @classmethod
    def test_and_discover(cls, api_key: str) -> List[Dict[str, Any]]:
        """Tests the Google AI Studio API key via GET /v1beta/models and returns active supported text models."""
        data = cls._http_json("/models?pageSize=100", api_key=api_key, method="GET", timeout=15)
        models: List[Dict[str, Any]] = []
        for item in data.get("models") or []:
            if not isinstance(item, dict):
                continue
            methods = item.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            raw_name = str(item.get("name") or "").strip()
            mid = raw_name[7:] if raw_name.startswith("models/") else raw_name
            if not _is_supported_gemini_model(mid):
                continue
            models.append({
                "id": mid,
                "displayName": str(item.get("displayName") or mid),
                "inputTokenLimit": int(item.get("inputTokenLimit") or 0),
                "outputTokenLimit": int(item.get("outputTokenLimit") or 0),
            })
        models.sort(key=lambda m: cls._model_rank_key(m["id"]))
        return models

    @classmethod
    def _select_candidate_models(cls, task_type: str, cfg: Dict[str, Any]) -> List[str]:
        mode = cfg.get("routingMode", "auto")
        preferred = str(cfg.get("preferredModel") or "").strip()
        if mode == "manual" and preferred:
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", preferred) or ".." in preferred:
                raise ValueError("Geçersiz preferredModel formatı")
            return [preferred]

        discovered_ids = [
            str(m.get("id") or "").strip()
            for m in (cfg.get("discoveredModels") or [])
            if isinstance(m, dict) and m.get("id") and _is_supported_gemini_model(str(m.get("id") or ""))
        ]
        base_chain = list(cls._SUBTITLE_CHAIN if task_type == "subtitle" else cls._FAST_INTERACTIVE_CHAIN)

        if discovered_ids:
            disc_set = set(discovered_ids)
            prioritized = [mid for mid in base_chain if mid in disc_set]
            extras = [
                mid for mid in discovered_ids
                if mid not in prioritized
                and "pro" not in mid.lower()
                and mid.lower() != "gemini-flash-latest"
            ]
            raw_chain = prioritized + extras + [mid for mid in base_chain if mid not in prioritized]
        else:
            raw_chain = base_chain

        if preferred and preferred not in raw_chain and _is_supported_gemini_model(preferred):
            raw_chain.append(preferred)

        deduped: List[str] = []
        for mid in raw_chain:
            if mid and mid not in deduped:
                deduped.append(mid)
        return deduped

    @classmethod
    def _call_gemini(
        cls,
        task_type: str,
        contents: List[Dict[str, Any]],
        system_prompt: str = "",
        temperature: float = 0.5,
        max_tokens: int = 2048,
        timeout: int = 18,
    ) -> Tuple[str, str]:
        cfg = load_ai_config()
        api_key = cfg.get("apiKey", "").strip()
        if not api_key:
            raise _MissingGeminiKeyError("Google AI Studio API anahtarı kayıtlı değil. Ayarlar > Yapay Zeka sekmesinden anahtarınızı ekleyin.")

        candidates = cls._select_candidate_models(task_type, cfg)
        is_manual = (cfg.get("routingMode") == "manual" and bool(cfg.get("preferredModel")))
        errors: List[str] = []

        sanitized_contents: List[Dict[str, Any]] = [dict(c) for c in (contents or []) if isinstance(c, dict)]
        while len(sanitized_contents) > 1 and str(sanitized_contents[0].get("role") or "").lower() == "model":
            sanitized_contents.pop(0)

        for model_id in candidates:
            is_gemma = model_id.lower().startswith("gemma")
            req_contents = [dict(c) for c in sanitized_contents]
            payload: Dict[str, Any] = {
                "contents": req_contents,
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                },
            }
            if system_prompt:
                if is_gemma and req_contents:
                    first = dict(req_contents[0])
                    parts = list(first.get("parts") or [])
                    first_txt = str(parts[0].get("text") or "") if parts else ""
                    first["parts"] = [{"text": f"[Talimat]\n{system_prompt}\n\n{first_txt}"}] + parts[1:]
                    req_contents[0] = first
                    payload["contents"] = req_contents
                else:
                    payload["systemInstruction"] = {"parts": [{"text": system_prompt}]}

            try:
                resp = cls._http_json(
                    f"/models/{urllib.parse.quote(model_id, safe='.-_:')}:generateContent",
                    api_key=api_key,
                    method="POST",
                    payload=payload,
                    timeout=timeout,
                )
                cands = resp.get("candidates") or []
                if not cands:
                    fb = resp.get("promptFeedback") or {}
                    reason = fb.get("blockReason") or "Boş yanıt döndü"
                    raise RuntimeError(f"Model yanıt vermedi ({reason})")
                parts = ((cands[0].get("content") or {}).get("parts")) or []
                text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict)).strip()
                if not text:
                    raise RuntimeError("Model boş metin döndürdü")
                return text, model_id
            except _GeminiNetworkError:
                raise
            except _GeminiHTTPError as exc:
                low_msg = exc.message.lower()
                if exc.status in (401, 403) or "api key not valid" in low_msg or "api_key_invalid" in low_msg:
                    raise ValueError(f"Google AI Studio API anahtarı geçersiz veya yetkisiz: {exc.message}")
                errors.append(f"{model_id}: HTTP {exc.status}")
                if not is_manual and exc.status in (400, 404, 429, 500, 503):
                    continue
                if exc.status == 429:
                    raise RuntimeError(f"Seçili model ({model_id}) kotası doldu (429). Otomatik moda geçebilir veya başka model seçebilirsiniz.")
                raise RuntimeError(f"Gemini API hatası ({model_id}): {exc.message}")
            except Exception as exc:
                errors.append(f"{model_id}: {exc}")
                if not is_manual:
                    continue
                raise

        summary = "; ".join(errors[-3:]) if errors else "Uygun model bulunamadı"
        raise RuntimeError(f"Tüm Gemini/Gemma modelleri başarısız oldu ({summary})")

    @staticmethod
    def _extract_json(text: str) -> Any:
        cleaned = (text or "").strip()
        fence = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned, flags=re.IGNORECASE)
        if fence:
            cleaned = fence.group(1).strip()
        try:
            return json.loads(cleaned)
        except Exception:
            pass
        for opener, closer in (("{", "}"), ("[", "]")):
            start = cleaned.find(opener)
            end = cleaned.rfind(closer)
            if start != -1 and end > start:
                snippet = cleaned[start:end + 1]
                try:
                    return json.loads(snippet)
                except Exception:
                    pass
        raise ValueError("Yapay zekadan gelen yanıt JSON olarak çözümlenemedi")

    @staticmethod
    def _extract_ep_number(ep_id: str, ep_state: Any) -> int:
        if isinstance(ep_state, dict):
            try:
                n = int(ep_state.get("episodeNumber") or 0)
                if n > 0:
                    return n
            except (TypeError, ValueError):
                pass
        m = re.search(r"e(\d+)|(\d+)$", str(ep_id or ""), re.IGNORECASE)
        if m:
            try:
                return int(m.group(1) or m.group(2) or 0)
            except (TypeError, ValueError):
                return 0
        return 0

    @classmethod
    def _build_catalog_summary(cls, library_service: Any, limit: int = 80) -> Tuple[List[Dict[str, Any]], Dict[str, Any], Dict[str, Any]]:
        lib = library_service.scan()
        animes = lib.get("animes") or []
        user_state = load_user_state()
        wh_animes = ((user_state.get("watchHistory") or {}).get("animes")) or {}
        extras = user_state.get("userExtras") or {}
        ratings = extras.get("ratings") or {}
        favs = set(extras.get("favorites") or [])

        catalog_compact: List[Dict[str, Any]] = []
        for a in animes[:limit]:
            aid = str(a.get("id") or "")
            slug = str(a.get("slug") or "")
            wh_entry = wh_animes.get(aid) or (wh_animes.get(slug) if slug else None) or {}
            eps_wh = wh_entry.get("episodes") if isinstance(wh_entry.get("episodes"), dict) else {}

            watched_count = 0
            highest_watched_tuple = (0, 0)
            active_ep: Optional[Dict[str, Any]] = None
            active_ep_ts = -1

            for eid, ep_state in eps_wh.items():
                if not isinstance(ep_state, dict):
                    continue
                ep_num = cls._extract_ep_number(eid, ep_state)
                sm = re.search(r"s(\d+)e\d+", str(eid or ""), re.IGNORECASE)
                season_num = int(ep_state.get("seasonNumber") or (int(sm.group(1)) if sm else 1) or 1)
                if _is_ep_completed(ep_state):
                    watched_count += 1
                    if (season_num, ep_num) > highest_watched_tuple:
                        highest_watched_tuple = (season_num, ep_num)
                else:
                    try:
                        pct = float(ep_state.get("watchedPercent") or 0)
                        cur_t = float(ep_state.get("currentTime") or 0)
                        ts = int(ep_state.get("lastUpdated") or 0)
                    except (TypeError, ValueError):
                        pct, cur_t, ts = 0.0, 0.0, 0
                    if (pct > 0 or cur_t > 10) and ts >= active_ep_ts:
                        active_ep_ts = ts
                        active_ep = {
                            "seasonNumber": season_num,
                            "episodeNumber": ep_num,
                            "currentTimeSec": int(round(cur_t)),
                            "watchedPercent": round(pct, 1),
                        }

            highest_watched_ep = highest_watched_tuple[1]
            total_eps = int(a.get("totalEpisodes") or len(a.get("episodes") or []) or 0)
            catalog_compact.append({
                "id": aid,
                "title": a.get("title", ""),
                "genres": a.get("genres") or [],
                "year": a.get("year"),
                "episodes": total_eps,
                "watchedEpisodes": watched_count,
                "highestWatchedSeason": highest_watched_tuple[0],
                "highestWatchedEpisode": highest_watched_ep,
                "activeEpisode": active_ep,
                "purged": bool(a.get("filesPurged")),
                "favorite": aid in favs,
                "userRating": ratings.get(aid) if aid in ratings else ratings.get(slug),
            })
        return catalog_compact, user_state, lib

    @classmethod
    def _collect_bounded_notes(
        cls,
        library_service: Any,
        focus_anime_id: str = "",
        max_episode: int = 0,
        limit: int = 25,
        max_season: int = 0,
    ) -> List[Dict[str, Any]]:
        """
        Collects episode notes and screenshot notes within strict quota bounds:
        - Global mode (focus_anime_id=""): at most `limit` (default 25) most recent notes across all anime.
        - Episode watch mode (focus_anime_id set): only notes matching that anime and (season, episode) <= (max_season, max_episode).
        """
        max_items = max(1, min(30, int(limit or 25)))
        lib = library_service.scan()
        animes = lib.get("animes") or []
        user_state = load_user_state()
        extras = user_state.get("userExtras") or {}

        focus_norm = str(focus_anime_id or "").strip().lower()
        target_ids = set()
        target_titles = set()
        if focus_norm:
            target_ids.add(focus_norm)
            for a in animes:
                aid = str(a.get("id") or "").strip().lower()
                slug = str(a.get("slug") or "").strip().lower()
                title = str(a.get("title") or "").strip().lower()
                if focus_norm in (aid, slug, title):
                    if aid:
                        target_ids.add(aid)
                    if slug:
                        target_ids.add(slug)
                    if title:
                        target_titles.add(title)

        ep_id_map: Dict[str, Tuple[str, str, int, int]] = {}
        anime_title_by_id: Dict[str, str] = {}
        for a in animes:
            aid = str(a.get("id") or "")
            slug = str(a.get("slug") or "")
            title = str(a.get("title") or aid)
            if aid:
                anime_title_by_id[aid.lower()] = title
            if slug:
                anime_title_by_id[slug.lower()] = title
            for ep in a.get("episodes") or []:
                eid = str(ep.get("id") or "").strip()
                if eid:
                    ep_id_map[eid.lower()] = (aid, title, int(ep.get("seasonNumber") or 1), int(ep.get("episodeNumber") or 0))

        def _exceeds_spoiler_bound(season_n: int, ep_n: int) -> bool:
            if max_episode <= 0 and max_season <= 0:
                return False
            if max_season > 0:
                return (season_n, ep_n) > (max_season, max_episode)
            return ep_n > max_episode

        collected: List[Dict[str, Any]] = []

        # 1. User episode notes from userExtras.episodeNotes
        raw_ep_notes = extras.get("episodeNotes")
        if isinstance(raw_ep_notes, dict):
            for key, val in raw_ep_notes.items():
                key_str = str(key or "").strip()
                key_low = key_str.lower()
                if isinstance(val, list):
                    meta = ep_id_map.get(key_low)
                    if meta:
                        aid, atitle, s_num, ep_num = meta
                    else:
                        m = re.match(r"^(.+?)-s(\d+)e(\d+)$", key_low, re.IGNORECASE)
                        aid = m.group(1) if m else key_low
                        s_num = int(m.group(2)) if m else 1
                        ep_num = int(m.group(3)) if m else 0
                        atitle = anime_title_by_id.get(aid.lower(), aid.replace("-", " ").title())
                    if target_ids and aid.lower() not in target_ids and atitle.lower() not in target_titles:
                        continue
                    if _exceeds_spoiler_bound(s_num, ep_num):
                        continue
                    for note_obj in val:
                        if not isinstance(note_obj, dict):
                            continue
                        txt = str(note_obj.get("text") or "").strip()
                        if not txt:
                            continue
                        try:
                            t_sec = max(0, int(round(float(note_obj.get("time") or 0))))
                        except (TypeError, ValueError):
                            t_sec = 0
                        try:
                            c_at = int(note_obj.get("createdAt") or 0)
                        except (TypeError, ValueError):
                            c_at = 0
                        collected.append({
                            "_ts": c_at,
                            "tur": "bolum_notu",
                            "anime": atitle[:80],
                            "sezon": s_num,
                            "bolum": ep_num,
                            "saniye": t_sec,
                            "not": txt[:180],
                        })
                elif isinstance(val, dict):
                    aid = key_low
                    atitle = anime_title_by_id.get(aid, key_str)
                    if target_ids and aid not in target_ids and atitle.lower() not in target_titles:
                        continue
                    for ep_k, txt_v in val.items():
                        txt = str(txt_v or "").strip()
                        if not txt:
                            continue
                        sm = re.search(r"s(\d+)e\d+", str(ep_k), re.IGNORECASE)
                        s_num = int(sm.group(1)) if sm else 1
                        ep_num = cls._extract_ep_number(str(ep_k), None)
                        if _exceeds_spoiler_bound(s_num, ep_num):
                            continue
                        collected.append({
                            "_ts": 0,
                            "tur": "bolum_notu",
                            "anime": atitle[:80],
                            "sezon": s_num,
                            "bolum": ep_num,
                            "saniye": 0,
                            "not": txt[:180],
                        })

        # 2. Screenshot scene notes from Ekran Görüntüleri/screenshots_index.json
        lib_root = getattr(library_service, "library_root", "") or ""
        if lib_root:
            shots_index_path = os.path.join(lib_root, "Ekran Görüntüleri", "screenshots_index.json")
            shots_data = _read_json_dict(shots_index_path, _screenshots_lock)
            for item in (shots_data.get("items") or []):
                if not isinstance(item, dict):
                    continue
                note_txt = str(item.get("note") or "").strip()
                if not note_txt:
                    continue
                aid = str(item.get("animeId") or "").strip()
                atitle = str(item.get("animeTitle") or anime_title_by_id.get(aid.lower(), aid)).strip()
                try:
                    ep_num = int(item.get("episodeNumber") or 0)
                except (TypeError, ValueError):
                    ep_num = 0
                s_num = 1
                if item.get("seasonNumber"):
                    try:
                        s_num = max(1, int(item.get("seasonNumber") or 1))
                    except (TypeError, ValueError):
                        s_num = 1
                if item.get("episodeId"):
                    eid_str = str(item.get("episodeId") or "").lower()
                    meta = ep_id_map.get(eid_str)
                    if meta:
                        s_num = meta[2]
                        if ep_num <= 0:
                            ep_num = meta[3]
                    else:
                        sm = re.search(r"s(\d+)e\d+", eid_str, re.IGNORECASE)
                        if sm:
                            s_num = max(1, int(sm.group(1)))
                if target_ids and aid.lower() not in target_ids and atitle.lower() not in target_titles:
                    continue
                if _exceeds_spoiler_bound(s_num, ep_num):
                    continue
                try:
                    t_sec = max(0, int(round(float(item.get("timestamp") or 0))))
                except (TypeError, ValueError):
                    t_sec = 0
                try:
                    c_at = int(item.get("createdAt") or 0)
                except (TypeError, ValueError):
                    c_at = 0
                collected.append({
                    "_ts": c_at,
                    "tur": "ekran_goruntusu",
                    "anime": atitle[:80],
                    "sezon": s_num,
                    "bolum": ep_num,
                    "saniye": t_sec,
                    "not": note_txt[:180],
                })

        collected.sort(key=lambda x: int(x.get("_ts") or 0), reverse=True)
        bounded: List[Dict[str, Any]] = []
        for entry in collected[:max_items]:
            bounded.append({k: v for k, v in entry.items() if k != "_ts"})
        return bounded

    @classmethod
    def _build_user_profile_context(cls, library_service: Any) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        catalog_compact, user_state, lib = cls._build_catalog_summary(library_service, limit=80)
        wh = user_state.get("watchHistory") or {}
        extras = user_state.get("userExtras") or {}
        watchlist_raw = extras.get("watchlist") if isinstance(extras.get("watchlist"), list) else []
        watchlist_compact = [
            {
                "title": str(w.get("title") or "")[:90],
                "priority": w.get("priority", "normal"),
                "note": str(w.get("note") or "")[:120],
            }
            for w in watchlist_raw[:25]
            if isinstance(w, dict) and w.get("title")
        ]
        bounded_notes = cls._collect_bounded_notes(library_service, focus_anime_id="", max_episode=0, limit=25)
        ctx = {
            "kutuphane": catalog_compact,
            "devamEdilenSonBolum": wh.get("lastWatched"),
            "izleneceklerListesi": watchlist_compact,
            "sonSahneVeEkranGoruntusuNotlari": bounded_notes,
        }
        return ctx, lib

    @classmethod
    def _build_alcheire_system_prompt(cls, role_instructions: str) -> str:
        cfg = load_ai_config()
        persona = cfg.get("personaStyle", "alcheire_curator")
        spoiler_level = cfg.get("spoilerGuardLevel", "strict")
        custom_inst = str(cfg.get("customInstructions") or "").strip()

        persona_map = {
            "concise_sensei": "Üslubun net, öz, analitik ve maddeli olsun; gereksiz uzatma yapmadan doğrudan bilgi ve izleme sırası ver.",
            "friendly_otaku": "Üslubun sıcak, enerjik ve tutkulu bir anime dostu gibi olsun; sohbet dilini samimi tutarken bilgiden ödün verme.",
            "alcheire_curator": "Sen Alcheire platformunun samimi, bilgili ve güvenilir baş anime küratörü ve teknik rehberisin.",
        }
        spoiler_map = {
            "strict": (
                "KESİN SPOILER KALKANI AKTİF: Kullanıcının her anime serisi için ulaştığı/izlediği bölüm sınırı (watchedEpisodes / highestWatchedEpisode / aktif bölüm) veride verilmiştir. "
                "Kullanıcı açıkça 'spoiler ver' demedikçe, kaldığı bölümden sonrasına ait hiçbir olay örgüsü, ölüm, ihanet veya plot twist bilgisini KESİNLİKLE SÖYLEME VE İMA ETME."
            ),
            "moderate": (
                "DENGELİ SPOILER KORUMASI: İleriki bölümlerin ana sürprizlerini açık etme; yalnızca kullanıcı özellikle sorarsa yüzeysel yönlendirme yap."
            ),
            "off": (
                "SPOILER KALKANI KAPALI (SERBEST MOD): Kullanıcı spoiler kısıtlamasını kapattı. Serilerin ilerleyen bölümleri, finalleri, karakter akıbetleri, manga/devam materyalleri ve tüm olay örgüsü hakkında kısıtlama olmadan açıkça konuşabilirsin."
            ),
        }
        spoiler_rule = spoiler_map.get(spoiler_level, spoiler_map["strict"])
        site_knowledge = (
            "Alcheire Site Özellikleri ve Güncel Konumları (kullanıcı sorarsa doğru yerleriyle açıkla, olmayan özellik uydurma):\n"
            "- Oynatıcı & Konfor Paketi: Z tuşu ile yanlışlıkla sarma geri alma ('Eski Dakikaya Dön'), L tuşu ile Ekran Kilidi, zaman çubuğunda canlı sahne önizleme ve kare/not noktalarında tam saniyeye kilitleme (Ayarlar -> Oynatıcı üzerinden kapatılabilir), S/O tuşu ile Opening/Ending atlama (AniSkip destekli), T Sinema Modu, F Tam Ekran, ,/. Kare Kare ilerleme; Araçlar menüsünde %100–%200 WebAudio Ses Yükseltici, A–B Sahne Döngüsü, 21:9 / Zoom En-Boy Oranları, Gece Işığı/Görüntü Filtreleri ve Uyku Zamanlayıcısı; Ekran Görüntüsü & Sahne Notları, altyazı stil özelleştirme, G/H ile altyazı senkron ayarı ve AI Türkçe Altyazı Çevirisi (.srt/.ass/.vtt -> .tr.vtt).\n"
            "- Seri Detay Sayfası (/series/<id>): Herhangi bir animeye tıklandığında 3 sekmeli detay sayfası açılır — 'Bölümler' (kaldığın yerden devam et & diskteki eksik bölüm tespiti), 'Kadro & Karakterler' ve 'Kareler & Notlar'.\n"
            "- Global Komut Paleti (Ctrl+K) & Altyazı Replik Arama: Üst arama çubuğundaki Ctrl+K butonu veya Ctrl+K kısayolu ile tüm animeler, site komutları ve diskteki altyazı replikleri içinde Türkçe karakter duyarlı olmadan anlık arama yapılabilir.\n"
            "- Kütüphane & Keşif: Çevrimdışı Kasa (OPFS + IndexedDB — bölümleri tarayıcı hafızasına indirip sunucu kapalıyken bile telefondan/tabletten internetsiz izleme), İstatistik & Koleksiyonlar (izleme ısı haritası, özel koleksiyonlar, yer açma/arşivleme), Ne İzlesem? (AI + AniList önerileri), Anime Haberleri (otomatik Türkçe çeviri).\n"
            "- AniList Hesap & Tek Tuşla Aktarım: Üst bardaki AniList penceresinde 3 sekme bulunur — 'Hesabım & Listeler', 'Yerel -> AniList Farkı' ve 'Toplu Aktarım' (429 hız sınırı korumalı) ile %90 izlenince otomatik işleyen Auto-Scrobble.\n"
            "- Ayarlar, Dil & Kurulum: Ayarlar -> Görünüm (veya üst bar) üzerinden TR / EN / DE arayüz dili değiştirilebilir. Ayarlar -> Bilgilendirme & Kurulum sekmesinden 'Klasör Seç...' butonu veya metin kutusuyla yerel kütüphane klasör yolu değiştirilip sunucuyu kapatmadan yeniden taranabilir. Ayarlar -> Veri & Gelişmiş bölümünden JSON v2 tam yedek alınabilir, tüm yerel tarayıcı verileri sıfırlanabilir, 'Tarayıcı kapanınca otomatik durdur' switch'i açılabilir veya 'Sunucuyu Kapat' ile sunucu durdurulabilir.\n"
            "- Telefon / LAN Bağlantısı: Üst bardaki Mobil (QR) ikonuyla aynı Wi-Fi ağındaki telefon veya tabletten http://<PC-IP>:5000 adresine bağlanılabilir; izleme geçmişi otomatik eşitlenir.\n"
            "- Gizli Tema (Kızıl Simya): Üst bardaki Alcheire A logosunun üzerinde fareyle 5 saniye bekleyince (mobilde 5 sn basılı tutunca) kızıl yıldırımlarla obsidyen & kan kızılı Kızıl Simya teması açılır; açıldıktan sonra Ayarlar -> Görünüm & Pil sekmesinden de Klasik <-> Kızıl Simya değiştirilebilir.\n"
            "- Alcheire AI Asistan Çekmecesi: Üst menüdeki '✦ AI' butonu veya Alt + A kısayoluyla herhangi bir sayfadan açılıp kapanır."
        )

        parts = [
            "Sen Alcheire uygulamasının yerleşik yapay zeka asistanısın. Tüm cevaplarını akıcı Türkçe ver.",
            persona_map.get(persona, persona_map["alcheire_curator"]),
            spoiler_rule,
            "Anime uzmanlığı alanların: İzleme sırası (watch order, OVA/film/sezon bağlantıları), Canon vs Filler bölümler, stüdyo/yönetmen geçmişi, karakter hatırlatmaları ve tematik eşleştirmeler.",
            site_knowledge,
        ]
        if custom_inst:
            parts.append(f"Kullanıcının Özel Görev & Eğitim Talimatı (öncelikli uygula):\n{custom_inst}")
        if role_instructions:
            parts.append(f"Bu Göreve Özel Kural:\n{role_instructions}")
        return "\n\n".join(parts)

    @classmethod
    def recommend(cls, library_service: Any, query: str, anime_id: str = "") -> Dict[str, Any]:
        ctx, lib = cls._build_user_profile_context(library_service)
        catalog_compact = ctx["kutuphane"]
        animes_by_id = lib.get("animes_by_id") or {}
        animes_by_slug = lib.get("animes_by_slug") or {}
        anchor = (animes_by_slug.get(anime_id) or animes_by_id.get(anime_id)) if anime_id else None

        prompt_data = {
            "istek": query.strip() or "Zevkime, notlarıma ve izleme geçmişime göre bu akşam izleyebileceğim en iyi animeleri öner.",
            "odakAnime": {"id": anchor.get("id"), "title": anchor.get("title"), "genres": anchor.get("genres")} if anchor else None,
            "kutuphane": catalog_compact,
            "izleneceklerListesi": ctx["izleneceklerListesi"],
            "sonNotlar": ctx["sonSahneVeEkranGoruntusuNotlari"],
        }
        spoiler_level = load_ai_config().get("spoilerGuardLevel", "strict")
        reason_hint = "1-2 cümle Türkçe gerekçe" if spoiler_level == "off" else "1-2 cümle spoylersız Türkçe gerekçe"
        system_prompt = cls._build_alcheire_system_prompt(
            "Kullanıcının ruh haline, isteğine, izlediklerine, puanlarına, İzlenecekler listesine ve son sahne notlarına göre 5 ila 6 anime öner. "
            "Hem kütüphanede olanlardan hem de kütüphanede olmayan (searchQuery ile aranabilecek) güçlü adaylardan karışım sun (kullanıcı özellikle sadece kütüphane ya da sadece yeni seri istemedikçe). "
            "Kütüphanede 'purged: true' veya (episodes > 0 ve watchedEpisodes >= episodes) olanları bitirilmiş say ve tekrar önerme (kullanıcı tekrar izlemek istediğini belirtmedikçe). "
            "SADECE geçerli JSON döndür:\n"
            f'{{"summary": "1-2 cümle Türkçe özet", "recommendations": [{{"title": "Anime Adı", "inLibrary": true, "localId": "varsa kütüphanedeki id yoksa boş", "matchScore": 94, "genres": ["Tür1", "Tür2"], "reason": "{reason_hint}", "searchQuery": "Arama için İngilizce veya Romaji ad"}}]}}'
        )
        try:
            raw_text, used_model = cls._call_gemini(
                "recommend",
                [{"role": "user", "parts": [{"text": json.dumps(prompt_data, ensure_ascii=False)}]}],
                system_prompt=system_prompt,
                temperature=0.55,
                max_tokens=2200,
            )
        except _MissingGeminiKeyError as exc:
            return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
        parsed = cls._extract_json(raw_text)
        if not isinstance(parsed, dict):
            raise ValueError("Öneri çıktısı beklenen biçimde değil")

        by_title_low = {str(a.get("title") or "").strip().lower(): a for a in (lib.get("animes") or [])}
        enriched_recs: List[Dict[str, Any]] = []
        for rec in (parsed.get("recommendations") or [])[:8]:
            if not isinstance(rec, dict):
                continue
            lid = str(rec.get("localId") or "").strip()
            title = str(rec.get("title") or "").strip()
            matched = animes_by_slug.get(lid) or animes_by_id.get(lid) or by_title_low.get(title.lower())
            enriched_recs.append({
                "title": matched.get("title") if matched else title,
                "inLibrary": bool(matched),
                "localId": matched.get("id") if matched else "",
                "coverImage": matched.get("coverImage") if matched else "",
                "filesPurged": bool(matched.get("filesPurged")) if matched else False,
                "matchScore": max(1, min(100, int(rec.get("matchScore") or 85))),
                "genres": [str(g) for g in (rec.get("genres") or (matched.get("genres") if matched else []) or [])[:4]],
                "reason": str(rec.get("reason") or "").strip(),
                "searchQuery": str(rec.get("searchQuery") or title).strip(),
            })
        return {
            "status": "ok",
            "model": used_model,
            "summary": str(parsed.get("summary") or "").strip(),
            "recommendations": enriched_recs,
        }

    @classmethod
    def analyze_taste(cls, library_service: Any) -> Dict[str, Any]:
        ctx, _lib = cls._build_user_profile_context(library_service)
        catalog_compact = ctx["kutuphane"]
        genre_counts: Dict[str, int] = {}
        completed: List[str] = []
        in_progress: List[str] = []
        favorites: List[str] = []
        rated: List[Dict[str, Any]] = []

        for item in catalog_compact:
            w = item["watchedEpisodes"]
            tot = item["episodes"]
            if item["favorite"]:
                favorites.append(item["title"])
            if item["userRating"] is not None:
                rated.append({"title": item["title"], "score": item["userRating"]})
            if item["purged"] or (tot > 0 and w >= tot):
                completed.append(item["title"])
            elif w > 0:
                in_progress.append(f"{item['title']} ({w}/{tot})")
            weight = max(1, w) if (w > 0 or item["favorite"] or item["purged"]) else 0
            if weight > 0:
                for g in item["genres"]:
                    genre_counts[g] = genre_counts.get(g, 0) + weight

        top_genres = sorted(genre_counts.items(), key=lambda kv: kv[1], reverse=True)[:10]
        summary_payload = {
            "toplamAnime": len(catalog_compact),
            "tamamlananlar": completed[:25],
            "devamEdenler": in_progress[:20],
            "favoriler": favorites[:20],
            "puanlananlar": sorted(rated, key=lambda x: float(x.get("score") or 0), reverse=True)[:20],
            "baskinTurlerAgirlikli": top_genres,
            "digerKutuphane": [c["title"] for c in catalog_compact if c["watchedEpisodes"] == 0][:20],
            "izleneceklerListesi": ctx["izleneceklerListesi"],
            "sonSahneNotlari": ctx["sonSahneVeEkranGoruntusuNotlari"],
        }
        system_prompt = cls._build_alcheire_system_prompt(
            "Kullanıcının izleme verilerine, puanlarına, favorilerine, İzlenecekler listesine ve aldığı son sahne notlarına göre Türkçe, keyifli, isabetli ve somut bir izleme kişiliği analizi çıkar. "
            "SADECE geçerli JSON döndür:\n"
            '{"archetype": "Kısa çekici arketip adı", "headline": "1-2 cümle vurucu özet", "strengths": ["Güçlü eğilim 1", "Eğilim 2", "Eğilim 3"], "blindSpots": ["Az keşfedilen tür/tema önerisi 1", "Öneri 2"], "nextStepAdvice": "Kütüphaneden veya dışarıdan somut bir sonraki adım tavsiyesi"}'
        )
        try:
            raw_text, used_model = cls._call_gemini(
                "taste",
                [{"role": "user", "parts": [{"text": json.dumps(summary_payload, ensure_ascii=False)}]}],
                system_prompt=system_prompt,
                temperature=0.65,
                max_tokens=1200,
            )
        except _MissingGeminiKeyError as exc:
            return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
        parsed = cls._extract_json(raw_text)
        if not isinstance(parsed, dict):
            raise ValueError("Zevk analizi JSON çıktısı beklenmedik biçimde")
        return {
            "status": "ok",
            "model": used_model,
            "analysis": {
                "archetype": str(parsed.get("archetype") or "Anime Kaşifi"),
                "headline": str(parsed.get("headline") or ""),
                "strengths": [str(x) for x in (parsed.get("strengths") or [])[:5]],
                "blindSpots": [str(x) for x in (parsed.get("blindSpots") or [])[:4]],
                "nextStepAdvice": str(parsed.get("nextStepAdvice") or ""),
            },
        }

    @classmethod
    def episode_recap(
        cls,
        library_service: Any,
        anime_id: str,
        episode_number: int,
        season_number: int = 1,
    ) -> Dict[str, Any]:
        anime = library_service.get_anime(anime_id)
        if not anime:
            raise ValueError(f"Anime '{anime_id}' bulunamadı")
        ep_num = max(1, int(episode_number or 1))
        season_num = max(1, int(season_number or 1))
        canonical_id = str(anime.get("id") or anime_id)
        enrich_all = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        cached_enrich = enrich_all.get(canonical_id) or enrich_all.get(anime_id) or {}
        ep_titles = cached_enrich.get("episodeTitles") if isinstance(cached_enrich.get("episodeTitles"), dict) else {}

        prior_eps: List[Dict[str, Any]] = []
        for ep in anime.get("episodes") or []:
            s_num = max(1, int(ep.get("seasonNumber") or 1))
            num = int(ep.get("episodeNumber") or 0)
            if num >= 1 and (s_num, num) < (season_num, ep_num):
                prior_eps.append({
                    "season": s_num,
                    "episode": num,
                    "title": (ep_titles.get(str(num)) if s_num == 1 else None) or ep.get("title") or f"{s_num}. Sezon {num}. Bölüm",
                })

        is_series_start = (season_num == 1 and ep_num == 1)
        if is_series_start:
            prior_notes = []
        else:
            note_max_season = season_num if ep_num > 1 else max(1, season_num - 1)
            note_max_ep = (ep_num - 1) if ep_num > 1 else 999999
            prior_notes = cls._collect_bounded_notes(
                library_service,
                focus_anime_id=canonical_id,
                max_episode=note_max_ep,
                max_season=note_max_season,
                limit=25,
            )

        if is_series_start:
            role_inst = (
                "Kullanıcı şimdi serinin 1. sezon 1. bölümüne başlıyor. Sadece serinin genel başlangıç dünyasını ve temel konusunu SPOILERSIZ şekilde 3-4 cümleyle Türkçe tanıt. "
                "İlerleyen bölümlerden veya sürprizlerden KESİNLİKLE bahsetme."
            )
        else:
            season_prefix = f"{season_num}. sezon " if season_num > 1 else ""
            role_inst = (
                f"Kullanıcı şu an {season_prefix}{ep_num}. bölümü izlemeye hazırlanıyor. "
                f"SADECE {season_num}. sezon {ep_num}. bölümden ÖNCEKİ bölümlerdeki olayları ve temel durumu SPOILERSIZ Türkçe özetle. "
                f"{season_num}. sezon {ep_num}. bölüm ve sonrasındaki olayları, ölümleri veya plot twistleri KESİNLİKLE SÖYLEME. "
                "Kullanıcının kendi eklediği bölüm ve ekran görüntüsü notlarına da dikkat edip önemli bağlantıları hatırlat; bilgin kısıtlıysa uydurma detay ekleme."
            )
        system_prompt = cls._build_alcheire_system_prompt(role_inst)
        payload = {
            "animeTitle": anime.get("title"),
            "originalTitle": anime.get("originalTitle"),
            "genres": anime.get("genres"),
            "synopsis": anime.get("synopsis"),
            "suAnIzlenecekSezon": season_num,
            "suAnIzlenecekBolum": ep_num,
            "oncekiBolumler": prior_eps[-24:],
            "kullaniciNotlari": prior_notes,
        }
        try:
            recap_text, used_model = cls._call_gemini(
                "recap",
                [{"role": "user", "parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}],
                system_prompt=system_prompt,
                temperature=0.4,
                max_tokens=900,
            )
        except _MissingGeminiKeyError as exc:
            return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
        return {
            "status": "ok",
            "model": used_model,
            "animeTitle": anime.get("title"),
            "seasonNumber": season_num,
            "upToEpisode": max(0, ep_num - 1),
            "recap": recap_text,
        }

    @staticmethod
    def _parse_chat_image_data(raw_data: str) -> Optional[Tuple[str, str]]:
        """Validates an optional base64 data-URL screenshot for multimodal Gemini chat."""
        s = str(raw_data or "").strip()
        if not s:
            return None
        m = re.match(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", s, flags=re.IGNORECASE)
        if not m:
            raise ValueError("Geçersiz görsel formatı (PNG, JPEG veya WEBP bekleniyor)")
        fmt = m.group(1).lower()
        mime_type = "image/jpeg" if fmt in ("jpg", "jpeg") else f"image/{fmt}"
        clean_b64 = re.sub(r"\s+", "", m.group(2))
        try:
            raw_bytes = base64.b64decode(clean_b64, validate=True)
        except Exception:
            raise ValueError("Görsel base64 verisi çözümlenemedi")
        if len(raw_bytes) > 4 * 1024 * 1024:
            raise ValueError("Ekran görüntüsü boyutu 4 MB sınırını aşıyor")
        if not _is_valid_image_bytes(raw_bytes):
            raise ValueError("Geçersiz görsel imzası (PNG, JPEG veya WEBP olmalı)")
        return mime_type, clean_b64

    @classmethod
    def anime_chat(
        cls,
        library_service: Any,
        anime_id: str,
        episode_number: int,
        message: str,
        history: Optional[List[Dict[str, Any]]] = None,
        season_number: int = 1,
        mode: str = "",
        image_data: str = "",
    ) -> Dict[str, Any]:
        spoiler_level = load_ai_config().get("spoilerGuardLevel", "strict")
        parsed_image = cls._parse_chat_image_data(image_data)
        clean_msg = (message or "").strip()
        if not clean_msg and not parsed_image:
            raise ValueError("Soru metni veya ekran görüntüsü gerekli")
        if not clean_msg and parsed_image:
            if (anime_id or "").strip():
                clean_msg = (
                    "Bu ekran görüntüsündeki sahneyi detaylı yorumla."
                    if spoiler_level == "off"
                    else "Bu ekran görüntüsündeki sahneyi bulunduğum bölüme göre spoylersız yorumla."
                )
            else:
                clean_msg = "Bu ekran görüntüsünü inceleyip yardımcı olur musun?"

        aid_clean = (anime_id or "").strip()
        mode_clean = (mode or "").strip().lower()
        if mode_clean == "site_drawer":
            # Full-site Alcheire Left Drawer AI companion (complete site knowledge + live library/user context + configured spoiler guard)
            ctx, _lib = cls._build_user_profile_context(library_service)
            ctx["aktifKutuphaneKlasoru"] = getattr(library_service, "library_root", DEFAULT_LIBRARY_ROOT)
            al_cache = AniListService.load_account_cache()
            if al_cache:
                ctx["anilistOnbellek"] = {
                    "kullanici": al_cache.get("username") or (al_cache.get("profile") or {}).get("name") or "",
                    "sayilar": al_cache.get("counts") or {},
                }
            active_watch_note = ""
            if aid_clean:
                cur_anime = library_service.get_anime(aid_clean)
                if cur_anime:
                    s_num = max(1, int(season_number or 1))
                    e_num = max(1, int(episode_number or 1))
                    ep_lbl = f"{s_num}. sezon {e_num}. bölüm" if s_num > 1 else f"{e_num}. bölüm"
                    if spoiler_level == "off":
                        active_watch_note = (
                            f"\nKullanıcı şu anda izleme sayfasında '{cur_anime.get('title')}' serisinin {ep_lbl}ünde "
                            f"(Spoiler Kalkanı kapalı; tüm seri hakkında kısıtlama olmadan konuşabilirsin).\n"
                        )
                    elif spoiler_level == "moderate":
                        active_watch_note = (
                            f"\nKullanıcı şu anda izleme sayfasında '{cur_anime.get('title')}' serisinin {ep_lbl}ünde. "
                            f"Bu seri için {ep_lbl} sonrasındaki ana sürprizleri doğrudan açık etme; kullanıcı isterse yüzeysel ipucu verebilirsin.\n"
                        )
                    else:
                        active_watch_note = (
                            f"\nKullanıcı şu anda izleme sayfasında '{cur_anime.get('title')}' serisinin {ep_lbl}ünde. "
                            f"Bu seri için {ep_lbl} sonrasına dair KESİNLİKLE spoiler verme.\n"
                        )
            context_block = json.dumps(ctx, ensure_ascii=False)
            if spoiler_level == "off":
                drawer_spoiler_clause = "SPOILER KALKANI KAPALI: Serilerin sonraki bölümleri, finalleri veya karakter akıbetleri hakkında spoiler kısıtlaması olmadan serbestçe yanıt verebilirsin."
            elif spoiler_level == "moderate":
                drawer_spoiler_clause = "DENGELİ SPOILER KORUMASI: Bitmemiş serilerde ana sürprizleri doğrudan açık etme; yalnızca kullanıcı sorarsa yüzeysel yönlendirme yap."
            else:
                drawer_spoiler_clause = "KESİN SPOILER KALKANI: Bitmemiş hiçbir seri için kullanıcının kaldığı sezon/bölümden (highestWatchedSeason / highestWatchedEpisode / activeEpisode) sonrasına dair spoiler verme veya ima etme."
            role_inst = (
                "Kullanıcı üst menüdeki '✦ AI' butonu (veya Alt + A kısayolu) ile açılan Alcheire AI Asistan Çekmecesi üzerinden seninle sohbet ediyor. "
                "Hem Alcheire uygulamasının tüm özelliklerini/kısayollarını/kurulum adımlarını bilen teknik rehber, hem de kullanıcının kişisel anime kütüphanesi küratörüsün. "
                "Sorulara net, düzenli, kolay okunabilir Türkçe cevaplar ver; kütüphane önerilerinde kullanıcının gerçek serilerini adıyla an. "
                + drawer_spoiler_clause
                + active_watch_note
                + f"\nKullanıcı Kütüphane ve Veri Özeti:\n{context_block}"
            )
        elif aid_clean:
            # Watch-page episode-context mode
            anime = library_service.get_anime(aid_clean)
            if not anime:
                raise ValueError(f"Anime '{aid_clean}' bulunamadı")
            ep_num = max(1, int(episode_number or 1))
            season_num = max(1, int(season_number or 1))
            canonical_id = str(anime.get("id") or aid_clean)
            enrich_all = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
            cached_enrich = enrich_all.get(canonical_id) or enrich_all.get(aid_clean) or {}
            sequels = [
                f"{s.get('relationType', '')}: {s.get('title', '')}"
                for s in (cached_enrich.get("sequels") or [])[:10]
                if isinstance(s, dict)
            ]
            chars = [
                f"{c.get('name', '')} ({c.get('role', '')})"
                for c in (cached_enrich.get("characters") or [])[:10]
                if isinstance(c, dict)
            ]
            user_state = load_user_state()
            wh_anime = ((user_state.get("watchHistory") or {}).get("animes") or {}).get(canonical_id) or {}
            wh_eps = wh_anime.get("episodes") if isinstance(wh_anime.get("episodes"), dict) else {}
            watched_count = sum(1 for e in wh_eps.values() if _is_ep_completed(e))
            extras = user_state.get("userExtras") or {}
            is_fav = canonical_id in (extras.get("favorites") or [])
            user_rating = (extras.get("ratings") or {}).get(canonical_id)
            series_notes = cls._collect_bounded_notes(
                library_service,
                focus_anime_id=canonical_id,
                max_episode=0 if spoiler_level == "off" else ep_num,
                max_season=0 if spoiler_level == "off" else season_num,
                limit=25,
            )

            ep_label = f"{season_num}. sezon {ep_num}. bölüm" if season_num > 1 else f"{ep_num}. bölüm"
            notes_hdr = (
                "Kullanıcının Bu Serideki Sahne/Ekran Görüntüsü Notları"
                if spoiler_level == "off"
                else f"Kullanıcının Bu Serideki Sahne/Ekran Görüntüsü Notları (<= {ep_label})"
            )
            context_block = (
                f"Odak Anime: {anime.get('title')} (Orijinal: {anime.get('originalTitle') or anime.get('title')}, "
                f"Yıl: {anime.get('year')}, Türler: {', '.join(anime.get('genres') or [])}, "
                f"Toplam Bölüm: {anime.get('totalEpisodes')}, İzlenen: {watched_count}, Favori: {is_fav}, Puan: {user_rating}).\n"
                f"Kullanıcı şu anda {ep_label}de.\n"
                f"Kısa Konu: {(anime.get('synopsis') or '')[:450]}\n"
                + (f"Bilinen Karakterler: {', '.join(chars)}\n" if chars else "")
                + (f"İlişkili Yapımlar/Sıra: {', '.join(sequels)}\n" if sequels else "")
                + (f"{notes_hdr}:\n{json.dumps(series_notes, ensure_ascii=False)}\n" if series_notes else "")
            )
            if spoiler_level == "off":
                watch_spoiler_clause = "Spoiler Kalkanı kapalı olduğu için ilerleyen bölümler, final ve karakter akıbetleri dahil tüm seri hakkında serbestçe yanıt verebilirsin.\n\n"
            elif spoiler_level == "moderate":
                watch_spoiler_clause = f"{ep_label} sonrasındaki ana sürprizleri doğrudan açık etme; kullanıcı özellikle sorarsa yüzeysel ipucu verebilirsin.\n\n"
            else:
                watch_spoiler_clause = f"Kullanıcı açıkça spoiler istemedikçe {ep_label} sonrasına ait hiçbir olay, sürpriz veya karakter akıbeti paylaşma.\n\n"
            role_inst = (
                f"Kullanıcı şu an '{anime.get('title')}' serisinin {ep_label}ünü izliyor. "
                + watch_spoiler_clause
                + context_block
            )
        else:
            # Global library-wide Alcheire assistant mode ("Bu akşam ne izlesem?")
            ctx, _lib = cls._build_user_profile_context(library_service)
            context_block = json.dumps(ctx, ensure_ascii=False)
            if spoiler_level == "off":
                global_spoiler_clause = "Spoiler Kalkanı kapalı olduğu için tüm seriler hakkında spoiler kısıtlaması olmadan konuşabilirsin.\n\n"
            elif spoiler_level == "moderate":
                global_spoiler_clause = "Bitmemiş serilerde ana sürprizleri doğrudan açık etme; kullanıcı isterse yüzeysel yönlendirme yap.\n\n"
            else:
                global_spoiler_clause = "Bitmemiş hiçbir seri için kaldığı bölümden (highestWatchedEpisode) sonrasına dair spoiler verme.\n\n"
            role_inst = (
                "Kullanıcı şu an Alcheire ana kütüphane genel asistanıyla sohbet ediyor. "
                "Kullanıcının izleme geçmişi (watchedEpisodes / highestWatchedEpisode / activeEpisode), favorileri, puanları, İzlenecekler listesi ve en güncel 25 ekran görüntüsü/bölüm notu aşağıdadır. "
                "'Bu akşam ne izlesem?', yarıda kalan serilere devam seçimi, not analizi veya Alcheire özellikleriyle ilgili sorulara kütüphanedeki gerçek serileri adıyla anarak yardım et. "
                + global_spoiler_clause
                + f"Kullanıcı Veri Özeti:\n{context_block}"
            )

        system_prompt = cls._build_alcheire_system_prompt(role_inst)
        contents: List[Dict[str, Any]] = []
        if isinstance(history, list):
            for turn in history[-8:]:
                if not isinstance(turn, dict):
                    continue
                role = "model" if str(turn.get("role") or "").lower() in ("model", "assistant") else "user"
                txt = str(turn.get("text") or "").strip()
                if txt:
                    contents.append({"role": role, "parts": [{"text": txt[:2000]}]})
        user_parts: List[Dict[str, Any]] = [{"text": clean_msg[:2000]}]
        if parsed_image:
            img_mime, img_b64 = parsed_image
            user_parts.append({"inlineData": {"mimeType": img_mime, "data": img_b64}})
        contents.append({"role": "user", "parts": user_parts})

        try:
            reply_text, used_model = cls._call_gemini(
                "chat",
                contents,
                system_prompt=system_prompt,
                temperature=0.55,
                max_tokens=1400,
            )
        except _MissingGeminiKeyError as exc:
            return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
        return {"status": "ok", "model": used_model, "reply": reply_text}

    @staticmethod
    def _parse_subtitle_cues(raw_text: str, ext: str) -> List[Tuple[str, str]]:
        """Normalizes .ass/.srt/.vtt into a list of (vtt_time_line, cue_text) tuples."""
        text = raw_text.lstrip("\ufeff")
        if ext == ".ass":
            text = convert_ass_to_vtt(text)
        elif ext == ".srt":
            text = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", text)
            if not text.strip().startswith("WEBVTT"):
                text = "WEBVTT\n\n" + text

        blocks = re.split(r"\r?\n\s*\r?\n", text.strip())
        cues: List[Tuple[str, str]] = []
        for blk in blocks:
            lines = [ln.rstrip("\r") for ln in blk.splitlines() if ln.strip() != ""]
            if not lines:
                continue
            head = lines[0].strip().upper()
            if head.startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
                continue
            arrow_idx = -1
            for idx, ln in enumerate(lines[:3]):
                if "-->" in ln:
                    arrow_idx = idx
                    break
            if arrow_idx == -1:
                continue
            time_line = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", lines[arrow_idx].strip())
            body = "\n".join(lines[arrow_idx + 1:]).strip()
            if not body:
                continue
            cues.append((time_line, body))
        return cues

    @classmethod
    def translate_episode_subtitle(
        cls,
        library_service: Any,
        anime_id: str,
        episode_id: str,
        source_url: str = "",
    ) -> Dict[str, Any]:
        anime = library_service.get_anime(anime_id)
        if not anime:
            raise ValueError(f"Anime '{anime_id}' bulunamadı")
        if anime.get("filesPurged"):
            raise ValueError("Bu animenin video ve altyazı dosyaları kaldırıldığı için çeviri yapılamaz")

        episode: Optional[Dict[str, Any]] = None
        for ep in anime.get("episodes") or []:
            if ep.get("id") == episode_id:
                episode = ep
                break
        if not episode or episode.get("purged"):
            raise ValueError(f"Bölüm '{episode_id}' bulunamadı")

        subs = episode.get("subtitles") or []
        if not subs:
            raise ValueError("Bu bölümün yanında çevrilecek .srt / .ass / .vtt altyazı dosyası bulunamadı")

        chosen_sub = None
        if source_url:
            chosen_sub = next((s for s in subs if s.get("url") == source_url), None)
        if not chosen_sub:
            chosen_sub = next((s for s in subs if s.get("lang") == "en"), None)
        if not chosen_sub:
            chosen_sub = next((s for s in subs if "(AI)" not in (s.get("label") or "")), subs[0])

        parsed_u = urllib.parse.urlparse(chosen_sub.get("url") or "")
        q = urllib.parse.parse_qs(parsed_u.query)
        rel_sub = (q.get("file", [""])[0] or "").strip().replace("/", os.sep).replace("\\", os.sep).lstrip(os.sep)
        if not rel_sub:
            raise ValueError("Altyazı dosya yolu çözümlenemedi")

        lib_root = os.path.realpath(library_service.library_root)
        src_path = os.path.realpath(os.path.join(lib_root, rel_sub))
        if not (src_path == lib_root or src_path.startswith(lib_root + os.sep)) or not os.path.isfile(src_path):
            raise ValueError("Kaynak altyazı dosyası kütüphane içinde bulunamadı")

        video_path = episode.get("videoPath") or ""
        video_real = os.path.realpath(video_path) if video_path else src_path
        if not (video_real == lib_root or video_real.startswith(lib_root + os.sep)):
            raise ValueError("Geçersiz video dosya yolu")

        with open(src_path, "r", encoding="utf-8", errors="replace") as f:
            raw_content = f.read()

        ext = os.path.splitext(src_path)[1].lower()
        cues = cls._parse_subtitle_cues(raw_content, ext)
        if not cues:
            raise ValueError("Altyazı dosyasında çevrilebilir replik satırı bulunamadı")

        # Chunk into batches safe for both Gemini 2.5 Flash (250K TPM) and Gemma fallback (16K TPM)
        batches: List[List[Tuple[int, str, str]]] = []
        cur_batch: List[Tuple[int, str, str]] = []
        cur_chars = 0
        for idx, (tline, body) in enumerate(cues, 1):
            entry_len = len(body) + 18
            if cur_batch and (len(cur_batch) >= 160 or cur_chars + entry_len > 10000):
                batches.append(cur_batch)
                cur_batch = []
                cur_chars = 0
            cur_batch.append((idx, tline, body))
            cur_chars += entry_len
        if cur_batch:
            batches.append(cur_batch)

        translated_map: Dict[int, str] = {}
        last_model = ""
        system_prompt = (
            f"Sen '{anime.get('title')}' animesi için profesyonel Türkçe altyazı çevirmenisin. "
            "Verilen JSON dizisindeki her 't' metnini bağlama uygun, akıcı, doğal konuşma Türkçesine çevir. "
            "Özel isimleri koru; çok satırlı ifadelerde '\\n' yapısını koru; HTML etiketlerini bozma; "
            "SADECE aynı 'id' numaralarına sahip geçerli bir JSON dizisi döndür: "
            '[{"id": 1, "t": "Türkçe çeviri"}]'
        )

        for batch in batches:
            batch_in = [{"id": cid, "t": txt} for cid, _, txt in batch]
            try:
                raw_out, used_model = cls._call_gemini(
                    "subtitle",
                    [{"role": "user", "parts": [{"text": json.dumps(batch_in, ensure_ascii=False)}]}],
                    system_prompt=system_prompt,
                    temperature=0.25,
                    max_tokens=8192,
                    timeout=45,
                )
            except _MissingGeminiKeyError as exc:
                return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
            last_model = used_model
            parsed = cls._extract_json(raw_out)
            if isinstance(parsed, dict) and isinstance(parsed.get("cues"), list):
                parsed = parsed["cues"]
            if not isinstance(parsed, list):
                raise ValueError("Çeviri yanıtı JSON listesi formatında dönmedi")
            for item in parsed:
                if isinstance(item, dict) and "id" in item and "t" in item:
                    try:
                        cid = int(item["id"])
                        tr_txt = str(item["t"]).strip()
                        if tr_txt:
                            translated_map[cid] = tr_txt
                    except (TypeError, ValueError):
                        pass

        # Safe output path beside video without overwriting unrelated human .tr.vtt files
        stem_path = os.path.splitext(video_real)[0]
        target_vtt = f"{stem_path}.tr.vtt"
        if os.path.exists(target_vtt):
            try:
                with open(target_vtt, "r", encoding="utf-8", errors="ignore") as ef:
                    head = ef.read(160)
                if "AnimeStreamHub" not in head and "Alcheire" not in head:
                    target_vtt = f"{stem_path}.tr.ai.vtt"
            except OSError:
                target_vtt = f"{stem_path}.tr.ai.vtt"

        vtt_blocks = ["WEBVTT\nNOTE Alcheire Gemini AI Translation"]
        for idx, (tline, orig_body) in enumerate(cues, 1):
            final_body = translated_map.get(idx, orig_body)
            vtt_blocks.append(f"{tline}\n{final_body}")
        vtt_output = "\n\n".join(vtt_blocks) + "\n"

        tmp_vtt = f"{target_vtt}.tmp.{os.getpid()}.{threading.get_ident()}"
        try:
            with open(tmp_vtt, "w", encoding="utf-8", newline="\n") as wf:
                wf.write(vtt_output)
            safe_os_replace(tmp_vtt, target_vtt)
        except Exception:
            if os.path.exists(tmp_vtt):
                try:
                    os.unlink(tmp_vtt)
                except OSError:
                    pass
            raise

        library_service.invalidate_cache()
        updated_subs = discover_episode_subtitles(video_real, lib_root)
        rel_out = os.path.relpath(target_vtt, lib_root).replace("\\", "/")
        out_url = f"/api/subtitle?file={urllib.parse.quote(rel_out)}"
        new_sub = next((s for s in updated_subs if s.get("url") == out_url), {
            "lang": "tr",
            "label": "Türkçe (AI)",
            "url": out_url,
        })
        return {
            "status": "ok",
            "model": last_model,
            "cueCount": len(cues),
            "batches": len(batches),
            "fileName": os.path.basename(target_vtt),
            "subtitle": new_sub,
            "subtitles": updated_subs,
        }

    @classmethod
    def translate_synopsis(
        cls,
        library_service: Any,
        anime_id: str,
        target_lang: str = "tr",
        source_text: str = "",
        force: bool = False,
    ) -> Dict[str, Any]:
        """Generates/translates & caches per-language series synopses under descriptions[lang]."""
        lang = str(target_lang or "tr").strip().lower()
        if lang not in ("tr", "en", "de"):
            raise ValueError(f"Desteklenmeyen dil kodu: {target_lang}")
        anime = library_service.get_anime(anime_id)
        if not anime:
            raise ValueError(f"Anime '{anime_id}' bulunamadı")

        canonical_id = str(anime.get("id") or anime_id)
        cache_snap = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock)
        cached_entry = cache_snap.get(canonical_id) if isinstance(cache_snap.get(canonical_id), dict) else {}

        merged_descs: Dict[str, str] = {}
        for src_map in (anime.get("descriptions"), cached_entry.get("descriptions")):
            if isinstance(src_map, dict):
                for lk in ("en", "tr", "de"):
                    lv = str(src_map.get(lk) or "").strip()
                    if lv:
                        merged_descs[lk] = lv
        if str(cached_entry.get("description") or "").strip() and "en" not in merged_descs:
            merged_descs["en"] = str(cached_entry["description"]).strip()

        if not force and merged_descs.get(lang):
            return {
                "status": "ok",
                "animeId": canonical_id,
                "lang": lang,
                "description": merged_descs[lang],
                "descriptions": merged_descs,
                "cached": True,
            }

        src_candidate = str(source_text or "").strip()
        if not src_candidate:
            src_candidate = str(merged_descs.get("en") or "").strip()
        if not src_candidate:
            try:
                enr = AniListService.enrich_anime(anime, force=False)
                en_from_al = str((enr.get("descriptions") or {}).get("en") or enr.get("description") or "").strip()
                if en_from_al:
                    merged_descs["en"] = en_from_al
                    src_candidate = en_from_al
            except Exception:
                pass
        if not src_candidate:
            tr_cand = str(merged_descs.get("tr") or anime.get("synopsis") or "").strip()
            if tr_cand and not re.search(r"\bserisi\.$", tr_cand, re.IGNORECASE):
                src_candidate = tr_cand

        if lang == "en" and merged_descs.get("en") and not force:
            result_text = merged_descs["en"]
            used_model = "anilist"
        else:
            lang_names = {"tr": "Turkish", "en": "English", "de": "German"}
            target_name = lang_names[lang]
            sys_prompt = (
                f"You are an expert anime editor. Write a natural, faithful, completely spoiler-free "
                f"2-4 sentence synopsis strictly in {target_name}. Output ONLY the synopsis paragraph "
                f"with no headings, quotes, or markdown."
            )
            prompt_payload = {
                "title": anime.get("title"),
                "originalTitle": anime.get("originalTitle"),
                "genres": anime.get("genres"),
                "targetLanguage": target_name,
                "sourceSynopsis": src_candidate,
            }
            try:
                raw_out, used_model = cls._call_gemini(
                    "chat",
                    [{"role": "user", "parts": [{"text": json.dumps(prompt_payload, ensure_ascii=False)}]}],
                    system_prompt=sys_prompt,
                    temperature=0.3,
                    max_tokens=500,
                )
            except _MissingGeminiKeyError as exc:
                return {"status": "error", "errorCode": "MISSING_API_KEY", "error": str(exc)}
            result_text = str(raw_out or "").strip()
            if not result_text:
                raise RuntimeError("AI boş özet döndürdü")

        merged_descs[lang] = result_text
        with _enrich_cache_lock:
            fresh_cache = _read_json_dict(resolve_runtime_path("ENRICH_CACHE_PATH"), _enrich_cache_lock, raise_on_io_error=True)
            entry = dict(fresh_cache.get(canonical_id) or {})
            entry_descs = dict(entry.get("descriptions") or {}) if isinstance(entry.get("descriptions"), dict) else {}
            entry_descs.update(merged_descs)
            entry["animeId"] = canonical_id
            entry["descriptions"] = entry_descs
            if entry_descs.get("en") and not entry.get("description"):
                entry["description"] = entry_descs["en"]
            fresh_cache[canonical_id] = entry
            _write_json_atomic(resolve_runtime_path("ENRICH_CACHE_PATH"), fresh_cache, _enrich_cache_lock)

        if hasattr(library_service, "invalidate_cache"):
            library_service.invalidate_cache()

        return {
            "status": "ok",
            "animeId": canonical_id,
            "lang": lang,
            "model": used_model,
            "description": result_text,
            "descriptions": entry_descs,
            "cached": False,
        }
