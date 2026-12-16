#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${ALCHEIRE_PORT:-5000}"
LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/alcheire"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/server.log"

if command -v python3 >/dev/null 2>&1 && python3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1 && python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >/dev/null 2>&1; then
  PY=python
else
  echo "[ERROR] Python 3.10+ not found." >&2
  exit 1
fi

FOUND_PORT="$("$PY" -B server.py --probe-port "$PORT" || true)"
if [ -n "$FOUND_PORT" ]; then
  URL="http://127.0.0.1:${FOUND_PORT}"
  echo "[Alcheire] Server already running at $URL"
else
  nohup "$PY" -B server.py --port "$PORT" ${1+"$@"} >"$LOG_FILE" 2>&1 &
  FOUND_PORT="$("$PY" -B server.py --probe-port "$PORT" --wait 15 || true)"
  if [ -z "$FOUND_PORT" ]; then
    echo "[ERROR] Alcheire server did not respond within 15 seconds." >&2
    if [ -f "$LOG_FILE" ]; then
      echo "[ERROR] Last 20 lines of $LOG_FILE:" >&2
      tail -n 20 "$LOG_FILE" >&2 || true
    fi
    exit 1
  fi
  URL="http://127.0.0.1:${FOUND_PORT}"
  echo "[Alcheire] Started at $URL"
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || true
elif command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
fi
