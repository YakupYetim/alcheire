#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${ALCHEIRE_PORT:-5000}"

if command -v python3 >/dev/null 2>&1 && python3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1 && python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >/dev/null 2>&1; then
  PY=python
else
  echo "[ERROR] Python 3.10+ not found." >&2
  exit 1
fi

"$PY" -B server.py --stop-port "$PORT"
