@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title Alcheire Media Server

rem Override default port via ALCHEIRE_PORT; extra CLI args (e.g. --lan) are forwarded to server.py
if not defined ALCHEIRE_PORT set "ALCHEIRE_PORT=5000"
set "ACTIVE_PORT=%ALCHEIRE_PORT%"
set "PYTHON_CLI="
set "PYTHONW_CMD="

py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>&1
if !ERRORLEVEL! equ 0 (
    set "PYTHON_CLI=py -3"
    set "PYTHONW_CMD=py -3"
    where pyw >nul 2>&1
    if !ERRORLEVEL! equ 0 set "PYTHONW_CMD=pyw -3"
    goto :PYTHON_FOUND
)

python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>&1
if !ERRORLEVEL! equ 0 (
    set "PYTHON_CLI=python"
    set "PYTHONW_CMD=python"
    where pythonw >nul 2>&1
    if !ERRORLEVEL! equ 0 (
        python -c "import os, sys; raise SystemExit(0 if os.path.isfile(os.path.join(os.path.dirname(sys.executable), 'pythonw.exe')) else 1)" >nul 2>&1
        if !ERRORLEVEL! equ 0 set "PYTHONW_CMD=pythonw"
    )
    goto :PYTHON_FOUND
)

echo [ERROR] Python 3.10+ was not found. Please install Python 3.10+ and add it to PATH.
pause
exit /b 1

:PYTHON_FOUND
set "HAS_EXTRA_ARGS="
set "NEXT_IS_PORT="
for %%a in (%*) do (
    if defined NEXT_IS_PORT (
        set "ALCHEIRE_PORT=%%~a"
        set "ACTIVE_PORT=%%~a"
        set "NEXT_IS_PORT="
    ) else if /I "%%~a"=="--port" (
        set "NEXT_IS_PORT=1"
    ) else (
        set "HAS_EXTRA_ARGS=1"
    )
)

set "FOUND_PORT="
for /f "delims=" %%p in ('%PYTHON_CLI% -B server.py --probe-port %ALCHEIRE_PORT%') do set "FOUND_PORT=%%p"
if defined FOUND_PORT (
    set "ACTIVE_PORT=!FOUND_PORT!"
    if defined HAS_EXTRA_ARGS (
        echo [Alcheire] Server is already running on port !ACTIVE_PORT!; stop it first to apply new flags.
    )
    goto :OPEN_BROWSER
)

start "" /B %PYTHONW_CMD% -B server.py --port %ALCHEIRE_PORT% %*

for /f "delims=" %%p in ('%PYTHON_CLI% -B server.py --probe-port %ALCHEIRE_PORT% --wait 15') do set "FOUND_PORT=%%p"
if defined FOUND_PORT (
    set "ACTIVE_PORT=!FOUND_PORT!"
    goto :OPEN_BROWSER
)

echo [ERROR] Alcheire server did not respond within 15 seconds.
pause
exit /b 1

:OPEN_BROWSER
start "" "http://127.0.0.1:%ACTIVE_PORT%"
exit /b 0
