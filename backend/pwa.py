"""PWA Web App Manifest, Service Worker, PNG/SVG icons, LAN IP detection, and QR SVG generator."""

import os
import json
import zlib
import struct
import socket
import threading
from typing import Dict, List, Tuple

_ICONS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "icons")
_ALLOWED_ICON_SIZES = frozenset({64, 192, 512})
_PWA_PNG_ICON_CACHE: Dict[int, bytes] = {}
_icon_cache_lock = threading.Lock()


def get_local_lan_ip() -> str:
    """Detects primary LAN IPv4 address for mobile/tablet access without external packets."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(0.3)
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                return ip
    except Exception:
        pass
    try:
        candidates = socket.gethostbyname_ex(socket.gethostname())[2]
        private = [ip for ip in candidates if "." in ip and not ip.startswith(("127.", "169.254."))]
        for prefix in ("192.168.", "10.", "172."):
            for ip in private:
                if ip.startswith(prefix):
                    return ip
        if private:
            return private[0]
    except Exception:
        pass
    return "127.0.0.1"


_QR_GF_EXP = [0] * 512
_QR_GF_LOG = [0] * 256
_qr_x = 1
for _qr_i in range(255):
    _QR_GF_EXP[_qr_i] = _qr_x
    _QR_GF_LOG[_qr_x] = _qr_i
    _qr_x <<= 1
    if _qr_x & 0x100:
        _qr_x ^= 0x11D
for _qr_i in range(255, 512):
    _QR_GF_EXP[_qr_i] = _QR_GF_EXP[_qr_i - 255]


def _qr_gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _QR_GF_EXP[_QR_GF_LOG[a] + _QR_GF_LOG[b]]


def _qr_rs_ecc(data: List[int], ec_len: int) -> List[int]:
    gen = [1]
    for i in range(ec_len):
        root = _QR_GF_EXP[i]
        nxt = [0] * (len(gen) + 1)
        for j, coef in enumerate(gen):
            nxt[j] ^= coef
            nxt[j + 1] ^= _qr_gf_mul(coef, root)
        gen = nxt
    rem = list(data) + [0] * ec_len
    for i in range(len(data)):
        factor = rem[i]
        if factor != 0:
            for j, coef in enumerate(gen):
                rem[i + j] ^= _qr_gf_mul(coef, factor)
    return rem[len(data):]


# ISO 18004 ECC-L tables for Versions 1-10:
# (version, total_data_cw, ec_cw_per_block, g1_blocks, g1_data_cw, g2_blocks, g2_data_cw, rem_bits, align_centers)
_QR_V1_V10_SPECS: Tuple[Tuple[int, int, int, int, int, int, int, int, Tuple[int, ...]], ...] = (
    (1, 19, 7, 1, 19, 0, 0, 0, ()),
    (2, 34, 10, 1, 34, 0, 0, 7, (6, 18)),
    (3, 55, 15, 1, 55, 0, 0, 7, (6, 22)),
    (4, 80, 20, 1, 80, 0, 0, 7, (6, 26)),
    (5, 108, 26, 1, 108, 0, 0, 7, (6, 30)),
    (6, 136, 18, 2, 68, 0, 0, 7, (6, 34)),
    (7, 156, 20, 2, 78, 0, 0, 0, (6, 22, 38)),
    (8, 194, 24, 2, 97, 0, 0, 0, (6, 24, 42)),
    (9, 232, 30, 2, 116, 0, 0, 0, (6, 26, 46)),
    (10, 274, 18, 2, 68, 2, 69, 0, (6, 28, 50)),
)


def generate_qr_svg(text: str) -> str:
    """Encodes UTF-8 URL/text into an ISO 18004 QR Code SVG (ECC-L, versions 1-10, up to 271 bytes)."""
    raw = text.encode("utf-8")
    chosen = None
    for spec in _QR_V1_V10_SPECS:
        ver_cand, total_data_cw = spec[0], spec[1]
        overhead_bytes = 2 if ver_cand <= 9 else 3
        if len(raw) <= total_data_cw - overhead_bytes:
            chosen = spec
            break
    if chosen is None:
        raise ValueError(f"QR payload exceeds maximum capacity ({len(raw)} > 271 bytes)")

    ver, data_cw, ec_cw, g1_blocks, g1_cw, g2_blocks, g2_cw, rem_bits, align_centers = chosen
    size = 17 + 4 * ver

    cc_bits = 8 if ver <= 9 else 16
    bits = "0100" + f"{len(raw):0{cc_bits}b}" + "".join(f"{b:08b}" for b in raw)
    max_bits = data_cw * 8
    bits += "0" * min(4, max_bits - len(bits))
    if len(bits) % 8:
        bits += "0" * (8 - (len(bits) % 8))
    pad_bytes = (0xEC, 0x11)
    pad_idx = 0
    while len(bits) < max_bits:
        bits += f"{pad_bytes[pad_idx & 1]:08b}"
        pad_idx += 1

    data_bytes = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]

    data_blocks: List[List[int]] = []
    offset = 0
    for _ in range(g1_blocks):
        data_blocks.append(data_bytes[offset:offset + g1_cw])
        offset += g1_cw
    for _ in range(g2_blocks):
        data_blocks.append(data_bytes[offset:offset + g2_cw])
        offset += g2_cw

    ec_blocks = [_qr_rs_ecc(blk, ec_cw) for blk in data_blocks]

    interleaved: List[int] = []
    max_blk_len = max(len(b) for b in data_blocks)
    for i in range(max_blk_len):
        for blk in data_blocks:
            if i < len(blk):
                interleaved.append(blk[i])
    for i in range(ec_cw):
        for eblk in ec_blocks:
            interleaved.append(eblk[i])

    all_bits = "".join(f"{b:08b}" for b in interleaved) + ("0" * rem_bits)

    mat = [[False] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]

    def set_fn(r: int, c: int, val: bool) -> None:
        if 0 <= r < size and 0 <= c < size:
            mat[r][c] = val
            func[r][c] = True

    for tr, tc in ((0, 0), (0, size - 7), (size - 7, 0)):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                val = (
                    0 <= dr <= 6 and 0 <= dc <= 6
                    and (dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4))
                )
                set_fn(tr + dr, tc + dc, val)

    for ar in align_centers:
        for ac in align_centers:
            if (ar <= 8 and ac <= 8) or (ar <= 8 and ac >= size - 8) or (ar >= size - 8 and ac <= 8):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    val = max(abs(dr), abs(dc)) != 1
                    set_fn(ar + dr, ac + dc, val)

    for i in range(8, size - 8):
        set_fn(6, i, i % 2 == 0)
        set_fn(i, 6, i % 2 == 0)

    set_fn(4 * ver + 9, 8, True)

    for i in range(9):
        if i != 6:
            set_fn(8, i, False)
            set_fn(i, 8, False)
    for i in range(8):
        set_fn(8, size - 1 - i, False)
        if i < 7:
            set_fn(size - 1 - i, 8, False)

    if ver >= 7:
        v_rem = ver << 12
        for shift in range(17, 11, -1):
            if (v_rem >> shift) & 1:
                v_rem ^= (0x1F25 << (shift - 12))
        v_bits = (ver << 12) | v_rem
        for i in range(18):
            bit = bool((v_bits >> i) & 1)
            r = i // 3
            c = size - 11 + (i % 3)
            set_fn(r, c, bit)
            set_fn(c, r, bit)

    bit_idx = 0
    upward = True
    col = size - 1
    while col > 0:
        if col == 6:
            col -= 1
        row_range = range(size - 1, -1, -1) if upward else range(size)
        for r in row_range:
            for dc in (0, -1):
                c = col + dc
                if not func[r][c]:
                    mat[r][c] = bit_idx < len(all_bits) and all_bits[bit_idx] == "1"
                    bit_idx += 1
        upward = not upward
        col -= 2

    def mask_fn(m: int, r: int, c: int) -> bool:
        if m == 0:
            return (r + c) % 2 == 0
        if m == 1:
            return r % 2 == 0
        if m == 2:
            return c % 3 == 0
        if m == 3:
            return (r + c) % 3 == 0
        if m == 4:
            return (r // 2 + c // 3) % 2 == 0
        if m == 5:
            return ((r * c) % 2 + (r * c) % 3) == 0
        if m == 6:
            return ((r * c) % 2 + (r * c) % 3) % 2 == 0
        return ((r + c) % 2 + (r * c) % 3) % 2 == 0

    def draw_format(grid: List[List[bool]], mask_id: int) -> None:
        data = (0b01 << 3) | mask_id
        rem = data << 10
        for shift in range(14, 9, -1):
            if (rem >> shift) & 1:
                rem ^= (0x537 << (shift - 10))
        fmt = ((data << 10) | rem) ^ 0x5412

        def fbit(k: int) -> bool:
            return bool((fmt >> k) & 1)

        for i in range(6):
            grid[i][8] = fbit(i)
        grid[7][8] = fbit(6)
        grid[8][8] = fbit(7)
        grid[8][7] = fbit(8)
        for i in range(9, 15):
            grid[8][14 - i] = fbit(i)

        for i in range(8):
            grid[8][size - 1 - i] = fbit(i)
        for i in range(8, 15):
            grid[size - 15 + i][8] = fbit(i)

    def penalty(grid: List[List[bool]]) -> int:
        score = 0
        for line_iter in (grid, [[grid[r][c] for r in range(size)] for c in range(size)]):
            for line in line_iter:
                run = 1
                for i in range(1, size):
                    if line[i] == line[i - 1]:
                        run += 1
                    else:
                        if run >= 5:
                            score += run - 2
                        run = 1
                if run >= 5:
                    score += run - 2
        for r in range(size - 1):
            for c in range(size - 1):
                v = grid[r][c]
                if grid[r][c + 1] == v and grid[r + 1][c] == v and grid[r + 1][c + 1] == v:
                    score += 3
        dark = sum(1 for row in grid for cell in row if cell)
        pct = (dark * 100) // (size * size)
        score += min(abs(pct - 50) // 5, abs((dark * 100 + size * size - 1) // (size * size) - 50) // 5) * 10
        return score

    best_grid = None
    best_score = 10**9
    for mid in range(8):
        candidate = [
            [mat[r][c] ^ (not func[r][c] and mask_fn(mid, r, c)) for c in range(size)]
            for r in range(size)
        ]
        draw_format(candidate, mid)
        sc = penalty(candidate)
        if sc < best_score:
            best_score = sc
            best_grid = candidate

    margin = 4
    vb = size + margin * 2
    rects = []
    for r in range(size):
        for c in range(size):
            if best_grid[r][c]:
                rects.append(f"M{c + margin},{r + margin}h1v1h-1z")
    path_d = "".join(rects)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" shape-rendering="crispEdges">'
        f'<rect width="{vb}" height="{vb}" fill="#ffffff"/>'
        f'<path d="{path_d}" fill="#09090b"/>'
        f"</svg>"
    )


def build_manifest_json() -> bytes:
    """Builds hybrid cert-less PWA Web App Manifest JSON bytes."""
    manifest = {
        "id": "/",
        "name": "Alcheire",
        "short_name": "Alcheire",
        "description": "Alcheire — Kişisel Yerel Anime & Medya Akış Platformu",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "orientation": "any",
        "background_color": "#0b0d12",
        "theme_color": "#0b0d12",
        "icons": [
            {
                "src": "/api/pwa-icon-192.png",
                "sizes": "192x192",
                "type": "image/png",
                "purpose": "any",
            },
            {
                "src": "/api/pwa-icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "any",
            },
            {
                "src": "/api/pwa-icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "maskable",
            },
            {
                "src": "/api/pwa-icon.svg",
                "sizes": "any",
                "type": "image/svg+xml",
                "purpose": "any",
            },
        ],
    }
    return json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")


def _synthesize_rgba_png(size: int) -> bytes:
    """Synthesizes a deterministic fallback RGBA PNG icon using stdlib zlib."""
    def _png_chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    rows: List[bytes] = []
    pad_outer = 96.0 / 512.0
    radius_inner = 76.0 / 512.0
    half = 0.5
    box_half = half - pad_outer
    tri_x0, tri_x1 = 214.0 / 512.0, 342.0 / 512.0
    tri_y0, tri_ym, tri_y1 = 174.0 / 512.0, 0.5, 338.0 / 512.0

    for y in range(size):
        ny = (y + 0.5) / size
        row = bytearray(1 + size * 4)
        row[0] = 0
        for x in range(size):
            nx = (x + 0.5) / size
            r, g, b, a = 11, 13, 18, 255
            dx = max(abs(nx - half) - (box_half - radius_inner), 0.0)
            dy = max(abs(ny - half) - (box_half - radius_inner), 0.0)
            if dx * dx + dy * dy <= radius_inner * radius_inner:
                r, g, b = 56, 189, 248
                if tri_x0 <= nx <= tri_x1:
                    frac = (nx - tri_x0) / (tri_x1 - tri_x0)
                    half_span = (tri_ym - tri_y0) * (1.0 - frac)
                    if abs(ny - tri_ym) <= half_span:
                        r, g, b = 255, 255, 255
            off = 1 + x * 4
            row[off] = r
            row[off + 1] = g
            row[off + 2] = b
            row[off + 3] = a
        rows.append(bytes(row))

    raw_img = b"".join(rows)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_img, level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def build_ash_png_icon(size: int) -> bytes:
    """Returns official dark-backed (#0b0d12) Alcheire PNG icon (64/192/512) from disk with stdlib fallback."""
    if size not in _ALLOWED_ICON_SIZES:
        raise ValueError(f"Unsupported PWA icon size: {size}")

    with _icon_cache_lock:
        cached = _PWA_PNG_ICON_CACHE.get(size)
        if cached is not None:
            return cached

        icon_path = os.path.join(_ICONS_DIR, f"icon-{size}.png")
        if os.path.isfile(icon_path):
            try:
                with open(icon_path, "rb") as fh:
                    raw_png = fh.read()
                if raw_png.startswith(b"\x89PNG\r\n\x1a\n"):
                    _PWA_PNG_ICON_CACHE[size] = raw_png
                    return raw_png
            except OSError:
                pass

        png = _synthesize_rgba_png(size)
        _PWA_PNG_ICON_CACHE[size] = png
        return png


def build_pwa_svg_icon() -> bytes:
    """Builds clean pure-vector Alcheire PWA SVG icon."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
        '<defs>'
        '<linearGradient id="ashBg" x1="0%" y1="0%" x2="100%" y2="100%">'
        '<stop offset="0%" stop-color="#111827"/>'
        '<stop offset="100%" stop-color="#0b0d12"/>'
        '</linearGradient>'
        '<linearGradient id="ashAccent" x1="0%" y1="0%" x2="100%" y2="100%">'
        '<stop offset="0%" stop-color="#38bdf8"/>'
        '<stop offset="100%" stop-color="#0284c7"/>'
        '</linearGradient>'
        '</defs>'
        '<rect width="512" height="512" rx="112" fill="url(#ashBg)"/>'
        '<rect x="14" y="14" width="484" height="484" rx="100" fill="none" stroke="#38bdf8" stroke-opacity="0.35" stroke-width="6"/>'
        '<circle cx="256" cy="256" r="168" fill="none" stroke="#38bdf8" stroke-opacity="0.18" stroke-width="4"/>'
        '<polygon points="256,104 374,392 318,392 256,226 194,392 138,392" fill="#f8fafc"/>'
        '<polygon points="236,246 346,304 236,362" fill="url(#ashAccent)"/>'
        '</svg>'
    )
    return svg.encode("utf-8")


def build_service_worker_js() -> bytes:
    """Builds root-scoped PWA Service Worker with offline shell, poster LRU trim, and subtitle cache handling."""
    sw_js = """/* Alcheire Offline PWA Service Worker */
const SHELL_CACHE = 'ash-offline-shell-v46';
const API_CACHE = 'ash-offline-api-v1';
const POSTER_CACHE = 'ash-offline-posters-v1';
const SHELL_URLS = [
  '/',
  '/index.html',
  '/tailwindcss.js',
  '/static/css/base.css',
  '/static/css/player.css',
  '/static/css/crimson_alchemy.css',
  '/static/js/state.js',
  '/static/js/i18n.js',
  '/static/js/api.js',
  '/static/js/catalog.js',
  '/static/js/player.js',
  '/static/js/offline_vault.js',
  '/static/js/anilist_ui.js',
  '/static/js/ai_panel.js',
  '/static/js/settings.js',
  '/static/js/crimson_theme.js',
  '/static/js/app.js',
  '/manifest.webmanifest',
  '/api/pwa-icon.svg',
  '/api/pwa-icon-192.png',
  '/api/pwa-icon-512.png',
  '/assets/logo/alcheire_normal.png',
  '/assets/logo/alcheire_crimson.png',
  '/assets/logo/alcheire_crimson_icon_192.png',
  '/assets/logo/alcheire_transform.webp',
  '/assets/logo/alcheire_revert.webp',
  '/assets/logo/alcheire_wordmark_normal.png',
  '/assets/logo/alcheire_wordmark_crimson.png',
  '/assets/logo/alcheire_wordmark_burn.webp',
  '/assets/logo/alcheire_wordmark_revert.webp',
];

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        SHELL_URLS.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: 'no-cache' });
            if (resp && resp.ok) {
              await cache.put(url, resp);
            }
          } catch (_) {
            // Optional shell asset may not exist in all setups
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, API_CACHE, POSTER_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      const excess = keys.length - maxEntries;
      for (let i = 0; i < excess; i += 1) {
        await cache.delete(keys[i]);
      }
    }
  } catch (_) {}
}

