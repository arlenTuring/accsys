#!/usr/bin/env bash
# ACCSYS 強制重新開始腳本（本機完整重啟）
#
# 用法：
#   ./start.sh              強制重新開始：終止本專案所有舊程序與鎖定檔 → 確保 Docker / Postgres 健康 → 套用角色與 migrations → 啟動 Next.js（預設 :3001）
#   ./start.sh --clean      同上，並額外清除 .next 編譯快取後全新啟動
#   ./start.sh --restart-db 同上，並強制重啟 accsys-db 資料庫容器（保留資料 volume）
#   ./start.sh --seed       同上，並匯入示範假資料
#   ./start.sh --port N     指定 port（預設 3001）
#   ./start.sh --no-open    啟動後不自動開啟瀏覽器
#   ./start.sh --prod       強制關閉舊程序後，以正式建置（next build + next start）啟動
#   ./start.sh --stop       強制關閉本專案所有 Next.js／授權中心程序與資料庫容器

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

DEFAULT_PORT=3001
PORT="$DEFAULT_PORT"
DO_SEED=0
DO_OPEN=1
DO_STOP=0
DO_PROD=0
DO_CLEAN=0
DO_RESTART_DB=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --seed) DO_SEED=1; shift ;;
    --port) PORT="${2:?--port 需要數字}"; shift 2 ;;
    --no-open) DO_OPEN=0; shift ;;
    --prod) DO_PROD=1; shift ;;
    --stop) DO_STOP=1; shift ;;
    --clean) DO_CLEAN=1; shift ;;
    --restart-db) DO_RESTART_DB=1; shift ;;
    --force|-f) shift ;; # 預設即為強制重新開始，保留相容旗標
    -h|--help)
      sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "❌ 未知參數: $1（請用 ./start.sh --help 查看用法）"; exit 1 ;;
  esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then
  echo "❌ port 必須是 1024–65535 的數字"
  exit 1
fi

# 確保 macOS 非登入 shell 也能找到 Docker CLI
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"

proc_cwd() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n1
}

# 保護目前這支腳本與其父程序鏈不被誤殺
SELF_CHAIN=" $$ "
p="${PPID:-}"
while [[ -n "$p" && "$p" -gt 1 ]]; do
  SELF_CHAIN+="$p "
  p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ' || true)"
  [[ -z "$p" ]] && break
done

