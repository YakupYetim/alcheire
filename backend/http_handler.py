"""Threaded HTTP request handler, API router, and server runner for Alcheire."""

import os
import sys
import re
import json
import math
import time
import hmac
import base64
import shutil
import hashlib
import logging
import threading
import subprocess
import http.cookies
import urllib.parse
import urllib.request
from typing import Dict, List, Optional, Any, Tuple
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from backend.config import (
    ALLOWED_STATIC_EXTS,
    ALLOWED_SUBTITLE_EXTS,
    ALLOWED_VIDEO_EXTS,
    ANILIST_CONFIG_PATH,
    DEFAULT_DB_PATH,
    DEFAULT_HOST,
    DEFAULT_LIBRARY_ROOT,
    DEFAULT_PORT,
    DEFAULT_POSTERS_DIR,
    MAX_POSTER_DOWNLOAD_BYTES,
    MAX_SUBTITLE_BYTES,
    METADATA_REGISTRY,
    MIME_MAP,
    PROJECT_ROOT,
    READ_BUFFER_SIZE,
    SERVER_START_TIME,
    SERVER_VERSION,
    SLUG_TO_TITLE_ID,
    _custom_meta_lock,
    _is_ep_completed,
    _read_json_dict,
    _screenshots_lock,
    _write_json_atomic,
    clear_anilist_token,
    clear_lan_auth_pin,
    create_lan_session_token,
    get_active_env_lan_pin,
    get_public_ai_config,
    get_public_anilist_config,
    get_public_lan_auth_status,
    get_stored_anilist_token,
    is_lan_pin_enabled,
    load_custom_metadata,
    load_user_state,
    resolve_runtime_path,
    save_ai_config,
    save_anilist_token,
    save_custom_metadata,
    save_lan_auth_pin,
    save_library_config,
    safe_os_replace,
    save_user_state_patch,
    verify_lan_pin,
    verify_lan_session_token,
)
from backend.integrations import (
    AniListService,
    AniSkipService,
    AnimeNewsService,
    GeminiAIService,
    _AniListHTTPError,
    _MissingGeminiKeyError,
)
from backend.library import MediaLibraryService, convert_ass_to_vtt, generate_svg_poster
from backend.pwa import (
    build_ash_png_icon,
    build_manifest_json,
    build_pwa_svg_icon,
    build_service_worker_js,
    generate_qr_svg,
    get_local_lan_ip,
)
from backend.security import (
    SecurityValidationError,
    _build_attachment_header,
    _detect_image_ext,
    _is_valid_image_bytes,
    _validate_public_http_url,
    get_client_ip,
    is_allowed_origin,
    is_localhost_client,
    is_path_within,
    safe_urlopen,
    sanitize_filename,
)
from backend.streaming import StreamingMixin

logger = logging.getLogger("alcheire.http")

_picker_lock = threading.Lock()
_library_config_lock = threading.Lock()
_rate_limit_fallback_lock = threading.Lock()
_rate_limit_fallback_buckets: Dict[Tuple[str, str], List[float]] = {}
_lan_auth_fail_lock = threading.Lock()
_lan_auth_fail_buckets: Dict[str, List[float]] = {}
_LAN_PIN_MAX_FAILS = 5
_LAN_PIN_WINDOW_SEC = 300.0
_LAN_SESSION_COOKIE_NAME = "alcheire_lan_session"
_storage_stats_fallback_lock = threading.Lock()
_storage_stats_fallback_cache: Dict[str, Any] = {}
_STORAGE_STATS_TTL_SEC = 45.0
_SCREENSHOT_MAX_FILES = 500
_SCREENSHOT_MAX_BYTES = 200 * 1024 * 1024

