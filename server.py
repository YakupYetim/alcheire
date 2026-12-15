#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
==============================================================================
Alcheire (AnimeStreamHub) - Thin Entrypoint & Compatibility Re-Exports
==============================================================================
Delegates implementation to the modular `backend/` package while preserving
all top-level symbols for CLI startup and `import server` unit tests.
==============================================================================
"""

import argparse
import os
import sys

if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

if __name__ == "__main__":
    def _extract_cli_port_flag(argv: list, flag: str) -> tuple:
        """Detects `--flag VALUE` or `--flag=VALUE` and validates 1 <= port <= 65535."""
        for idx, tok in enumerate(argv):
            if tok == flag:
                if idx + 1 < len(argv) and not argv[idx + 1].startswith("--"):
                    raw = argv[idx + 1]
                    try:
                        cand = int(raw)
                    except ValueError as exc:
                        raise SystemExit(f"[Alcheire] Invalid {flag} port: {raw!r}") from exc
                    if not (1 <= cand <= 65535):
                        raise SystemExit(f"[Alcheire] {flag} port must be between 1 and 65535 (got {cand})")
                    return True, cand
                return True, 5000
            if tok.startswith(flag + "="):
                raw = tok.split("=", 1)[1]
                try:
                    cand = int(raw)
                except ValueError as exc:
                    raise SystemExit(f"[Alcheire] Invalid {flag} port: {raw!r}") from exc
                if not (1 <= cand <= 65535):
                    raise SystemExit(f"[Alcheire] {flag} port must be between 1 and 65535 (got {cand})")
                return True, cand
        return False, 5000

    _has_stop_flag, _stop_base_port = _extract_cli_port_flag(sys.argv[1:], "--stop-port")
    if _has_stop_flag:
        import json
        import urllib.request

        def _cli_stop_main(base_port: int) -> None:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for pt in range(base_port, min(base_port + 10, 65536)):
                try:
                    with opener.open(f"http://127.0.0.1:{pt}/api/health", timeout=0.6) as resp:
                        if getattr(resp, "status", 200) != 200:
                            continue
                        data = json.loads(resp.read(65536).decode("utf-8", "replace"))
                        if not (isinstance(data, dict) and data.get("status") == "ok" and "libraryRoot" in data):
                            continue
                except Exception:
                    continue
                try:
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{pt}/api/server/shutdown",
                        data=json.dumps({"confirm": True}).encode("utf-8"),
                        headers={
                            "Content-Type": "application/json",
                            "X-Requested-With": "Alcheire",
                        },
                        method="POST",
                    )
                    with opener.open(req, timeout=2.0) as sresp:
                        if getattr(sresp, "status", 200) == 200:
                            print(f"[Alcheire] Server on port {pt} stopped.", flush=True)
                            sys.exit(0)
                except Exception:
                    pass
            print("[Alcheire] No active local server found.", flush=True)
            sys.exit(1)

        _cli_stop_main(_stop_base_port)

    _has_probe_flag, _probe_base_port = _extract_cli_port_flag(sys.argv[1:], "--probe-port")
    if _has_probe_flag:
        import json
        import socket
        import time
        import urllib.request
        from concurrent.futures import ThreadPoolExecutor

        def _cli_probe_main(base_port: int) -> None:
            wait_secs = 0.0
            args = sys.argv[1:]
            for idx, tok in enumerate(args):
                if tok == "--wait" and idx + 1 < len(args):
                    try:
                        wait_secs = max(0.0, float(args[idx + 1]))
                    except ValueError:
                        pass
                elif tok.startswith("--wait="):
                    try:
                        wait_secs = max(0.0, float(tok.split("=", 1)[1]))
                    except ValueError:
                        pass

            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            def _probe_port(pt: int):
                try:
                    with socket.create_connection(("127.0.0.1", pt), timeout=0.18):
                        pass
                except OSError:
                    return None
                try:
                    with opener.open(f"http://127.0.0.1:{pt}/api/health", timeout=0.8) as resp:
                        if getattr(resp, "status", 200) != 200:
                            return None
                        data = json.loads(resp.read(65536).decode("utf-8", "replace"))
                        if isinstance(data, dict) and data.get("status") == "ok" and "libraryRoot" in data:
                            return pt
                except Exception:
                    return None
                return None

            def _find_port(base: int):
                if _probe_port(base) is not None:
                    return base
                ports = [p for p in range(base + 1, min(base + 10, 65536))]
                if not ports:
                    return None
                with ThreadPoolExecutor(max_workers=len(ports)) as ex:
                    for res in ex.map(_probe_port, ports):
                        if res is not None:
                            return res
                return None

            deadline = time.monotonic() + wait_secs
            found = None
            while True:
                found = _find_port(base_port)
                if found is not None or time.monotonic() >= deadline:
                    break
                time.sleep(0.15)

            if found is not None:
                print(found, flush=True)
                sys.exit(0)
            sys.exit(1)

        _cli_probe_main(_probe_base_port)

from backend.config import (
    AI_CONFIG_PATH,
    AI_EXCLUDED_MODEL_TOKENS,
    AI_PERSONA_STYLES,
    AI_SPOILER_LEVELS,
    ALLOWED_STATIC_EXTS,
    ALLOWED_SUBTITLE_EXTS,
    ALLOWED_VIDEO_EXTS,
    ANILIST_ACCOUNT_CACHE_PATH,
    ANILIST_CONFIG_PATH,
    ANISKIP_CACHE_PATH,
    CUSTOM_METADATA_PATH,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_DB_PATH,
    DEFAULT_HOST,
    DEFAULT_LIBRARY_ROOT,
    DEFAULT_PORT,
    DEFAULT_POSTERS_DIR,
    ENRICH_CACHE_PATH,
    FOLDER_TO_TITLE_ID,
    IGNORED_LIBRARY_DIRS,
    INCOMPLETE_EXTENSIONS,
    LIBRARY_CONFIG_PATH,
    MAX_POSTER_DOWNLOAD_BYTES,
    MAX_SUBTITLE_BYTES,
    METADATA_REGISTRY,
    MIME_MAP,
    NEWS_CACHE_PATH,
    PROJECT_ROOT,
    READ_BUFFER_SIZE,
    SERVER_START_TIME,
    SERVER_VERSION,
    SLUG_TO_TITLE_ID,
    USER_STATE_PATH,
    _SECRET_DATA_DIR,
    _ai_config_lock,
    _anilist_account_cache_lock,
    _anilist_config_lock,
    _aniskip_cache_lock,
    _custom_meta_lock,
    _default_user_extras,
    _enrich_cache_lock,
    _is_ep_completed,
    _is_supported_gemini_model,
    _library_config_lock,
    _mask_secret,
    _merge_watch_activity_logs,
    _merge_watch_history,
    _news_cache_lock,
    _normalize_keybindings,
    _normalize_pending_anilist_queue,
    _normalize_watch_activity_log,
    _normalize_watchlist,
    _normalize_watchlist_title_key,
    _read_json_dict,
    _sanitize_watchlist_url,
    _screenshots_lock,
    _user_state_lock,
    _write_json_atomic,
    clear_anilist_token,
    get_public_ai_config,
    get_public_anilist_config,
    get_stored_anilist_token,
    load_ai_config,
    load_anilist_config,
    load_custom_metadata,
    load_library_config,
    load_user_state,
    resolve_runtime_path,
    save_ai_config,
    save_anilist_token,
    save_custom_metadata,
    save_library_config,
    save_user_state_patch,
)
from backend.http_handler import (
    CustomThreadingHTTPServer,
    StreamingRequestHandler,
    run_server,
)
from backend.integrations import (
    AniListService,
    AniSkipService,
    AnimeNewsService,
    GeminiAIService,
    _AniListHTTPError,
    _GeminiHTTPError,
    _GeminiNetworkError,
)
from backend.library import (
    EPISODE_REGEX_PATTERNS,
    MediaLibraryService,
    _format_ass_time,
    convert_ass_to_vtt,
    discover_episode_subtitles,
    generate_svg_poster,
    parse_season_episode,
)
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
    _SAFE_PUBLIC_OPENER,
    _SafePublicRedirectHandler,
    _build_attachment_header,
    _is_valid_image_bytes,
    _validate_public_http_url,
    get_client_ip,
    get_local_lan_ips,
    is_allowed_origin,
    is_localhost_client,
    resolve_safe_subpath,
    safe_urlopen,
    sanitize_filename,
)
from backend.streaming import StreamingMixin


def main() -> None:
    parser = argparse.ArgumentParser(description="Alcheire — Zero-Dependency Local-First AI Media Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Host address to bind (default: {DEFAULT_HOST})")
    parser.add_argument("--lan", action="store_true", help="Bind to 0.0.0.0 so devices on your local network can connect")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Port number to bind (default: {DEFAULT_PORT})")
    parser.add_argument("--dir", default=None, help="Media library root directory")
    parser.add_argument("--db", default=DEFAULT_DB_PATH, help="Optional SQLite library index (disk scan is used when missing)")
    parser.add_argument("--posters", default=DEFAULT_POSTERS_DIR, help="Path to posters directory")
    args = parser.parse_args()

    if not (1 <= args.port <= 65535):
        parser.error(f"--port must be between 1 and 65535 (got {args.port})")

    bind_host = "0.0.0.0" if args.lan else args.host

    resolved_dir = args.dir
    if not resolved_dir:
        saved_cfg = load_library_config()
        saved_root = saved_cfg.get("libraryRoot", "").strip()
        if saved_root and os.path.isdir(saved_root):
            resolved_dir = saved_root
        else:
            resolved_dir = DEFAULT_LIBRARY_ROOT

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    run_server(host=bind_host, port=args.port, library_root=resolved_dir, db_path=args.db, posters_dir=args.posters)


if __name__ == "__main__":
    main()
