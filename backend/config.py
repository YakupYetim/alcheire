"""Configuration constants, locks, and persistent JSON state helpers for Alcheire."""

import os
import sys
import re
import json
import math
import time
import hmac
import hashlib
import secrets
import logging
import tempfile
import datetime
import threading
import contextlib
import unicodedata
from typing import Dict, List, Optional, Any

logger = logging.getLogger(__name__)

SERVER_VERSION = "1.1.0"
SERVER_START_TIME = time.time()
DEFAULT_HOST = "127.0.0.1"


def _resolve_default_port() -> int:
    raw = str(os.environ.get("ALCHEIRE_PORT") or "").strip()
    if raw:
        try:
            port_val = int(raw)
            if 1024 <= port_val <= 65535:
                return port_val
        except ValueError:
            pass
    return 5000


DEFAULT_PORT = _resolve_default_port()
DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024  # 16 MB chunk for open-ended byte ranges (deep CPU C-State battery optimization)
READ_BUFFER_SIZE = 256 * 1024          # 256 KB binary pipe buffer

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_USER_HOME = os.path.expanduser("~")
_APPDATA_ROOT = os.environ.get("APPDATA") or os.environ.get("XDG_DATA_HOME") or os.path.join(_USER_HOME, ".local", "share")
_SECRET_DATA_DIR = os.path.join(_APPDATA_ROOT, "Alcheire")
DEFAULT_LIBRARY_ROOT = os.environ.get("ALCHEIRE_LIBRARY_ROOT") or os.path.join(_USER_HOME, "Videos", "Alcheire")
DEFAULT_DB_PATH = os.environ.get("ALCHEIRE_DB_PATH") or os.path.join(_APPDATA_ROOT, "Alcheire", "library.db")
DEFAULT_POSTERS_DIR = os.environ.get("ALCHEIRE_POSTERS_DIR") or os.path.join(_APPDATA_ROOT, "Alcheire", "posters")
CUSTOM_METADATA_PATH = os.path.join(PROJECT_ROOT, "custom_metadata.json")
USER_STATE_PATH = os.path.join(PROJECT_ROOT, "user_state.json")
ENRICH_CACHE_PATH = os.path.join(PROJECT_ROOT, "enriched_cache.json")
ANILIST_ACCOUNT_CACHE_PATH = os.path.join(PROJECT_ROOT, "anilist_account_cache.json")
ANISKIP_CACHE_PATH = os.path.join(PROJECT_ROOT, "aniskip_cache.json")
NEWS_CACHE_PATH = os.path.join(PROJECT_ROOT, "news_cache.json")
AI_CONFIG_PATH = os.path.join(_SECRET_DATA_DIR, "ai_config.json")
ANILIST_CONFIG_PATH = os.path.join(_SECRET_DATA_DIR, "anilist_config.json")
LAN_AUTH_CONFIG_PATH = os.path.join(_SECRET_DATA_DIR, "lan_auth.json")
LIBRARY_CONFIG_PATH = os.path.join(PROJECT_ROOT, "library_config.json")

# Incomplete download patterns to filter out of playable library
INCOMPLETE_EXTENSIONS = (".part", ".tmp", ".crdownload", ".download")

# Explicit MIME mappings overriding Windows registry quirks
MIME_MAP = {
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
    ".m4v": "video/x-m4v",
    ".ts": "video/mp2t",
    ".vtt": "text/vtt; charset=utf-8",
    ".srt": "text/plain; charset=utf-8",
    ".ass": "text/vtt; charset=utf-8",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml; charset=utf-8",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".map": "application/json; charset=utf-8",
}

# Whitelist of allowed frontend static extensions (blocking source code, scripts, databases, and configs)
ALLOWED_STATIC_EXTS = {
    ".html", ".htm",
    ".js", ".mjs",
    ".css",
    ".ico", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".map",
}


