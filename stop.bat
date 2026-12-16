@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

if not defined ALCHEIRE_PORT set "ALCHEIRE_PORT=5000"

py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>&1
if !ERRORLEVEL! equ 0 (
    py -3 -B server.py --stop-port %ALCHEIRE_PORT%
    exit /b !ERRORLEVEL!
)

python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>&1
if !ERRORLEVEL! equ 0 (
    python -B server.py --stop-port %ALCHEIRE_PORT%
    exit /b !ERRORLEVEL!
)

echo [ERROR] Python 3.10+ was not found.
exit /b 1