async function networkFirstWithTimeout(request, cacheName, timeoutMs, isShell) {
  const cache = await caches.open(cacheName);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const fetchOpts = { credentials: 'same-origin' };
    if (controller) fetchOpts.signal = controller.signal;
    if (isShell) fetchOpts.cache = 'no-cache';
    const networkResp = await fetch(request.url, fetchOpts);
    if (timer) clearTimeout(timer);
    if (networkResp && networkResp.status === 401) {
      caches.delete(API_CACHE).catch(() => {});
      caches.delete(POSTER_CACHE).catch(() => {});
      return networkResp;
    }
    if (networkResp && networkResp.ok && networkResp.status === 200) {
      cache.put(request, networkResp.clone()).catch(() => {});
      if (isShell && request.mode === 'navigate') {
        cache.put('/', networkResp.clone()).catch(() => {});
        cache.put('/index.html', networkResp.clone()).catch(() => {});
      }
    }
    return networkResp;
  } catch (err) {
    if (timer) clearTimeout(timer);
    const cached = await cache.match(request, isShell ? { ignoreSearch: true } : undefined);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;
  if (req.headers && req.headers.has('range')) return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  if (
    url.searchParams.has('download') ||
    pathname.startsWith('/api/stream') ||
    pathname.startsWith('/api/subtitles/') ||
    pathname.startsWith('/api/user-state') ||
    pathname.startsWith('/api/ai/') ||
    pathname.startsWith('/api/anilist/') ||
    pathname.startsWith('/api/system/') ||
    pathname.startsWith('/api/server/') ||
    pathname.startsWith('/api/lan-auth/') ||
    pathname === '/api/library-config' ||
    pathname === '/api/health' ||
    pathname === '/api/network-info' ||
    pathname === '/api/network-qr.svg'
  ) {
    return;
  }

  if (pathname.startsWith('/api/posters/')) {
    event.respondWith(
      caches.open(POSTER_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const fetchPromise = fetch(req.url, { credentials: 'same-origin' })
          .then((resp) => {
            if (resp && resp.status === 401) {
              caches.delete(POSTER_CACHE).catch(() => {});
              caches.delete(API_CACHE).catch(() => {});
              return resp;
            }
            if (resp && resp.ok && resp.status === 200) {
              cache.put(req, resp.clone())
                .then(() => trimCache(POSTER_CACHE, 200))
                .catch(() => {});
            }
            return resp;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(fetchPromise);
          return cached;
        }
        const netResp = await fetchPromise;
        if (netResp) return netResp;
        return new Response('', { status: 404, statusText: 'Offline Poster Missing' });
      })
    );
    return;
  }

  const isSubtitleReq = (
    pathname.startsWith('/api/subtitle') ||
    pathname.startsWith('/subtitle') ||
    pathname.startsWith('/stream/subtitle')
  );
  if (
    pathname === '/api/library' ||
    pathname === '/api/anime' ||
    pathname === '/api/news' ||
    isSubtitleReq
  ) {
    event.respondWith(
      networkFirstWithTimeout(req, API_CACHE, 3500, false).catch(() => {
        if (isSubtitleReq) {
          return new Response('WEBVTT\\n\\n', {
            status: 503,
            headers: { 'Content-Type': 'text/vtt; charset=utf-8' },
          });
        }
        return new Response(JSON.stringify({ offline: true, error: 'Offline cache miss' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      })
    );
    return;
  }

  if (
    req.mode === 'navigate' ||
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/tailwindcss.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/api/pwa-icon.svg' ||
    pathname === '/api/pwa-icon-192.png' ||
    pathname === '/api/pwa-icon-512.png' ||
    pathname.startsWith('/static/') ||
    pathname.startsWith('/assets/logo/')
  ) {
    event.respondWith(
      networkFirstWithTimeout(req, SHELL_CACHE, 3000, true).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cachedMatch = await cache.match(req, { ignoreSearch: true });
        if (cachedMatch) return cachedMatch;
        if (req.mode === 'navigate') {
          return (
            (await cache.match('/')) ||
            (await cache.match('/index.html')) ||
            new Response('Offline - Lutfen uygulamayi bir kez cevrimici acin.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        }
        return new Response('', {
          status: 503,
          statusText: 'Offline',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
    );
  }
});
""".encode("utf-8")
    return sw_js
