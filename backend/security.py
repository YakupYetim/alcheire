"""Security guards: CORS/Origin, localhost lock, SSRF URL validation, path traversal."""

import os
import re
import socket
import ipaddress
import http.client
import urllib.parse
import urllib.request
import urllib.response
from typing import Any, List, Optional, Set
from backend.config import DEFAULT_PORT


class SecurityValidationError(ValueError):
    """Raised when URL, origin, or path validation fails security checks."""
    pass


_WIN_RESERVED_DEVICES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def _detect_image_ext(data: bytes) -> Optional[str]:
    if not data or len(data) < 12:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _is_valid_image_bytes(data: bytes) -> bool:
    return _detect_image_ext(data) is not None


def is_path_within(target_path: str, root_path: str, allow_equal: bool = True) -> bool:
    """Safely checks if target_path resides inside root_path (handles drive roots and Windows case-insensitivity)."""
    try:
        real_root = os.path.normcase(os.path.realpath(root_path))
        real_target = os.path.normcase(os.path.realpath(target_path))
        if os.path.commonpath([real_root, real_target]) != real_root:
            return False
        if not allow_equal and real_target == real_root:
            return False
        return True
    except (ValueError, OSError, TypeError):
        return False


def _is_public_global_ip(ip_obj: Any) -> bool:
    """Returns True only if ip_obj (unwrapping IPv4-mapped IPv6) is globally routable."""
    unwrapped = getattr(ip_obj, "ipv4_mapped", None) or ip_obj
    return bool(
        unwrapped.is_global
        and not unwrapped.is_multicast
        and not unwrapped.is_private
        and not unwrapped.is_loopback
        and not unwrapped.is_link_local
        and not unwrapped.is_reserved
        and not unwrapped.is_unspecified
    )


def get_local_lan_ips() -> Set[str]:
    """Returns active non-loopback local IPv4/IPv6 addresses for LAN origin validation."""
    ips: Set[str] = set()
    for target, family in (("10.255.255.255", socket.AF_INET), ("2001:4860:4860::8888", socket.AF_INET6)):
        sock = None
        try:
            sock = socket.socket(family, socket.SOCK_DGRAM)
            sock.settimeout(0.1)
            sock.connect((target, 1))
            addr = str(sock.getsockname()[0]).split("%", 1)[0]
            ip_obj = ipaddress.ip_address(addr)
            if not ip_obj.is_loopback and not ip_obj.is_unspecified:
                ips.add(str(ip_obj))
        except Exception:
            pass
        finally:
            if sock is not None:
                try:
                    sock.close()
                except Exception:
                    pass
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None):
            addr = str(info[4][0]).split("%", 1)[0]
            try:
                ip_obj = ipaddress.ip_address(addr)
                if not ip_obj.is_loopback and not ip_obj.is_unspecified:
                    ips.add(str(ip_obj))
            except ValueError:
                continue
    except Exception:
        pass
    return ips


def _validate_public_http_url(raw_url: str, field_name: str = "URL") -> str:
    clean = str(raw_url or "").strip()
    if not clean or any(ch in clean for ch in ("\r", "\n", "\x00")):
        raise SecurityValidationError(f"{field_name} geçersiz karakter içeriyor")
    parsed = urllib.parse.urlparse(clean)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https") or not parsed.hostname:
        raise SecurityValidationError(f"{field_name} yalnızca geçerli http:// veya https:// olabilir")
    if parsed.username is not None or parsed.password is not None:
        raise SecurityValidationError(f"{field_name} kimlik bilgisi içeremez")
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError as exc:
        raise SecurityValidationError(f"{field_name} geçersiz port içeriyor") from exc
    if not (1 <= port <= 65535):
        raise SecurityValidationError(f"{field_name} geçersiz port içeriyor")

    raw_host = (parsed.hostname or "").strip().lower()
    if "%" in raw_host:
        raise SecurityValidationError(f"{field_name} zone ID içeremez")
    host = raw_host.rstrip(".")
    if (
        not host
        or host in ("localhost", "ip6-localhost", "localhost.localdomain")
        or host.endswith(".local")
        or host.endswith(".localhost")
    ):
        raise SecurityValidationError(f"{field_name} yerel ağ/loopback adresine işaret edemez")

    ips: List[Any] = []
    try:
        ips.append(ipaddress.ip_address(host))
    except ValueError:
        try:
            addr_infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise SecurityValidationError(f"{field_name} DNS çözümlemesi başarısız: {exc}") from exc
        for info in addr_infos:
            addr = str(info[4][0]).split("%", 1)[0]
            try:
                ips.append(ipaddress.ip_address(addr))
            except ValueError as exc:
                raise SecurityValidationError(f"{field_name} geçersiz IP adresi döndürdü") from exc

    if not ips:
        raise SecurityValidationError(f"{field_name} için genel IP adresi çözümlenemedi")

    for ip_obj in ips:
        unwrapped = getattr(ip_obj, "ipv4_mapped", None) or ip_obj
        if not _is_public_global_ip(unwrapped):
            raise SecurityValidationError(f"{field_name} özel/yerel IP adresine ({unwrapped}) işaret edemez")

    return parsed.geturl()