# -----------------------------------------------------------------------------
# Curated sample metadata registry
# -----------------------------------------------------------------------------
METADATA_REGISTRY: Dict[str, Dict[str, Any]] = {
    "7697": {
        "slug": "parasyte-the-maxim",
        "title": "Parasyte -the maxim-",
        "originalTitle": "寄生獣 セイの格率",
        "year": 2014,
        "studio": "Madhouse",
        "rating": 8.4,
        "genres": ["Aksiyon", "Bilim Kurgu", "Psikolojik", "Korku", "Dram"],
        "synopsis": "17 yaşındaki lise öğrencisi Shinichi Izumi, insan beynini ele geçirmeye çalışan uzaylı asalaklardan birinin saldırısına uğrar. Ancak asalak beyin yerine Shinichi'nin sağ eline yerleşir. 'Migi' adı verilen bu varlıkla ortak yaşama alışmak zorunda kalan Shinichi, insanlığı gizlice avlayan diğer acımasız asalaklara karşı ölüm kalım savaşına girer.",
        "bannerTheme": "from-red-950 via-zinc-900 to-black",
        "folderName": "Parasyte -the maxim-",
    },
    "8602": {
        "slug": "odd-taxi",
        "title": "Odd Taxi",
        "originalTitle": "オッドタクシー",
        "year": 2021,
        "studio": "OLM / P.I.C.S.",
        "rating": 8.7,
        "genres": ["Gizem", "Psikolojik", "Gerilim", "Dram"],
        "synopsis": "41 yaşındaki mors taksi şoförü Hiroshi Odokawa, Tokyo sokaklarında kendi halinde bir hayat sürmektedir. Ancak taksisine binen ilginç yolcular, kayıp bir liseli kız vakası ve peşine düşen yakuza üyeleriyle birlikte kendini karmaşık ve zekice kurgulanmış bir suç ağının tam ortasında bulur.",
        "bannerTheme": "from-amber-950 via-zinc-900 to-black",
        "folderName": "Odd Taxi",
    },
    "10996": {
        "slug": "heavenly-delusion",
        "title": "Heavenly Delusion",
        "originalTitle": "天国大魔境 (Tengoku Daimakyou)",
        "year": 2023,
        "studio": "Production I.G",
        "rating": 8.2,
        "genres": ["Bilim Kurgu", "Gizem", "Macera", "Kıyamet Sonrası"],
        "synopsis": "Yıkıcı bir felaketten 15 yıl sonra harabeye dönmüş Japonya'da, Maru ve koruması Kiruko, tehlikeli canavarlarla dolu dünyada 'Cennet'i aramaktadır. Bu sırada yüksek duvarlarla çevrili steril bir tesiste büyütülen çocuklar, dış dünyanın gizemlerini sorgulamaya başlar.",
        "bannerTheme": "from-sky-950 via-zinc-900 to-black",
        "folderName": "Heavenly Delusion",
    },
    "8293": {
        "slug": "baccano",
        "title": "Baccano!",
        "originalTitle": "バッカーノ!",
        "year": 2007,
        "studio": "Brain's Base",
        "rating": 8.3,
        "genres": ["Aksiyon", "Gizem", "Doğaüstü", "Tarihi", "Mafya"],
        "synopsis": "1930'ların Amerika'sında, bir ölümsüzlük iksiri mafya aileleri, simyacılar, soyguncular ve katiller arasında çılgın bir kargaşaya yol açar. Transkontinental ekspres treni Flying Pussyfoot üzerinde kesişen çok katmanlı, zekice kurgulanmış bir dönem şaheseri.",
        "bannerTheme": "from-orange-950 via-zinc-900 to-black",
        "folderName": "Baccano",
    },
    "9271": {
        "slug": "summertime-render",
        "title": "Summertime Render",
        "originalTitle": "サマータイムレンダ",
        "year": 2022,
        "studio": "OLM",
        "rating": 8.5,
        "genres": ["Gizem", "Doğaüstü", "Zaman Döngüsü", "Gerilim"],
        "synopsis": "Çocukluk arkadaşı Ushio'nun cenazesi için doğduğu Hitogashima adasına dönen Shinpei Ajiro, arkadaşının ölümünün bir kaza olmadığını öğrenir. Ada halkının kopyasını çıkarıp onları katleden 'Gölgeler' efsanesi gerçek çıktığında, Shinpei zamanda geriye gitme yeteneğini keşfeder.",
        "bannerTheme": "from-cyan-950 via-zinc-900 to-black",
        "folderName": "Summertime Render",
    },
    "8559": {
        "slug": "kaiji-ultimate-survivor",
        "title": "Kaiji: Ultimate Survivor",
        "originalTitle": "逆境無頼カイジ",
        "year": 2007,
        "studio": "Madhouse",
        "rating": 8.3,
        "genres": ["Psikolojik", "Yüksek Risk", "Gerilim", "Kumar"],
        "synopsis": "Aylak ve şanssız Kaiji Itou, eski bir iş arkadaşının borcuna kefil olduğu için tefecilerin eline düşer. Borcunu ödemek için yeraltı kumar gemisi Espoir'a binmek zorunda kalan Kaiji, akıl oyunları, ihanet ve ölümcül risklerle dolu acımasız bir hayatta kalma mücadelesine girer.",
        "bannerTheme": "from-emerald-950 via-zinc-900 to-black",
        "folderName": "Kaiji - Ultimate Survivor",
    },
    "198": {
        "slug": "zankyou-no-terror",
        "title": "Zankyou no Terror",
        "originalTitle": "残響のテロル",
        "year": 2014,
        "studio": "MAPPA",
        "rating": 8.1,
        "genres": ["Gizem", "Psikolojik", "Gerilim", "Dram"],
        "synopsis": "Tokyo'da nükleer bir tesisten çalınan plütonyumun ardından kendilerine 'Sphinx' adını veren iki gizemli genç (Nine ve Twelve), internette şifreli bulmacalar yayınlayarak büyük terör eylemleri düzenlemeye başlar. Dedektif Shibazaki ise bu eylemlerin ardındaki trajik gerçeği çözmeye çalışır.",
        "bannerTheme": "from-blue-950 via-zinc-900 to-black",
        "folderName": "Zankyou no Terror",
    },
    "7837": {
        "slug": "91-days",
        "title": "91 Days",
        "originalTitle": "ナインティワンデイズ",
        "year": 2016,
        "studio": "Shuka",
        "rating": 7.8,
        "genres": ["Aksiyon", "Mafya", "İntikam", "Tarihi", "Dram"],
        "synopsis": "İçki Yasağı döneminde Lawless kasabasında, Vanetti mafya ailesi tarafından ailesi katledilen Angelo Lagusa, yedi yıl sonra aldığı gizemli bir mektupla intikam için geri döner. Avilio Bruno adıyla Vanetti ailesinin içine sızarak 91 gün sürecek kanlı bir trajedi başlatır.",
        "bannerTheme": "from-stone-900 via-zinc-900 to-black",
        "folderName": "91 Days",
    },
    "7771": {
        "slug": "ergo-proxy",
        "title": "Ergo Proxy",
        "originalTitle": "エルゴプラクシー",
        "year": 2006,
        "studio": "Manglobe",
        "rating": 7.9,
        "genres": ["Bilim Kurgu", "Siberpunk", "Psikolojik", "Distopya"],
        "synopsis": "Dış dünyanın yaşanmaz hale geldiği gelecekte, Romdo adlı kubbe şehirde insanlar ve 'AutoReiv' adı verilen androidler kusursuz bir düzen içinde yaşamaktadır. Ancak AutoReiv'lere benlik kazandıran Cogito virüsü ve gizemli 'Proxy' varlıkları düzeni sarsmaya başlar.",
        "bannerTheme": "from-teal-950 via-zinc-900 to-black",
        "folderName": "Ergo Proxy",
    },
    "9633": {
        "slug": "mousou-dairinin",
        "title": "Mousou Dairinin",
        "originalTitle": "妄想代理人 (Paranoia Agent)",
        "year": 2004,
        "studio": "Madhouse / Satoshi Kon",
        "rating": 8.0,
        "genres": ["Psikolojik", "Gizem", "Doğaüstü", "Dram"],
        "synopsis": "Tokyo'da patenli ve eğri altın bir beyzbol sopası kullanan 'Shounen Bat' adlı bir çocuk, psikolojik baskı altındaki insanlara saldırarak onları 'kurtarmaktadır'. Olayı soruşturan iki dedektif, saldırganın somut bir suçlu mu yoksa toplumsal histerinin bir yansıması mı olduğunu keşfetmeye çalışır.",
        "bannerTheme": "from-purple-950 via-zinc-900 to-black",
        "folderName": "Mousou Dairinin",
    },
    "8591": {
        "slug": "rainbow-nisha-rokubou-no-shichinin",
        "title": "Rainbow: Nisha Rokubou no Shichinin",
        "originalTitle": "RAINBOW 二舎六房の七人",
        "year": 2010,
        "studio": "Madhouse",
        "rating": 8.5,
        "genres": ["Dram", "Tarihi", "Psikolojik", "Dostluk"],
        "synopsis": "1955 yılı post-WWII Japonya'sında, çeşitli suçlardan Shounan Özel Islah Evi'ne gönderilen altı genç, hücrelerinde eski boksör Rokurouta Sakuragi ile tanışır. İdarecilerin ve doktorun acımasız zulmüne karşı birbirlerine kenetlenen yedi genç, hayata tutunma mücadelesi verir.",
        "bannerTheme": "from-indigo-950 via-zinc-900 to-black",
        "folderName": "Rainbow - Nisha Rokubou no Shichinin",
    },
    "8556": {
        "slug": "texhnolyze",
        "title": "Texhnolyze",
        "originalTitle": "テクノライズ",
        "year": 2003,
        "studio": "Madhouse",
        "rating": 7.8,
        "genres": ["Bilim Kurgu", "Psikolojik", "Siberpunk", "Distopya"],
        "synopsis": "Yerin derinliklerindeki yeraltı kenti Lux'ta, kafes dövüşçüsü Ichise bir anlaşmazlık sonucu kolunu ve bacağını kaybeder. Dr. Eriko Kamata tarafından son teknoloji sibernetik protezlerle ('texhnolyze') donatılan Ichise, kentin hakimiyeti için çatışan üç fraksiyonun savaşına sürüklenir.",
        "bannerTheme": "from-neutral-900 via-zinc-900 to-black",
        "folderName": "Texhnolyze",
    },
    "238": {
        "slug": "steins-gate",
        "title": "Steins;Gate",
        "originalTitle": "STEINS;GATE",
        "year": 2011,
        "studio": "White Fox",
        "rating": 9.1,
        "genres": ["Bilim Kurgu", "Psikolojik", "Gerilim", "Zaman Döngüsü", "Dram"],
        "synopsis": "Kendini çılgın bilim insanı ilan eden Rintarou Okabe, Akihabara'daki laboratuvarında mikrodalga ve cep telefonu kullanarak geçmişe mesaj gönderebilen bir cihaz keşfeder. Ancak SERN organizasyonunun radarına girdiklerinde zaman çizgilerini değiştirmenin yıkıcı bedeliyle yüzleşirler.",
        "bannerTheme": "from-emerald-950 via-zinc-900 to-black",
        "folderName": "Steins;Gate",
    },
    "7257": {
        "slug": "code-geass",
        "title": "Code Geass: Hangyaku no Lelouch",
        "originalTitle": "コードギアス 反逆のルルーシュ",
        "year": 2006,
        "studio": "Sunrise",
        "rating": 8.7,
        "genres": ["Aksiyon", "Bilim Kurgu", "Psikolojik", "Dram"],
        "synopsis": "Kutsal Britanya İmparatorluğu tarafından işgal edilen Japonya'da sürgün bir prens olan Lelouch vi Britannia, gizemli C.C.'den aldığı mutlak itaat gücü 'Geass' ile maskeli lider 'Zero' kimliğine bürünür ve imparatorluğa karşı büyük bir isyan başlatır.",
        "bannerTheme": "from-purple-950 via-zinc-900 to-black",
        "folderName": "Code Geass - Hangyaku no Lelouch",
    },
    "8609": {
        "slug": "86",
        "title": "86: Eighty Six",
        "originalTitle": "86―エイティシックス―",
        "year": 2021,
        "studio": "A-1 Pictures",
        "rating": 8.3,
        "genres": ["Aksiyon", "Bilim Kurgu", "Dram"],
        "synopsis": "San Magnolia Cumhuriyeti insansız savaş makineleriyle savaştığını iddia eder; oysa gerçekte 86. Bölge'nin dışlanmış gençleri bu makinelerin içinde ölüme sürülmektedir. Handler Lena ve Spearhead bölüğünün komutanı Shin, bu ikiyüzlü savaşın ortasında hayatta kalmaya çalışır.",
        "bannerTheme": "from-rose-950 via-zinc-900 to-black",
        "folderName": "86",
    },
    "11741": {
        "slug": "chi-chikyuu-no-undou-ni-tsuite",
        "title": "Chi. Chikyuu no Undou ni Tsuite",
        "originalTitle": "チ。―地球の運動について―",
        "year": 2024,
        "studio": "Madhouse",
        "rating": 8.6,
        "genres": ["Tarihi", "Dram", "Psikolojik", "Gizem"],
        "synopsis": "15. yüzyıl Avrupa'sında engizisyonun mutlak hüküm sürdüğü bir dönemde, günmerkezli evren teorisinin yasaklı gerçeğini keşfeden düşünürler nesiller boyu hayatlarını tehlikeye atarak bilimsel merakı elden ele aktarır.",
        "bannerTheme": "from-indigo-950 via-zinc-900 to-black",
        "folderName": "Chi. Chikyuu no Undou ni Tsuite",
    },
    "8103": {
        "slug": "serial-experiments-lain",
        "title": "Serial Experiments Lain",
        "originalTitle": "シリアルエクスペリメンツレイン",
        "year": 1998,
        "studio": "Triangle Staff",
        "rating": 8.1,
        "genres": ["Bilim Kurgu", "Siberpunk", "Psikolojik", "Gizem"],
        "synopsis": "İçe dönük ortaokul öğrencisi Lain Iwakura, ölen sınıf arkadaşından gelen esrarengiz e-postanın ardından 'The Wired' adlı küresel iletişim ağına sürüklenir ve gerçeklik ile sanal dünya arasındaki sınırların eridiğine tanık olur.",
        "bannerTheme": "from-zinc-900 via-slate-950 to-black",
        "folderName": "Serial Experiments Lain",
    },
    "10535": {
        "slug": "cyberpunk-edgerunners",
        "title": "Cyberpunk: Edgerunners",
        "originalTitle": "サイバーパンク エッジランナーズ",
        "year": 2022,
        "studio": "Trigger",
        "rating": 8.6,
        "genres": ["Aksiyon", "Bilim Kurgu", "Siberpunk", "Dram"],
        "synopsis": "Teknoloji ve vücut modifikasyonuna takıntılı fütüristik Night City'de sokak çocuğu David Martinez, hayatta kalmak için yasa dışı bir paralı asker olan Edgerunner kimliğini seçer.",
        "bannerTheme": "from-amber-950 via-zinc-900 to-black",
        "folderName": "Cyberpunk - Edgerunners",
    },
    "10882": {
        "slug": "azumanga-daioh",
        "title": "Azumanga Daioh",
        "originalTitle": "あずまんが大王",
        "year": 2002,
        "studio": "J.C.Staff",
        "rating": 8.0,
        "genres": ["Komedi", "Yaşamdan Kesitler"],
        "synopsis": "10 yaşındaki dahi çocuk Chiyo Mihama ve birbirinden absürt huylara sahip lise arkadaşlarının üç yıllık okul hayatını konu alan efsanevi komedi ve slice-of-life klasiği.",
        "bannerTheme": "from-sky-950 via-zinc-900 to-black",
        "folderName": "Azumanga Daioh",
    },
    "12251": {
        "slug": "kimetsu-no-yaiba-mugen-jou-hen",
        "title": "Kimetsu no Yaiba: Mugen Jou-hen",
        "originalTitle": "鬼滅の刃 無限城編",
        "year": 2025,
        "studio": "ufotable",
        "rating": 8.8,
        "genres": ["Aksiyon", "Doğaüstü", "Dram"],
        "synopsis": "İblis Avcısı Birliği ve Hashira'lar, Muzan Kibutsuji'nin tuzağına düşerek boyut değiştiren Sonsuz Kale'ye (Infinity Castle) çekilir ve Üst Ay iblislerine karşı son büyük savaş başlar.",
        "bannerTheme": "from-red-950 via-zinc-900 to-black",
        "folderName": "Kimetsu no Yaiba - Mugen Jou-hen",
    },
    "9354": {
        "slug": "ashita-no-joe",
        "title": "Ashita no Joe",
        "originalTitle": "あしたのジョー",
        "year": 1970,
        "studio": "Mushi Production",
        "rating": 8.4,
        "genres": ["Dram", "Spor", "Tarihi"],
        "synopsis": "Tokyo'nun yoksul kenar mahallelerinde tek başına sürüklenen serseri Joe Yabuki'nin olağanüstü boks yeteneği, eski antrenör Danpei Tange tarafından keşfedilir ve Joe ringlerde kendi varoluşunu aramaya başlar.",
        "bannerTheme": "from-stone-900 via-zinc-900 to-black",
        "folderName": "Ashita no Joe",
    },
}

