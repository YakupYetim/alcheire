#!/usr/bin/env python3
"""
==============================================================================
Alcheire - Sistem Sağlık, Güvenlik ve Bütünlük Denetim Aracı
==============================================================================
Modüler Python 3 backend/ paketi + modüler static/ SPA/PWA + standalone HTML
bütünlüğünü denetler.
==============================================================================
"""

import ast
import hashlib
import os
import re
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

GREEN = "\033[32m"
RED = "\033[31m"
YELLOW = "\033[33m"
CYAN = "\033[36m"
WHITE = "\033[37m"
BOLD = "\033[1m"
DIM = "\033[2m"
RESET = "\033[0m"

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

total_files = 0
total_lines = 0
total_bytes = 0
passed_checks = 0
warning_checks = 0
failed_checks = 0


def log_pass(category, item, detail=""):
    global passed_checks
    passed_checks += 1
    detail_str = f" {DIM}({detail}){RESET}" if detail else ""
    print(f"  {GREEN}✔ PASS{RESET} [{category}] {BOLD}{item}{RESET}{detail_str}")


def log_warn(category, item, reason):
    global warning_checks
    warning_checks += 1
    print(f"  {YELLOW}▲ WARN{RESET} [{category}] {BOLD}{item}{RESET} - {YELLOW}{reason}{RESET}")


def log_fail(category, item, reason):
    global failed_checks
    failed_checks += 1
    print(f"  {RED}✖ FAIL{RESET} [{category}] {BOLD}{item}{RESET} - {RED}{reason}{RESET}")


def inspect_file(rel_path, category, required=True):
    global total_files, total_lines, total_bytes
    full_path = os.path.join(PROJECT_ROOT, rel_path)
    if not os.path.exists(full_path):
        if required:
            log_fail(category, rel_path, "Dosya mevcut değil!")
        else:
            log_warn(category, rel_path, "Opsiyonel dosya bulunamadı.")
        return None

    total_files += 1
    size = os.path.getsize(full_path)
    total_bytes += size

    try:
        with open(full_path, "r", encoding="utf-8", errors="strict") as f:
            content = f.read()
        lines = len(content.splitlines())
        total_lines += lines
        log_pass(category, rel_path, f"{lines} satır, {size / 1024:.1f} KB")
        return content
    except Exception as e:
        log_fail(category, rel_path, f"Dosya okuma hatası: {e}")
        return None


