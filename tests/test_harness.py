"""
Alcheire - Test Harness & Shared Fixtures
Description:
    Provides path constants, HTTP client utilities, byte-range request helpers,
    and isolated fixture server management for Alcheire tests.
    Uses pure Python standard library (urllib, http.client, subprocess, threading).
"""

import os
import sys
import time
import json
import socket
import urllib.request
import urllib.error
import urllib.parse
import http.client
import subprocess
import atexit
from typing import Dict, Any, Optional, Tuple

# Base Project Paths
PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

from backend.config import DEFAULT_DB_PATH, DEFAULT_LIBRARY_ROOT, DEFAULT_POSTERS_DIR

LIBRARY_ROOT = os.environ.get("ALCHEIRE_LIBRARY_ROOT") or DEFAULT_LIBRARY_ROOT
DB_PATH = os.environ.get("ALCHEIRE_DB_PATH") or DEFAULT_DB_PATH
POSTERS_DIR = os.environ.get("ALCHEIRE_POSTERS_DIR") or DEFAULT_POSTERS_DIR
SERVER_SCRIPT = os.path.join(PROJECT_ROOT, "server.py")
LAUNCHER_SCRIPT = os.path.join(PROJECT_ROOT, "start.bat")
FRONTEND_HTML = os.path.join(PROJECT_ROOT, "index.html")

# Network Configuration
DEFAULT_SERVER_PORT = 5000
DEFAULT_SERVER_URL = os.environ.get("ASH_TEST_URL", f"http://127.0.0.1:{DEFAULT_SERVER_PORT}")


def start_fixture_server(tmpdir: str):
    """Build a synthetic library + posters fixture in tmpdir and start an isolated server."""
    import threading
    import server as srv_mod

    lib_dir = os.path.join(tmpdir, "library")
    posters_dir = os.path.join(tmpdir, "posters")
    os.makedirs(lib_dir, exist_ok=True)
    os.makedirs(posters_dir, exist_ok=True)

    anime_a = os.path.join(lib_dir, "Parasyte -the maxim-")
    anime_b = os.path.join(lib_dir, "Kaiji - Ultimate Survivor")
    os.makedirs(anime_a, exist_ok=True)
    os.makedirs(anime_b, exist_ok=True)

    sample_video = b"\x00\x00\x00\x18ftypmp42" + (b"\x00" * 2048)
    for ep_num in range(1, 25):
        with open(os.path.join(anime_a, f"Parasyte -the maxim- - S01E{ep_num:02d}.mp4"), "wb") as f:
            f.write(sample_video)
    with open(os.path.join(anime_a, "Parasyte -the maxim- - S01E01.srt"), "w", encoding="utf-8") as f:
        f.write("1\n00:00:01,000 --> 00:00:03,500\nSample subtitle line\n")

    with open(os.path.join(anime_b, "Kaiji - Ultimate Survivor - S01E01.mp4"), "wb") as f:
        f.write(sample_video)
    with open(os.path.join(anime_b, "Kaiji - Ultimate Survivor - S01E04.mp4.part3"), "wb") as f:
        f.write(b"partial")

    with open(os.path.join(posters_dir, "title_7697.jpg"), "wb") as f:
        f.write(b"\xFF\xD8\xFF\xE0" + (b"\x00" * 2048))

    lib_svc = srv_mod.MediaLibraryService(lib_dir, os.path.join(tmpdir, "missing.db"), posters_dir)
    lib_svc.scan()
    httpd = srv_mod.CustomThreadingHTTPServer(
        ("127.0.0.1", 0),
        srv_mod.StreamingRequestHandler,
        library_service=lib_svc,
        library_root=lib_dir,
        posters_dir=posters_dir,
    )
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    def _shutdown():
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass

    return f"http://127.0.0.1:{port}", _shutdown


def is_port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    """Check if a local port is actively bound and listening."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def probe_health(base_url: str, timeout: float = 1.0) -> bool:
    """Check if the backend server health endpoint responds with HTTP 200 and ok status."""
    url = f"{base_url.rstrip('/')}/api/health"
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                return data.get("status") == "ok"
    except Exception:
        return False
    return False


def get_active_server_url() -> Optional[str]:
    """Return ASH_TEST_URL if explicitly set and healthy; never probe port 5000."""
    custom_url = os.environ.get("ASH_TEST_URL")
    if custom_url and probe_health(custom_url):
        return custom_url
    return None


def stop_test_server():
    """No-op cleanup hook kept for test runner compatibility (fixtures use isolated ephemeral servers)."""
    return None


class HTTPResponseData:
    """Encapsulates parsed HTTP response data for assertions."""

    def __init__(self, status: int, headers: Dict[str, str], body: bytes):
        self.status = status
        # Normalize header keys to lowercase for robust lookup
        self.headers = {k.lower(): v for k, v in headers.items()}
        self.raw_headers = headers
        self.body = body

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return json.loads(self.text)

    def get_header(self, name: str) -> Optional[str]:
        return self.headers.get(name.lower())


def http_request(
    url: str,
    method: str = "GET",
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 5.0
) -> HTTPResponseData:
    """Send an HTTP request and return parsed response data (including on 4xx/5xx)."""
    headers = headers or {}
    req = urllib.request.Request(url, headers=headers, method=method)

    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            status = response.status
            resp_headers = dict(response.headers)
            body = response.read()
            return HTTPResponseData(status=status, headers=resp_headers, body=body)
    except urllib.error.HTTPError as e:
        status = e.code
        resp_headers = dict(e.headers)
        body = e.read()
        return HTTPResponseData(status=status, headers=resp_headers, body=body)
    except urllib.error.URLError as e:
        raise ConnectionError(f"Failed to connect to {url}: {e.reason}") from e


def request_range(url: str, range_header: str, timeout: float = 5.0) -> HTTPResponseData:
    """Send a GET request with a Range header."""
    return http_request(url, method="GET", headers={"Range": range_header}, timeout=timeout)


def request_head(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 5.0) -> HTTPResponseData:
    """Send a HEAD request."""
    return http_request(url, method="HEAD", headers=headers, timeout=timeout)