class StreamingRequestHandler(StreamingMixin, BaseHTTPRequestHandler):
    """
    HTTP 1.1 Request Handler:
    - RFC 7233 Byte-Range Streaming (HTTP 206 Partial Content)
    - Full File Fallback (HTTP 200 OK)
    - Range Not Satisfiable (HTTP 416)
    - HEAD metadata requests with 0 bytes body
    - Strict Path Traversal Guards (HTTP 403)
    - REST APIs (/api/health, /api/library, /api/anime, /api/stream, /api/posters, /api/subtitle)
    - Static frontend file serving (index.html, JS, CSS)
    """
    server_version = f"Alcheire/{SERVER_VERSION}"

    def setup(self) -> None:
        super().setup()
        try:
            if getattr(self, "connection", None) is not None:
                self.connection.settimeout(45.0)
        except Exception:
            pass

    # Suppress standard noisy logging on console for clean operations
    def log_message(self, format: str, *args: Any) -> None:
        pass

    @property
    def library_service(self) -> MediaLibraryService:
        return self.server.library_service  # type: ignore

    @property
    def library_root(self) -> str:
        return self.server.library_root  # type: ignore

    @property
    def posters_dir(self) -> str:
        return self.server.posters_dir  # type: ignore

    # -------------------------------------------------------------------------
    # CORS & Common Header Helpers
    # -------------------------------------------------------------------------
    def _get_client_ip(self) -> str:
        return get_client_ip(self)

    def _is_localhost_client(self) -> bool:
        return is_localhost_client(self)

    def _is_allowed_origin(self, origin: str) -> bool:
        host_header = (self.headers.get("Host") or "").strip()
        srv_port = getattr(self.server, "server_port", None)
        srv_addr = getattr(self.server, "server_address", ("", DEFAULT_PORT))
        if not srv_port:
            srv_port = srv_addr[1] if isinstance(srv_addr, tuple) and len(srv_addr) >= 2 else DEFAULT_PORT
        allowed_ips = set()
        lan_ip = get_local_lan_ip()
        if lan_ip:
            allowed_ips.add(lan_ip)
        if isinstance(srv_addr, tuple) and srv_addr and srv_addr[0] not in ("", "0.0.0.0", "::"):
            allowed_ips.add(str(srv_addr[0]))
        extra_ips = getattr(self.server, "allowed_lan_ips", None)
        if extra_ips:
            allowed_ips.update(str(ip).strip() for ip in extra_ips if str(ip).strip())
        return is_allowed_origin(origin, host_header, int(srv_port or DEFAULT_PORT), allowed_ips)

    def send_security_headers(self, is_svg: bool = False) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "same-origin")
        if is_svg:
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")

    def send_cors_headers(self) -> None:
        self.send_header("Vary", "Origin")
        origin = (self.headers.get("Origin") or "").strip()
        if origin and self._is_allowed_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Range, Content-Type, Accept, X-Requested-With, X-Alcheire-CSRF, X-Alcheire-Pin")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag")

    def send_json(self, data: Any, status: int = 200, extra_headers: Optional[List[Tuple[str, str]]] = None) -> None:
        payload = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        if extra_headers:
            for hk, hv in extra_headers:
                self.send_header(hk, hv)
        self.send_security_headers()
        self.send_cors_headers()
        self.end_headers()
        if not getattr(self, "_is_head_request", False):
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def _drain_request_body(self, max_drain: int = 256 * 1024) -> None:
        """Consumes small unread POST bodies before closing so Windows does not emit TCP RST (WinError 10053)."""
        if getattr(self, "_body_read", False):
            return
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except (TypeError, ValueError):
            return
        if length <= 0 or length > max_drain:
            return
        self._body_read = True
        remaining = length
        try:
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 16384))
                if not chunk:
                    break
                remaining -= len(chunk)
        except Exception:
            pass

    def send_error_response(self, status: int, message: str, error_code: Optional[str] = None) -> None:
        if getattr(self, "command", "") == "POST" and not getattr(self, "_body_read", False):
            self._drain_request_body()
        body: Dict[str, Any] = {"error": message, "status": status}
        if error_code:
            body["errorCode"] = error_code
        payload = json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_security_headers()
        self.send_cors_headers()
        self.end_headers()
        if not getattr(self, "_is_head_request", False):
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def _check_rate_limit(self, bucket: str, limit: int, window_sec: float) -> bool:
        """Per-IP sliding-window rate limiter; returns True if allowed, False if exceeded."""
        now = time.monotonic()
        cutoff = now - float(window_sec)
        client_ip = self._get_client_ip() or "unknown"
        key = (bucket, client_ip)
        lock = getattr(self.server, "_rate_limit_lock", None)
        buckets = getattr(self.server, "_rate_limit_buckets", None)
        if lock is None or buckets is None:
            lock = _rate_limit_fallback_lock
            buckets = _rate_limit_fallback_buckets
        with lock:
            if len(buckets) > 4096:
                stale_keys = [k for k, ts_list in buckets.items() if not ts_list or ts_list[-1] <= cutoff]
                for sk in stale_keys:
                    buckets.pop(sk, None)
            timestamps = [ts for ts in buckets.get(key, []) if ts > cutoff]
            if len(timestamps) >= limit:
                buckets[key] = timestamps
                return False
            timestamps.append(now)
            buckets[key] = timestamps
            return True

    def _get_cookie(self, name: str) -> str:
        raw_cookie = self.headers.get("Cookie") or ""
        if not raw_cookie:
            return ""
        try:
            jar = http.cookies.SimpleCookie()
            jar.load(raw_cookie)
            morsel = jar.get(name)
            return str(morsel.value).strip() if morsel is not None else ""
        except Exception:
            for part in raw_cookie.split(";"):
                if "=" in part:
                    k, v = part.split("=", 1)
                    if k.strip() == name:
                        return v.strip()
            return ""

    def _is_lan_authenticated(self) -> bool:
        if self._is_localhost_client():
            return True
        if not is_lan_pin_enabled():
            return False
        sess_tok = self._get_cookie(_LAN_SESSION_COOKIE_NAME)
        if sess_tok and verify_lan_session_token(sess_tok):
            return True
        provided_pin = (self.headers.get("X-Alcheire-Pin") or "").strip()
        if provided_pin and verify_lan_pin(provided_pin):
            return True
        return False

    def _enforce_lan_pin_gate(self, path: str, is_post: bool = False) -> bool:
        if self._is_localhost_client() or not is_lan_pin_enabled():
            return True
        if is_post:
            if path in ("/api/lan-auth/verify", "/api/lan-auth/logout"):
                return True
        else:
            if (
                path in (
                    "/",
                    "/index.html",
                    "/standalone.html",
                    "/tailwindcss.js",
                    "/manifest.webmanifest",
                    "/sw.js",
                    "/favicon.ico",
                    "/api/pwa-icon.svg",
                    "/api/pwa-icon-192.png",
                    "/api/pwa-icon-512.png",
                    "/api/lan-auth/status",
                    "/news",
                    "/news/",
                )
                or path.startswith("/static/")
                or path.startswith("/series/")
                or path.startswith("/watch/")
            ):
                return True
        if self._is_lan_authenticated():
            return True
        self.send_error_response(401, "Wi-Fi erişimi için şifre (PIN) gerekli", error_code="LAN_PIN_REQUIRED")
        return False

    def _require_localhost_or_lan_pin(self) -> bool:
        if self._is_localhost_client():
            return True
        if is_lan_pin_enabled():
            if self._is_lan_authenticated():
                return True
            self.send_error_response(401, "Wi-Fi erişimi için şifre (PIN) gerekli", error_code="LAN_PIN_REQUIRED")
            return False
        self.send_error_response(403, "Access Denied: Endpoint requires localhost or valid X-Alcheire-Pin")
        return False

    def _is_missing_ai_key_error(self, exc: Exception) -> bool:
        if isinstance(exc, _MissingGeminiKeyError):
            return True
        msg = str(exc).lower()
        if any(k in msg for k in ("geçersiz", "yetkisiz", "invalid", "unauthorized", "permission")):
            return False
        if any(k in msg for k in ("kayıtlı değil", "anahtarı gerekli", "missing_api_key", "api key required", "not configured")):
            return True
        try:
            cfg = get_public_ai_config()
            return not bool(cfg.get("hasKey") or cfg.get("hasApiKey"))
        except Exception:
            return False

    @staticmethod
    def _sanitize_anime_for_remote(anime: Dict[str, Any]) -> Dict[str, Any]:
        hidden = ("libraryRoot", "folder", "folderPath", "folderName", "videoPath", "subtitlePath", "filePath")
        cleaned = {k: v for k, v in anime.items() if k not in hidden}
        if isinstance(cleaned.get("episodes"), list):
            cleaned["episodes"] = [
                {k: v for k, v in ep.items() if k not in hidden} if isinstance(ep, dict) else ep
                for ep in cleaned["episodes"]
            ]
        return cleaned

    def _invalidate_storage_stats_cache(self) -> None:
        lock = getattr(self.server, "_storage_stats_lock", None)
        if lock is not None:
            with lock:
                self.server._storage_stats_cache = None  # type: ignore
        with _storage_stats_fallback_lock:
            _storage_stats_fallback_cache.clear()

    def _read_json_body(self, max_bytes: int = 2 * 1024 * 1024, allow_plain_text: bool = False) -> Dict[str, Any]:
        ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        allowed_types = {"application/json", "text/plain"} if allow_plain_text else {"application/json"}
        if ctype and ctype not in allowed_types:
            raise ValueError("Content-Type application/json olmalıdır")
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            raise ValueError("Geçersiz Content-Length")
        if length <= 0:
            return {}
        if ctype not in allowed_types:
            raise ValueError("Content-Type application/json olmalıdır")
        if length > max_bytes:
            raise ValueError("İstek gövdesi çok büyük")
        raw = self.rfile.read(length)
        self._body_read = True
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise ValueError(f"Geçersiz JSON gövdesi: {exc}")
        if not isinstance(data, dict):
            raise ValueError("JSON gövdesi nesne (dict) olmalıdır")
        return data

    # -------------------------------------------------------------------------
    # HTTP Method Handlers
    # -------------------------------------------------------------------------
    def do_OPTIONS(self) -> None:
        """Handles CORS preflight requests."""
        self._is_head_request = False
        origin = (self.headers.get("Origin") or "").strip()
        if origin and not self._is_allowed_origin(origin):
            self.send_error_response(403, "Origin not allowed")
            return
        self.send_response(204)
        self.send_cors_headers()
        self.end_headers()

    def do_HEAD(self) -> None:
        """Handles HEAD metadata requests without returning response body."""
        self.handle_request(is_head=True)

    def do_GET(self) -> None:
        """Handles GET requests."""
        self.handle_request(is_head=False)

    def do_POST(self) -> None:
        """Handles POST REST API requests."""
        self._is_head_request = False
        self._body_read = False
        origin = (self.headers.get("Origin") or "").strip()
        if origin and not self._is_allowed_origin(origin):
            self.send_error_response(403, "Origin not allowed")
            return
        sec_fetch_site = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_fetch_site == "cross-site":
            self.send_error_response(403, "Cross-site POST request rejected")
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        referer = (self.headers.get("Referer") or "").strip()
        sec_fetch_mode = (self.headers.get("Sec-Fetch-Mode") or "").strip()
        has_browser_context = bool(origin or referer or sec_fetch_site or sec_fetch_mode)
        if has_browser_context and path != "/api/server/heartbeat":
            x_req_with = (self.headers.get("X-Requested-With") or "").strip()
            x_csrf = (self.headers.get("X-Alcheire-CSRF") or "").strip()
            if not (x_req_with or x_csrf):
                self.send_error_response(403, "Missing CSRF header for browser POST request")
                return
        if path != "/api/server/heartbeat" and hasattr(self.server, "touch_activity"):
            self.server.touch_activity()  # type: ignore
        if not self._enforce_lan_pin_gate(path, is_post=True):
            return
        if path == "/api/lan-auth/verify":
            self.handle_lan_auth_verify()
        elif path == "/api/lan-auth/logout":
            self.handle_lan_auth_logout()
        elif path == "/api/lan-auth/config":
            self.handle_lan_auth_config()
        elif path == "/api/metadata":
            self.handle_metadata_post()
        elif path == "/api/library":
            self.handle_library_post(query)
        elif path == "/api/anime/enrich":
            self.handle_anime_enrich_post(query)
        elif path == "/api/anime/purge-files":
            self.handle_anime_purge_files()
        elif path == "/api/anilist/update":
            self.handle_anilist_update()
        elif path == "/api/anilist/account":
            self.handle_anilist_account_post()
        elif path == "/api/anilist/push-entry":
            self.handle_anilist_push_entry()
        elif path == "/api/anilist/token":
            self.handle_anilist_token_post()
        elif path == "/api/user-state":
            self.handle_user_state_post()
        elif path == "/api/ai/config":
            self.handle_ai_config_post()
        elif path == "/api/ai/recommend":
            self.handle_ai_recommend()
        elif path == "/api/ai/taste":
            self.handle_ai_taste()
        elif path == "/api/ai/recap":
            self.handle_ai_recap()
        elif path == "/api/ai/chat":
            self.handle_ai_chat()
        elif path == "/api/ai/translate-subtitle":
            self.handle_ai_translate_subtitle()
        elif path == "/api/ai/translate-synopsis":
            self.handle_ai_translate_synopsis()
        elif path == "/api/news":
            self.handle_news_post(query)
        elif path == "/api/news/translate":
            self.handle_news_translate()
        elif path == "/api/screenshots":
            self.handle_screenshots_post()
        elif path == "/api/library-config":
            self.handle_library_config_post()
        elif path == "/api/system/pick-folder":
            self.handle_system_pick_folder()
        elif path == "/api/server/shutdown":
            self.handle_server_shutdown()
        elif path == "/api/server/heartbeat":
            self.handle_server_heartbeat()
        elif path == "/api/server/auto-stop":
            self.handle_server_auto_stop_post()
        else:
            self.send_error_response(404, f"Unknown POST endpoint: {path}")

    # -------------------------------------------------------------------------
    # Central Request Dispatcher
    # -------------------------------------------------------------------------
    def handle_request(self, is_head: bool = False) -> None:
        self._is_head_request = is_head
        if hasattr(self.server, "touch_activity"):
            self.server.touch_activity()  # type: ignore
        parsed_url = urllib.parse.urlparse(self.path)
        path = parsed_url.path
        query = urllib.parse.parse_qs(parsed_url.query)

        # 1. Path Traversal Guard: Check for encoded traversal or null bytes
        decoded_path = urllib.parse.unquote(path)
        if ".." in decoded_path or "//" in decoded_path or "\x00" in decoded_path:
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return

        # 1b. Normalize trailing-slash SPA routes so relative assets resolve at root
        if path == "/news/":
            target = path.rstrip("/")
            if parsed_url.query:
                target = f"{target}?{parsed_url.query}"
            self.send_response(302)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.send_cors_headers()
            self.end_headers()
            return

        if not self._enforce_lan_pin_gate(path, is_post=False):
            return

        # 2. REST Endpoints
        if path == "/api/lan-auth/status":
            self.handle_lan_auth_status()
        elif path in ("/api/health", "/health"):
            self.handle_health()
        elif path in ("/api/library", "/api/animes"):
            self.handle_library()
        elif path in ("/api/anime", "/api/animes/detail"):
            self.handle_anime_detail(query)
        elif path == "/api/anime/enrich":
            self.handle_anime_enrich(query)
        elif path.startswith("/api/anime/"):
            anime_id = urllib.parse.unquote(path[len("/api/anime/"):].strip("/"))
            self.handle_anime_detail({"id": [anime_id]})
        elif path in ("/api/stream", "/stream"):
            self.handle_stream(query, is_head=is_head)
        elif path.startswith("/api/stream/"):
            ep_param = urllib.parse.unquote(path[len("/api/stream/"):].strip("/"))
            self.handle_stream({"id": [ep_param]}, is_head=is_head)
        elif path.startswith("/stream/video/"):
            fname = urllib.parse.unquote(path[len("/stream/video/"):].strip("/"))
            self.handle_stream({"file": [fname]}, is_head=is_head)
        elif path.startswith("/api/posters/"):
            filename = urllib.parse.unquote(path[len("/api/posters/"):].strip("/"))
            self.handle_poster_file(filename, is_head=is_head)
        elif path in ("/api/poster", "/poster"):
            self.handle_poster_query(query, is_head=is_head)
        elif path in ("/api/subtitle", "/subtitle") or path.startswith("/stream/subtitle/"):
            sub_file = query.get("file", [""])[0] if path in ("/api/subtitle", "/subtitle") else urllib.parse.unquote(path[len("/stream/subtitle/"):].strip("/"))
            download_sub = str(query.get("download", ["0"])[0]).strip().lower() in ("1", "true", "yes")
            self.handle_subtitle(sub_file, is_head=is_head, as_attachment=download_sub)
        elif path == "/api/subtitles/search":
            self.handle_subtitles_search(query)
        elif path in ("/api/status", "/status"):
            self.handle_health()
        elif path == "/api/power-mode":
            self.handle_power_mode(query)
        elif path == "/api/metadata":
            self.handle_metadata_get(query)
        elif path == "/api/anilist/sync":
            self.handle_anilist_sync(query)
        elif path == "/api/anilist/account":
            self.handle_anilist_account_get()
        elif path == "/api/anilist/token":
            self.handle_anilist_token_get()
        elif path == "/api/anilist/search":
            self.handle_anilist_search(query)
        elif path == "/api/network-info":
            self.handle_network_info()
        elif path == "/api/network-qr.svg":
            self.handle_network_qr(query, is_head=is_head)
        elif path == "/api/user-state":
            self.handle_user_state_get()
        elif path == "/api/recommendations":
            self.handle_recommendations(query)
        elif path == "/api/aniskip":
            self.handle_aniskip(query)
        elif path == "/api/storage-stats":
            self.handle_storage_stats()
        elif path == "/manifest.webmanifest":
            self.handle_manifest(is_head=is_head)
        elif path == "/sw.js":
            self.handle_service_worker(is_head=is_head)
        elif path == "/api/pwa-icon.svg":
            self.handle_pwa_icon(is_head=is_head)
        elif path == "/favicon.ico":
            self.handle_pwa_png_icon(64, is_head=is_head)
        elif path == "/api/pwa-icon-192.png":
            self.handle_pwa_png_icon(192, is_head=is_head)
        elif path == "/api/pwa-icon-512.png":
            self.handle_pwa_png_icon(512, is_head=is_head)
        elif path == "/api/ai/config":
            self.handle_ai_config_get()
        elif path == "/api/library-config":
            self.handle_library_config_get()
        elif path == "/api/server/auto-stop":
            self.handle_server_auto_stop_get()
        elif path == "/api/news":
            self.handle_news_get(query)
        elif path == "/api/screenshots":
            self.handle_screenshots_get(query)
        elif path.startswith("/api/screenshots/file/"):
            filename = path[len("/api/screenshots/file/"):].strip("/")
            self.handle_screenshot_file(filename, is_head=is_head)
        elif path in ("/series", "/watch") or path.startswith("/series/") or path.startswith("/watch/"):
            self.handle_static("/index.html", is_head=is_head)
        elif path == "/api" or path.startswith("/api/"):
            self.send_error_response(404, f"Unknown API endpoint: {path}")
        else:
            # 3. Static frontend asset or SPA routing
            self.handle_static(path, is_head=is_head)

    # -------------------------------------------------------------------------
    # REST API Implementations
    # -------------------------------------------------------------------------
    def handle_subtitles_search(self, query: Dict[str, List[str]]) -> None:
        """Lazy in-memory full-text search across local subtitle files."""
        q_val = str(query.get("q", [""])[0] or "").strip()
        anime_id = str(query.get("animeId", [""])[0] or "").strip()
        try:
            limit = int(query.get("limit", ["40"])[0] or 40)
        except (TypeError, ValueError):
            limit = 40
        lib = getattr(self.server, "library_service", None)
        if not lib or not hasattr(lib, "search_subtitles"):
            self.send_json({"query": q_val, "indexing": False, "indexedFiles": 0, "results": []})
            return
        res = lib.search_subtitles(q_val, anime_id=anime_id, limit=limit)
        self.send_json(res)

    def handle_health(self) -> None:
        """Returns instant JSON system health status without blocking on disk scans."""
        data = getattr(self.library_service, "_cache", None)
        if data is None:
            if getattr(self.library_service, "_has_health_snapshot", False):
                data = getattr(self.library_service, "_health_snapshot", None)
            else:
                data = self.library_service.scan()
        if data is None:
            data = {"totalAnimes": 0, "totalEpisodes": 0}
        health_info: Dict[str, Any] = {
            "status": "ok",
            "version": SERVER_VERSION,
            "totalAnimes": data.get("totalAnimes", 0),
            "totalEpisodes": data.get("totalEpisodes", 0),
            "uptimeSeconds": round(time.time() - SERVER_START_TIME, 2),
            "timestamp": int(time.time()),
        }
        if self._is_localhost_client():
            health_info["libraryRoot"] = self.library_root
        self.send_json(health_info)

    def handle_power_mode(self, query: Dict[str, List[str]]) -> None:
        """Reports current client power state (legacy ollama taskkill removed)."""
        state = query.get("state", [""])[0].lower()
        self.send_json({"status": "ok", "powerState": state or "unknown", "actions": []})

    def handle_library(self) -> None:
        """Returns JSON list of all scanned anime series."""
        data = self.library_service.scan()
        AniListService.enqueue_missing_posters(self.library_service, data["animes"])
        animes = data["animes"]
        if not self._is_localhost_client():
            animes = [self._sanitize_anime_for_remote(a) for a in animes]
        self.send_json(animes)

    def handle_library_post(self, query: Dict[str, List[str]]) -> None:
        """Supports POST /api/library for force=1 refresh."""
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        q_force = str(query.get("force", ["0"])[0]).strip().lower() in ("1", "true", "yes")
        b_force = str(payload.get("force", "")).strip().lower() in ("1", "true", "yes")
        if q_force or b_force:
            self.library_service.invalidate_cache()
            self._invalidate_storage_stats_cache()
        self.handle_library()

    def handle_anime_detail(self, query: Dict[str, List[str]]) -> None:
        """Returns anime details with naturally sorted episode playlist."""
        anime_id = query.get("id", [""])[0] or query.get("slug", [""])[0]
        if not anime_id:
            self.send_error_response(400, "Missing required parameter 'id'")
            return

        anime = self.library_service.get_anime(anime_id)
        if not anime:
            self.send_error_response(404, f"Anime with id '{anime_id}' not found")
            return

        if str(anime.get("coverImage") or "").endswith(".svg"):
            AniListService.enqueue_missing_posters(self.library_service, [anime])
        out = anime if self._is_localhost_client() else self._sanitize_anime_for_remote(anime)
        self.send_json(out)

    # -------------------------------------------------------------------------
    # Video Streaming & RFC 7233 HTTP Range Engine
    # -------------------------------------------------------------------------

    # -------------------------------------------------------------------------
    # Poster Image & Subtitle Handlers
    # -------------------------------------------------------------------------
    def handle_poster_file(self, filename: str, is_head: bool = False) -> None:
        """Serves cached poster JPEG/PNG/WEBP from disk or falls back to clean SVG."""
        if ".." in filename or "/" in filename or "\\" in filename or "\x00" in filename:
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return

        allowed_poster_exts = (".jpg", ".jpeg", ".png", ".webp")
        stem, ext_req = os.path.splitext(filename)
        ext_req_low = ext_req.lower()
        if ext_req_low and ext_req_low != ".svg" and ext_req_low not in allowed_poster_exts:
            self.send_error_response(403, "Access Denied: Only poster image files (.jpg, .jpeg, .png, .webp, .svg) are allowed")
            return

        real_posters = os.path.realpath(self.posters_dir)
        file_path = os.path.join(real_posters, filename)
        if not (os.path.exists(file_path) and os.path.isfile(file_path)):
            # Resolve slug-based poster requests (e.g. parasyte-the-maxim.jpg -> title_7697.jpg)
            if ext_req_low in allowed_poster_exts and stem.lower() in SLUG_TO_TITLE_ID:
                tid = SLUG_TO_TITLE_ID[stem.lower()]
                resolved_url = self.library_service.resolve_poster_url(tid, None)
                if resolved_url.startswith("/api/posters/") and not resolved_url.endswith(".svg"):
                    alt_path = os.path.join(real_posters, resolved_url[len("/api/posters/"):])
                    if os.path.exists(alt_path) and os.path.isfile(alt_path):
                        file_path = alt_path

        if ext_req_low != ".svg" and os.path.exists(file_path) and os.path.isfile(file_path):
            real_file = os.path.realpath(file_path)
            if not is_path_within(real_file, real_posters, allow_equal=False):
                self.send_error_response(403, "Access Denied: Path traversal detected")
                return
            ext = os.path.splitext(real_file)[1].lower()
            if ext not in allowed_poster_exts:
                self.send_error_response(403, "Access Denied: Only poster image files are allowed")
                return
            mime = MIME_MAP.get(ext, "image/jpeg")
            try:
                size = os.path.getsize(real_file)
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "public, max-age=86400")
                self.send_security_headers()
                self.send_cors_headers()
                self.end_headers()
                if not is_head:
                    with open(real_file, "rb") as f:
                        while chunk := f.read(READ_BUFFER_SIZE):
                            self.wfile.write(chunk)
                return
            except (ConnectionResetError, BrokenPipeError):
                return
            except Exception as e:
                sys.stderr.write(f"[WARN] Error reading poster {filename}: {e}\n")

        # SVG Fallback
        stem_lower = os.path.splitext(filename)[0].lower()
        meta_tid = SLUG_TO_TITLE_ID.get(stem_lower)
        meta_info = METADATA_REGISTRY.get(meta_tid, {}) if meta_tid else {}
        anime_title = meta_info.get("title") or os.path.splitext(filename)[0].replace("-", " ").title()
        anime_studio = meta_info.get("studio", "Alcheire")
        svg_content = generate_svg_poster(anime_title, anime_studio).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
        self.send_header("Content-Length", str(len(svg_content)))
        self.send_security_headers(is_svg=True)
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(svg_content)
            except (ConnectionResetError, BrokenPipeError):
                pass

    def handle_poster_query(self, query: Dict[str, List[str]], is_head: bool = False) -> None:
        """Resolves poster URL for an anime query and serves or redirects."""
        anime_id = query.get("anime", [""])[0] or query.get("id", [""])[0]
        anime = self.library_service.get_anime(anime_id)
        if anime:
            poster_url = anime.get("coverImage", "")
            if poster_url.startswith("/api/posters/"):
                fname = poster_url[len("/api/posters/"):]
                self.handle_poster_file(fname, is_head=is_head)
                return

        # Fallback SVG
        title = anime["title"] if anime else (anime_id.title() or "Anime")
        svg_content = generate_svg_poster(title).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
        self.send_header("Content-Length", str(len(svg_content)))
        self.send_security_headers(is_svg=True)
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(svg_content)
            except (ConnectionResetError, BrokenPipeError):
                pass

    def handle_subtitle(self, sub_file: str, is_head: bool = False, as_attachment: bool = False) -> None:
        """Serves .vtt subtitles directly or auto-converts .srt/.ass timecodes on the fly."""
        if not sub_file:
            self.send_error_response(400, "Missing required parameter 'file'")
            return

        sub_clean = sub_file.replace("/", os.sep).replace("\\", os.sep).lstrip(os.sep)
        if "\x00" in sub_clean or any(":" in seg for seg in sub_clean.split(os.sep)):
            self.send_error_response(403, "Access Denied: Invalid subtitle path")
            return
        candidate = os.path.join(self.library_root, sub_clean)
        real_target = os.path.realpath(candidate)
        real_root = os.path.realpath(self.library_root)

        if not is_path_within(real_target, real_root):
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return

        _, init_ext = os.path.splitext(real_target.lower())
        if init_ext not in ALLOWED_SUBTITLE_EXTS:
            self.send_error_response(403, "Access Denied: Only subtitle files (.vtt, .srt, .ass) are allowed")
            return

        # If .vtt was requested but only .srt or .ass exists, check siblings
        if not os.path.exists(real_target) and init_ext == ".vtt":
            for alt_ext in (".srt", ".ass"):
                alt_candidate = real_target[:-4] + alt_ext
                if os.path.exists(alt_candidate):
                    real_alt = os.path.realpath(alt_candidate)
                    if not is_path_within(real_alt, real_root):
                        self.send_error_response(403, "Access Denied: Path traversal detected")
                        return
                    real_target = real_alt
                    break

        _, final_ext = os.path.splitext(real_target.lower())
        if final_ext not in ALLOWED_SUBTITLE_EXTS:
            self.send_error_response(403, "Access Denied: Only subtitle files (.vtt, .srt, .ass) are allowed")
            return

        if not os.path.exists(real_target) or not os.path.isfile(real_target):
            self.send_error_response(404, "Subtitle Not Found")
            return

        try:
            if os.path.getsize(real_target) > MAX_SUBTITLE_BYTES:
                self.send_error_response(413, "Subtitle file exceeds maximum allowed size (5 MB)")
                return
        except OSError:
            self.send_error_response(404, "Subtitle Not Found")
            return

        try:
            with open(real_target, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()

            lower_target = real_target.lower()
            content_type = "text/vtt; charset=utf-8"
            if as_attachment:
                if not lower_target.endswith(".vtt"):
                    content_type = "text/plain; charset=utf-8"
            else:
                # Auto-convert ASS/SSA or SRT to WebVTT for HTML5 <track>
                if lower_target.endswith(".ass"):
                    content = convert_ass_to_vtt(content)
                elif lower_target.endswith(".srt"):
                    converted = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", content)
                    if not converted.strip().startswith("WEBVTT"):
                        converted = "WEBVTT\n\n" + converted
                    content = converted

            payload = content.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            if as_attachment:
                self.send_header("Content-Disposition", _build_attachment_header(os.path.basename(real_target)))
            self.send_security_headers()
            self.send_cors_headers()
            self.end_headers()
            if not is_head:
                try:
                    self.wfile.write(payload)
                except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                    pass
        except Exception:
            logger.exception("Error processing subtitle")
            self.send_error_response(500, "Error processing subtitle")

    # -------------------------------------------------------------------------
    # Static Assets & SPA Routing
    # -------------------------------------------------------------------------
    def handle_static(self, path: str, is_head: bool = False) -> None:
        """Serves frontend static assets from project root with SPA fallback."""
        unquoted = urllib.parse.unquote(path)
        if "\x00" in unquoted:
            self.send_error_response(403, "Access Denied: Null byte detected")
            return

        clean_path = unquoted.lstrip("/").lstrip("\\")
        if not clean_path:
            clean_path = "index.html"

        # Check for hidden files, dotfolders (.agents, .git) or directory traversal in segments
        segments = [p for p in re.split(r"[\\/]", clean_path) if p]
        for seg in segments:
            if seg == ".." or seg.startswith("."):
                self.send_error_response(403, "Access Denied: Hidden files and traversal are restricted")
                return

        candidate = os.path.join(PROJECT_ROOT, *segments)
        real_target = os.path.realpath(candidate)
        real_root = os.path.realpath(PROJECT_ROOT)

        # Path Traversal Guard for static assets
        try:
            if os.path.commonpath([real_root, real_target]) != real_root:
                self.send_error_response(403, "Access Denied: Path traversal detected")
                return
        except ValueError:
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return

        # If target is a directory, check for index.html or reject directory listing
        if os.path.isdir(real_target):
            index_candidate = os.path.join(real_target, "index.html")
            if os.path.isfile(index_candidate):
                real_index = os.path.realpath(index_candidate)
                try:
                    if os.path.commonpath([real_root, real_index]) != real_root:
                        self.send_error_response(403, "Access Denied: Path traversal detected")
                        return
                except ValueError:
                    self.send_error_response(403, "Access Denied: Path traversal detected")
                    return
                real_target = real_index
            else:
                self.send_error_response(403, "Access Denied: Directory listing not permitted")
                return

        # Check extension against allowed static frontend assets
        ext = os.path.splitext(real_target)[1].lower()
        if ext:
            if ext not in ALLOWED_STATIC_EXTS:
                self.send_error_response(403, "Access Denied: File type not permitted")
                return

            if not os.path.exists(real_target) or not os.path.isfile(real_target):
                self.send_error_response(404, "File not found")
                return

            mime = MIME_MAP.get(ext, "application/octet-stream")
            is_logo_asset = len(segments) >= 2 and segments[0].lower() == "assets" and segments[1].lower() == "logo"
            try:
                size = os.path.getsize(real_target)
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(size))
                if is_logo_asset:
                    self.send_header("Cache-Control", "public, max-age=86400")
                else:
                    self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
                    self.send_header("Pragma", "no-cache")
                self.send_security_headers(is_svg=(ext == ".svg"))
                self.send_cors_headers()
                self.end_headers()
                if not is_head:
                    with open(real_target, "rb") as f:
                        while chunk := f.read(READ_BUFFER_SIZE):
                            self.wfile.write(chunk)
                return
            except (ConnectionResetError, BrokenPipeError):
                return
            except Exception:
                logger.exception("Error reading static asset")
                self.send_error_response(500, "Error reading asset")
                return

        # SPA Routing: Fall back to index.html for routes without file extension
        index_path = os.path.realpath(os.path.join(PROJECT_ROOT, "index.html"))
        try:
            if os.path.commonpath([real_root, index_path]) == real_root and os.path.exists(index_path) and os.path.isfile(index_path):
                size = os.path.getsize(index_path)
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
                self.send_header("Pragma", "no-cache")
                self.send_security_headers()
                self.send_cors_headers()
                self.end_headers()
                if not is_head:
                    with open(index_path, "rb") as f:
                        while chunk := f.read(READ_BUFFER_SIZE):
                            self.wfile.write(chunk)
                return
        except Exception:
            pass

        self.send_error_response(404, "File not found")

    # -------------------------------------------------------------------------
    # Metadata Editor & AniList 2-Way Sync Endpoints
    # -------------------------------------------------------------------------
    def handle_metadata_get(self, query: Dict[str, List[str]]) -> None:
        anime_id = (query.get("id", [""])[0] or query.get("slug", [""])[0]).strip()
        all_meta = load_custom_metadata()
        if anime_id:
            self.send_json({"id": anime_id, "override": all_meta.get(anime_id, {})})
        else:
            self.send_json(all_meta)

    def handle_metadata_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Metadata düzenleme yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        try:
            payload = self._read_json_body()
            anime_id = str(payload.get("animeId") or payload.get("id") or payload.get("slug") or "").strip()
            if not anime_id:
                raise ValueError("animeId gerekli")

            updates: Dict[str, Any] = {}
            for text_key in ("title", "originalTitle", "studio", "synopsis"):
                if text_key in payload and payload[text_key] is not None:
                    val = str(payload[text_key]).strip()
                    if val:
                        updates[text_key] = val

            desc_updates: Dict[str, str] = {}
            synopsis_lang = str(payload.get("lang") or payload.get("synopsisLang") or "").strip().lower()
            if synopsis_lang in ("en", "tr", "de") and str(payload.get("synopsis") or "").strip():
                updates["synopsisLang"] = synopsis_lang
                desc_updates[synopsis_lang] = str(payload["synopsis"]).strip()

            if isinstance(payload.get("descriptions"), dict):
                for lk in ("en", "tr", "de"):
                    lv = str(payload["descriptions"].get(lk) or "").strip()
                    if lv:
                        desc_updates[lk] = lv

            if "episodePrefix" in payload:
                updates["episodePrefix"] = str(payload["episodePrefix"] or "").strip()

            if "year" in payload and str(payload["year"]).strip():
                if isinstance(payload["year"], bool):
                    raise ValueError("year geçerli bir yıl tam sayısı olmalıdır")
                year_val = int(payload["year"])
                if not (1900 <= year_val <= 2100):
                    raise ValueError("year 1900 ile 2100 arasında olmalıdır")
                updates["year"] = year_val

            if "rating" in payload and str(payload["rating"]).strip():
                if isinstance(payload["rating"], bool):
                    raise ValueError("rating 0.0 ile 10.0 arasında sonlu bir sayı olmalıdır")
                rating_val = float(payload["rating"])
                if not math.isfinite(rating_val) or not (0.0 <= rating_val <= 10.0):
                    raise ValueError("rating 0.0 ile 10.0 arasında sonlu bir sayı olmalıdır")
                updates["rating"] = round(rating_val, 1)

            if "anilistId" in payload and str(payload["anilistId"]).strip():
                if isinstance(payload["anilistId"], bool):
                    raise ValueError("anilistId pozitif bir tam sayı olmalıdır")
                anilist_id_val = int(payload["anilistId"])
                if anilist_id_val <= 0:
                    raise ValueError("anilistId pozitif bir tam sayı olmalıdır")
                updates["anilistId"] = anilist_id_val

            if "genres" in payload and payload["genres"] is not None:
                raw_genres = payload["genres"]
                if isinstance(raw_genres, str):
                    updates["genres"] = [g.strip() for g in raw_genres.split(",") if g.strip()]
                elif isinstance(raw_genres, list):
                    updates["genres"] = [str(g).strip() for g in raw_genres if str(g).strip()]

            poster_warning = ""
            poster_url = str(payload.get("posterUrl") or payload.get("coverImage") or "").strip()
            if poster_url:
                if poster_url.lower().startswith(("http://", "https://")):
                    safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", anime_id).strip("_") or "anime"
                    tmp_img = ""
                    try:
                        safe_poster_url = _validate_public_http_url(poster_url, "posterUrl")
                        req = urllib.request.Request(
                            safe_poster_url,
                            headers={"User-Agent": f"Alcheire/{SERVER_VERSION}"},
                        )
                        with safe_urlopen(req, timeout=15, field_name="posterUrl") as resp:
                            img_bytes = resp.read(MAX_POSTER_DOWNLOAD_BYTES + 1)
                        if len(img_bytes) > MAX_POSTER_DOWNLOAD_BYTES:
                            raise SecurityValidationError("Poster image exceeds 5 MB limit")
                        img_ext = _detect_image_ext(img_bytes)
                        if not img_ext:
                            raise SecurityValidationError("Invalid image format (expected PNG, JPEG, or WEBP)")
                        dest_path = os.path.join(self.posters_dir, f"custom_{safe_slug}.{img_ext}")
                        tmp_img = f"{dest_path}.tmp.{os.getpid()}.{threading.get_ident()}"
                        os.makedirs(self.posters_dir, exist_ok=True)
                        with open(tmp_img, "wb") as img_f:
                            img_f.write(img_bytes)
                        safe_os_replace(tmp_img, dest_path)
                        updates["coverImage"] = f"/api/posters/custom_{safe_slug}.{img_ext}"
                    except SecurityValidationError as exc:
                        poster_warning = str(exc)
                    except Exception as exc:
                        logger.warning("Poster download failed for %s: %s", anime_id, exc)
                        poster_warning = "Poster indirilemedi ve kaydedilmedi"
                    finally:
                        if tmp_img and os.path.exists(tmp_img):
                            try:
                                os.remove(tmp_img)
                            except OSError:
                                pass
                elif poster_url.startswith("/api/posters/"):
                    poster_sub = poster_url[len("/api/posters/"):]
                    decoded_sub = urllib.parse.unquote(poster_sub)
                    if (
                        not poster_sub
                        or ".." in poster_sub
                        or ".." in decoded_sub
                        or "/" in poster_sub
                        or "/" in decoded_sub
                        or "\\" in poster_sub
                        or "\\" in decoded_sub
                        or any(ch in poster_url for ch in ('"', "'", "<", ">"))
                        or any(ord(ch) < 32 or ord(ch) == 127 for ch in poster_url)
                    ):
                        raise ValueError("Geçersiz yerel poster yolu")
                    updates["coverImage"] = poster_url
                else:
                    raise ValueError("Geçersiz poster URL şeması (yalnızca http(s):// veya /api/posters/ kabul edilir)")

            with _custom_meta_lock:
                fresh_meta = load_custom_metadata(raise_on_io_error=True)
                merged_entry = dict(fresh_meta.get(anime_id, {}))
                if desc_updates:
                    descs_obj = dict(merged_entry.get("descriptions") or {}) if isinstance(merged_entry.get("descriptions"), dict) else {}
                    descs_obj.update(desc_updates)
                    updates["descriptions"] = descs_obj
                merged_entry.update(updates)
                fresh_meta[anime_id] = merged_entry
                save_custom_metadata(fresh_meta)
                entry = merged_entry
            self.library_service.invalidate_cache()
            AniListService.clear_poster_negative_cache(anime_id)
            updated_anime = self.library_service.get_anime(anime_id)
            self.send_json({
                "status": "ok",
                "animeId": anime_id,
                "override": entry,
                "anime": updated_anime,
                "warning": poster_warning,
            })
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Metadata save failed")
            self.send_error_response(500, "Metadata save failed")

    def handle_anime_purge_files(self) -> None:
        """Delete local media/subtitle files for a series (archive mode) or completely remove it (remove mode)."""
        try:
            if not self._is_localhost_client():
                self.send_error_response(403, "Access Denied: Dosya silme işlemi yalnızca ana bilgisayardan (localhost) yapılabilir")
                return

            payload = self._read_json_body()
            if payload.get("confirm") is not True:
                raise ValueError("Kalıcı silme işlemi için confirm: true parametresi zorunludur")

            mode = str(payload.get("mode") or "archive").strip().lower()
            if mode not in ("archive", "remove"):
                raise ValueError("Geçersiz silme modu (archive veya remove olmalı)")

            anime_id = str(payload.get("animeId") or payload.get("id") or payload.get("slug") or "").strip()
            if not anime_id:
                raise ValueError("animeId gerekli")

            anime = self.library_service.get_anime(anime_id)
            if not anime:
                self.send_error_response(404, f"Anime bulunamadı: {anime_id}")
                return

            folder_name = str(anime.get("folderName") or "").strip()
            if not folder_name:
                raise ValueError("Anime klasör adı çözümlenemedi")
            if "/" in folder_name or "\\" in folder_name or "\x00" in folder_name or folder_name in (".", ".."):
                self.send_error_response(403, "Access Denied: Unsafe folder path")
                return

            dir_path = os.path.join(self.library_root, folder_name)
            if os.path.islink(dir_path):
                self.send_error_response(403, "Access Denied: Unsafe symlink folder path")
                return
            real_dir = os.path.realpath(dir_path)
            real_root = os.path.realpath(self.library_root)
            if not is_path_within(real_dir, real_root, allow_equal=False):
                self.send_error_response(403, "Access Denied: Unsafe folder path")
                return

            total_episodes = max(int(anime.get("totalEpisodes") or 0), len(anime.get("episodes") or []), 1)
            archived_episodes = [
                {
                    "id": ep.get("id"),
                    "dbEpisodeId": ep.get("dbEpisodeId", ""),
                    "animeId": anime["id"],
                    "titleId": ep.get("titleId", anime.get("titleId", "")),
                    "episodeNumber": ep.get("episodeNumber", 1),
                    "seasonNumber": ep.get("seasonNumber", 1),
                    "title": ep.get("title", f"Bölüm {ep.get('episodeNumber', 1)}"),
                    "duration": ep.get("duration", 1372),
                    "translator": ep.get("translator", "Arşiv"),
                    "posterUrl": ep.get("posterUrl", anime.get("coverImage", "")),
                    "purged": True,
                    "streamUrl": "",
                    "sizeBytes": 0,
                }
                for ep in (anime.get("episodes") or [])
            ]

            media_exts = tuple(ALLOWED_VIDEO_EXTS) + tuple(ALLOWED_SUBTITLE_EXTS) + (".tmp", ".crdownload", ".download")
            deleted_count = 0
            freed_bytes = 0
            failed_files: List[str] = []
            if os.path.isdir(real_dir):
                for root, dirs, files in os.walk(real_dir, followlinks=False):
                    dirs[:] = [
                        d for d in dirs
                        if not os.path.islink(os.path.join(root, d))
                        and is_path_within(os.path.join(root, d), real_dir, allow_equal=False)
                    ]
                    for fname in files:
                        lower_name = fname.lower()
                        if mode == "remove" or lower_name.endswith(media_exts) or re.search(r"\.part\d*$", lower_name):
                            fpath = os.path.join(root, fname)
                            if os.path.islink(fpath):
                                continue
                            real_fpath = os.path.realpath(fpath)
                            if not is_path_within(real_fpath, real_dir, allow_equal=False):
                                continue
                            try:
                                fsize = os.path.getsize(real_fpath)
                            except OSError:
                                fsize = 0
                            try:
                                os.remove(real_fpath)
                                deleted_count += 1
                                freed_bytes += fsize
                            except OSError:
                                failed_files.append(fname)

            if failed_files:
                self.library_service.invalidate_cache()
                self._invalidate_storage_stats_cache()
                self.send_json({
                    "error": f"Bazı dosyalar kullanımda olduğu için silinemedi: {', '.join(failed_files[:5])}",
                    "status": 409,
                    "deletedFiles": deleted_count,
                    "freedBytes": freed_bytes,
                    "failedFiles": failed_files,
                }, status=409)
                return

            if mode == "remove":
                if os.path.isdir(real_dir):
                    for root, dirs, _files in os.walk(real_dir, topdown=False, followlinks=False):
                        for d in dirs:
                            dpath = os.path.join(root, d)
                            if not os.path.islink(dpath) and is_path_within(dpath, real_dir, allow_equal=False):
                                try:
                                    os.rmdir(dpath)
                                except OSError:
                                    pass
                    try:
                        os.rmdir(real_dir)
                    except OSError:
                        pass

                with _custom_meta_lock:
                    all_meta = load_custom_metadata(raise_on_io_error=True)
                    removed_meta = False
                    for key in (anime["id"], str(anime.get("titleId") or ""), folder_name.lower()):
                        if key and key in all_meta:
                            all_meta.pop(key, None)
                            removed_meta = True
                    if removed_meta:
                        save_custom_metadata(all_meta)

                self.library_service.invalidate_cache()
                self._invalidate_storage_stats_cache()
                self.send_json({
                    "status": "ok",
                    "mode": "remove",
                    "removed": True,
                    "animeId": anime["id"],
                    "title": anime["title"],
                    "deletedFiles": deleted_count,
                    "freedBytes": freed_bytes,
                    "freedMb": round(freed_bytes / (1024 * 1024), 1),
                    "totalEpisodes": total_episodes,
                })
                return

            with _custom_meta_lock:
                all_meta = load_custom_metadata(raise_on_io_error=True)
                entry = dict(all_meta.get(anime["id"], {}))
                entry["filesPurged"] = True
                entry["archivedTotalEpisodes"] = total_episodes
                if archived_episodes:
                    entry["archivedEpisodes"] = archived_episodes
                entry["purgedAt"] = int(time.time())
                all_meta[anime["id"]] = entry
                save_custom_metadata(all_meta)

            self.library_service.invalidate_cache()
            self._invalidate_storage_stats_cache()
            self.send_json({
                "status": "ok",
                "mode": "archive",
                "removed": False,
                "animeId": anime["id"],
                "title": anime["title"],
                "deletedFiles": deleted_count,
                "freedBytes": freed_bytes,
                "freedMb": round(freed_bytes / (1024 * 1024), 1),
                "totalEpisodes": total_episodes,
            })
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Purge files failed")
            self.send_error_response(500, "Failed to purge files")

    def handle_anilist_sync(self, query: Dict[str, List[str]]) -> None:
        username = (query.get("username", [""])[0] or "").strip()
        if not username:
            self.send_error_response(400, "AniList username required")
            return
        try:
            res = AniListService.sync_profile(username, self.library_service)
            self.send_json(res)
        except Exception:
            logger.exception("AniList sync failed")
            self.send_error_response(502, "AniList sync failed")

    def handle_anilist_search(self, query: Dict[str, List[str]]) -> None:
        q = (query.get("q", [""])[0] or "").strip()
        raw_limit = (query.get("limit", ["8"])[0] or "8").strip()
        try:
            limit = max(1, min(15, int(raw_limit)))
        except ValueError:
            limit = 8
        if len(q) < 2:
            self.send_json({"status": "ok", "query": q, "items": []})
            return
        try:
            items = AniListService.search_anime(q, limit=limit)
            self.send_json({"status": "ok", "query": q, "items": items})
        except Exception:
            logger.exception("AniList search failed")
            self.send_json(
                {
                    "status": "offline",
                    "error": "AniList search service unavailable",
                    "query": q,
                    "items": [],
                },
                status=503,
            )

    def handle_anilist_token_get(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AniList token settings are restricted to localhost")
            return
        cfg = get_public_anilist_config()
        self.send_json({"status": "ok", **cfg, "config": cfg})

    def handle_anilist_token_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AniList token settings are restricted to localhost")
            return
        try:
            payload = self._read_json_body()
            if payload.get("clear") or payload.get("clearToken"):
                clear_anilist_token()
            else:
                token = str(payload.get("token") or "").strip()
                if not token:
                    raise ValueError("AniList token is required")
                save_anilist_token(token)
            cfg = get_public_anilist_config()
            self.send_json({"status": "ok", **cfg, "config": cfg})
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Failed to update AniList token")
            self.send_error_response(500, "Failed to update AniList token")

    def handle_anilist_account_get(self) -> None:
        is_localhost = self._is_localhost_client()
        token_info: Dict[str, Any] = {}
        if is_localhost:
            try:
                cfg = get_public_anilist_config()
                token_info = {
                    "hasToken": bool(cfg.get("hasToken", False)),
                    "maskedToken": str(cfg.get("maskedToken") or ""),
                }
            except Exception:
                token_info = {"hasToken": False, "maskedToken": ""}
        cached = AniListService.load_account_cache()
        if not cached:
            resp_empty: Dict[str, Any] = {
                "status": "empty",
                "fromCache": True,
                "offline": False,
                "fetchedAt": 0,
                "profile": None,
                "allEntries": [],
                "favorites": [],
                "favoriteIds": [],
                "matched": [],
                "localAniListIdMap": {},
                "counts": {"all": 0, "CURRENT": 0, "COMPLETED": 0, "PLANNING": 0, "PAUSED": 0, "DROPPED": 0, "FAVORITES": 0},
                "isLocalhost": is_localhost,
            }
            resp_empty.update(token_info)
            self.send_json(resp_empty)
            return
        out = AniListService._attach_local_matches_to_snapshot(dict(cached), self.library_service)
        out["fromCache"] = True
        out["offline"] = False
        out["isLocalhost"] = is_localhost
        out.update(token_info)
        self.send_json(out)

    def handle_anilist_account_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AniList hesap senkronizasyonu yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        try:
            payload = self._read_json_body()
            token = str(payload.get("token") or "").strip() or (get_stored_anilist_token() or "")
            username = str(payload.get("username") or "").strip()
            force_refresh = bool(payload.get("forceRefresh", True))
            res = AniListService.fetch_account_snapshot(
                self.library_service,
                token=token,
                username=username,
                force_refresh=force_refresh,
            )
            res["isLocalhost"] = self._is_localhost_client()
            self.send_json(res)
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except _AniListHTTPError as exc:
            if exc.status == 429:
                self.send_json({"error": exc.message, "status": 429, "retryAfter": exc.retry_after}, status=429)
                return
            self.send_error_response(exc.status if 400 <= exc.status < 600 else 502, exc.message)
        except Exception:
            logger.exception("AniList account fetch failed")
            self.send_error_response(502, "AniList account request failed")

    def handle_anilist_push_entry(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AniList veri aktarımı yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        try:
            payload = self._read_json_body()
            token = str(payload.get("token") or "").strip() or (get_stored_anilist_token() or "")
            raw_mid = payload.get("mediaId")
            media_id = int(raw_mid) if raw_mid not in (None, "", 0) else None
            title = str(payload.get("title") or "").strip()
            raw_prog = payload.get("progress")
            progress = int(raw_prog) if raw_prog not in (None, "") else None
            status = payload.get("status")
            raw_score = payload.get("score")
            if raw_score not in (None, ""):
                if isinstance(raw_score, bool):
                    raise ValueError("score 0 ile 100 arasında sonlu bir sayı olmalıdır")
                score = float(raw_score)
                if not math.isfinite(score) or not (0.0 <= score <= 100.0):
                    raise ValueError("score 0 ile 100 arasında sonlu bir sayı olmalıdır")
            else:
                score = None
            add_favorite = bool(payload.get("addFavorite"))
            current_is_favorite = bool(payload.get("currentIsFavorite"))

            if progress is None and score is None and not add_favorite and not status:
                raise ValueError("Aktarılacak en az bir alan (progress, status, score veya addFavorite) gerekli")

            res = AniListService.push_entry(
                token=token,
                media_id=media_id,
                title=title,
                progress=progress,
                status=status,
                score=score,
                add_favorite=add_favorite,
                current_is_favorite=current_is_favorite,
            )
            self.send_json(res)
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
        except _AniListHTTPError as exc:
            if exc.status == 429:
                self.send_json({"error": exc.message, "status": 429, "retryAfter": exc.retry_after}, status=429)
                return
            self.send_error_response(exc.status if 400 <= exc.status < 600 else 502, exc.message)
        except Exception:
            logger.exception("AniList push failed")
            self.send_error_response(502, "AniList push failed")

    def handle_anilist_update(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AniList güncelleme yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        try:
            payload = self._read_json_body()
            token = str(payload.get("token") or "").strip() or (get_stored_anilist_token() or "")
            raw_mid = payload.get("mediaId")
            media_id = int(raw_mid) if raw_mid not in (None, "", 0) else None
            title = str(payload.get("title") or "").strip()
            progress = int(payload.get("progress") or 0)
            status = payload.get("status")
            raw_score = payload.get("score")
            if raw_score not in (None, ""):
                if isinstance(raw_score, bool):
                    raise ValueError("score 0 ile 100 arasında sonlu bir sayı olmalıdır")
                score = float(raw_score)
                if not math.isfinite(score) or not (0.0 <= score <= 100.0):
                    raise ValueError("score 0 ile 100 arasında sonlu bir sayı olmalıdır")
            else:
                score = None
            add_favorite = bool(payload.get("addFavorite"))
            if progress <= 0 and score is None and not add_favorite:
                raise ValueError("Geçerli bölüm numarası (progress) gerekli")
            if score is not None or add_favorite:
                res = AniListService.push_entry(
                    token=token,
                    media_id=media_id,
                    title=title,
                    progress=progress if progress > 0 else None,
                    status=status,
                    score=score,
                    add_favorite=add_favorite,
                )
            else:
                res = AniListService.update_progress(token, media_id, title, progress, status=status)
                if res.get("entry") and res["entry"].get("mediaId"):
                    AniListService._update_cached_entry_after_push(
                        int(res["entry"]["mediaId"]),
                        entry_data=res["entry"],
                        title_hint=title,
                    )
            self.send_json(res)
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
        except _AniListHTTPError as exc:
            if exc.status == 429:
                self.send_json({"error": exc.message, "status": 429, "retryAfter": exc.retry_after}, status=429)
                return
            self.send_error_response(exc.status if 400 <= exc.status < 600 else 502, exc.message)
        except Exception:
            logger.exception("AniList update failed")
            self.send_error_response(502, "AniList update failed")

    def _build_network_info(self) -> Dict[str, Any]:
        port = int(getattr(self.server, "server_port", DEFAULT_PORT) or DEFAULT_PORT)
        lan_ip = get_local_lan_ip()
        return {
            "bindHost": str(self.server.server_address[0]),
            "lanIp": lan_ip,
            "port": port,
            "lanUrl": f"http://{lan_ip}:{port}",
            "localUrl": f"http://127.0.0.1:{port}",
            "pinEnabled": is_lan_pin_enabled(),
        }

    def handle_lan_auth_status(self) -> None:
        st = get_public_lan_auth_status()
        is_local = self._is_localhost_client()
        st.update({
            "status": "ok",
            "isLocalhost": is_local,
            "authenticated": True if is_local or not st["pinEnabled"] else self._is_lan_authenticated(),
        })
        self.send_json(st)

    def handle_lan_auth_verify(self) -> None:
        if not is_lan_pin_enabled():
            self.send_json({"status": "ok", "pinEnabled": False, "authenticated": True})
            return
        client_ip = self._get_client_ip() or "unknown"
        now = time.monotonic()
        cutoff = now - _LAN_PIN_WINDOW_SEC
        with _lan_auth_fail_lock:
            if len(_lan_auth_fail_buckets) > 4096:
                stale = [k for k, v in _lan_auth_fail_buckets.items() if not v or v[-1] <= cutoff]
                for sk in stale:
                    _lan_auth_fail_buckets.pop(sk, None)
            recent_fails = [ts for ts in _lan_auth_fail_buckets.get(client_ip, []) if ts > cutoff]
            _lan_auth_fail_buckets[client_ip] = recent_fails
            if len(recent_fails) >= _LAN_PIN_MAX_FAILS:
                retry_after = max(1, int(math.ceil(_LAN_PIN_WINDOW_SEC - (now - recent_fails[0]))))
                self.send_json({
                    "error": f"Çok fazla hatalı deneme. {retry_after} saniye sonra tekrar deneyin.",
                    "status": 429,
                    "errorCode": "LAN_PIN_LOCKED",
                    "retryAfter": retry_after,
                }, status=429)
                return
        try:
            payload = self._read_json_body(max_bytes=4096)
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        raw_pin = payload.get("pin")
        if not isinstance(raw_pin, str) or not raw_pin.strip() or len(raw_pin) > 64 or any(ch in raw_pin for ch in ("\r", "\n", "\x00")):
            self.send_error_response(400, "Geçerli bir şifre (PIN) girin")
            return
        if verify_lan_pin(raw_pin):
            with _lan_auth_fail_lock:
                _lan_auth_fail_buckets.pop(client_ip, None)
            sess_tok = create_lan_session_token()
            extra_hdrs = []
            if sess_tok:
                extra_hdrs.append((
                    "Set-Cookie",
                    f"{_LAN_SESSION_COOKIE_NAME}={sess_tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age={30 * 24 * 3600}",
                ))
            self.send_json({"status": "ok", "pinEnabled": True, "authenticated": True}, extra_headers=extra_hdrs)
            return
        with _lan_auth_fail_lock:
            fails = [ts for ts in _lan_auth_fail_buckets.get(client_ip, []) if ts > cutoff]
            fails.append(now)
            _lan_auth_fail_buckets[client_ip] = fails
            remaining = max(0, _LAN_PIN_MAX_FAILS - len(fails))
        self.send_json({
            "error": "Şifre (PIN) hatalı",
            "status": 401,
            "errorCode": "LAN_PIN_INVALID",
            "remainingAttempts": remaining,
        }, status=401)

    def handle_lan_auth_logout(self) -> None:
        self.send_json(
            {"status": "ok", "authenticated": False},
            extra_headers=[(
                "Set-Cookie",
                f"{_LAN_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
            )],
        )

    def handle_lan_auth_config(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: LAN PIN settings are restricted to localhost")
            return
        if get_active_env_lan_pin():
            self.send_json({
                "error": "LAN PIN şu an ALCHEIRE_LAN_PIN ortam değişkeni ile yönetiliyor",
                "status": 409,
                "errorCode": "LAN_PIN_ENV_MANAGED",
            }, status=409)
            return
        try:
            payload = self._read_json_body(max_bytes=4096)
            action = str(payload.get("action") or "set").strip().lower()
            if action == "clear":
                st = clear_lan_auth_pin()
            elif action == "set":
                st = save_lan_auth_pin(payload.get("pin"))
            else:
                raise ValueError("Geçersiz işlem (set veya clear olmalı)")
            with _lan_auth_fail_lock:
                _lan_auth_fail_buckets.clear()
            st["status"] = "ok"
            st["isLocalhost"] = True
            st["authenticated"] = True
            self.send_json(st)
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("LAN PIN config save failed")
            self.send_error_response(500, "Failed to update LAN PIN settings")

    def handle_network_info(self) -> None:
        self.send_json(self._build_network_info())

    def handle_network_qr(self, query: Dict[str, List[str]], is_head: bool = False) -> None:
        target_url = (query.get("url", [""])[0] or "").strip()
        if not target_url:
            target_url = self._build_network_info()["lanUrl"]
        if len(target_url) > 512:
            self.send_error_response(400, "URL exceeds maximum length of 512 characters")
            return
        parsed_qr = urllib.parse.urlparse(target_url)
        if parsed_qr.scheme.lower() not in ("http", "https") or not parsed_qr.netloc:
            self.send_error_response(400, "QR URL must use http:// or https:// scheme")
            return
        try:
            svg = generate_qr_svg(target_url).encode("utf-8")
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
        self.send_header("Content-Length", str(len(svg)))
        self.send_header("Cache-Control", "no-cache")
        self.send_security_headers(is_svg=True)
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(svg)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def handle_user_state_get(self) -> None:
        self.send_json(load_user_state())

    def handle_user_state_post(self) -> None:
        if not self._check_rate_limit("user_state", 120, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            is_localhost = self._is_localhost_client()
            if payload.get("replace") and not is_localhost:
                payload = dict(payload)
                payload["replace"] = False
            state = save_user_state_patch(payload, is_localhost=is_localhost)
            self.send_json({"status": "ok", "state": state})
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("User state save failed")
            self.send_error_response(500, "Failed to save user state")

    def handle_anime_enrich(self, query: Dict[str, List[str]]) -> None:
        anime_id = (query.get("id", [""])[0] or query.get("slug", [""])[0]).strip()
        if not anime_id:
            self.send_error_response(400, "id parametresi gerekli")
            return
        anime = self.library_service.get_anime(anime_id)
        if not anime:
            self.send_error_response(404, f"Anime '{anime_id}' bulunamadı")
            return
        force = str(query.get("force", ["0"])[0]).strip().lower() in ("1", "true", "yes")
        try:
            data = AniListService.enrich_anime(anime, force=force, posters_dir=self.posters_dir)
            if isinstance(data, dict) and data.get("cachedPosterUrl"):
                self.library_service.invalidate_cache()
            self.send_json(data)
        except Exception as exc:
            logger.warning("Anime enrich failed for %s: %s", anime_id, exc)
            self.send_json({
                "animeId": anime_id,
                "episodeTitles": {},
                "trailer": None,
                "characters": [],
                "sequels": [],
                "recommendations": [],
                "warning": "Enrichment unavailable",
            })

    def handle_anime_enrich_post(self, query: Dict[str, List[str]]) -> None:
        """Supports POST /api/anime/enrich for force=1 refresh."""
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        merged_query = dict(query)
        aid = str(payload.get("id") or payload.get("animeId") or payload.get("slug") or "").strip()
        if aid:
            merged_query["id"] = [aid]
        if "force" in payload:
            merged_query["force"] = ["1" if str(payload.get("force")).strip().lower() in ("1", "true", "yes") else "0"]
        self.handle_anime_enrich(merged_query)

    def handle_recommendations(self, query: Dict[str, List[str]]) -> None:
        anime_id = (query.get("animeId", [""])[0] or query.get("id", [""])[0]).strip()
        force = (query.get("force", ["0"])[0] == "1")
        try:
            data = AniListService.get_recommendations(self.library_service, anime_id=anime_id, force=force)
            self.send_json(data)
        except Exception:
            logger.exception("Recommendations fetch failed")
            self.send_error_response(502, "Failed to load recommendations")

    def handle_aniskip(self, query: Dict[str, List[str]]) -> None:
        anime_id = (query.get("animeId", [""])[0] or query.get("id", [""])[0]).strip()
        try:
            ep_num = int(query.get("episode", ["1"])[0] or 1)
        except ValueError:
            ep_num = 1
        try:
            ep_len = float(query.get("length", ["0"])[0] or query.get("duration", ["0"])[0] or 0)
            if not math.isfinite(ep_len) or ep_len < 0:
                ep_len = 0.0
        except (TypeError, ValueError):
            ep_len = 0.0
        if not anime_id:
            self.send_error_response(400, "animeId gerekli")
            return
        try:
            data = AniSkipService.get_skip_times(
                self.library_service,
                anime_id=anime_id,
                episode_number=ep_num,
                episode_length=ep_len,
            )
            self.send_json(data)
        except Exception as exc:
            logger.warning("AniSkip lookup failed for %s: %s", anime_id, exc)
            self.send_json({
                "status": "ok",
                "animeId": anime_id,
                "episode": ep_num,
                "found": False,
                "op": None,
                "ed": None,
                "intervals": [],
                "warning": "Skip times unavailable",
            })



    def handle_manifest(self, is_head: bool = False) -> None:
        """Serves hybrid cert-less PWA Web App Manifest for Android/Edge standalone install."""
        payload = build_manifest_json()
        self.send_response(200)
        self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-cache")
        self.send_security_headers()
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    @staticmethod
    def _build_ash_png_icon(size: int) -> bytes:
        return build_ash_png_icon(size)

    def handle_pwa_png_icon(self, size: int = 192, is_head: bool = False) -> None:
        """Serves clean Alcheire PNG icon for Android PWA home-screen & splash."""
        payload = build_ash_png_icon(size)
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_security_headers()
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def handle_pwa_icon(self, is_head: bool = False) -> None:
        """Serves minimalist SVG icon for PWA installation & browser favicon."""
        payload = build_pwa_svg_icon()
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_security_headers(is_svg=True)
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

    def handle_service_worker(self, is_head: bool = False) -> None:
        """Serves the root-scoped Service Worker for offline PWA shell & catalog caching."""
        payload = build_service_worker_js()
        self.send_response(200)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Service-Worker-Allowed", "/")
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_security_headers()
        self.send_cors_headers()
        self.end_headers()
        if not is_head:
            try:
                self.wfile.write(payload)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass


    @staticmethod
    def _scan_dir_stats_safe(series_dir: str, boundary_root: str) -> Tuple[int, int]:
        """Scans a series directory safely with os.scandir, skipping symlinks and verifying realpath."""
        total_bytes = 0
        video_count = 0
        video_exts = tuple(ALLOWED_VIDEO_EXTS)
        stack = [series_dir]
        seen_dirs = set()
        while stack:
            current = stack.pop()
            real_cur = os.path.realpath(current)
            if real_cur in seen_dirs:
                continue
            if not (real_cur == boundary_root or real_cur.startswith(boundary_root + os.sep)):
                continue
            seen_dirs.add(real_cur)
            try:
                with os.scandir(real_cur) as it:
                    for entry in it:
                        try:
                            if entry.is_symlink():
                                continue
                            if entry.is_dir(follow_symlinks=False):
                                real_sub = os.path.realpath(entry.path)
                                if is_path_within(real_sub, boundary_root, allow_equal=False):
                                    stack.append(real_sub)
                            elif entry.is_file(follow_symlinks=False):
                                real_file = os.path.realpath(entry.path)
                                if not is_path_within(real_file, boundary_root, allow_equal=False):
                                    continue
                                try:
                                    total_bytes += int(entry.stat(follow_symlinks=False).st_size)
                                except OSError:
                                    pass
                                if entry.name.lower().endswith(video_exts):
                                    video_count += 1
                        except OSError:
                            continue
            except OSError:
                continue
        return total_bytes, video_count

    def handle_storage_stats(self) -> None:
        """Computes drive capacity & per-series disk footprint for the Storage Analyzer (cached 45s)."""
        is_localhost = self._is_localhost_client()
        real_root = os.path.realpath(self.library_root)
        lib_cache_ts = getattr(self.library_service, "_cache_time", 0)
        try:
            us_mtime = os.path.getmtime(resolve_runtime_path("USER_STATE_PATH"))
        except OSError:
            us_mtime = 0.0
        cache_key = (real_root, lib_cache_ts, us_mtime)
        now = time.monotonic()

        srv_lock = getattr(self.server, "_storage_stats_lock", None)
        if srv_lock is not None:
            with srv_lock:
                cached = getattr(self.server, "_storage_stats_cache", None)
                if (
                    isinstance(cached, dict)
                    and cached.get("key") == cache_key
                    and (now - float(cached.get("ts") or 0.0)) < _STORAGE_STATS_TTL_SEC
                ):
                    out = dict(cached["data"])
                    if not is_localhost:
                        out.pop("libraryRoot", None)
                    self.send_json(out)
                    return
        else:
            with _storage_stats_fallback_lock:
                cached = _storage_stats_fallback_cache.get(id(self.server))  # type: ignore
                if (
                    isinstance(cached, dict)
                    and cached.get("key") == cache_key
                    and (now - float(cached.get("ts") or 0.0)) < _STORAGE_STATS_TTL_SEC
                ):
                    out = dict(cached["data"])
                    if not is_localhost:
                        out.pop("libraryRoot", None)
                    self.send_json(out)
                    return

        probe_dir = real_root if os.path.exists(real_root) else PROJECT_ROOT
        try:
            du = shutil.disk_usage(probe_dir)
            disk_total, disk_used, disk_free = int(du.total), int(du.used), int(du.free)
        except OSError:
            disk_total = disk_used = disk_free = 0

        lib = self.library_service.scan()
        user_state = load_user_state()
        wh_animes = ((user_state.get("watchHistory") or {}).get("animes")) or {}

        series_rows: List[Dict[str, Any]] = []
        library_total_bytes = 0
        reclaimable_bytes = 0
        reclaimable_count = 0

        for anime in lib.get("animes") or []:
            aid = str(anime.get("id") or "")
            folder_name = str(anime.get("folderName") or "").strip()
            eps = anime.get("episodes") or []
            available_eps = [e for e in eps if not e.get("purged")]

            folder_bytes = 0
            video_count = 0
            if (
                folder_name
                and "/" not in folder_name
                and "\\" not in folder_name
                and "\x00" not in folder_name
                and folder_name not in (".", "..")
            ):
                fpath = os.path.join(real_root, folder_name)
                if not os.path.islink(fpath):
                    real_fpath = os.path.realpath(fpath)
                    if is_path_within(real_fpath, real_root, allow_equal=False) and os.path.isdir(real_fpath):
                        folder_bytes, video_count = self._scan_dir_stats_safe(real_fpath, real_root)

            if folder_bytes == 0 and available_eps:
                folder_bytes = sum(int(e.get("sizeBytes") or 0) for e in available_eps)
                video_count = len(available_eps)

            wh_eps = ((wh_animes.get(aid) or {}).get("episodes")) or {}
            watched_count = sum(1 for v in wh_eps.values() if _is_ep_completed(v))
            total_eps = int(anime.get("totalEpisodes") or len(eps) or 0)
            is_purged = bool(anime.get("filesPurged")) or (len(available_eps) == 0 and folder_bytes == 0)
            is_completed = is_purged or (total_eps > 0 and watched_count >= total_eps)

            library_total_bytes += folder_bytes
            if is_completed and folder_bytes > 0 and not is_purged:
                reclaimable_bytes += folder_bytes
                reclaimable_count += 1

            series_rows.append({
                "animeId": aid,
                "title": anime.get("title") or folder_name or aid,
                "folderName": folder_name,
                "coverImage": anime.get("coverImage") or "",
                "sizeBytes": folder_bytes,
                "sizeGb": round(folder_bytes / (1024 ** 3), 2),
                "videoFiles": video_count,
                "watchedEpisodes": watched_count,
                "totalEpisodes": total_eps,
                "completed": is_completed,
                "filesPurged": is_purged,
                "canPurge": bool(folder_bytes > 0 and not is_purged),
            })

        series_rows.sort(key=lambda r: (r["sizeBytes"], r["totalEpisodes"]), reverse=True)
        result_data: Dict[str, Any] = {
            "status": "ok",
            "libraryRoot": self.library_root,
            "disk": {
                "totalBytes": disk_total,
                "usedBytes": disk_used,
                "freeBytes": disk_free,
                "usedPercent": round((disk_used / disk_total) * 100, 1) if disk_total else 0.0,
            },
            "libraryTotalBytes": library_total_bytes,
            "reclaimableBytes": reclaimable_bytes,
            "reclaimableCount": reclaimable_count,
            "series": series_rows,
        }
        cache_entry = {"key": cache_key, "ts": time.monotonic(), "data": result_data}
        if srv_lock is not None:
            with srv_lock:
                self.server._storage_stats_cache = cache_entry  # type: ignore
        else:
            with _storage_stats_fallback_lock:
                _storage_stats_fallback_cache[id(self.server)] = cache_entry  # type: ignore

        out = dict(result_data)
        if not is_localhost:
            out.pop("libraryRoot", None)
        self.send_json(out)

    # -------------------------------------------------------------------------
    # -------------------------------------------------------------------------
    # Local Library Folder Configuration (/api/library-config)
    # -------------------------------------------------------------------------
    @staticmethod
    def _is_tkinter_gui_available() -> bool:
        if os.name != "nt" and sys.platform != "darwin":
            if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
                return False
        try:
            import tkinter  # noqa: F401
            return True
        except Exception:
            return False

    def _is_folder_picker_supported(self) -> bool:
        return self._is_localhost_client() and self._is_tkinter_gui_available()

    def handle_library_config_get(self) -> None:
        is_localhost = self._is_localhost_client()
        data = getattr(self.library_service, "_cache", None)
        if data is None:
            data = self.library_service.scan()
        resp: Dict[str, Any] = {
            "status": "ok",
            "isLocalhost": is_localhost,
            "folderPickerSupported": self._is_folder_picker_supported(),
            "exists": os.path.isdir(self.library_root),
            "totalAnimes": int((data or {}).get("totalAnimes", 0)),
            "totalEpisodes": int((data or {}).get("totalEpisodes", 0)),
        }
        if is_localhost:
            resp["libraryRoot"] = self.library_root
            resp["defaultLibraryRoot"] = DEFAULT_LIBRARY_ROOT
        self.send_json(resp)

    def handle_system_pick_folder(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Folder picker is restricted to localhost")
            return
        try:
            _ = self._read_json_body()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        if not self._is_tkinter_gui_available():
            self.send_error_response(501, "Native folder picker is unavailable in this environment")
            return
        if not _picker_lock.acquire(blocking=False):
            self.send_error_response(409, "Folder picker is already open")
            return
        picker_code = (
            "import tkinter as tk\n"
            "from tkinter import filedialog\n"
            "root = tk.Tk()\n"
            "root.withdraw()\n"
            "try:\n"
            "    root.attributes('-topmost', True)\n"
            "except Exception:\n"
            "    pass\n"
            "chosen = filedialog.askdirectory(title='Select Media Library Folder')\n"
            "print(chosen or '')\n"
            "root.destroy()\n"
        )
        try:
            creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            picker_env = dict(os.environ)
            picker_env["PYTHONUTF8"] = "1"
            res = subprocess.run(
                [sys.executable, "-B", "-c", picker_code],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=picker_env,
                timeout=120,
                creationflags=creation_flags,
            )
            if res.returncode != 0:
                self.send_error_response(501, "Folder picker could not be opened")
                return
            chosen = (res.stdout or "").strip()
            if not chosen:
                self.send_json({"status": "cancelled", "path": ""})
                return
            self.send_json({"status": "ok", "path": os.path.realpath(chosen)})
        except subprocess.TimeoutExpired:
            self.send_error_response(408, "Folder picker timed out")
        except Exception:
            logger.exception("Folder picker failed")
            self.send_error_response(500, "Folder picker failed")
        finally:
            _picker_lock.release()

    def handle_server_shutdown(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Server shutdown is restricted to localhost")
            return
        try:
            payload = self._read_json_body()
            if payload.get("confirm") is not True:
                raise ValueError("confirm: true is required")
            self.send_json({"status": "ok", "message": "Server shutting down..."})

            def _delayed_shutdown(srv: Any) -> None:
                time.sleep(0.25)
                try:
                    srv.shutdown()
                except Exception:
                    pass

            threading.Thread(target=_delayed_shutdown, args=(self.server,), daemon=True).start()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Server shutdown failed")
            self.send_error_response(500, "Shutdown failed")

    def handle_server_heartbeat(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Heartbeat is restricted to localhost")
            return
        try:
            payload = self._read_json_body(max_bytes=16 * 1024, allow_plain_text=True)
            client_id = str(payload.get("clientId") or "").strip()[:80]
            event = str(payload.get("event") or "ping").strip().lower()
            if event not in ("ping", "unload"):
                event = "ping"
            active_count = 0
            if hasattr(self.server, "record_heartbeat"):
                active_count = self.server.record_heartbeat(client_id, event)  # type: ignore
            self.send_json({"status": "ok", "activeClients": active_count})
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Heartbeat error")
            self.send_error_response(500, "Heartbeat error")

    def handle_server_auto_stop_get(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Auto-stop setting is restricted to localhost")
            return
        enabled = bool(getattr(self.server, "auto_stop_enabled", False))
        self.send_json({"status": "ok", "enabled": enabled, "isLocalhost": True})

    def handle_server_auto_stop_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Auto-stop setting is restricted to localhost")
            return
        try:
            payload = self._read_json_body()
            enabled = bool(payload.get("enabled"))
            lock = getattr(self.server, "_lifecycle_lock", None)
            if lock is not None:
                with lock:
                    if hasattr(self.server, "auto_stop_enabled"):
                        self.server.auto_stop_enabled = enabled  # type: ignore
            elif hasattr(self.server, "auto_stop_enabled"):
                self.server.auto_stop_enabled = enabled  # type: ignore
            save_user_state_patch(
                {"userExtras": {"autoStopOnBrowserClose": enabled}},
                is_localhost=True,
            )
            self.send_json({"status": "ok", "enabled": enabled})
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Auto-stop update failed")
            self.send_error_response(500, "Auto-stop update failed")

    def handle_library_config_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: Kütüphane klasörü değişikliği yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        try:
            payload = self._read_json_body()
            is_reset = bool(payload.get("reset"))
            is_rescan_only = bool(payload.get("rescanOnly"))

            with _library_config_lock:
                if is_rescan_only:
                    self.library_service.invalidate_cache()
                    self._invalidate_storage_stats_cache()
                    summary = self.library_service.scan()
                    self.send_json({
                        "status": "ok",
                        "libraryRoot": self.library_root,
                        "defaultLibraryRoot": DEFAULT_LIBRARY_ROOT,
                        "isLocalhost": True,
                        "exists": os.path.isdir(self.library_root),
                        "totalAnimes": int((summary or {}).get("totalAnimes", 0)),
                        "totalEpisodes": int((summary or {}).get("totalEpisodes", 0)),
                    })
                    return

                if is_reset:
                    target_raw = DEFAULT_LIBRARY_ROOT
                    real_dir = os.path.abspath(target_raw)
                    save_library_config("")
                else:
                    target_raw = str(payload.get("libraryRoot") or "").strip().strip('"').strip("'")
                    if not target_raw:
                        raise ValueError("Kütüphane klasör yolu boş olamaz.")
                    if "\x00" in target_raw:
                        raise ValueError("Geçersiz klasör yolu.")
                    expanded = os.path.expandvars(os.path.expanduser(target_raw))
                    real_dir = os.path.realpath(expanded)
                    if not os.path.isdir(real_dir):
                        raise ValueError(f"Klasör diskte bulunamadı: {target_raw}")
                    save_library_config(real_dir)

                self.server.library_root = real_dir  # type: ignore
                self.library_service.library_root = real_dir
                self.library_service.invalidate_cache()
                self._invalidate_storage_stats_cache()
                summary = self.library_service.scan()
            self.send_json({
                "status": "ok",
                "libraryRoot": real_dir,
                "defaultLibraryRoot": DEFAULT_LIBRARY_ROOT,
                "isLocalhost": True,
                "exists": os.path.isdir(real_dir),
                "totalAnimes": int((summary or {}).get("totalAnimes", 0)),
                "totalEpisodes": int((summary or {}).get("totalEpisodes", 0)),
            })
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Library config update failed")
            self.send_error_response(500, "Failed to update library configuration")

    # -------------------------------------------------------------------------
    # Google Gemini Cloud AI Endpoints (/api/ai/*)
    # -------------------------------------------------------------------------
    def handle_ai_config_get(self) -> None:
        self.send_json({"status": "ok", "config": get_public_ai_config()})

    def handle_ai_config_post(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AI ayar değişikliği yalnızca ana bilgisayardan (localhost) yapılabilir")
            return
        if not self._check_rate_limit("ai_config", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            patch: Dict[str, Any] = {}
            if payload.get("clearKey"):
                patch["clearKey"] = True
            if "apiKey" in payload:
                patch["apiKey"] = str(payload.get("apiKey") or "").strip()
            if "routingMode" in payload:
                patch["routingMode"] = str(payload.get("routingMode") or "auto").strip()
            if "preferredModel" in payload:
                patch["preferredModel"] = str(payload.get("preferredModel") or "").strip()
            if "personaStyle" in payload:
                patch["personaStyle"] = str(payload.get("personaStyle") or "alcheire_curator").strip()
            if "spoilerGuardLevel" in payload:
                patch["spoilerGuardLevel"] = str(payload.get("spoilerGuardLevel") or "strict").strip()
            if "customInstructions" in payload:
                patch["customInstructions"] = str(payload.get("customInstructions") or "").strip()

            cfg = save_ai_config(patch)
            test_warning = ""
            if payload.get("testConnection") and not payload.get("clearKey"):
                key = cfg.get("apiKey", "").strip()
                if not key:
                    self.send_error_response(
                        400,
                        "Bağlantıyı test etmek için Google AI Studio API anahtarı girin.",
                        error_code="MISSING_API_KEY",
                    )
                    return
                try:
                    models = GeminiAIService.test_and_discover(key)
                    cfg = save_ai_config({
                        "discoveredModels": models,
                        "lastTestedAt": int(time.time() * 1000),
                    })
                except ValueError as exc:
                    self.send_error_response(400, str(exc))
                    return
                except Exception:
                    logger.exception("AI connection test failed")
                    self.send_error_response(502, "AI connection test failed")
                    return

            self.send_json({
                "status": "ok",
                "config": get_public_ai_config(cfg),
                "warning": test_warning,
            })
        except ValueError as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("AI config save failed")
            self.send_error_response(500, "Failed to save AI configuration")

    def handle_ai_recommend(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            query_txt = str(payload.get("query") or "").strip()
            anime_id = str(payload.get("animeId") or "").strip()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.recommend(self.library_service, query=query_txt, anime_id=anime_id)
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI recommend failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "AI recommendation request failed", error_code=err_code)

    def handle_ai_taste(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            _ = self._read_json_body()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.analyze_taste(self.library_service)
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI taste analysis failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "AI taste analysis failed", error_code=err_code)

    def handle_ai_recap(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            anime_id = str(payload.get("animeId") or "").strip()
            ep_num = int(payload.get("episodeNumber") or 1)
            season_num = int(payload.get("seasonNumber") or 1)
            if not anime_id:
                raise ValueError("animeId gerekli")
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.episode_recap(
                self.library_service,
                anime_id=anime_id,
                episode_number=ep_num,
                season_number=season_num,
            )
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI recap failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "AI recap request failed", error_code=err_code)

    def handle_ai_chat(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body(max_bytes=8 * 1024 * 1024)
            anime_id = str(payload.get("animeId") or "").strip()
            ep_num = int(payload.get("episodeNumber") or 1)
            season_num = int(payload.get("seasonNumber") or 1)
            mode = str(payload.get("mode") or "").strip()
            message = str(payload.get("message") or "").strip()
            image_data = str(payload.get("imageData") or "").strip()
            history = payload.get("history") if isinstance(payload.get("history"), list) else []
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.anime_chat(
                self.library_service,
                anime_id=anime_id,
                episode_number=ep_num,
                message=message,
                history=history,
                season_number=season_num,
                mode=mode,
                image_data=image_data,
            )
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI chat failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "AI chat request failed", error_code=err_code)

    def handle_ai_translate_subtitle(self) -> None:
        if not self._is_localhost_client():
            self.send_error_response(403, "Access Denied: AI altyazı çevirisi yalnızca ana bilgisayardan (localhost) başlatılabilir")
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            anime_id = str(payload.get("animeId") or "").strip()
            episode_id = str(payload.get("episodeId") or "").strip()
            source_url = str(payload.get("sourceUrl") or "").strip()
            if not anime_id or not episode_id:
                raise ValueError("animeId ve episodeId gerekli")
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.translate_episode_subtitle(
                self.library_service,
                anime_id=anime_id,
                episode_id=episode_id,
                source_url=source_url,
            )
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI subtitle translation failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "Subtitle translation failed", error_code=err_code)

    def handle_ai_translate_synopsis(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            anime_id = str(payload.get("animeId") or "").strip()
            target_lang = str(payload.get("lang") or "tr").strip().lower()
            source_text = str(payload.get("sourceText") or "").strip()
            force = bool(payload.get("force", False))
            if not anime_id:
                raise ValueError("animeId gerekli")
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = GeminiAIService.translate_synopsis(
                self.library_service,
                anime_id=anime_id,
                target_lang=target_lang,
                source_text=source_text,
                force=force,
            )
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("AI synopsis translation failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "Synopsis translation failed", error_code=err_code)

    def handle_news_get(self, query: Dict[str, List[str]]) -> None:
        try:
            force = str(query.get("force", ["0"])[0]).strip().lower() in ("1", "true", "yes")
            data = AnimeNewsService.fetch_news(self.library_service, force_refresh=force)
            self.send_json(data)
        except Exception:
            logger.exception("News fetch failed")
            self.send_error_response(500, "Failed to load news")

    def handle_news_post(self, query: Dict[str, List[str]]) -> None:
        """Supports POST /api/news for force=1 refresh."""
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        q_force = str(query.get("force", ["0"])[0]).strip().lower() in ("1", "true", "yes")
        b_force = str(payload.get("force", "")).strip().lower() in ("1", "true", "yes")
        self.handle_news_get({"force": ["1" if (q_force or b_force) else "0"]})

    def handle_news_translate(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("ai", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body()
            raw_ids = payload.get("ids")
            item_ids = [str(x).strip() for x in raw_ids if str(x).strip()] if isinstance(raw_ids, list) else None
        except ValueError as exc:
            self.send_error_response(400, str(exc))
            return
        try:
            data = AnimeNewsService.translate_items(self.library_service, item_ids=item_ids)
            self.send_json(data)
        except ValueError as exc:
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(400, str(exc), error_code=err_code)
        except Exception as exc:
            logger.exception("News translation failed")
            err_code = "MISSING_API_KEY" if self._is_missing_ai_key_error(exc) else None
            self.send_error_response(502, "News translation failed", error_code=err_code)

    def _screenshots_dir_and_index(self) -> Tuple[str, str]:
        shots_dir = os.path.realpath(os.path.join(self.library_root, "Ekran Görüntüleri"))
        os.makedirs(shots_dir, exist_ok=True)
        return shots_dir, os.path.join(shots_dir, "screenshots_index.json")

    def _reconcile_screenshots_locked(self, shots_dir: str, index_path: str) -> List[Dict[str, Any]]:
        raw_index = _read_json_dict(index_path, _screenshots_lock)
        raw_items = raw_index.get("items") if isinstance(raw_index.get("items"), list) else []
        items_by_file: Dict[str, Dict[str, Any]] = {}
        changed = False
        for item in raw_items:
            if not isinstance(item, dict):
                changed = True
                continue
            fname = sanitize_filename(str(item.get("filename") or ""))
            if not fname or not os.path.isfile(os.path.join(shots_dir, fname)):
                changed = True
                continue
            item = dict(item)
            item["filename"] = fname
            item["imageUrl"] = f"/api/screenshots/file/{urllib.parse.quote(fname)}"
            items_by_file[fname] = item

        # Pick up manually placed PNG/JPG files in Ekran Görüntüleri
        try:
            for fname in sorted(os.listdir(shots_dir)):
                low = fname.lower()
                if not low.endswith((".png", ".jpg", ".jpeg", ".webp")) or fname in items_by_file:
                    continue
                fpath = os.path.join(shots_dir, fname)
                if not os.path.isfile(fpath):
                    continue
                m = re.match(r"^(.+?)-ep(\d+)-(\d+)m(\d+)s", os.path.splitext(fname)[0], re.IGNORECASE)
                slug = m.group(1) if m else "anime"
                ep_num = int(m.group(2)) if m else 1
                ts_sec = (int(m.group(3)) * 60 + int(m.group(4))) if m else 0
                st = os.stat(fpath)
                items_by_file[fname] = {
                    "id": hashlib.sha1(fname.encode("utf-8")).hexdigest()[:12],
                    "filename": fname,
                    "imageUrl": f"/api/screenshots/file/{urllib.parse.quote(fname)}",
                    "animeId": slug,
                    "animeTitle": slug.replace("-", " ").title(),
                    "episodeId": f"{slug}-s01e{ep_num:02d}",
                    "episodeNumber": ep_num,
                    "seasonNumber": 1,
                    "timestamp": ts_sec,
                    "note": "",
                    "width": 0,
                    "height": 0,
                    "sizeBytes": int(st.st_size),
                    "createdAt": int(st.st_mtime * 1000),
                }
                changed = True
        except OSError:
            pass

        items = sorted(items_by_file.values(), key=lambda x: int(x.get("createdAt") or 0), reverse=True)
        if changed or not os.path.isfile(index_path):
            _write_json_atomic(index_path, {"version": 1, "items": items}, _screenshots_lock)
        return items

    def handle_screenshots_get(self, query: Dict[str, List[str]]) -> None:
        try:
            anime_id = str(query.get("animeId", [""])[0] or "").strip()
            shots_dir = os.path.realpath(os.path.join(self.library_root, "Ekran Görüntüleri"))
            index_path = os.path.join(shots_dir, "screenshots_index.json")
            if not os.path.isdir(shots_dir):
                resp_empty: Dict[str, Any] = {"status": "ok", "totalCount": 0, "items": []}
                if self._is_localhost_client():
                    resp_empty["folder"] = shots_dir
                self.send_json(resp_empty)
                return
            with _screenshots_lock:
                all_items = self._reconcile_screenshots_locked(shots_dir, index_path)
            filtered = [x for x in all_items if x.get("animeId") == anime_id] if anime_id else all_items
            resp: Dict[str, Any] = {
                "status": "ok",
                "totalCount": len(all_items),
                "items": filtered,
            }
            if self._is_localhost_client():
                resp["folder"] = shots_dir
            self.send_json(resp)
        except Exception:
            logger.exception("Screenshots load failed")
            self.send_error_response(500, "Failed to load screenshots")

    def handle_screenshot_file(self, filename: str, is_head: bool = False) -> None:
        decoded = urllib.parse.unquote(filename or "")
        safe_name = sanitize_filename(decoded)
        if not safe_name or safe_name != decoded or ".." in decoded or "/" in decoded or "\\" in decoded or "\x00" in decoded:
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return
        ext = os.path.splitext(safe_name)[1].lower()
        if ext not in (".png", ".jpg", ".jpeg", ".webp"):
            self.send_error_response(403, "Access Denied: Only screenshot image files (.png, .jpg, .jpeg, .webp) are allowed")
            return
        shots_dir = os.path.realpath(os.path.join(self.library_root, "Ekran Görüntüleri"))
        if not os.path.isdir(shots_dir):
            self.send_error_response(404, "Screenshot file not found")
            return
        fpath = os.path.realpath(os.path.join(shots_dir, safe_name))
        if not is_path_within(fpath, shots_dir, allow_equal=False) or not os.path.isfile(fpath):
            self.send_error_response(404, "Screenshot file not found")
            return
        mime = MIME_MAP.get(ext, "image/png")
        try:
            size = os.path.getsize(fpath)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_security_headers()
            self.send_cors_headers()
            self.end_headers()
            if not is_head:
                with open(fpath, "rb") as f:
                    while chunk := f.read(READ_BUFFER_SIZE):
                        self.wfile.write(chunk)
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            pass

    def handle_screenshots_post(self) -> None:
        if not self._require_localhost_or_lan_pin():
            return
        if not self._check_rate_limit("screenshots", 30, 60.0):
            self.send_error_response(429, "Rate limit exceeded. Please try again later.")
            return
        try:
            payload = self._read_json_body(max_bytes=16 * 1024 * 1024)
            action = str(payload.get("action") or "save").strip().lower()
            shots_dir, index_path = self._screenshots_dir_and_index()

            if action == "save":
                raw_data = str(payload.get("imageData") or "").strip()
                m = re.match(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$", raw_data)
                if not m:
                    self.send_error_response(400, "Geçersiz görsel verisi (PNG/JPEG/WEBP base64 bekleniyor)")
                    return
                img_bytes = base64.b64decode(m.group(2), validate=True)
                if len(img_bytes) > 12 * 1024 * 1024:
                    self.send_error_response(400, "Görsel imzası geçersiz veya dosya boyutu çok büyük (>12 MB)")
                    return
                img_ext = _detect_image_ext(img_bytes)
                if not img_ext:
                    self.send_error_response(400, "Görsel imzası geçersiz veya dosya boyutu çok büyük (>12 MB)")
                    return

                anime_slug = (re.sub(r"[^a-z0-9_-]", "_", str(payload.get("animeId") or "anime").lower()).strip("_") or "anime")[:48]
                ep_num = max(1, int(payload.get("episodeNumber") or 1))
                season_num = max(1, int(payload.get("seasonNumber") or 1))
                ts_sec = max(0, int(payload.get("timestamp") or 0))
                mm, ss = divmod(ts_sec, 60)
                stamp_ms = int(time.time() * 1000)
                fname = sanitize_filename(f"{anime_slug}-ep{ep_num:02d}-{mm:02d}m{ss:02d}s-{stamp_ms}.{img_ext}")
                target_path = os.path.realpath(os.path.join(shots_dir, fname))
                if not fname or not is_path_within(target_path, shots_dir, allow_equal=False):
                    self.send_error_response(403, "Geçersiz ekran görüntüsü dosya yolu")
                    return

                entry = {
                    "id": f"shot_{stamp_ms}_{threading.get_ident() % 1000}",
                    "filename": fname,
                    "imageUrl": f"/api/screenshots/file/{urllib.parse.quote(fname)}",
                    "animeId": str(payload.get("animeId") or anime_slug)[:96],
                    "animeTitle": str(payload.get("animeTitle") or anime_slug)[:140],
                    "episodeId": str(payload.get("episodeId") or f"{anime_slug}-s{season_num:02d}e{ep_num:02d}")[:96],
                    "episodeNumber": ep_num,
                    "seasonNumber": season_num,
                    "timestamp": ts_sec,
                    "note": str(payload.get("note") or "").strip()[:1000],
                    "width": max(0, int(payload.get("width") or 0)),
                    "height": max(0, int(payload.get("height") or 0)),
                    "sizeBytes": len(img_bytes),
                    "createdAt": stamp_ms,
                }
                with _screenshots_lock:
                    file_count = 0
                    total_bytes = 0
                    try:
                        with os.scandir(shots_dir) as it:
                            for dir_entry in it:
                                if dir_entry.is_symlink() or not dir_entry.is_file(follow_symlinks=False):
                                    continue
                                if dir_entry.name == "screenshots_index.json" or ".tmp." in dir_entry.name:
                                    continue
                                file_count += 1
                                try:
                                    total_bytes += int(dir_entry.stat(follow_symlinks=False).st_size)
                                except OSError:
                                    pass
                    except OSError:
                        pass
                    if file_count >= _SCREENSHOT_MAX_FILES or (total_bytes + len(img_bytes)) > _SCREENSHOT_MAX_BYTES:
                        self.send_error_response(413, "Screenshot directory quota exceeded (max 500 files / 200 MB)")
                        return
                    items = self._reconcile_screenshots_locked(shots_dir, index_path)
                    tmp_img = f"{target_path}.tmp.{os.getpid()}.{threading.get_ident()}"
                    try:
                        with open(tmp_img, "wb") as f:
                            f.write(img_bytes)
                        safe_os_replace(tmp_img, target_path)
                    except Exception:
                        try:
                            if os.path.exists(tmp_img):
                                os.remove(tmp_img)
                        except OSError:
                            pass
                        raise
                    items.insert(0, entry)
                    _write_json_atomic(index_path, {"version": 1, "items": items}, _screenshots_lock)
                resp_save: Dict[str, Any] = {"status": "ok", "item": entry, "totalCount": len(items)}
                if self._is_localhost_client():
                    resp_save["folder"] = shots_dir
                self.send_json(resp_save)
                return

            if action == "update_note":
                if not self._require_localhost_or_lan_pin():
                    return
                shot_id = str(payload.get("id") or "").strip()
                note_text = str(payload.get("note") or "").strip()[:1000]
                if not shot_id:
                    self.send_error_response(400, "Ekran görüntüsü id gerekli")
                    return
                updated_item = None
                with _screenshots_lock:
                    items = self._reconcile_screenshots_locked(shots_dir, index_path)
                    for item in items:
                        if str(item.get("id")) == shot_id:
                            item["note"] = note_text
                            item["updatedAt"] = int(time.time() * 1000)
                            updated_item = item
                            break
                    if updated_item is None:
                        self.send_error_response(404, "Ekran görüntüsü bulunamadı")
                        return
                    _write_json_atomic(index_path, {"version": 1, "items": items}, _screenshots_lock)
                self.send_json({"status": "ok", "item": updated_item})
                return

            if action == "delete":
                if not self._is_localhost_client():
                    self.send_error_response(403, "Access Denied: Ekran görüntüsü silme yalnızca ana bilgisayardan (localhost) yapılabilir")
                    return
                shot_id = str(payload.get("id") or "").strip()
                if not shot_id:
                    self.send_error_response(400, "Ekran görüntüsü id gerekli")
                    return
                with _screenshots_lock:
                    items = self._reconcile_screenshots_locked(shots_dir, index_path)
                    victim = next((x for x in items if str(x.get("id")) == shot_id), None)
                    if victim is None:
                        self.send_error_response(404, "Ekran görüntüsü bulunamadı")
                        return
                    target_path = os.path.realpath(os.path.join(shots_dir, sanitize_filename(victim["filename"])))
                    if is_path_within(target_path, shots_dir, allow_equal=False) and os.path.isfile(target_path):
                        try:
                            os.remove(target_path)
                        except OSError:
                            pass
                    items = [x for x in items if str(x.get("id")) != shot_id]
                    _write_json_atomic(index_path, {"version": 1, "items": items}, _screenshots_lock)
                self.send_json({"status": "ok", "deletedId": shot_id, "totalCount": len(items)})
                return

            self.send_error_response(400, f"Bilinmeyen işlem: {action}")
        except (ValueError, TypeError) as exc:
            self.send_error_response(400, str(exc))
        except Exception:
            logger.exception("Screenshot operation failed")
            self.send_error_response(500, "Failed to process screenshot")

# -----------------------------------------------------------------------------
# Threaded Server Harness & Main Bootstrapper
# -----------------------------------------------------------------------------
class CustomThreadingHTTPServer(ThreadingHTTPServer):
    """Multi-threaded HTTP Server retaining reference to MediaLibraryService & lifecycle state."""
    daemon_threads = True
    allow_reuse_address = (sys.platform != "win32")
    request_queue_size = 64

    def __init__(self, server_address: Tuple[str, int], RequestHandlerClass: Any,
                 library_service: MediaLibraryService, library_root: str, posters_dir: str,
                 enable_auto_stop_watchdog: bool = False):
        super().__init__(server_address, RequestHandlerClass)
        self.library_service = library_service
        self.library_root = library_root
        self.posters_dir = posters_dir
        self._lifecycle_lock = threading.Lock()
        self._rate_limit_lock = threading.Lock()
        self._rate_limit_buckets: Dict[Tuple[str, str], List[float]] = {}
        self._storage_stats_lock = threading.Lock()
        self._storage_stats_cache: Optional[Dict[str, Any]] = None
        self._active_clients: Dict[str, float] = {}
        self._active_streams: int = 0
        self._last_request_ts: float = time.monotonic()
        self._has_seen_browser_session: bool = False
        self.enable_auto_stop_watchdog = bool(enable_auto_stop_watchdog)
        if self.enable_auto_stop_watchdog:
            try:
                extras = load_user_state().get("userExtras") or {}
                self.auto_stop_enabled: bool = bool(extras.get("autoStopOnBrowserClose", False))
            except Exception:
                self.auto_stop_enabled = False
        else:
            self.auto_stop_enabled = False

    def touch_activity(self) -> None:
        with self._lifecycle_lock:
            self._last_request_ts = time.monotonic()

    def begin_active_stream(self) -> None:
        with self._lifecycle_lock:
            self._active_streams += 1
            self._last_request_ts = time.monotonic()

    def end_active_stream(self) -> None:
        with self._lifecycle_lock:
            if self._active_streams > 0:
                self._active_streams -= 1
            self._last_request_ts = time.monotonic()

    def record_heartbeat(self, client_id: str, event: str = "ping", now_ts: Optional[float] = None) -> int:
        now = time.monotonic() if now_ts is None else float(now_ts)
        with self._lifecycle_lock:
            # Prune stale clients older than 25s
            stale = [cid for cid, ts in self._active_clients.items() if (now - ts) > 25.0]
            for cid in stale:
                self._active_clients.pop(cid, None)
            if event == "unload":
                if client_id:
                    self._active_clients.pop(client_id, None)
            else:
                self._has_seen_browser_session = True
                if client_id:
                    if client_id not in self._active_clients and len(self._active_clients) >= 256:
                        oldest_cid = min(self._active_clients, key=lambda k: self._active_clients[k])
                        self._active_clients.pop(oldest_cid, None)
                    self._active_clients[client_id] = now
                self._last_request_ts = now
            return len(self._active_clients)

    def should_auto_stop(self, now_ts: Optional[float] = None, grace_sec: float = 30.0) -> bool:
        now = time.monotonic() if now_ts is None else float(now_ts)
        with self._lifecycle_lock:
            if not self.auto_stop_enabled or not self._has_seen_browser_session:
                return False
            if self._active_streams > 0:
                return False
            stale = [cid for cid, ts in self._active_clients.items() if (now - ts) > 25.0]
            for cid in stale:
                self._active_clients.pop(cid, None)
            if len(self._active_clients) > 0:
                return False
            return (now - self._last_request_ts) >= grace_sec

def run_server(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT,
               library_root: str = DEFAULT_LIBRARY_ROOT,
               db_path: str = DEFAULT_DB_PATH,
               posters_dir: str = DEFAULT_POSTERS_DIR) -> None:
    """Binds to socket, handles port collisions gracefully, and starts event loop."""
    library_service = MediaLibraryService(library_root, db_path, posters_dir)

    print(f"[*] Scanning media library: {library_root}")
    summary = library_service.scan()
    print(f"[✔] Kütüphane hazır: {summary['totalAnimes']} anime serisi, {summary['totalEpisodes']} bölüm.")

    # Port collision detection and fallback loop
    server: Optional[CustomThreadingHTTPServer] = None
    target_port = port
    max_port_attempts = 10

    for attempt in range(max_port_attempts):
        current_port = target_port + attempt
        if current_port > 65535:
            sys.stderr.write(f"[FATAL] Geçersiz port aralığı: {current_port} > 65535\n")
            sys.exit(1)
        try:
            server = CustomThreadingHTTPServer(
                (host, current_port),
                StreamingRequestHandler,
                library_service=library_service,
                library_root=library_root,
                posters_dir=posters_dir,
                enable_auto_stop_watchdog=True,
            )
            lan_ip = get_local_lan_ip()
            print(f"[✔] Alcheire Sunucusu başarıyla başlatıldı!")
            print(f"    Yerel URL: http://127.0.0.1:{current_port}")
            if host in ("0.0.0.0", "::", ""):
                print(f"    LAN URL (Telefon/Tablet): http://{lan_ip}:{current_port}")
            print(f"    Dinlenen Arayüz: {host}:{current_port} (ThreadingHTTPServer aktif)")
            print(f"    Kütüphane: {library_root}")
            print(f"    Durdurmak için: Ctrl+C")
            break
        except OSError as e:
            if attempt < max_port_attempts - 1:
                print(f"[!] Port {current_port} kullanımda, port {current_port + 1} deneniyor...")
            else:
                sys.stderr.write(f"[FATAL] Port {target_port} ve sonraki {max_port_attempts} port bağlanamadı: {e}\n")
                sys.exit(1)

    if server is None:
        sys.exit(1)

    if sys.platform == "win32":
        try:
            import ctypes
            # ES_CONTINUOUS | ES_SYSTEM_REQUIRED keeps LAN transfers & server awake while display can still sleep
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
        except Exception:
            pass

    try:
        stop_event = threading.Event()

        def _watchdog_loop() -> None:
            while not stop_event.wait(3.0):
                try:
                    if server.should_auto_stop(grace_sec=30.0):
                        print("\n[*] All browser tabs closed; auto-stopping idle server...")
                        server.shutdown()
                        break
                except Exception:
                    pass

        threading.Thread(target=_watchdog_loop, daemon=True).start()
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[*] Sunucu kullanıcı tarafından kapatılıyor...")
    finally:
        try:
            stop_event.set()
        except Exception:
            pass
        if sys.platform == "win32":
            try:
                import ctypes
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
            except Exception:
                pass
        server.server_close()
        print("[✔] Sunucu güvenli şekilde sonlandırıldı.")