def main():
    print(f"""
{CYAN}{BOLD}
  ALCHEIRE — SYSTEM HEALTH & SECURITY AUDIT
{RESET}""")
    print(f"{DIM}Hedef Kök: {PROJECT_ROOT}{RESET}\n")

    # 1. Core Server, Backend Package & Launchers
    print(f"{BOLD}{WHITE}[1] PYTHON SUNUCU, BACKEND MODÜLLERİ & BAŞLATICI DENETİMİ{RESET}")
    backend_files = [
        "server.py",
        "backend/__init__.py",
        "backend/config.py",
        "backend/security.py",
        "backend/library.py",
        "backend/streaming.py",
        "backend/integrations.py",
        "backend/pwa.py",
        "backend/http_handler.py",
    ]
    backend_sources = {}
    for bf in backend_files:
        src = inspect_file(bf, "Backend")
        if src is not None:
            backend_sources[bf] = src

    ast_errors = []
    dynamic_exec_hits = []
    for bf, src in backend_sources.items():
        try:
            tree = ast.parse(src, filename=bf)
            imported_from = {}
            imported_modules = {}
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        imported_modules[alias.asname or alias.name] = alias.name
                elif isinstance(node, ast.ImportFrom) and node.module:
                    for alias in node.names:
                        imported_from[alias.asname or alias.name] = f"{node.module}.{alias.name}"

            for node in ast.walk(tree):
                if not isinstance(node, ast.Call):
                    continue
                if isinstance(node.func, ast.Name):
                    resolved = imported_from.get(node.func.id, node.func.id)
                    if resolved in ("exec", "eval", "os.system", "pickle.load", "pickle.loads"):
                        dynamic_exec_hits.append(f"{bf}:{node.lineno}:{resolved}()")
                    elif resolved.startswith("subprocess.") and any(
                        kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True
                        for kw in node.keywords
                    ):
                        dynamic_exec_hits.append(f"{bf}:{node.lineno}:{resolved}(shell=True)")
                elif isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name):
                    mod = imported_modules.get(node.func.value.id, node.func.value.id)
                    full_call = f"{mod}.{node.func.attr}"
                    if full_call in ("os.system", "pickle.load", "pickle.loads"):
                        dynamic_exec_hits.append(f"{bf}:{node.lineno}:{full_call}()")
                    elif mod == "subprocess" and any(
                        kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True
                        for kw in node.keywords
                    ):
                        dynamic_exec_hits.append(f"{bf}:{node.lineno}:{full_call}(shell=True)")
        except SyntaxError as exc:
            ast_errors.append(f"{bf}: {exc}")

    if ast_errors:
        log_fail("Backend-AST", "Python 3 AST", "; ".join(ast_errors))
    else:
        log_pass("Backend-AST", f"{len(backend_sources)} backend dosyası", "Geçerli Python 3 AST")

    if dynamic_exec_hits:
        log_fail("Backend-Security", "AST Güvenliği", f"Güvensiz çağrı: {', '.join(dynamic_exec_hits)}")
    else:
        log_pass("Backend-Security", "AST Güvenliği (exec/eval/os.system/pickle/shell=True)", "Tüm backend modüllerinde temiz")

    cors_src = backend_sources.get("backend/http_handler.py", "") + "\n" + backend_sources.get("backend/security.py", "")
    if re.search(r"""['"]Access-Control-Allow-Origin['"]\s*[,:]\s*['"]\*['"]""", cors_src):
        log_fail("Backend-Security", "CORS politikası", "Geniş Access-Control-Allow-Origin: * tespit edildi")
    else:
        log_pass("Backend-Security", "CORS politikası", "Origin tabanlı sıkı CORS aktif")

    pwa_src = backend_sources.get("backend/pwa.py", "")
    if (
        "'/api/subtitle'" in pwa_src
        and "'/api/subtitles/'" in pwa_src
        and "downloader" not in pwa_src
        and "'/static/css/base.css'" in pwa_src
        and "'/static/js/i18n.js'" in pwa_src
        and "'/static/js/app.js'" in pwa_src
    ):
        log_pass("Backend-PWA", "Service Worker rotaları", "/api/* ve /static/* shell rotaları eşleşiyor")
    else:
        log_fail("Backend-PWA", "Service Worker rotaları", "Eksik veya hatalı SW rota eşleşmesi")

    inspect_file("start.bat", "Launcher")
    inspect_file("stop.bat", "Launcher")
    inspect_file("start.sh", "Launcher")
    inspect_file("stop.sh", "Launcher")

    # 2. Frontend Modules & Standalone Parity
    print(f"\n{BOLD}{WHITE}[2] FRONTEND MODÜLLERİ, PWA & STANDALONE BÜTÜNLÜĞÜ{RESET}")
    idx_src = inspect_file("index.html", "Frontend")
    css_files = [
        "static/css/base.css",
        "static/css/player.css",
        "static/css/crimson_alchemy.css",
    ]
    js_files = [
        "static/js/state.js",
        "static/js/i18n.js",
        "static/js/api.js",
        "static/js/catalog.js",
        "static/js/player.js",
        "static/js/offline_vault.js",
        "static/js/anilist_ui.js",
        "static/js/ai_panel.js",
        "static/js/settings.js",
        "static/js/crimson_theme.js",
        "static/js/app.js",
    ]
    for cf in css_files:
        inspect_file(cf, "Frontend-CSS")
    js_sources = {}
    for jf in js_files:
        content = inspect_file(jf, "Frontend-JS")
        if content is not None:
            js_sources[jf] = content

    inspect_file("scripts/build_standalone.py", "Build")
    standalone_src = inspect_file("standalone.html", "Frontend")
    inspect_file("tailwindcss.js", "Frontend")

    if idx_src and standalone_src:
        try:
            from scripts.build_standalone import build_standalone_html
            expected_standalone = build_standalone_html(PROJECT_ROOT)
            h1 = hashlib.sha256(expected_standalone.encode("utf-8")).hexdigest()
            h2 = hashlib.sha256(standalone_src.encode("utf-8")).hexdigest()
            if h1 == h2:
                log_pass("Frontend-Parity", "Modüler Build ↔ standalone.html", f"SHA-256 eşleşti ({h1[:12]}...)")
            else:
                log_fail("Frontend-Parity", "Standalone derleme eşlemesi", "SHA-256 değerleri uyuşmuyor! `python scripts/build_standalone.py` çalıştırın.")
        except Exception as exc:
            log_fail("Frontend-Parity", "Standalone derleme kontrolü", f"Hata: {exc}")

    all_js_src = "\n".join(js_sources.values())
    toast_mod = re.search(r"function\s+showFloatingToast\s*\([^)]*\)\s*\{([\s\S]*?)\n\s*\}", all_js_src)
    toast_std = re.search(r"function\s+showFloatingToast\s*\([^)]*\)\s*\{([\s\S]*?)\n\s*\}", standalone_src or "")
    if (
        toast_mod and "innerHTML" not in toast_mod.group(1) and "textContent" in toast_mod.group(1)
        and toast_std and "innerHTML" not in toast_std.group(1) and "textContent" in toast_std.group(1)
    ):
        log_pass("Frontend-Security", "showFloatingToast", "Modüler + Standalone sürümlerde güvenli textContent")
    else:
        log_fail("Frontend-Security", "showFloatingToast", "Güvensiz innerHTML veya eksik textContent")

    if idx_src and "tailwindcss.js" in idx_src:
        log_pass("Frontend-Offline", "Yerel TailwindCSS", "tailwindcss.js bağlantısı mevcut")
    else:
        log_fail("Frontend-Offline", "Yerel TailwindCSS", "tailwindcss.js referansı eksik")

    # 3. Tests & Docs
    print(f"\n{BOLD}{WHITE}[3] TEST PAKETİ, GÜVENLİK & DOKÜMANTASYON{RESET}")
    gitignore_src = inspect_file(".gitignore", "Config")
    inspect_file(".gitattributes", "Config")
    inspect_file(".github/workflows/ci.yml", "CI")
    inspect_file("LICENSE", "Docs")
    inspect_file("README.md", "Docs")

    screenshots_dir = os.path.join(PROJECT_ROOT, "docs", "screenshots")
    screenshot_files = (
        [
            f for f in os.listdir(screenshots_dir)
            if not f.startswith(".") and os.path.isfile(os.path.join(screenshots_dir, f))
        ]
        if os.path.isdir(screenshots_dir)
        else []
    )
    if screenshot_files:
        log_pass("Docs", "docs/screenshots/*", f"{len(screenshot_files)} ekran görüntüsü mevcut")
    else:
        log_fail("Docs", "docs/screenshots/*", "docs/screenshots dizini veya ekran görüntüsü bulunamadı")

    forbidden_runtime_jsons = (
        "library_config.json",
        "user_state.json",
        "enriched_cache.json",
        "news_cache.json",
        "aniskip_cache.json",
        "ai_config.json",
        "anilist_config.json",
        "lan_auth.json",
        "custom_metadata.json",
        "anilist_account_cache.json",
        ".env",
    )
    if gitignore_src is not None:
        gi_entries = {
            line.strip().lstrip("/")
            for line in gitignore_src.splitlines()
            if line.strip() and not line.strip().startswith("#")
        }
        missing_gi = [fn for fn in forbidden_runtime_jsons if fn not in gi_entries]
        if missing_gi:
            log_fail("Security-Hygiene", ".gitignore runtime JSONs", f"Eksik kurallar: {', '.join(missing_gi)}")
        else:
            log_pass("Security-Hygiene", ".gitignore runtime JSONs", f"{len(forbidden_runtime_jsons)} dosya korumalı")

    if os.path.isdir(os.path.join(PROJECT_ROOT, ".git")):
        try:
            tracked_out = subprocess.check_output(
                ["git", "ls-files"],
                cwd=PROJECT_ROOT,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            tracked_set = set(tracked_out.splitlines())
            tracked_forbidden = [fn for fn in forbidden_runtime_jsons if fn in tracked_set]
            if tracked_forbidden:
                log_fail("Security-Hygiene", "git ls-files", f"Takip edilen runtime JSON: {', '.join(tracked_forbidden)}")
            else:
                log_pass("Security-Hygiene", "git ls-files", "Hassas runtime JSON dosyaları takip edilmiyor")
        except Exception as exc:
            log_fail("Security-Hygiene", "git ls-files", f"Git kontrolü başarısız: {exc}")

    inspect_file("tests/run_all_tests.py", "QA")
    inspect_file("tests/test_harness.py", "QA")
    unit_dir = os.path.join(PROJECT_ROOT, "tests", "unit")
    if os.path.isdir(unit_dir):
        for fn in sorted(os.listdir(unit_dir)):
            if fn.startswith("test_") and fn.endswith(".py"):
                inspect_file(f"tests/unit/{fn}", "QA")

    total_audits = passed_checks + warning_checks + failed_checks
    score = round((passed_checks / total_audits) * 100) if total_audits > 0 else 0

    print(f"\n{CYAN}{BOLD}═════════════════════════════════════════════════════════════════{RESET}")
    print(f"  Toplam Taranan Dosya : {BOLD}{total_files}{RESET}")
    print(f"  Toplam Kod Satırı    : {BOLD}{total_lines:,}{RESET}")
    print(f"  Toplam Boyut         : {BOLD}{total_bytes / 1024:.1f} KB{RESET}")
    print(f"  Başarılı Denetim     : {GREEN}{BOLD}{passed_checks}{RESET}")
    print(f"  Uyarılar             : {YELLOW}{BOLD}{warning_checks}{RESET}")
    print(f"  Hatalar              : {RED}{BOLD}{failed_checks}{RESET}")
    print(f"  Sistem Sağlık Skoru  : {GREEN if score >= 90 else YELLOW}{BOLD}{score}%{RESET}")
    print(f"{CYAN}{BOLD}═════════════════════════════════════════════════════════════════{RESET}\n")

    sys.exit(0 if failed_checks == 0 else 1)


if __name__ == "__main__":
    main()
