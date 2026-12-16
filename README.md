# Alcheire — Zero-Dependency Local-First Media & Data Indexing Server

[![CI](https://img.shields.io/github/actions/workflow/status/YakupYetim/alcheire/ci.yml?branch=main&label=CI)](.github/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB.svg)](https://www.python.org/)

**Python 3.10+ | Zero External Dependencies | Multi-Language (`TR / EN / DE`) | Offline-First PWA | Automated Test Suite**

Alcheire is a zero-dependency, local-first personal media streaming and metadata indexing server built purely on Python 3's standard library (`ThreadingHTTPServer` in [server.py](server.py) + [backend/](backend/)) and a modular Vanilla JavaScript SPA/PWA ([index.html](index.html) + [static/](static/)). Designed with clean architecture, strict security boundaries, and deterministic local data pipelines, it requires **no `pip install`, no `npm install`, and no external database setup**—point it at a local media directory to index, cache, and stream across desktop and mobile devices.

> **Legal Notice:** Alcheire does not download, scrape, or host external copyrighted content. It strictly indexes and streams media files you already own on your local storage.

---

## Engineering & Architectural Highlights

- **Zero External Dependencies:** Built 100% on the Python 3 standard library (`http.server`, `sqlite3`, `urllib`, `threading`, `json`, `xml.etree`) and framework-free Vanilla ES6+ JavaScript, ensuring reproducible deployments and minimal supply-chain risk.
- **Local Data Indexing & Metadata Caching Pipeline:** Recursively indexes local filesystem hierarchies (`os.scandir` with depth bounds and `O(N)` directory/poster caching), normalizes episode metadata (multi-season, OVA, Turkish/Japanese/English naming), parses and indexes `.vtt`/`.srt`/`.ass` subtitle dialogue in memory, and persists enriched metadata and user state via crash-safe atomic JSON writes (`os.replace`).
- **Hardened Security Posture:** Localhost-first binding (`127.0.0.1` by default, explicit `--lan` opt-in), strict `Origin`/CORS validation, CSRF header & `Sec-Fetch-Site` enforcement, `X-Content-Type-Options`/`X-Frame-Options`/CSP security headers, `os.path.realpath` path-traversal confinement, DNS-validated SSRF protection on outbound requests/redirects, and server-side secret isolation.
- **Automated Quality & Verification Coverage:** Backed by isolated unit & integration tests (`tests/run_all_tests.py`), an automated architecture, hygiene & AST security auditor (`verify_system.py`), deterministic standalone bundle SHA-256 verification (`scripts/build_standalone.py --check`), and a GitHub Actions CI matrix across Linux and Windows.

---

## Screenshots

### Pure Monochrome Platinum (Default Theme)
![Alcheire Home — Pure Monochrome Platinum](docs/screenshots/home-monochrome.png)

### Crimson Alchemy Theme
![Alcheire Home — Crimson Alchemy](docs/screenshots/crimson-alchemy.png)

### Video Player, Episode Playlist & Scene Details
![Alcheire Player & Episode Details](docs/screenshots/player-and-details.png)

---

## Features

- **RFC 7233 Byte-Range Streaming:** `206 Partial Content`, `HEAD` metadata responses, 16 MB open-ended chunking for deep CPU C-State battery savings, and instant seeking.
- **Subtitle Engine:** Auto-discovers `.vtt`, `.srt`, and `.ass` sidecar subtitles and converts `.srt`/`.ass` to clean WebVTT on the fly. Includes live style customization and per-episode/series sync (`G` / `H`).
- **Offline Vault (OPFS + IndexedDB + PWA):** Save episodes and `.vtt` tracks directly into your mobile or desktop browser storage to watch even when the host computer is offline.
- **LAN QR Access:** Built-in pure-Python SVG QR code generator for instant mobile/tablet connection over local Wi-Fi.
- **Series Detail & Informational Gap Detection:** Dedicated `/series/<id>` view with 3 tabs (*Episodes*, *Cast & Characters*, *Frames & Notes*) and offline-safe informational missing-episode gap detection.
- **Pro Player Comfort Pack:** WebAudio volume boost (`100%–200%`), A–B scene loop, 21:9 aspect/zoom modes, AniSkip OP/ED skipping, frame-by-frame stepping (`,` / `.`), scene screenshots & timestamped notes, and strict playback speed cap (`<= 1.0x`).
- **Global Command Palette (`Ctrl+K`) & Subtitle Quote Search:** Jump to any series, command, or search across indexed subtitle dialogue with Turkish diacritic-folding.
- **AniList Two-Way Sync & Google Gemini AI:** Profile/list diff & bulk sync, Auto-Scrobble (`>= 90%`), plus Gemini AI subtitle translation, spoiler-shielded episode recaps, recommendations, taste analysis, and chat drawer (`Alt+A`).
- **Dual Visual Themes:** Pure Monochrome Platinum default theme + hidden **Crimson Alchemy** theme (V2 logos and fractal lightning effects unlocked via the header logo).
- **Multi-Language (`TR` / `EN` / `DE`):** Auto-detects the browser locale on first launch (`tr` / `de` / `en` fallback) with an instant `TR | EN | DE` switcher in the header and Settings—zero dependencies, zero reload.
- **Native Folder Picker & Lifecycle Controls:** Browse for a media directory directly from `localhost` (`tkinter.filedialog` when available), reset all local browser state in 1 click, enable smart **"Auto-stop when browser closes"** (~30s grace window, paused during active streaming), or stop the server via `stop.bat` / Settings.
- **Storage Manager:** Inspect disk usage and reclaim space on watched series (`/api/anime/purge-files`, localhost-only) while preserving watch history.

---

## Quick Start

### 1. Clone & Run

```bash
git clone https://github.com/YakupYetim/alcheire.git
cd alcheire
python server.py
```

By default, the server binds strictly to `127.0.0.1` on port `5000` (automatically trying `5001–5009` if busy) for local-only access. Pass `--lan` (or `--host 0.0.0.0`) to expose the server on your local network and print LAN/QR URLs.

### 2. CLI Options & Environment Variables

```bash
python server.py --lan --port 5000 --dir "/path/to/your/library"
```

| Environment Variable | CLI Flag | Default | Description |
| :--- | :--- | :--- | :--- |
| `ALCHEIRE_PORT` | `--port` | `5000` | Server listening port (auto-tries `5001–5009` if busy) |
| — | `--lan` | `false` | Bind to `0.0.0.0` instead of `127.0.0.1` for LAN/mobile access |
| `ALCHEIRE_LIBRARY_ROOT` | `--dir` | `~/Videos/Alcheire` | Root folder containing series subdirectories |
| `ALCHEIRE_DB_PATH` | `--db` | `~/.local/share/Alcheire/library.db` *(or `%APPDATA%\Alcheire\library.db`)* | Optional SQLite index (filesystem scan used if absent) |
| `ALCHEIRE_POSTERS_DIR` | `--posters` | `~/.local/share/Alcheire/posters` *(or `%APPDATA%\Alcheire\posters`)* | Local poster cache directory (SVG fallback generated if missing) |

### 3. Expected Library Layout

```text
<Library Root>/
├── Parasyte -the maxim-/
│   ├── Parasyte -the maxim- - S01E01.mp4
│   ├── Parasyte -the maxim- - S01E01.srt
│   └── ...
└── Odd Taxi/
    ├── Odd Taxi - S01E01.mp4
    └── ...
```

### 4. Global Launchers (`start.bat` / `stop.bat` / `start.sh` / `stop.sh`) & Serverless Standalone

- **Windows Silent Launcher:** Double-click [start.bat](start.bat) to start `server.py` silently via `pythonw` (no black console window; falls back to `python` if unavailable) and open the browser automatically. Respects `ALCHEIRE_PORT` and forwards CLI flags such as `--lan`. Run [stop.bat](stop.bat) or use *Settings → Data & Advanced → Stop Server* to shut down.
- **Linux / macOS Launchers:** Run `./start.sh` to start the server and open your default browser (logs to `${XDG_STATE_HOME:-$HOME/.local/state}/alcheire/server.log`), and `./stop.sh` to shut it down cleanly. Both scripts respect `ALCHEIRE_PORT` and `start.sh` forwards CLI flags such as `--lan`.
- **Serverless Bundle:** Open [standalone.html](standalone.html) directly for offline/file-based playback in TR / EN / DE; rebuild or verify parity with [scripts/build_standalone.py](scripts/build_standalone.py).

> **Languages:** Full UI localization in **Turkish (`tr`)**, **English (`en`)**, and **German (`de`)** with automatic first-visit browser language detection and instant live switching.

---

## Architecture

```text
alcheire/
├── server.py                  # Entry point & CLI launcher
├── backend/
│   ├── config.py              # Portable paths, locks, atomic JSON helpers
│   ├── security.py            # CORS/Origin, localhost lock, SSRF & path-traversal guards
│   ├── library.py             # Media scanner, ASS/SRT->VTT converter, subtitle search index
│   ├── streaming.py           # RFC 7233 Byte-Range streaming mixin
│   ├── integrations.py        # AniList, AniSkip, RSS News, Gemini AI services
│   ├── pwa.py                 # Manifest, PNG/SVG icons, Service Worker, pure-Python QR
│   └── http_handler.py        # CustomThreadingHTTPServer & REST API router
├── static/
│   ├── css/                   # base.css, player.css, crimson_alchemy.css
│   └── js/                    # state, i18n, api, catalog, player, offline_vault,
│                              # anilist_ui, ai_panel, settings, crimson_theme, app
├── assets/logo/               # Pure Monochrome & Crimson Alchemy V2 brand assets
├── docs/screenshots/          # README showcase screenshots
├── index.html                 # Modular SPA shell
├── standalone.html            # Single-file serverless HTML bundle (TR / EN / DE)
├── tailwindcss.js             # Vendored offline Tailwind CSS runtime
├── scripts/build_standalone.py
├── tests/                     # Isolated unit & integration test suite
├── verify_system.py           # System health, AST security & parity auditor
├── .github/workflows/ci.yml   # GitHub Actions CI pipeline
├── start.bat                  # Windows silent launcher (pythonw)
├── stop.bat                   # Windows clean server stopper
├── start.sh                   # Linux / macOS launcher
├── stop.sh                    # Linux / macOS clean server stopper
└── LICENSE                    # GPL-3.0
```

---

## Default Keyboard Shortcuts

*(Customizable under Settings → Shortcuts)*

| Key | Action |
| :--- | :--- |
| `Space` / `K` | Play / Pause |
| `Left` / `Right Arrow` | Seek backward / forward |
| `S` | Skip Opening (OP) / Trigger AniSkip |
| `Z` | Undo accidental seek |
| `L` | Toggle screen lock |
| `N` / `P` | Next / Previous episode |
| `Up` / `Down Arrow` | Volume up / down (`5%`) |
| `M` | Mute / Unmute |
| `F` / `T` | Fullscreen / Theater mode |
| `,` / `.` | Frame-by-frame step backward / forward |
| `Ctrl + K` | Open Global Command Palette & Subtitle Search |
| `Alt + A` | Toggle Alcheire AI drawer |

---

## REST API Overview

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Server health, library summary, and uptime |
| `GET` | `/api/library` | Full series catalog and metadata |
| `GET` | `/api/anime?id=<id>` | Episode list and subtitle tracks for a series |
| `GET` / `HEAD` | `/api/stream?file=<rel>` | RFC 7233 Byte-Range video streaming |
| `GET` | `/api/subtitle?file=<rel>` | WebVTT subtitle delivery |
| `GET` | `/api/subtitles/search` | Indexed subtitle dialogue search |
| `GET` | `/api/posters/<id>` | Local poster image or dynamic SVG fallback |
| `GET` / `POST` | `/api/user-state` | Watch history, settings, and notes sync (`replace: true` localhost-only) |
| `POST` | `/api/anime/purge-files` | *(Localhost + `confirm: true`)* Delete local media files while keeping history |
| `GET` | `/api/storage-stats` | Disk usage and reclaimable space report |
| `GET` / `POST` | `/api/anilist/*` | AniList sync and updates (`POST` localhost-only) |
| `GET` | `/api/aniskip` | AniSkip OP/ED intervals |
| `GET` / `POST` | `/api/ai/*` | Gemini AI config (`/api/ai/config` `POST` localhost-only), translate, recap, recommend, taste, chat |
| `GET` | `/api/network-info`, `/api/network-qr.svg` | Local LAN IP info and SVG QR code |
| `GET` | `/manifest.webmanifest`, `/sw.js` | Offline PWA manifest and Service Worker |

---

## Security Model

- **Localhost-First Default Binding:** Binds strictly to `127.0.0.1` by default; network exposure is explicit opt-in via `--lan` (or `--host 0.0.0.0`).
- **Strict Origin & CORS:** Never sends `Access-Control-Allow-Origin: *`; only allows `localhost` / `127.0.0.1` and private LAN origins on the active server port with `Vary: Origin`.
- **CSRF Protection:** `POST` endpoints require the custom `X-Requested-With: Alcheire` header, reject `Sec-Fetch-Site: cross-site` (`403`), and reject non-`application/json` payloads (`400`).
- **Server-Side Token & Key Storage:** AniList OAuth tokens and Gemini API keys are stored server-side in local config files (git-ignored and blocked from HTTP static/API leakage) rather than in browser `localStorage` or unauthenticated LAN responses.
- **Balanced LAN Lock:** When `--lan` is enabled, LAN devices can browse, stream, and sync watch progress, while destructive or sensitive mutations (`/api/anime/purge-files`, `/api/metadata`, `/api/library-config`, `/api/anilist/*` `POST`, `/api/screenshots` delete, `/api/ai/config` `POST`) remain restricted to `localhost`.
- **Static JSON & Poster Isolation:** `.json` files are blocked from static HTTP serving (`403`); `/api/posters/*` strictly whitelists image extensions within `os.path.realpath` bounds.
- **Path Traversal & SSRF Guards:** All filesystem paths are confined via `os.path.realpath`, and outbound HTTP requests validate public IP ranges on initial URLs and redirects.

---

## Testing

Run the isolated unit tests, standalone bundle parity check, and system health audit:

```bash
python -B tests/run_all_tests.py
python -B scripts/build_standalone.py --check
python -B verify_system.py
```

---

## License

Licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE).

Third-party bundled assets and attributions are documented in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