# Slug to Title ID lookup
SLUG_TO_TITLE_ID: Dict[str, str] = {
    v["slug"]: k for k, v in METADATA_REGISTRY.items()
}
# Folder name to Title ID lookup
FOLDER_TO_TITLE_ID: Dict[str, str] = {
    v["folderName"].lower(): k for k, v in METADATA_REGISTRY.items()
}

ALLOWED_VIDEO_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts"}
ALLOWED_SUBTITLE_EXTS = {".vtt", ".srt", ".ass"}
MAX_POSTER_DOWNLOAD_BYTES = 5 * 1024 * 1024
MAX_SUBTITLE_BYTES = 5 * 1024 * 1024

_custom_meta_lock = threading.RLock()
_user_state_lock = threading.RLock()
_enrich_cache_lock = threading.RLock()
_anilist_account_cache_lock = threading.RLock()
_aniskip_cache_lock = threading.RLock()
_news_cache_lock = threading.RLock()
_ai_config_lock = threading.RLock()
_anilist_config_lock = threading.RLock()
_screenshots_lock = threading.RLock()
_library_config_lock = threading.RLock()


def resolve_runtime_path(attr_name: str) -> str:
    """Allows tests to monkey-patch path constants on `server` (e.g. server.CUSTOM_METADATA_PATH)."""
    srv = sys.modules.get("server")
    if srv is not None and hasattr(srv, attr_name):
        return getattr(srv, attr_name)
    return globals()[attr_name]

def _safe_int(val: Any, default: int = 0) -> int:
    """Safely coerces an untrusted JSON value to int, returning default on invalid/non-finite/bool input."""
    if val is None or isinstance(val, bool):
        return default
    try:
        if isinstance(val, float):
            return int(val) if math.isfinite(val) else default
        return int(val)
    except (TypeError, ValueError, OverflowError):
        try:
            f = float(val)
            return int(f) if math.isfinite(f) else default
        except (TypeError, ValueError, OverflowError):
            return default


def load_library_config() -> Dict[str, Any]:
    data = _read_json_dict(resolve_runtime_path("LIBRARY_CONFIG_PATH"), _library_config_lock)
    saved_root = str(data.get("libraryRoot") or "").strip()
    return {
        "libraryRoot": saved_root,
        "defaultLibraryRoot": DEFAULT_LIBRARY_ROOT,
        "updatedAt": max(0, _safe_int(data.get("updatedAt"), 0)),
    }


def save_library_config(library_root: str) -> Dict[str, Any]:
    with _library_config_lock:
        payload = {
            "libraryRoot": str(library_root or "").strip(),
            "updatedAt": int(time.time() * 1000),
        }
        _write_json_atomic(resolve_runtime_path("LIBRARY_CONFIG_PATH"), payload, _library_config_lock)
        return {
            "libraryRoot": payload["libraryRoot"],
            "defaultLibraryRoot": DEFAULT_LIBRARY_ROOT,
            "updatedAt": payload["updatedAt"],
        }

IGNORED_LIBRARY_DIRS = {"ekran görüntüleri", "ekran_goruntuleri", "screenshots", "posters"}

AI_EXCLUDED_MODEL_TOKENS = (
    "tts", "embedding", "image", "live", "native-audio",
    "transcribe", "robotics", "lyria", "banana", "omni", "decision",
    "antigravity", "deep-research", "computer-use",
    "gemini-2.5", "gemini-2.0", "hydrogen", "gemma-4-31b", "gemma-3-27b",
    "gemini-3.6", "gemini-3.7", "argon", "carbon",
)


def _is_supported_gemini_model(model_id: str) -> bool:
    """Returns True if model_id is an active, text-capable Gemini/Gemma model."""
    low = str(model_id or "").strip().lower()
    return bool(low) and not any(tok in low for tok in AI_EXCLUDED_MODEL_TOKENS)

AI_PERSONA_STYLES = ("alcheire_curator", "concise_sensei", "friendly_otaku")
AI_SPOILER_LEVELS = ("strict", "moderate", "off")


def _is_ep_completed(ep_state: Any) -> bool:
    """Returns True if an episode progress entry counts as watched/completed."""
    if not isinstance(ep_state, dict):
        return False
    if ep_state.get("completed") or ep_state.get("watched"):
        return True
    try:
        return float(ep_state.get("watchedPercent") or 0) >= 90.0
    except (TypeError, ValueError):
        return False

def _mask_secret(secret: str) -> str:
    """Masks a secret token/key for safe frontend display."""
    s = str(secret or "").strip()
    if not s:
        return ""
    return f"{s[:4]}••••{s[-4:]}" if len(s) > 8 else "••••"


def load_ai_config(raise_on_io_error: bool = False) -> Dict[str, Any]:
    """Loads persisted Google Gemini API & Alcheire training settings from ai_config.json."""
    resolved_path = resolve_runtime_path("AI_CONFIG_PATH")
    default_secret_path = os.path.join(_SECRET_DATA_DIR, "ai_config.json")
    if (
        not os.path.isfile(resolved_path)
        and os.path.abspath(resolved_path) == os.path.abspath(default_secret_path)
    ):
        legacy_path = os.path.join(PROJECT_ROOT, "ai_config.json")
        if os.path.isfile(legacy_path):
            raw = _read_json_dict(legacy_path, _ai_config_lock, raise_on_io_error=raise_on_io_error)
        else:
            raw = {}
    else:
        raw = _read_json_dict(resolved_path, _ai_config_lock, raise_on_io_error=raise_on_io_error)
    mode = str(raw.get("routingMode") or "auto").strip().lower()
    if mode not in ("auto", "manual"):
        mode = "auto"
    persona = str(raw.get("personaStyle") or "alcheire_curator").strip().lower()
    if persona not in AI_PERSONA_STYLES:
        persona = "alcheire_curator"
    spoiler = str(raw.get("spoilerGuardLevel") or "strict").strip().lower()
    if spoiler not in AI_SPOILER_LEVELS:
        spoiler = "strict"
    custom_inst = str(raw.get("customInstructions") or "").strip()[:1500]
    discovered = raw.get("discoveredModels")
    if not isinstance(discovered, list):
        discovered = []
    filtered_discovered = [
        m for m in discovered
        if isinstance(m, dict) and m.get("id") and _is_supported_gemini_model(str(m.get("id") or ""))
    ]
    return {
        "apiKey": str(raw.get("apiKey") or "").strip(),
        "routingMode": mode,
        "preferredModel": str(raw.get("preferredModel") or "").strip(),
        "personaStyle": persona,
        "spoilerGuardLevel": spoiler,
        "customInstructions": custom_inst,
        "discoveredModels": filtered_discovered,
        "lastTestedAt": max(0, _safe_int(raw.get("lastTestedAt"), 0)),
    }