_SENSITIVE_REDIRECT_HEADERS = frozenset({"authorization", "x-goog-api-key", "cookie"})


def _url_origin_tuple(raw_url: str) -> tuple:
    parsed = urllib.parse.urlparse(str(raw_url or ""))
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError:
        port = None
    return (scheme, host, port)


class _SafePublicRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Re-validates every HTTP 3xx redirect target against SSRF private/loopback rules."""

    max_redirections = 5

    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Any:
        count = int(getattr(req, "_ash_redirect_count", 0)) + 1
        if count > 5:
            raise SecurityValidationError("Too many redirects (max 5)")
        _validate_public_http_url(newurl, "redirect URL")
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is not None:
            setattr(new_req, "_ash_redirect_count", count)
            if _url_origin_tuple(getattr(req, "full_url", "")) != _url_origin_tuple(newurl):
                for hdr_dict in (getattr(new_req, "headers", None), getattr(new_req, "unredirected_hdrs", None)):
                    if isinstance(hdr_dict, dict):
                        for key in list(hdr_dict.keys()):
                            if str(key).lower() in _SENSITIVE_REDIRECT_HEADERS:
                                hdr_dict.pop(key, None)
        return new_req


_SAFE_PUBLIC_OPENER = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    _SafePublicRedirectHandler(),
)


def _check_connected_peer_ip(resp: Any, field_name: str) -> None:
    """Defense-in-depth check on connected socket peer IP to mitigate DNS rebinding."""
    fp = getattr(resp, "fp", None)
    raw = getattr(fp, "raw", None)
    sock = getattr(raw, "_sock", None) or getattr(fp, "_sock", None) or getattr(resp, "sock", None)
    is_real_http_resp = isinstance(resp, (http.client.HTTPResponse, urllib.response.addinfourl))

    def _fail(msg: str) -> None:
        try:
            resp.close()
        except Exception:
            pass
        raise SecurityValidationError(msg)

    if sock is None:
        if is_real_http_resp:
            _fail(f"{field_name} bağlı soket peer IP doğrulanamadı")
        return

    getpeer = getattr(sock, "getpeername", None)
    if not callable(getpeer):
        _fail(f"{field_name} bağlı soket peer IP doğrulanamadı")
        return

    try:
        peer = getpeer()
    except Exception as exc:
        _fail(f"{field_name} bağlı soket peer IP doğrulanamadı: {exc}")
        return

    if not (isinstance(peer, tuple) and peer and isinstance(peer[0], str)):
        _fail(f"{field_name} geçersiz peer adresi döndürdü")
        return

    peer_str = peer[0].split("%", 1)[0]
    try:
        ip_obj = ipaddress.ip_address(peer_str)
    except ValueError as exc:
        _fail(f"{field_name} geçersiz peer IP döndürdü: {exc}")
        return

    if not _is_public_global_ip(ip_obj):
        _fail(f"{field_name} özel/yerel hedefe bağlandı ({ip_obj})")


def safe_urlopen(req_or_url: Any, timeout: float = 12, field_name: str = "URL") -> Any:
    """Opens an HTTP(S) URL while enforcing public-IP validation on initial URL, redirects, and peer IP."""
    raw_url = req_or_url.full_url if isinstance(req_or_url, urllib.request.Request) else str(req_or_url)
    _validate_public_http_url(raw_url, field_name)
    resp = _SAFE_PUBLIC_OPENER.open(req_or_url, timeout=timeout)
    _check_connected_peer_ip(resp, field_name)
    return resp


def _build_attachment_header(filename: str) -> str:
    """Builds an RFC 5987 UTF-8 safe Content-Disposition attachment header."""
    cleaned = str(filename or "download").replace("\r", "").replace("\n", "")
    safe_base = os.path.basename(cleaned or "download").replace('"', "_") or "download"
    ascii_fallback = re.sub(r"[^\x20-\x7e]", "_", safe_base).replace('"', "_")
    utf8_quoted = urllib.parse.quote(safe_base, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_quoted}'


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", str(name or "")).strip(" .")
    if cleaned in ("", ".", ".."):
        return ""
    stem = cleaned.rstrip(" .").split(".", 1)[0].strip().upper()
    if stem in _WIN_RESERVED_DEVICES:
        return ""
    return cleaned


def get_client_ip(handler: Any) -> str:
    try:
        return str(handler.client_address[0] or "").strip()
    except Exception:
        return ""


def is_localhost_client(handler: Any) -> bool:
    return get_client_ip(handler) in ("127.0.0.1", "::1", "::ffff:127.0.0.1")


def is_allowed_origin(
    origin: Any,
    host_header: str = "",
    server_port: int = DEFAULT_PORT,
    allowed_lan_ips: Optional[Set[str]] = None,
) -> bool:
    """Allows same-origin localhost/active-LAN requests on the active server port only."""
    actual_origin = origin
    actual_host_header = host_header
    actual_port = server_port

    # Backwards-compatible support for legacy `is_allowed_origin(handler, origin)` calls
    if not isinstance(origin, str) and origin is not None and (hasattr(origin, "headers") or hasattr(origin, "server")):
        handler = origin
        actual_origin = host_header
        headers = getattr(handler, "headers", None)
        actual_host_header = (headers.get("Host") or "") if headers is not None else ""
        actual_port = getattr(getattr(handler, "server", None), "server_address", (None, DEFAULT_PORT))[1]

    if not actual_origin or not isinstance(actual_origin, str):
        return False
    try:
        parsed = urllib.parse.urlparse(actual_origin.strip())
        scheme = (parsed.scheme or "").lower()
        if scheme not in ("http", "https") or not parsed.hostname:
            return False
        target_port = int(actual_port)
        req_port = parsed.port or (443 if scheme == "https" else 80)
        if req_port != target_port:
            return False

        orig_host = parsed.hostname.strip().lower()
        lan_ips = allowed_lan_ips if allowed_lan_ips is not None else get_local_lan_ips()
        allowed_hosts: Set[str] = {"localhost", "127.0.0.1", "::1"}
        for ip in lan_ips:
            s = str(ip or "").strip().lower()
            if s:
                allowed_hosts.add(s)

        if orig_host not in allowed_hosts:
            return False

        hh_clean = str(actual_host_header or "").strip()
        if hh_clean:
            parsed_hh = urllib.parse.urlsplit(f"//{hh_clean}")
            hh_host = (parsed_hh.hostname or "").strip().lower()
            hh_port = parsed_hh.port
            if not hh_host or hh_host not in allowed_hosts:
                return False
            if hh_port is not None and hh_port != target_port:
                return False

        return True
    except Exception:
        return False


def resolve_safe_subpath(root: str, rel_path: str, allow_root: bool = False) -> Optional[str]:
    """Resolves a relative path safely inside root, blocking traversal, control chars, drive letters, and reserved names."""
    if not rel_path:
        raise PermissionError("Empty path requested")
    if "\\" in rel_path or "%5c" in rel_path.lower() or "\x00" in rel_path:
        raise PermissionError("Invalid path separator or null byte detected")
    decoded = urllib.parse.unquote(rel_path)
    if "\\" in decoded or "%5c" in decoded.lower() or "\x00" in decoded:
        raise PermissionError("Encoded path separator or null byte detected")
    if decoded.startswith("/") or os.path.isabs(decoded) or (len(decoded) >= 2 and decoded[0].isalpha() and decoded[1] == ":"):
        raise PermissionError("Absolute path or drive letter not allowed")

    for seg in decoded.split("/"):
        if seg == "..":
            raise PermissionError("Path traversal detected")
        if ":" in seg:
            raise PermissionError("Colon (NTFS ADS) not allowed in path segment")
        if seg and seg != ".":
            stem = seg.rstrip(" .").split(".", 1)[0].strip().upper()
            if stem in _WIN_RESERVED_DEVICES:
                raise PermissionError(f"Reserved Windows device name not allowed: {seg}")

    real_root = os.path.realpath(root)
    clean_rel = os.path.normpath(decoded.replace("/", os.sep))
    if clean_rel == ".." or clean_rel.startswith(".." + os.sep) or os.path.isabs(clean_rel):
        raise PermissionError("Path traversal detected")
    candidate = os.path.realpath(os.path.join(real_root, clean_rel))
    try:
        common = os.path.commonpath([real_root, candidate])
    except ValueError as exc:
        raise PermissionError("Path escapes root directory") from exc
    if common != real_root:
        raise PermissionError("Path escapes root directory")
    if not allow_root and candidate == real_root:
        return None
    return candidate