find_project_pids() {
  local snapshot pid cwd
  if ! snapshot="$(ps -axo pid=,ppid=,command= 2>/dev/null)"; then
    echo "⚠️  無法列出系統行程（ps 受限），改由目標 port 檢查與清理。" >&2
    return 0
  fi

  for pid in $(awk -v self="$$" -v chain="$SELF_CHAIN" '
    { pid = $1; ppid[pid] = $2; $1 = ""; $2 = ""; cmd[pid] = $0 }
    END {
      for (p in cmd) {
        if (index(chain, " " p " ")) continue
        if (cmd[p] !~ /(next dev|next-server|next start|next\/dist\/bin\/next|npm run dev|npm run -s start|start-dev\.sh|(^|[ \/])start\.sh)/) continue
        q = p; mine = 0
        for (i = 0; i < 20 && q > 1; i++) { if (q == self) { mine = 1; break } q = ppid[q] }
        if (!mine) print p
      }
    }' <<<"$snapshot"); do
    cwd="$(proc_cwd "$pid")"
    [[ "$cwd" == "$ROOT" || "$cwd" == "$ROOT"/* ]] || continue
    echo "$pid"
  done
}

force_stop_project_processes() {
  local pids pid port_pids cmd cwd
  pids="$(find_project_pids | tr '\n' ' ')"

  # 額外檢查目標 PORT 上是否有殘留的 Next/Node 子程序（例如脫離父行程的 next-server）
  port_pids="$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  for pid in $port_pids; do
    [[ "$SELF_CHAIN" == *" $pid "* ]] && continue
    cwd="$(proc_cwd "$pid")"
    cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$cwd" == "$ROOT" || "$cwd" == "$ROOT"/* || "$cmd" == *next-server* || "$cmd" == *next/dist* ]]; then
      if [[ " $pids " != *" $pid "* ]]; then
        pids+="$pid "
      fi
    fi
  done

  if [[ -n "${pids// /}" ]]; then
    echo "🧹 強制關閉先前執行中的 ACCSYS 程序：${pids}"
    for pid in $pids; do kill -TERM "$pid" 2>/dev/null || true; done
    for _ in $(seq 1 16); do
      local alive=""
      for pid in $pids; do kill -0 "$pid" 2>/dev/null && alive+="$pid "; done
      [[ -z "$alive" ]] && break
      sleep 0.25
    done
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
    done
    sleep 0.3
  fi

  # 清除 Next.js 16 可能殘留的 dev lock，避免重啟卡住
  rm -f "$ROOT/.next/dev/lock"
}

port_busy() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

echo "🔄 準備強制重新啟動 ACCSYS（專案目錄：${ROOT}）…"
force_stop_project_processes

if [[ "$DO_STOP" -eq 1 ]]; then
  # 若本機獨立授權中心 (3005) 正在跑也一併關閉
  LIC_PIDS="$(lsof -nP -t -iTCP:3005 -sTCP:LISTEN 2>/dev/null || true)"
  for pid in $LIC_PIDS; do
    lic_cwd="$(proc_cwd "$pid")"
    if [[ "$lic_cwd" == *"ACCSYS_LICENSE"* ]]; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "🐘 停止資料庫容器 accsys-db（資料保留在 volume，不會刪除）…"
    docker compose -f "$ROOT/docker-compose.yml" stop db >/dev/null 2>&1 || true
  fi
  echo "✅ 已完整停止 ACCSYS"
  exit 0
fi

if [[ "$DO_CLEAN" -eq 1 ]]; then
  echo "🗑️  清除 .next 編譯快取…"
  rm -rf "$ROOT/.next"
fi

# 若目標 port 被「非本專案」的外部程式占用，自動往後尋找可用 port 並提示
if port_busy "$PORT"; then
  echo "⚠️  Port $PORT 被其他外部程式占用（非本專案，不強制關閉它）："
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | sed 's/^/   /'
  FOUND=""
  for candidate in $(seq $((PORT + 1)) $((PORT + 20))); do
    if ! port_busy "$candidate"; then FOUND="$candidate"; break; fi
  done
  if [[ -z "$FOUND" ]]; then
    echo "❌ $PORT 之後 20 個 port 都被占用，請用 ./start.sh --port <N> 指定其他 port"
    exit 1
  fi
  echo "   自動改用 port $FOUND"
  PORT="$FOUND"
fi

if [[ "$PORT" != "$DEFAULT_PORT" ]]; then
  export APP_ORIGIN="http://localhost:${PORT}"
fi

# 1) 檢查並啟動 Docker Desktop
if ! command -v docker >/dev/null 2>&1; then
  echo "❌ 找不到 docker 指令。請先安裝並開啟 Docker Desktop，再重跑 ./start.sh。"
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "⏳ Docker 尚未就緒，正在自動啟動 Docker Desktop…"
  open -a Docker 2>/dev/null || true
  for _ in $(seq 1 60); do
    if docker info >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  if ! docker info >/dev/null 2>&1; then
    echo "❌ Docker 仍無法連線。請手動開啟 Docker Desktop 後再試。"
    exit 1
  fi
fi

# 2) 確保本機 .env.local 設定檔齊全
if [[ ! -f "$ROOT/.env.local" ]]; then
  echo "📝 尚未建立 .env.local，從 .env.local.example 初始化…"
  cp "$ROOT/.env.local.example" "$ROOT/.env.local"
  if grep -q '^SESSION_SECRET=replace-with' "$ROOT/.env.local"; then
    SECRET="$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))")"
    sed -i.bak "s|^SESSION_SECRET=.*|SESSION_SECRET=${SECRET}|" "$ROOT/.env.local"
    sed -i.bak "s|^NEXT_PUBLIC_DEV_LOGIN=.*|NEXT_PUBLIC_DEV_LOGIN=false|" "$ROOT/.env.local"
    rm -f "$ROOT/.env.local.bak"
  fi
  echo "   已建立本機開發預設設定"
fi

if ! grep -q '^APP_ORIGIN=' "$ROOT/.env.local"; then
  printf '\n# added by start.sh\nAPP_ORIGIN=http://localhost:%s\n' "$PORT" >> "$ROOT/.env.local"
fi
if ! grep -q '^AUTH_MODE=' "$ROOT/.env.local"; then
  printf 'AUTH_MODE=manual\n' >> "$ROOT/.env.local"
fi

# 3) 確保 node_modules 已安裝
if [[ ! -d "$ROOT/node_modules" ]]; then
  echo "📦 依 package-lock.json 安裝 npm 依賴…"
  npm ci
fi

# 4) 啟動／重啟 PostgreSQL 容器並等待 healthy
DB_STATE="$(docker inspect -f '{{.State.Status}}/{{.State.Health.Status}}' accsys-db 2>/dev/null || true)"
if [[ "$DO_RESTART_DB" -eq 1 && -n "$DB_STATE" ]]; then
  echo "🐘 強制重啟資料庫容器 accsys-db…"
  docker compose -f "$ROOT/docker-compose.yml" restart db
elif [[ "$DB_STATE" == "running/unhealthy" ]]; then
  echo "🩺 偵測到資料庫容器狀態異常，重新啟動 accsys-db…"
  docker restart accsys-db >/dev/null
else
  echo "🐘 確保 Postgres 容器啟動 (accsys-db, 127.0.0.1:15432)…"
  docker compose -f "$ROOT/docker-compose.yml" up -d db
fi

echo "⏳ 等待資料庫健康檢查通過…"
for _ in $(seq 1 40); do
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' accsys-db 2>/dev/null || echo starting)"
  [[ "$STATUS" == "healthy" ]] && break
  sleep 1
done
STATUS="$(docker inspect -f '{{.State.Health.Status}}' accsys-db 2>/dev/null || echo unknown)"
if [[ "$STATUS" != "healthy" ]]; then
  echo "❌ 資料庫未就緒（狀態: ${STATUS}）。請檢查: docker logs accsys-db"
  exit 1
fi
echo "   DB OK"

# 5) 套用資料庫角色、migrations、本機種子與轉換表單定義
PSQL=(docker exec -i accsys-db psql -U accsys -d accsys -v ON_ERROR_STOP=1 -q)
MIGRATOR_URL="postgres://accsys_migrator:${ACCSYS_MIGRATOR_PASSWORD:-accsys_migrator_dev}@127.0.0.1:15432/accsys"

if [[ -z "$("${PSQL[@]}" -Atc "select 1 from pg_roles where rolname = 'accsys_migrator'")" ]]; then
  echo "🔐 建立 accsys_* 資料庫角色…"
  "${PSQL[@]}" -f /accsys/roles.sql
  "${PSQL[@]}" -c "alter role accsys_migrator password '${ACCSYS_MIGRATOR_PASSWORD:-accsys_migrator_dev}'" \
               -c "alter role accsys_app password '${ACCSYS_APP_PASSWORD:-accsys_app_dev}'" \
               -c "alter role accsys_backup password '${ACCSYS_BACKUP_PASSWORD:-accsys_backup_dev}'"
fi

HAS_HISTORY="$("${PSQL[@]}" -Atc "select to_regclass('drizzle.__drizzle_migrations') is not null")"
TABLE_COUNT="$("${PSQL[@]}" -Atc "select count(*) from pg_tables where schemaname = 'public'")"
if [[ "$HAS_HISTORY" != "t" && "$TABLE_COUNT" -gt 0 ]]; then
  echo "🧾 登記既有本機 DB baseline…"
  MIGRATION_DATABASE_URL="$MIGRATOR_URL" npm run -s db:baseline
fi

echo "🧱 套用資料庫 migrations…"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" npm run -s db:migrate
"${PSQL[@]}" -f /accsys/seed-local-dev.sql

echo "🧩 同步轉換表單定義（已存在則自動略過）…"
for batch in 1 2 4 5 6; do
  npm run -s forms:migrate -- --batch "$batch" || echo "⚠️  第 $batch 批轉換表單略過（不影響系統運作）"
done

if [[ "$DO_SEED" -eq 1 ]]; then
  if [[ "$DO_PROD" -eq 1 ]]; then
    echo "❌ --prod 不可與 --seed 併用（示範資料腳本禁止在 production 模式執行）"
    exit 1
  fi
  echo "🌱 匯入示範假資料…"
  npm run seed:demo
fi

# 6) 服務就緒後自動開啟瀏覽器（預設開啟，可用 --no-open 關閉）
if [[ "$DO_OPEN" -eq 1 ]] && command -v open >/dev/null 2>&1; then
  (
    for _ in $(seq 1 180); do
      if curl -fsS -o /dev/null "http://localhost:${PORT}/login" 2>/dev/null; then
        open "http://localhost:${PORT}/login"
        exit 0
      fi
      sleep 1
    done
  ) &
fi

# 7) 啟動 Next.js（正式模式或開發模式）
if [[ "$DO_PROD" -eq 1 ]]; then
  echo "🏗️  執行正式建置（next build）…"
  NEXT_TELEMETRY_DISABLED=1 npm run -s build
  echo "🚀 啟動正式模式 → http://localhost:${PORT}（本機 ALLOW_HTTP_LOCALHOST）"
  export ALLOW_HTTP_LOCALHOST=true
  export APP_ORIGIN="${APP_ORIGIN:-http://localhost:${PORT}}"
  export PORT
  exec npm run -s start -- -H 127.0.0.1 -p "$PORT"
fi

echo ""
echo "✅ 強制重啟完成，啟動 Next.js → http://localhost:${PORT}"
echo "   登入頁:     http://localhost:${PORT}/login"
echo "   簽核工作台: http://localhost:${PORT}/applications"
echo "   工具區:     http://localhost:${PORT}/tools"
echo "   AI 助手:    http://localhost:${PORT}/tools/ai-chat"
echo "   專案助手:   http://localhost:${PORT}/tools/project-assistant"
echo "   停止服務:   ./start.sh --stop"
echo ""

if [[ -z "${NEXT_ALLOW_UPGRADE_PROMPT:-}" ]]; then
  export TERM=dumb
fi

exec npm run dev -- -H 127.0.0.1 -p "$PORT"