def get_public_ai_config(cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Returns AI config safe for frontend responses without exposing the raw API key."""
    data = cfg if cfg is not None else load_ai_config()
    key = data.get("apiKey", "")
    masked = _mask_secret(key)
    return {
        "hasKey": bool(key),
        "maskedKey": masked,
        "routingMode": data.get("routingMode", "auto"),
        "preferredModel": data.get("preferredModel", ""),
        "personaStyle": data.get("personaStyle", "alcheire_curator"),
        "spoilerGuardLevel": data.get("spoilerGuardLevel", "strict"),
        "customInstructions": data.get("customInstructions", ""),
        "discoveredModels": data.get("discoveredModels", []),
        "lastTestedAt": max(0, _safe_int(data.get("lastTestedAt"), 0)),
    }


def save_ai_config(patch: Dict[str, Any]) -> Dict[str, Any]:
    """Updates ai_config.json atomically under lock and returns the full internal config."""
    with _ai_config_lock:
        current = load_ai_config(raise_on_io_error=True)
        if patch.get("clearKey"):
            current["apiKey"] = ""
            current["discoveredModels"] = []
            current["lastTestedAt"] = 0
        elif "apiKey" in patch:
            raw_key = str(patch.get("apiKey") or "")
            if any(ch in raw_key for ch in ("\r", "\n", "\x00")):
                raise ValueError("API anahtarı geçersiz kontrol karakteri içeremez")
            incoming_key = raw_key.strip()
            if incoming_key and "••••" not in incoming_key:
                current["apiKey"] = incoming_key
        if "routingMode" in patch:
            mode = str(patch.get("routingMode") or "auto").strip().lower()
            current["routingMode"] = mode if mode in ("auto", "manual") else "auto"
        if "preferredModel" in patch:
            pref = str(patch.get("preferredModel") or "").strip()
            if pref and (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", pref) or ".." in pref):
                raise ValueError("Geçersiz preferredModel formatı")
            current["preferredModel"] = pref
        if "personaStyle" in patch:
            persona = str(patch.get("personaStyle") or "alcheire_curator").strip().lower()
            current["personaStyle"] = persona if persona in AI_PERSONA_STYLES else "alcheire_curator"
        if "spoilerGuardLevel" in patch:
            spoiler = str(patch.get("spoilerGuardLevel") or "strict").strip().lower()
            current["spoilerGuardLevel"] = spoiler if spoiler in AI_SPOILER_LEVELS else "strict"
        if "customInstructions" in patch:
            current["customInstructions"] = str(patch.get("customInstructions") or "").strip()[:1500]
        if isinstance(patch.get("discoveredModels"), list):
            current["discoveredModels"] = [m for m in patch["discoveredModels"] if isinstance(m, dict) and m.get("id")]
        if "lastTestedAt" in patch:
            current["lastTestedAt"] = max(0, _safe_int(patch.get("lastTestedAt"), 0))
        _write_json_atomic(resolve_runtime_path("AI_CONFIG_PATH"), current, _ai_config_lock, private=True)
        return current


def load_anilist_config() -> Dict[str, Any]:
    """Loads persisted AniList OAuth config from anilist_config.json."""
    raw = _read_json_dict(resolve_runtime_path("ANILIST_CONFIG_PATH"), _anilist_config_lock)
    token = str(raw.get("token") or "").strip()
    return {
        "token": token,
        "updatedAt": max(0, _safe_int(raw.get("updatedAt"), 0)),
    }


def get_public_anilist_config() -> Dict[str, Any]:
    """Returns AniList token status safe for frontend responses without exposing the raw token."""
    cfg = load_anilist_config()
    tok = cfg.get("token", "")
    return {
        "hasToken": bool(tok),
        "maskedToken": _mask_secret(tok),
    }


def save_anilist_token(raw_token: str) -> Dict[str, Any]:
    """Validates and stores the AniList OAuth token atomically with private permissions."""
    if not isinstance(raw_token, str):
        raise ValueError("AniList OAuth token metin olmalıdır")
    token = raw_token.strip()
    if not token or any(ch in token for ch in ("\r", "\n", "\x00")):
        raise ValueError("Geçerli bir AniList OAuth token gerekli")
    with _anilist_config_lock:
        payload = {
            "token": token,
            "updatedAt": int(time.time() * 1000),
        }
        _write_json_atomic(resolve_runtime_path("ANILIST_CONFIG_PATH"), payload, _anilist_config_lock, private=True)
        return get_public_anilist_config()


def clear_anilist_token() -> Dict[str, Any]:
    """Clears the stored AniList OAuth token atomically."""
    with _anilist_config_lock:
        payload = {
            "token": "",
            "updatedAt": int(time.time() * 1000),
        }
        _write_json_atomic(resolve_runtime_path("ANILIST_CONFIG_PATH"), payload, _anilist_config_lock, private=True)
        return get_public_anilist_config()


def get_stored_anilist_token() -> str:
    """Returns the stored AniList OAuth token for server-side requests."""
    return load_anilist_config().get("token", "")


# -----------------------------------------------------------------------------
# LAN / Wi-Fi PIN Authentication (PBKDF2-HMAC-SHA256 + Signed HttpOnly Cookie)
# -----------------------------------------------------------------------------
_lan_auth_lock = threading.RLock()
_LAN_AUTH_PBKDF2_ITERS = 200_000
_LAN_SESSION_COOKIE_NAME = "alcheire_lan_session"
_LAN_SESSION_TTL_SEC = 30 * 24 * 3600
_PROCESS_ENV_PIN_SECRET = secrets.token_bytes(32)


def get_active_env_lan_pin() -> str:
    """Returns the environment-managed LAN PIN if ALCHEIRE_LAN_PIN is configured."""
    return str(os.environ.get("ALCHEIRE_LAN_PIN") or "").strip()


def load_lan_auth_config(raise_on_io_error: bool = False) -> Dict[str, Any]:
    """Loads persisted LAN PIN metadata (hash, salt, session secret) from lan_auth.json."""
    raw = _read_json_dict(resolve_runtime_path("LAN_AUTH_CONFIG_PATH"), _lan_auth_lock, raise_on_io_error=raise_on_io_error)
    return {
        "enabled": bool(raw.get("enabled")),
        "pinHash": str(raw.get("pinHash") or "").strip(),
        "salt": str(raw.get("salt") or "").strip(),
        "sessionSecret": str(raw.get("sessionSecret") or "").strip(),
        "updatedAt": max(0, _safe_int(raw.get("updatedAt"), 0)),
    }


def is_lan_pin_enabled() -> bool:
    """Returns True when either ALCHEIRE_LAN_PIN env var or a persisted LAN PIN is active."""
    if get_active_env_lan_pin():
        return True
    cfg = load_lan_auth_config()
    return bool(cfg.get("enabled") and cfg.get("pinHash") and cfg.get("salt"))


def get_public_lan_auth_status() -> Dict[str, Any]:
    """Returns safe LAN PIN status without exposing hash, salt, or signing secrets."""
    env_pin = get_active_env_lan_pin()
    cfg = load_lan_auth_config()
    enabled = bool(env_pin) or bool(cfg.get("enabled") and cfg.get("pinHash") and cfg.get("salt"))
    return {
        "pinEnabled": enabled,
        "envManaged": bool(env_pin),
        "updatedAt": max(0, _safe_int(cfg.get("updatedAt"), 0)),
    }


def save_lan_auth_pin(raw_pin: str) -> Dict[str, Any]:
    """Validates and saves a PBKDF2-HMAC-SHA256 hashed LAN PIN, rotating the session secret."""
    if not isinstance(raw_pin, str):
        raise ValueError("PIN metin olmalıdır")
    pin = raw_pin.strip()
    if any(ch in pin for ch in ("\r", "\n", "\x00")):
        raise ValueError("PIN geçersiz kontrol karakteri içeriyor")
    if len(pin) < 4 or len(pin) > 32:
        raise ValueError("PIN 4 ile 32 karakter arasında olmalıdır")
    with _lan_auth_lock:
        salt = secrets.token_bytes(16)
        pin_hash = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, _LAN_AUTH_PBKDF2_ITERS).hex()
        payload = {
            "enabled": True,
            "pinHash": pin_hash,
            "salt": salt.hex(),
            "sessionSecret": secrets.token_hex(32),
            "updatedAt": int(time.time() * 1000),
        }
        _write_json_atomic(resolve_runtime_path("LAN_AUTH_CONFIG_PATH"), payload, _lan_auth_lock, private=True)
        return get_public_lan_auth_status()


def clear_lan_auth_pin() -> Dict[str, Any]:
    """Disables the persisted LAN PIN and rotates sessionSecret to revoke all active phone sessions."""
    with _lan_auth_lock:
        payload = {
            "enabled": False,
            "pinHash": "",
            "salt": "",
            "sessionSecret": secrets.token_hex(32),
            "updatedAt": int(time.time() * 1000),
        }
        _write_json_atomic(resolve_runtime_path("LAN_AUTH_CONFIG_PATH"), payload, _lan_auth_lock, private=True)
        return get_public_lan_auth_status()


def verify_lan_pin(candidate_pin: str) -> bool:
    """Constant-time verification of a candidate LAN PIN against env var or persisted PBKDF2 hash."""
    if not isinstance(candidate_pin, str):
        return False
    pin = candidate_pin.strip()
    if not pin or len(pin) > 64 or any(ch in pin for ch in ("\r", "\n", "\x00")):
        return False
    env_pin = get_active_env_lan_pin()
    if env_pin:
        return hmac.compare_digest(env_pin, pin)
    cfg = load_lan_auth_config()
    if not (cfg.get("enabled") and cfg.get("pinHash") and cfg.get("salt")):
        return False
    try:
        salt_bytes = bytes.fromhex(cfg["salt"])
    except ValueError:
        return False
    computed = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt_bytes, _LAN_AUTH_PBKDF2_ITERS).hex()
    return hmac.compare_digest(cfg["pinHash"], computed)


def _get_lan_session_signing_key() -> Optional[bytes]:
    env_pin = get_active_env_lan_pin()
    if env_pin:
        return hmac.new(_PROCESS_ENV_PIN_SECRET, env_pin.encode("utf-8"), hashlib.sha256).digest()
    cfg = load_lan_auth_config()
    if not (cfg.get("enabled") and cfg.get("pinHash") and cfg.get("salt") and cfg.get("sessionSecret")):
        return None
    try:
        key = bytes.fromhex(cfg["sessionSecret"])
        return key if len(key) >= 16 else None
    except ValueError:
        return None


def create_lan_session_token(ttl_sec: int = _LAN_SESSION_TTL_SEC) -> Optional[str]:
    """Mints an HMAC-SHA256 signed session token bound to the current PIN secret."""
    key = _get_lan_session_signing_key()
    if not key:
        return None
    exp = int(time.time()) + max(60, int(ttl_sec))
    nonce = secrets.token_hex(16)
    msg = f"v1.{exp}.{nonce}"
    sig = hmac.new(key, msg.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{msg}.{sig}"


def verify_lan_session_token(token: str) -> bool:
    """Validates signature, version, and expiry of an alcheire_lan_session token."""
    if not isinstance(token, str) or not token:
        return False
    key = _get_lan_session_signing_key()
    if not key:
        return False
    parts = token.strip().split(".")
    if len(parts) != 4:
        return False
    ver, exp_s, nonce, sig = parts
    if ver != "v1" or not exp_s.isdigit() or len(nonce) != 32 or len(sig) != 64:
        return False
    if int(exp_s) <= int(time.time()):
        return False
    msg = f"{ver}.{exp_s}.{nonce}"
    expected_sig = hmac.new(key, msg.encode("ascii"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, sig)


def _read_json_dict(path: str, lock: Optional[Any] = None, raise_on_io_error: bool = False) -> Dict[str, Any]:
    """Thread-safe helper that loads a JSON object from disk, backing up corrupt files."""
    ctx = lock if lock is not None else contextlib.nullcontext()
    with ctx:
        if not os.path.isfile(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except json.JSONDecodeError as exc:
            backup_path = f"{path}.corrupt.{int(time.time())}"
            logger.warning("Corrupt JSON file %s (%s); backing up to %s", path, exc, backup_path)
            try:
                safe_os_replace(path, backup_path)
            except Exception:
                pass
            return {}
        except OSError:
            if raise_on_io_error:
                raise
            return {}
        except Exception:
            if raise_on_io_error:
                raise
            return {}


def safe_os_replace(src: str, dst: str, retries: int = 8, delay: float = 0.04) -> None:
    """Windows-safe atomic file replacement with short retry backoff for transient WinError 5/32 locks."""
    for attempt in range(max(1, int(retries))):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt >= retries - 1:
                raise
            time.sleep(delay * (attempt + 1))
        except OSError as exc:
            winerr = getattr(exc, "winerror", None)
            if winerr in (5, 32) and attempt < retries - 1:
                time.sleep(delay * (attempt + 1))
            else:
                raise


def _write_json_atomic(
    path: str,
    payload: Dict[str, Any],
    lock: Optional[Any] = None,
    private: bool = False,
) -> None:
    """Thread-safe atomic JSON writer using NamedTemporaryFile, fsync, and Windows-safe os.replace."""
    ctx = lock if lock is not None else contextlib.nullcontext()
    with ctx:
        abs_path = os.path.abspath(path)
        parent = os.path.dirname(abs_path)
        os.makedirs(parent, exist_ok=True)
        tmp_path: Optional[str] = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=parent,
                prefix=f".{os.path.basename(abs_path)}.",
                suffix=".tmp",
                delete=False,
            ) as f:
                tmp_path = f.name
                json.dump(payload, f, ensure_ascii=False, indent=2, allow_nan=False)
                f.flush()
                os.fsync(f.fileno())
            if private and os.name == "posix":
                os.chmod(tmp_path, 0o600)
            safe_os_replace(tmp_path, abs_path)
        except Exception:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
            raise


def load_custom_metadata(raise_on_io_error: bool = False) -> Dict[str, Dict[str, Any]]:
    """Reads persistent user metadata overrides from custom_metadata.json."""
    return _read_json_dict(resolve_runtime_path("CUSTOM_METADATA_PATH"), _custom_meta_lock, raise_on_io_error=raise_on_io_error)


def save_custom_metadata(all_meta: Dict[str, Dict[str, Any]]) -> None:
    """Persists user metadata overrides atomically to custom_metadata.json."""
    _write_json_atomic(resolve_runtime_path("CUSTOM_METADATA_PATH"), all_meta, _custom_meta_lock)


def _default_user_extras() -> Dict[str, Any]:
    return {
        "updatedAt": 0,
        "ratings": {},
        "favorites": [],
        "collections": {
            "Başyapıtlarım": [],
            "Sırada İzleyeceklerim": [],
        },
        "episodeNotes": {},
        "autoScrobble": False,
        "pendingAniListQueue": [],
        "watchlist": [],
        "watchActivityLog": {},
        "crimsonThemeUnlocked": False,
        "siteTheme": "normal",
        "keybindings": {},
        "subtitleStyle": {
            "size": "md",
            "color": "white",
            "bgOpacity": "dark",
            "outline": "soft",
            "bottomOffset": 0,
        },
        "subtitleOffsets": {
            "series": {},
            "episodes": {},
        },
        "dismissedMissing": {},
        "language": "",
        "autoStopOnBrowserClose": False,
    }


_KEYBIND_ACTION_RE = re.compile(r"^[A-Za-z0-9_]{1,32}$")
_KEYBIND_COMBO_RE = re.compile(r"^[A-Za-z0-9+_-]{1,48}$")


def _normalize_keybindings(raw: Any) -> Dict[str, str]:
    """Sanitizes custom keyboard shortcut overrides (actionId -> combo string or '' if unbound)."""
    if not isinstance(raw, dict):
        return {}
    clean: Dict[str, str] = {}
    for k, v in raw.items():
        if len(clean) >= 40:
            break
        action_id = str(k or "").strip()
        if not action_id or not _KEYBIND_ACTION_RE.match(action_id):
            continue
        if v is None:
            continue
        combo = str(v).strip()
        if combo == "":
            clean[action_id] = ""
        elif _KEYBIND_COMBO_RE.match(combo):
            clean[action_id] = combo
    return clean


def _normalize_subtitle_style(raw: Any) -> Dict[str, Any]:
    """Sanitizes persistent subtitle appearance settings."""
    default_style = {
        "size": "md",
        "color": "white",
        "bgOpacity": "dark",
        "outline": "soft",
        "bottomOffset": 0,
    }
    if not isinstance(raw, dict):
        return default_style
    size = str(raw.get("size") or "md").strip().lower()
    if size not in ("sm", "md", "lg", "xl"):
        size = "md"
    color = str(raw.get("color") or "white").strip().lower()
    if color not in ("white", "cream", "amber"):
        color = "white"
    bg_opacity = str(raw.get("bgOpacity") or "dark").strip().lower()
    if bg_opacity not in ("none", "soft", "dark"):
        bg_opacity = "dark"
    outline = str(raw.get("outline") or "soft").strip().lower()
    if outline not in ("none", "soft", "strong"):
        outline = "soft"
    bottom_offset = max(0, min(2, _safe_int(raw.get("bottomOffset"), 0)))
    return {
        "size": size,
        "color": color,
        "bgOpacity": bg_opacity,
        "outline": outline,
        "bottomOffset": bottom_offset,
    }


def _normalize_subtitle_offsets(raw: Any) -> Dict[str, Dict[str, float]]:
    """Sanitizes persistent per-series and per-episode subtitle sync offsets."""
    out: Dict[str, Dict[str, float]] = {"series": {}, "episodes": {}}
    if not isinstance(raw, dict):
        return out
    for bucket in ("series", "episodes"):
        src = raw.get(bucket)
        if not isinstance(src, dict):
            continue
        dest: Dict[str, float] = {}
        for k, v in src.items():
            if len(dest) >= 500:
                break
            key = str(k or "").strip()
            if not key or len(key) > 120:
                continue
            try:
                val = float(v)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(val):
                continue
            val = round(max(-60.0, min(60.0, val)), 1)
            if val == 0.0:
                continue
            dest[key] = val
        out[bucket] = dest
    return out


def _normalize_dismissed_missing(raw: Any) -> Dict[str, str]:
    """Sanitizes per-series dismissed missing-episode warning signatures."""
    if not isinstance(raw, dict):
        return {}
    clean: Dict[str, str] = {}
    for k, v in raw.items():
        if len(clean) >= 500:
            break
        key = str(k or "").strip()
        if not key or len(key) > 120:
            continue
        if v is True:
            clean[key] = "1"
        elif v in (None, False, ""):
            continue
        else:
            sig = str(v).strip()[:200]
            if sig:
                clean[key] = sig
    return clean


def _sanitize_watchlist_url(raw_url: Any) -> str:
    s = str(raw_url or "").strip()
    if not s or any(ch in s for ch in ('"', "'", "<", ">", "\r", "\n", "\t", "\x00")):
        return ""
    low = s.lower()
    if low.startswith("https://") or low.startswith("http://") or low.startswith("/api/"):
        return s[:1024]
    return ""


def _normalize_watchlist_title_key(title: str) -> str:
    """Unicode-aware normalized key for deduplicating Latin, Turkish, Japanese, Korean, etc. titles."""
    s = unicodedata.normalize("NFKD", str(title or "").casefold())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^\w]+", "", s, flags=re.UNICODE).replace("_", "").strip()


def _normalize_watchlist(raw_list: Any) -> List[Dict[str, Any]]:
    """Sanitizes planned/non-downloaded anime watchlist entries."""
    if not isinstance(raw_list, list):
        return []
    valid_priorities = ("high", "normal", "low")
    dedup: Dict[str, Dict[str, Any]] = {}
    order: List[str] = []
    now_ms = int(time.time() * 1000)

    for item in raw_list:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()[:200]
        if not title:
            continue
        raw_al = item.get("anilistId")
        anilist_id: Optional[int] = None
        if raw_al not in (None, "", 0, "0"):
            parsed_al = _safe_int(raw_al, 0)
            if parsed_al > 0:
                anilist_id = parsed_al

        title_key = _normalize_watchlist_title_key(title)
        raw_id = str(item.get("id") or "").strip()[:80]
        if not raw_id:
            if anilist_id:
                raw_id = f"al-{anilist_id}"
            else:
                ascii_slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:48]
                if ascii_slug:
                    raw_id = f"wl-{ascii_slug}"
                else:
                    raw_id = f"wl-{hashlib.sha1((title_key or title).encode('utf-8')).hexdigest()[:12]}"

        priority = str(item.get("priority") or "normal").strip().lower()
        if priority not in valid_priorities:
            priority = "normal"

        raw_genres = item.get("genres")
        genres: List[str] = []
        if isinstance(raw_genres, list):
            for g in raw_genres[:10]:
                gs = str(g or "").strip()[:40]
                if gs and gs not in genres:
                    genres.append(gs)

        raw_eps = item.get("totalEpisodes")
        total_eps: Optional[int] = None
        if raw_eps not in (None, "", 0, "0"):
            parsed_eps = _safe_int(raw_eps, -1)
            if 0 <= parsed_eps <= 5000:
                total_eps = parsed_eps

        raw_year = item.get("year")
        year: Optional[int] = None
        if raw_year not in (None, "", 0, "0"):
            parsed_year = _safe_int(raw_year, -1)
            if 1900 <= parsed_year <= 2100:
                year = parsed_year

        try:
            raw_score = float(item.get("score")) if item.get("score") not in (None, "") else None
            if raw_score is not None and (not math.isfinite(raw_score) or raw_score < 0 or raw_score > 100):
                score = None
            else:
                score = round(raw_score, 1) if raw_score is not None else None
        except (TypeError, ValueError):
            score = None

        parsed_added = _safe_int(item.get("addedAt"), 0)
        added_at = parsed_added if parsed_added > 0 else now_ms
        parsed_updated = _safe_int(item.get("updatedAt"), 0)
        updated_at = parsed_updated if parsed_updated > 0 else added_at

        norm_item = {
            "id": raw_id,
            "anilistId": anilist_id,
            "title": title,
            "englishTitle": str(item.get("englishTitle") or "").strip()[:200],
            "coverImage": _sanitize_watchlist_url(item.get("coverImage")),
            "genres": genres,
            "totalEpisodes": total_eps,
            "year": year,
            "score": score,
            "format": str(item.get("format") or "").strip()[:30],
            "status": str(item.get("status") or "").strip()[:30],
            "priority": priority,
            "note": str(item.get("note") or "").strip()[:500],
            "source": str(item.get("source") or "manual").strip()[:30],
            "addedAt": added_at,
            "updatedAt": updated_at,
        }

        dedup_key = f"al:{anilist_id}" if anilist_id else f"t:{title_key or raw_id}"
        if dedup_key not in dedup:
            order.append(dedup_key)
            dedup[dedup_key] = norm_item
        elif updated_at >= _safe_int(dedup[dedup_key].get("updatedAt"), 0):
            dedup[dedup_key] = norm_item

    return [dedup[k] for k in order][-500:]


_DATE_KEY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _normalize_watch_activity_log(raw_log: Any) -> Dict[str, Dict[str, int]]:
    """Sanitizes YYYY-MM-DD daily watch activity map for the annual heatmap."""
    if not isinstance(raw_log, dict):
        return {}
    cleaned: Dict[str, Dict[str, int]] = {}
    for k, v in raw_log.items():
        day_key = str(k or "").strip()
        if not _DATE_KEY_RE.match(day_key):
            continue
        try:
            datetime.date.fromisoformat(day_key)
        except ValueError:
            continue
        if isinstance(v, dict):
            eps = max(0, min(500, _safe_int(v.get("episodes"), 0)))
            secs = max(0, min(86400 * 4, _safe_int(v.get("seconds"), 0)))
        elif isinstance(v, (int, float)) and not isinstance(v, bool):
            eps = max(0, min(500, _safe_int(v, 0)))
            secs = eps * 1420
        else:
            continue
        if eps > 0 or secs > 0:
            cleaned[day_key] = {"episodes": eps, "seconds": secs}
    if len(cleaned) > 800:
        for old_k in sorted(cleaned.keys())[:-800]:
            cleaned.pop(old_k, None)
    return cleaned


def _merge_watch_activity_logs(existing: Any, incoming: Any) -> Dict[str, Dict[str, int]]:
    """Merges daily activity maps per date using max episodes/seconds so multi-device sync never loses days."""
    base = _normalize_watch_activity_log(existing)
    inc = _normalize_watch_activity_log(incoming)
    for day_key, val in inc.items():
        prev = base.get(day_key)
        if not prev:
            base[day_key] = val
        else:
            base[day_key] = {
                "episodes": max(prev["episodes"], val["episodes"]),
                "seconds": max(prev["seconds"], val["seconds"]),
            }
    if len(base) > 800:
        for old_k in sorted(base.keys())[:-800]:
            base.pop(old_k, None)
    return base


def _normalize_pending_anilist_queue(raw_queue: Any) -> List[Dict[str, Any]]:
    """Sanitizes offline-queued AniList updates, keeping the max progress per anime."""
    if not isinstance(raw_queue, list):
        return []
    by_key: Dict[str, Dict[str, Any]] = {}
    for item in raw_queue:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        raw_mid = item.get("mediaId")
        media_id: Optional[int] = None
        if raw_mid not in (None, "", 0, "0"):
            parsed_mid = _safe_int(raw_mid, 0)
            if parsed_mid > 0:
                media_id = parsed_mid
        progress = max(0, _safe_int(item.get("progress"), 0))
        if progress <= 0 or (not title and not media_id):
            continue
        status_val = str(item.get("status") or "").strip().upper() or None
        parsed_q = _safe_int(item.get("queuedAt"), 0)
        queued_at = parsed_q if parsed_q > 0 else int(time.time() * 1000)
        key = f"id:{media_id}" if media_id else f"t:{title.lower()}"
        prev = by_key.get(key)
        if not prev or progress >= prev["progress"]:
            by_key[key] = {
                "animeId": str(item.get("animeId") or "").strip(),
                "mediaId": media_id,
                "title": title,
                "progress": progress,
                "status": status_val,
                "queuedAt": queued_at,
            }
    return list(by_key.values())[-100:]


def _normalize_ratings(raw: Any) -> Dict[str, float]:
    """Sanitizes anime ratings map (max 2000 entries, key <= 128 chars, finite float 0.0..10.0)."""
    if not isinstance(raw, dict):
        return {}
    clean: Dict[str, float] = {}
    for k, v in raw.items():
        if len(clean) >= 2000:
            break
        key = str(k or "").strip()
        if not key or len(key) > 128:
            continue
        if v is None or isinstance(v, bool):
            continue
        try:
            fv = float(v)
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(fv) and 0.0 <= fv <= 10.0:
            clean[key] = fv
    return clean


def _normalize_favorites(raw: Any) -> List[str]:
    """Sanitizes favorites list (max 2000 unique string IDs, each <= 128 chars)."""
    if not isinstance(raw, list):
        return []
    seen: List[str] = []
    seen_set = set()
    for fid in raw:
        if len(seen) >= 2000:
            break
        if fid is None or isinstance(fid, (bool, dict, list)):
            continue
        s = str(fid).strip()
        if s and len(s) <= 128 and s not in seen_set:
            seen_set.add(s)
            seen.append(s)
    return seen


def _normalize_collections(raw: Any) -> Dict[str, List[str]]:
    """Sanitizes collections map (max 100 collections key <= 100, max 500 IDs each <= 128 chars)."""
    if not isinstance(raw, dict):
        return {}
    clean: Dict[str, List[str]] = {}
    for k, v in raw.items():
        if len(clean) >= 100:
            break
        col_name = str(k or "").strip()
        if not col_name or len(col_name) > 100 or not isinstance(v, list):
            continue
        items: List[str] = []
        seen_items = set()
        for item in v:
            if len(items) >= 500:
                break
            if item is None or isinstance(item, (bool, dict, list)):
                continue
            item_id = str(item).strip()
            if item_id and len(item_id) <= 128 and item_id not in seen_items:
                seen_items.add(item_id)
                items.append(item_id)
        clean[col_name] = items
    return clean


def _normalize_episode_notes(raw: Any) -> Dict[str, List[Dict[str, Any]]]:
    """Sanitizes per-episode timestamped notes (max 2000 keys, 50 notes/episode, text <= 1000 chars)."""
    if not isinstance(raw, dict):
        return {}
    clean: Dict[str, List[Dict[str, Any]]] = {}
    for k, v in raw.items():
        if len(clean) >= 2000:
            break
        ep_key = str(k or "").strip()
        if not ep_key or len(ep_key) > 128:
            continue
        if isinstance(v, list):
            src_items = v
        elif isinstance(v, dict):
            src_items = [v] if isinstance(v.get("text"), str) else list(v.values())
        else:
            continue
        notes: List[Dict[str, Any]] = []
        for n in src_items:
            if len(notes) >= 50:
                break
            if isinstance(n, dict):
                text = str(n.get("text") or "").strip()[:1000]
                if not text:
                    continue
                raw_time = n.get("time")
                t_val: Any = 0
                if raw_time is not None and not isinstance(raw_time, bool):
                    try:
                        tf = float(raw_time)
                        if math.isfinite(tf) and tf >= 0.0:
                            t_val = int(tf) if tf.is_integer() else round(tf, 2)
                    except (TypeError, ValueError, OverflowError):
                        t_val = 0
                note_id = str(n.get("id") or "").strip()[:64]
                created_at = max(0, _safe_int(n.get("createdAt"), 0))
                notes.append({
                    "id": note_id,
                    "time": t_val,
                    "text": text,
                    "createdAt": created_at,
                })
            elif isinstance(n, str):
                text = n.strip()[:1000]
                if text:
                    notes.append({
                        "id": "",
                        "time": 0,
                        "text": text,
                        "createdAt": 0,
                    })
        if notes:
            clean[ep_key] = notes
    return clean


def load_user_state(raise_on_io_error: bool = False) -> Dict[str, Any]:
    """Loads synced multi-device watchHistory & userExtras from user_state.json."""
    raw = _read_json_dict(resolve_runtime_path("USER_STATE_PATH"), _user_state_lock, raise_on_io_error=raise_on_io_error)
    extras = _default_user_extras()
    if isinstance(raw.get("userExtras"), dict):
        inc = raw["userExtras"]
        extras["updatedAt"] = max(0, _safe_int(inc.get("updatedAt"), 0))
        if isinstance(inc.get("ratings"), dict):
            extras["ratings"] = _normalize_ratings(inc.get("ratings"))
        if isinstance(inc.get("favorites"), list):
            extras["favorites"] = _normalize_favorites(inc.get("favorites"))
        if isinstance(inc.get("collections"), dict):
            extras["collections"] = _normalize_collections(inc.get("collections"))
        if isinstance(inc.get("episodeNotes"), dict):
            extras["episodeNotes"] = _normalize_episode_notes(inc.get("episodeNotes"))
        if "autoScrobble" in inc:
            extras["autoScrobble"] = bool(inc["autoScrobble"])
        if "pendingAniListQueue" in inc:
            extras["pendingAniListQueue"] = _normalize_pending_anilist_queue(inc.get("pendingAniListQueue"))
        if "watchlist" in inc:
            extras["watchlist"] = _normalize_watchlist(inc.get("watchlist"))
        if "watchActivityLog" in inc:
            extras["watchActivityLog"] = _normalize_watch_activity_log(inc.get("watchActivityLog"))
        if "crimsonThemeUnlocked" in inc:
            extras["crimsonThemeUnlocked"] = bool(inc.get("crimsonThemeUnlocked"))
        if "siteTheme" in inc:
            extras["siteTheme"] = "crimson-alchemy" if inc.get("siteTheme") == "crimson-alchemy" else "normal"
        if "keybindings" in inc:
            extras["keybindings"] = _normalize_keybindings(inc.get("keybindings"))
        if "subtitleStyle" in inc:
            extras["subtitleStyle"] = _normalize_subtitle_style(inc.get("subtitleStyle"))
        if "subtitleOffsets" in inc:
            extras["subtitleOffsets"] = _normalize_subtitle_offsets(inc.get("subtitleOffsets"))
        if "dismissedMissing" in inc:
            extras["dismissedMissing"] = _normalize_dismissed_missing(inc.get("dismissedMissing"))
        if "language" in inc:
            raw_lang = str(inc.get("language") or "").strip().lower()
            extras["language"] = raw_lang if raw_lang in ("tr", "en", "de") else ""
        if "autoStopOnBrowserClose" in inc:
            extras["autoStopOnBrowserClose"] = bool(inc.get("autoStopOnBrowserClose"))
    raw_wh = raw.get("watchHistory") if isinstance(raw.get("watchHistory"), dict) else None
    clean_wh, _ = _sanitize_watch_history(raw_wh)
    return {
        "watchHistory": clean_wh,
        "userExtras": extras,
        "updatedAt": max(0, _safe_int(raw.get("updatedAt"), 0)),
    }


_EPISODE_SUFFIX_RE = re.compile(
    r"^(?:s\d+e\d+(?:\.\d+)?|e\d+(?:\.\d+)?|ep\d+|ova\d*|sp\d*|movie\d*)(?:-\d+)?$"
)


def _is_episode_id_belonging_to_anime(anime_id: str, episode_id: str) -> bool:
    """Returns True only if episode_id legitimately belongs to anime_id."""
    aid = str(anime_id or "").strip().lower()
    eid = str(episode_id or "").strip().lower()
    if not aid or not eid:
        return False
    if eid == aid:
        return True
    if eid.startswith(aid + "-") and _EPISODE_SUFFIX_RE.match(eid[len(aid) + 1:]):
        return True
    return False


_MAX_WATCH_HISTORY_ANIMES = 2000
_MAX_WATCH_HISTORY_EPS_PER_ANIME = 5000


def _sanitize_watch_history_episode(ep_val: Dict[str, Any]) -> Dict[str, Any]:
    """Keeps only known scalar progress fields to prevent unbounded user_state.json growth."""
    out: Dict[str, Any] = {}
    for num_key in ("currentTime", "duration", "progress"):
        if num_key in ep_val and not isinstance(ep_val[num_key], bool):
            try:
                fv = float(ep_val[num_key])
                if math.isfinite(fv) and fv >= 0.0:
                    out[num_key] = round(fv, 3)
            except (TypeError, ValueError):
                pass
    for int_key in ("lastUpdated", "episodeNumber", "seasonNumber", "watchedAt"):
        if int_key in ep_val and not isinstance(ep_val[int_key], bool):
            iv = _safe_int(ep_val[int_key], 0)
            if iv >= 0:
                out[int_key] = iv
    for bool_key in ("watched", "completed", "manualWatched"):
        if bool_key in ep_val:
            out[bool_key] = bool(ep_val[bool_key])
    for str_key, max_len in (("title", 200), ("episodeId", 160), ("animeId", 160)):
        if str_key in ep_val and ep_val[str_key] is not None:
            out[str_key] = str(ep_val[str_key]).strip()[:max_len]
    return out


def _sanitize_watch_history(hist: Optional[Dict[str, Any]]) -> tuple:
    """Removes cross-anime foreign episodes and repairs lastEpisodeId / lastWatched."""
    if not hist or not isinstance(hist, dict):
        return (None, False)
    modified = False
    clean_animes: Dict[str, Any] = {}
    raw_animes = hist.get("animes") if isinstance(hist.get("animes"), dict) else {}

    best_overall_ts = -1
    best_overall_pair = None

    for raw_aid, raw_a in raw_animes.items():
        if len(clean_animes) >= _MAX_WATCH_HISTORY_ANIMES:
            modified = True
            break
        aid = str(raw_aid or "").strip()[:160]
        if not aid or not isinstance(raw_a, dict):
            modified = True
            continue
        a_copy: Dict[str, Any] = {
            "animeId": aid,
            "lastWatchedAt": max(0, _safe_int(raw_a.get("lastWatchedAt"), 0)),
        }
        if raw_a.get("lastEpisodeId") is not None:
            a_copy["lastEpisodeId"] = str(raw_a.get("lastEpisodeId") or "").strip()[:160] or None
        if raw_a.get("title") is not None:
            a_copy["title"] = str(raw_a.get("title") or "").strip()[:200]
        if raw_a.get("animeId") != aid:
            modified = True
        raw_eps = raw_a.get("episodes") if isinstance(raw_a.get("episodes"), dict) else {}
        clean_eps: Dict[str, Any] = {}
        best_ep_id = None
        best_ep_key = (-1, -1)
        for raw_eid, ep_val in raw_eps.items():
            if len(clean_eps) >= _MAX_WATCH_HISTORY_EPS_PER_ANIME:
                modified = True
                break
            eid = str(raw_eid or "").strip()[:160]
            if not _is_episode_id_belonging_to_anime(aid, eid) or not isinstance(ep_val, dict):
                modified = True
                continue
            sanitized_ep = _sanitize_watch_history_episode(ep_val)
            clean_eps[eid] = sanitized_ep
            ep_ts = max(0, _safe_int(sanitized_ep.get("lastUpdated"), 0))
            ep_num = max(0, _safe_int(sanitized_ep.get("episodeNumber"), 0))
            if (ep_ts, ep_num) >= best_ep_key:
                best_ep_key = (ep_ts, ep_num)
                best_ep_id = eid
        a_copy["episodes"] = clean_eps
        cur_last_ep = a_copy.get("lastEpisodeId")
        if cur_last_ep is not None and not _is_episode_id_belonging_to_anime(aid, str(cur_last_ep)):
            a_copy["lastEpisodeId"] = best_ep_id
            modified = True
        elif cur_last_ep is None and best_ep_id is not None:
            a_copy["lastEpisodeId"] = best_ep_id
            modified = True

        if best_ep_id is not None:
            cand_ts = max(max(0, _safe_int(a_copy.get("lastWatchedAt"), 0)), best_ep_key[0])
            if cand_ts >= best_overall_ts:
                best_overall_ts = cand_ts
                best_overall_pair = (aid, a_copy.get("lastEpisodeId") or best_ep_id, cand_ts)

        clean_animes[aid] = a_copy

    clean_lw = hist.get("lastWatched") if isinstance(hist.get("lastWatched"), dict) else None
    if clean_lw is not None:
        lw_aid = str(clean_lw.get("animeId") or "").strip()
        lw_eid = str(clean_lw.get("episodeId") or "").strip()
        if not _is_episode_id_belonging_to_anime(lw_aid, lw_eid):
            modified = True
            if best_overall_pair is not None:
                clean_lw = {
                    "animeId": best_overall_pair[0],
                    "episodeId": best_overall_pair[1],
                    "timestamp": best_overall_pair[2],
                }
            else:
                clean_lw = None

    result = {
        "version": hist.get("version") or "1.0",
        "lastUpdated": max(0, _safe_int(hist.get("lastUpdated"), 0)),
        "lastWatched": clean_lw,
        "animes": clean_animes,
    }
    return (result, modified)


def _merge_watch_history(existing: Optional[Dict[str, Any]], incoming: Dict[str, Any]) -> Dict[str, Any]:
    """Merges watchHistory dicts per-episode by newer lastUpdated timestamp."""
    existing, _ = _sanitize_watch_history(existing)
    incoming, _ = _sanitize_watch_history(incoming)
    if not existing or not isinstance(existing, dict):
        return incoming or {"version": "1.0", "lastUpdated": 0, "lastWatched": None, "animes": {}}
    if not incoming or not isinstance(incoming, dict):
        return existing
    merged = {
        "version": incoming.get("version") or existing.get("version") or "1.0",
        "lastUpdated": max(_safe_int(existing.get("lastUpdated"), 0), _safe_int(incoming.get("lastUpdated"), 0)),
        "lastWatched": existing.get("lastWatched"),
        "animes": {},
    }
    ex_lw = existing.get("lastWatched") or {}
    in_lw = incoming.get("lastWatched") or {}
    if _safe_int(in_lw.get("timestamp"), 0) >= _safe_int(ex_lw.get("timestamp"), 0) and in_lw:
        merged["lastWatched"] = in_lw

    ex_animes = existing.get("animes") if isinstance(existing.get("animes"), dict) else {}
    in_animes = incoming.get("animes") if isinstance(incoming.get("animes"), dict) else {}
    all_ids = set(ex_animes.keys()) | set(in_animes.keys())
    for aid in all_ids:
        ex_a = ex_animes.get(aid) or {}
        in_a = in_animes.get(aid) or {}
        in_newer = _safe_int(in_a.get("lastWatchedAt"), 0) >= _safe_int(ex_a.get("lastWatchedAt"), 0)
        base_a = dict(in_a if in_newer else ex_a)
        ex_eps = ex_a.get("episodes") if isinstance(ex_a.get("episodes"), dict) else {}
        in_eps = in_a.get("episodes") if isinstance(in_a.get("episodes"), dict) else {}
        merged_eps: Dict[str, Any] = {}
        for eid in set(ex_eps.keys()) | set(in_eps.keys()):
            if not _is_episode_id_belonging_to_anime(aid, eid):
                continue
            e_old = ex_eps.get(eid)
            e_new = in_eps.get(eid)
            if e_new and (not e_old or _safe_int(e_new.get("lastUpdated"), 0) >= _safe_int(e_old.get("lastUpdated"), 0)):
                merged_eps[eid] = e_new
            elif e_old:
                merged_eps[eid] = e_old
        base_a["episodes"] = merged_eps
        base_a["lastWatchedAt"] = max(_safe_int(ex_a.get("lastWatchedAt"), 0), _safe_int(in_a.get("lastWatchedAt"), 0))
        merged["animes"][aid] = base_a
    clean_merged, _ = _sanitize_watch_history(merged)
    return clean_merged or merged


def save_user_state_patch(payload: Dict[str, Any], is_localhost: bool = True) -> Dict[str, Any]:
    """Merges incoming watchHistory/userExtras into user_state.json and returns updated state."""
    with _user_state_lock:
        current = load_user_state(raise_on_io_error=True)
        is_replace = bool(payload.get("replace"))
        if isinstance(payload.get("watchHistory"), dict):
            if is_replace:
                clean_inc, _ = _sanitize_watch_history(payload["watchHistory"])
                current["watchHistory"] = clean_inc
            else:
                current["watchHistory"] = _merge_watch_history(current.get("watchHistory"), payload["watchHistory"])
        if isinstance(payload.get("userExtras"), dict):
            cur_x = current["userExtras"]
            inc_x = payload["userExtras"]
            now_ms = int(time.time() * 1000)
            cur_extras_ts = max(0, _safe_int(cur_x.get("updatedAt"), 0) or _safe_int(current.get("updatedAt"), 0))
            raw_inc_ts = inc_x.get("updatedAt") if "updatedAt" in inc_x else payload.get("clientExtrasUpdatedAt")
            inc_extras_ts = max(0, _safe_int(raw_inc_ts, 0)) if raw_inc_ts is not None else 0
            inc_extras_ts = min(inc_extras_ts, now_ms + 300_000)
            # On LAN, require an explicit client timestamp >= server timestamp to overwrite userExtras
            allow_extras_overwrite = (
                is_replace
                or (is_localhost and raw_inc_ts is None)
                or (raw_inc_ts is not None and inc_extras_ts >= cur_extras_ts)
            )

            if allow_extras_overwrite:
                if isinstance(inc_x.get("ratings"), dict):
                    cur_x["ratings"] = _normalize_ratings(inc_x.get("ratings"))
                if isinstance(inc_x.get("favorites"), list):
                    cur_x["favorites"] = _normalize_favorites(inc_x.get("favorites"))
                if isinstance(inc_x.get("collections"), dict):
                    cur_x["collections"] = _normalize_collections(inc_x.get("collections"))
                if isinstance(inc_x.get("episodeNotes"), dict):
                    cur_x["episodeNotes"] = _normalize_episode_notes(inc_x.get("episodeNotes"))
                if "autoScrobble" in inc_x:
                    cur_x["autoScrobble"] = bool(inc_x["autoScrobble"])
                if "pendingAniListQueue" in inc_x and isinstance(inc_x.get("pendingAniListQueue"), list):
                    cur_x["pendingAniListQueue"] = _normalize_pending_anilist_queue(inc_x.get("pendingAniListQueue"))
                if "watchlist" in inc_x and isinstance(inc_x.get("watchlist"), list):
                    cur_x["watchlist"] = _normalize_watchlist(inc_x.get("watchlist"))
                if "siteTheme" in inc_x:
                    cur_x["siteTheme"] = "crimson-alchemy" if inc_x.get("siteTheme") == "crimson-alchemy" else "normal"
                if "keybindings" in inc_x and isinstance(inc_x.get("keybindings"), dict):
                    cur_x["keybindings"] = _normalize_keybindings(inc_x.get("keybindings"))
                if "subtitleStyle" in inc_x and isinstance(inc_x.get("subtitleStyle"), dict):
                    cur_x["subtitleStyle"] = _normalize_subtitle_style(inc_x.get("subtitleStyle"))
                if "subtitleOffsets" in inc_x and isinstance(inc_x.get("subtitleOffsets"), dict):
                    cur_x["subtitleOffsets"] = _normalize_subtitle_offsets(inc_x.get("subtitleOffsets"))
                if "dismissedMissing" in inc_x and isinstance(inc_x.get("dismissedMissing"), dict):
                    cur_x["dismissedMissing"] = _normalize_dismissed_missing(inc_x.get("dismissedMissing"))
                if "language" in inc_x:
                    raw_lang = str(inc_x.get("language") or "").strip().lower()
                    cur_x["language"] = raw_lang if raw_lang in ("tr", "en", "de") else ""
                if "autoStopOnBrowserClose" in inc_x and is_localhost:
                    cur_x["autoStopOnBrowserClose"] = bool(inc_x.get("autoStopOnBrowserClose"))
                cur_x["updatedAt"] = max(now_ms, inc_extras_ts)
            if "watchActivityLog" in inc_x and isinstance(inc_x.get("watchActivityLog"), dict):
                cur_x["watchActivityLog"] = _merge_watch_activity_logs(
                    cur_x.get("watchActivityLog"),
                    inc_x.get("watchActivityLog"),
                )
            if "crimsonThemeUnlocked" in inc_x:
                if is_replace:
                    cur_x["crimsonThemeUnlocked"] = bool(inc_x.get("crimsonThemeUnlocked"))
                else:
                    cur_x["crimsonThemeUnlocked"] = bool(cur_x.get("crimsonThemeUnlocked")) or bool(inc_x.get("crimsonThemeUnlocked"))
        current["updatedAt"] = int(time.time() * 1000)
        _write_json_atomic(resolve_runtime_path("USER_STATE_PATH"), current, _user_state_lock)
        return current
