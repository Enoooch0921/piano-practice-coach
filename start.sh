#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "🎹 正在啟動「鋼琴陪練師」..."
echo "  • Python 後端 (FastAPI + homr OMR + Basic Pitch): http://localhost:8000"
echo "  • Next.js 前端 (OSMD + 互動鋼琴):                 http://localhost:3000"

(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000 --reload
) &
BACKEND_PID=$!

(
  cd "$ROOT_DIR/frontend"
  exec npm run dev
) &
FRONTEND_PID=$!

cleanup() {
  echo ""
  echo "正在關閉服務..."
  kill "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

wait
