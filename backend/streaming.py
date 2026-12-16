"""RFC 7233 Byte-Range HTTP video streaming mixin."""

import os
import socket
import logging
import threading
from typing import Any, Dict, List, Optional, Tuple
from backend.config import (
    ALLOWED_VIDEO_EXTS,
    DEFAULT_CHUNK_SIZE,
    MIME_MAP,
    READ_BUFFER_SIZE,
)
from backend.security import _build_attachment_header, resolve_safe_subpath

logger = logging.getLogger("alcheire.streaming")

_EPISODE_LOOKUP_LOCK = threading.Lock()
_EPISODE_LOOKUP_CACHE: Dict[int, Tuple[Any, int, Dict[str, Dict[str, Any]]]] = {}
_MAX_EPISODE_CACHE_SERVICES = 32


def _etag_matches(header_val: str, etag: str) -> bool:
    """Checks whether an If-None-Match header matches the strong entity tag."""
    raw = (header_val or "").strip()
    if not raw:
        return False
    if raw == "*":
        return True
    for part in raw.split(","):
        token = part.strip()
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == etag:
            return True
    return False


class StreamingMixin:
    """Provides RFC 7233 partial-content video streaming methods for StreamingRequestHandler."""

    def _lookup_episode_by_id(self, ep_id: str) -> Optional[Dict[str, Any]]:
        """Resolves an episode dict by id, dbEpisodeId, or filename using O(1) cached index."""
        get_ep_fn = getattr(self.library_service, "get_episode_by_id", None)
        if callable(get_ep_fn):
            return get_ep_fn(ep_id)

        data = self.library_service.scan()
        cache_time = getattr(self.library_service, "_cache_time", 0)
        srv_key = id(self.library_service)
        data_id = id(data)

        with _EPISODE_LOOKUP_LOCK:
            cached = _EPISODE_LOOKUP_CACHE.get(srv_key)
            if cached is not None and cached[0] == cache_time and cached[1] == data_id:
                return cached[2].get(ep_id)

        ep_map: Dict[str, Dict[str, Any]] = {}
        animes = data.get("animes") or []
        for anime in animes:
            for ep in anime.get("episodes") or []:
                eid = ep.get("id")
                if eid:
                    ep_map.setdefault(str(eid), ep)
        for anime in animes:
            for ep in anime.get("episodes") or []:
                db_id = ep.get("dbEpisodeId")
                if db_id:
                    ep_map.setdefault(str(db_id), ep)
        for anime in animes:
            for ep in anime.get("episodes") or []:
                fname = ep.get("filename")
                if fname:
                    ep_map.setdefault(str(fname), ep)

        with _EPISODE_LOOKUP_LOCK:
            if len(_EPISODE_LOOKUP_CACHE) >= _MAX_EPISODE_CACHE_SERVICES:
                oldest_key = next(iter(_EPISODE_LOOKUP_CACHE))
                _EPISODE_LOOKUP_CACHE.pop(oldest_key, None)
            _EPISODE_LOOKUP_CACHE[srv_key] = (cache_time, data_id, ep_map)

        return ep_map.get(ep_id)

    def _send_stream_security_headers(self) -> None:
        if hasattr(self, "send_security_headers"):
            self.send_security_headers()
        else:
            self.send_header("X-Content-Type-Options", "nosniff")

    def handle_stream(self, query: Dict[str, List[str]], is_head: bool = False) -> None:
        """
        Locates the video file and streams it via RFC 7233 byte-range slicing.
        Accepts: ?file=<rel_path> OR ?id=<episode_id>
        """
        rel_file = query.get("file", [""])[0]
        ep_id = query.get("id", [""])[0]

        target_file_path: Optional[str] = None

        if rel_file:
            try:
                target_file_path = resolve_safe_subpath(self.library_root, rel_file)
            except PermissionError:
                self.send_error_response(403, "Access Denied: Path traversal detected")
                return
        elif ep_id:
            # Look up episode across library safely (archived/purged entries may lack file paths)
            ep = self._lookup_episode_by_id(ep_id)
            if ep is None:
                self.send_error_response(404, "Episode not found")
                return
            if ep.get("purged") or not ep.get("videoPath"):
                self.send_error_response(404, "Video file was purged or unavailable")
                return
            target_file_path = ep.get("videoPath")

        if not target_file_path:
            self.send_error_response(400, "Missing required parameter 'file' or 'id'")
            return

        # Security: Path Traversal Verification
        real_target = os.path.realpath(target_file_path)
        real_root = os.path.realpath(self.library_root)
        norm_target = os.path.normcase(real_target)
        norm_root = os.path.normcase(real_root)
        try:
            in_root = os.path.commonpath([norm_root, norm_target]) == norm_root
        except ValueError:
            in_root = False
        if not in_root:
            self.send_error_response(403, "Access Denied: Path traversal detected")
            return

        if not os.path.exists(real_target) or not os.path.isfile(real_target):
            self.send_error_response(404, "Video file not found")
            return

        if os.path.splitext(real_target)[1].lower() not in ALLOWED_VIDEO_EXTS:
            self.send_error_response(403, "Access Denied: File type not allowed for streaming")
            return

        as_attachment = str(query.get("download", ["0"])[0]).strip().lower() in ("1", "true", "yes")
        if hasattr(self.server, "begin_active_stream"):
            self.server.begin_active_stream()  # type: ignore
        try:
            self.serve_file_range(real_target, is_head=is_head, as_attachment=as_attachment)
        finally:
            if hasattr(self.server, "end_active_stream"):
                self.server.end_active_stream()  # type: ignore

    def serve_file_range(self, file_path: str, is_head: bool = False, as_attachment: bool = False) -> None:
        """
        Streams binary file content adhering strictly to RFC 7233:
        - HTTP 304 Not Modified on matching If-None-Match
        - HTTP 206 Partial Content on valid Range (and matching If-Range if given)
        - HTTP 200 OK on full content (no Range header or mismatched If-Range)
        - HTTP 416 Range Not Satisfiable on out-of-bounds range
        - HEAD request returns exact headers with zero-byte body
        """
        try:
            st = os.stat(file_path)
            file_size = int(st.st_size)
            etag = f'"{file_size}-{int(st.st_mtime)}"'
        except OSError:
            logger.exception("Error obtaining file metadata")
            self.send_error_response(500, "Error obtaining file metadata")
            return

        if_none_match = self.headers.get("If-None-Match")
        if if_none_match and _etag_matches(if_none_match, etag):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Accept-Ranges", "bytes")
            self._send_stream_security_headers()
            self.send_cors_headers()
            self.end_headers()
            return

        ext = os.path.splitext(file_path)[1].lower()
        content_type = MIME_MAP.get(ext, "application/octet-stream")
        range_header = self.headers.get("Range")
        if_range = (self.headers.get("If-Range") or "").strip()
        if range_header and if_range and if_range != etag:
            range_header = None

        # 1. Plain Request without Range Header -> HTTP 200 OK
        if not range_header:
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(file_size))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
            if as_attachment:
                self.send_header("Content-Disposition", _build_attachment_header(os.path.basename(file_path)))
                self.send_header("Cache-Control", "public, max-age=3600")
            self._send_stream_security_headers()
            self.send_cors_headers()
            self.end_headers()

            if not is_head and file_size > 0:
                self.pipe_file_bytes(file_path, 0, file_size - 1)
            return

        # 2. Parse RFC 7233 Range Specification (resumed downloads receive un-capped remaining stream)
        range_spec = self.parse_byte_range(range_header, file_size, cap_open_ended=not as_attachment)

        # 3. Invalid or Out-of-Bounds Range -> HTTP 416 Range Not Satisfiable
        if range_spec is None:
            body_416 = b"416 Range Not Satisfiable"
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{file_size}")
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body_416)))
            self._send_stream_security_headers()
            self.send_cors_headers()
            self.end_headers()
            if not is_head:
                try:
                    self.wfile.write(body_416)
                except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
                    pass
            return

        start, end = range_spec
        chunk_len = end - start + 1

        # 4. Valid Range -> HTTP 206 Partial Content
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(chunk_len))
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", etag)
        if as_attachment:
            self.send_header("Content-Disposition", _build_attachment_header(os.path.basename(file_path)))
            self.send_header("Cache-Control", "public, max-age=3600")
        else:
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self._send_stream_security_headers()
        self.send_cors_headers()
        self.end_headers()

        if not is_head and chunk_len > 0:
            self.pipe_file_bytes(file_path, start, end)

    def parse_byte_range(self, range_header: str, file_size: int, cap_open_ended: bool = True) -> Optional[Tuple[int, int]]:
        """
        Parses Range header according to RFC 7233:
        - Explicit: bytes=100-200
        - Open-ended: bytes=1048576-
        - Suffix: bytes=-500
        Returns (start, end) inclusive, or None if unsatisfiable.
        """
        if file_size <= 0:
            return None

        range_header = range_header.strip()
        if not range_header.lower().startswith("bytes="):
            return None

        spec = range_header[6:].strip()
        if not spec or "," in spec:
            return None

        parts = spec.split("-", 1)
        if len(parts) != 2:
            return None

        start_str, end_str = parts[0].strip(), parts[1].strip()

        try:
            # Case A: Suffix Range (bytes=-500)
            if not start_str and end_str:
                suffix = int(end_str)
                if suffix <= 0:
                    return None
                if suffix >= file_size:
                    start = 0
                else:
                    start = file_size - suffix
                end = file_size - 1
                return start, end

            # Case B: Open-Ended Range (bytes=1000-)
            elif start_str and not end_str:
                start = int(start_str)
                if start < 0 or start >= file_size:
                    return None
                if cap_open_ended:
                    # Cap open-ended streaming range to DEFAULT_CHUNK_SIZE to prevent buffer bloat
                    end = min(start + DEFAULT_CHUNK_SIZE - 1, file_size - 1)
                else:
                    end = file_size - 1
                return start, end

            # Case C: Explicit Range (bytes=100-200)
            elif start_str and end_str:
                start = int(start_str)
                end = int(end_str)
                if start < 0 or start > end or start >= file_size:
                    return None
                if end >= file_size:
                    end = file_size - 1
                return start, end

            else:
                return None
        except ValueError:
            return None

    def pipe_file_bytes(self, file_path: str, start: int, end: int) -> None:
        """Pipes raw bytes from disk to client socket, catching disconnects cleanly."""
        bytes_to_send = end - start + 1
        try:
            with open(file_path, "rb") as f:
                f.seek(start)
                while bytes_to_send > 0:
                    chunk_to_read = min(READ_BUFFER_SIZE, bytes_to_send)
                    data = f.read(chunk_to_read)
                    if not data:
                        self.close_connection = True
                        break
                    self.wfile.write(data)
                    bytes_to_send -= len(data)
        except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, TimeoutError, socket.timeout):
            self.close_connection = True
        except Exception as e:
            self.close_connection = True
            logger.warning("Error piping bytes: %s", e)
