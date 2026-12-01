#!/usr/bin/env bash
# 相容轉發腳本（供 package.json `npm run dev:all` 呼叫）；主邏輯已統一整合至根目錄 `./start.sh`。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec "$ROOT/start.sh" --no-open "$@"
