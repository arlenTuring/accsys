#!/usr/bin/env bash
# ACCSYS 一鍵偵測與強制重新開始腳本（零參數直接使用）
#
# 直接執行：
#   ./start.sh
#
# 自動完成流程：
#   1. 自動偵測並強制關閉本專案殘留的 Next.js / Node / 授權中心程序，釋放 Port 3001 並清除 .next 鎖定檔
#   2. 自動偵測 Docker Desktop（未開則自動啟動）並強制重啟／修復 accsys-db 容器（保留資料 volume）
#   3. 自動偵測 .env.local 與 node_modules（缺漏或 lockfile 更新時自動補齊）
#   4. 自動套用資料庫角色、migrations、開發種子與表單定義，重新啟動 Next.js 並開啟瀏覽器
#
# 進階選用參數（平時不需加任何參數）：
#   ./start.sh --clean    額外清空整個 .next 快取資料夾後重開
#   ./start.sh --no-open  重開後不自動彈出瀏覽器視窗
#   ./start.sh --prod     以正式建置模式（next build + next start）強制重開
#   ./start.sh --seed     額外匯入示範假資料
#   ./start.sh --port N   指定其他 port（預設 3001）
#   ./start.sh --stop     強制關閉所有程序與資料庫容器並結束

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

while [[ $# -gt 0 ]]; do
  case "$1" in
    --seed) DO_SEED=1; shift ;;
    --port) PORT="${2:?--port 需要數字}"; shift 2 ;;
    --no-open) DO_OPEN=0; shift ;;
    --prod) DO_PROD=1; shift ;;
    --stop) DO_STOP=1; shift ;;
    --clean) DO_CLEAN=1; shift ;;
    --restart-db|--force|-f) shift ;;
    -h|--help)
      sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "❌ 未知參數: $1（直接執行 ./start.sh 即可，或用 --help 查看說明）"; exit 1 ;;
  esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then
  echo "❌ port 必須是 1024–65535 的數字"
  exit 1
fi

if [[ -f "$ROOT/.nvmrc" ]]; then
  WANT_NODE="$(tr -d '[:space:]' < "$ROOT/.nvmrc")"
  if [[ -d "$HOME/.nvm/versions/node/v${WANT_NODE}/bin" ]]; then
    export PATH="$HOME/.nvm/versions/node/v${WANT_NODE}/bin:$PATH"
  fi
fi
export PATH="/Applications/Docker.app/Contents/Resources/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/LibreOffice.app/Contents/MacOS:/tmp/accsys-bin:$PATH"

proc_cwd() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n1 || true
}

# 保護目前這支腳本本身與其父程序鏈不被誤殺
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

force_kill_list() {
  local pids="$1"
  local pid
  [[ -z "${pids// /}" ]] && return 0
  for pid in $pids; do kill -TERM "$pid" 2>/dev/null || true; done
  for _ in $(seq 1 16); do
    local alive=""
    for pid in $pids; do kill -0 "$pid" 2>/dev/null && alive+="$pid "; done
    [[ -z "$alive" ]] && return 0
    sleep 0.25
  done
  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done
  sleep 0.3
}

detect_and_force_stop() {
  local pids="" pid port_pids lic_pids cmd cwd
  pids="$(find_project_pids | tr '\n' ' ')"

  # 強制偵測目標 PORT (預設 3001) 上的殘留 Node / Next 程序並收回 port
  port_pids="$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  for pid in $port_pids; do
    [[ "$SELF_CHAIN" == *" $pid "* ]] && continue
    cwd="$(proc_cwd "$pid")"
    cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$cwd" == "$ROOT" || "$cwd" == "$ROOT"/* || "$cmd" == *node* || "$cmd" == *next* ]]; then
      [[ " $pids " == *" $pid "* ]] || pids+="$pid "
    fi
  done

  # 同步偵測本機授權中心 (Port 3005) 舊程序並清理，讓系統啟動後自動重掛最新版
  lic_pids="$(lsof -nP -t -iTCP:3005 -sTCP:LISTEN 2>/dev/null || true)"
  for pid in $lic_pids; do
    [[ "$SELF_CHAIN" == *" $pid "* ]] && continue
    cwd="$(proc_cwd "$pid")"
    if [[ "$cwd" == *"ACCSYS_LICENSE"* || "$cwd" == "$ROOT"* ]]; then
      [[ " $pids " == *" $pid "* ]] || pids+="$pid "
    fi
  done

  if [[ -n "${pids// /}" ]]; then
    echo "🧹 偵測到執行中的舊程序 (${pids% })，正在強制終止…"
    force_kill_list "$pids"
  else
    echo "🔍 未偵測到殘留的舊程序"
  fi

  # 清除 Next.js dev lock 與可能損毀的暫存鎖定檔
  rm -f "$ROOT/.next/dev/lock"
  if [[ -d "$ROOT/.next" && ! -f "$ROOT/.next/package.json" && ! -d "$ROOT/.next/dev" && ! -f "$ROOT/.next/BUILD_ID" ]]; then
    echo "🗑️  偵測到不完整的 .next 暫存目錄，自動清理…"
    rm -rf "$ROOT/.next"
  fi
}

port_busy() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

echo "============================================================"
echo "🔄 ACCSYS 自動偵測與強制重新啟動"
echo "   專案根目錄 : ${ROOT}"
echo "============================================================"

detect_and_force_stop

if [[ "$DO_STOP" -eq 1 ]]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "🐘 停止資料庫容器 accsys-db（資料保留在 volume）…"
    docker compose -f "$ROOT/docker-compose.yml" stop db >/dev/null 2>&1 || true
  fi
  echo "✅ 已完整停止 ACCSYS"
  exit 0
fi

if [[ "$DO_CLEAN" -eq 1 ]]; then
  echo "🗑️  清除 .next 編譯快取…"
  rm -rf "$ROOT/.next"
fi

# 若目標 port 被非 Node/Next 的外部系統服務占用，才自動切換 port
if port_busy "$PORT"; then
  echo "⚠️  Port ${PORT} 被外部非 Node 程式占用："
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | sed 's/^/   /'
  FOUND=""
  for candidate in $(seq $((PORT + 1)) $((PORT + 20))); do
    if ! port_busy "$candidate"; then FOUND="$candidate"; break; fi
  done
  if [[ -z "$FOUND" ]]; then
    echo "❌ ${PORT} 之後 20 個 port 都被占用，請確認本機網路埠狀態"
    exit 1
  fi
  echo "   自動切換至 port ${FOUND}"
  PORT="$FOUND"
fi

if [[ "$PORT" != "$DEFAULT_PORT" ]]; then
  export APP_ORIGIN="http://localhost:${PORT}"
fi

# 1) 自動偵測並啟動 Docker Desktop
if ! command -v docker >/dev/null 2>&1; then
  echo "❌ 找不到 docker 指令。請先安裝 Docker Desktop。"
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "⏳ 偵測到 Docker Desktop 尚未執行，正在自動啟動…"
  open -a Docker 2>/dev/null || true
  for _ in $(seq 1 60); do
    docker info >/dev/null 2>&1 && break
    sleep 2
  done
  if ! docker info >/dev/null 2>&1; then
    echo "❌ Docker Desktop 啟動逾時，請確認 Docker Desktop 狀態後再試。"
    exit 1
  fi
fi

# 2) 自動偵測並補齊 .env.local
if [[ ! -f "$ROOT/.env.local" ]]; then
  echo "📝 偵測到缺少 .env.local，自動從範本建立…"
  cp "$ROOT/.env.local.example" "$ROOT/.env.local"
  if grep -q '^SESSION_SECRET=replace-with' "$ROOT/.env.local"; then
    SECRET="$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))")"
    sed -i.bak "s|^SESSION_SECRET=.*|SESSION_SECRET=${SECRET}|" "$ROOT/.env.local"
    sed -i.bak "s|^NEXT_PUBLIC_DEV_LOGIN=.*|NEXT_PUBLIC_DEV_LOGIN=false|" "$ROOT/.env.local"
    rm -f "$ROOT/.env.local.bak"
  fi
fi

if ! grep -q '^APP_ORIGIN=' "$ROOT/.env.local"; then
  printf '\n# added by start.sh\nAPP_ORIGIN=http://localhost:%s\n' "$PORT" >> "$ROOT/.env.local"
fi
if ! grep -q '^AUTH_MODE=' "$ROOT/.env.local"; then
  printf 'AUTH_MODE=manual\n' >> "$ROOT/.env.local"
fi

# 3) 自動偵測 node_modules 是否缺漏或落後 package-lock.json
if [[ ! -d "$ROOT/node_modules" || "$ROOT/package-lock.json" -nt "$ROOT/node_modules/.package-lock.json" ]]; then
  echo "📦 偵測到 npm 依賴尚未同步，自動執行 npm ci…"
  npm ci
fi

# 4) 自動偵測並強制重整 PostgreSQL 容器狀態
DB_STATE="$(docker inspect -f '{{.State.Status}}/{{.State.Health.Status}}' accsys-db 2>/dev/null || true)"
if [[ "$DB_STATE" == running/* ]]; then
  echo "🐘 偵測到 accsys-db 執行中，強制重啟資料庫容器以釋放殘留連線（保留全部資料）…"
  docker compose -f "$ROOT/docker-compose.yml" restart db >/dev/null
else
  echo "🐘 啟動 Postgres 容器 (accsys-db, 127.0.0.1:15432)…"
  docker compose -f "$ROOT/docker-compose.yml" up -d db >/dev/null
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

# 5) 自動偵測並套用角色、migrations、開發種子與轉換表單
PSQL=(docker exec -i accsys-db psql -U accsys -d accsys -v ON_ERROR_STOP=1 -q)
MIGRATOR_URL="postgres://accsys_migrator:${ACCSYS_MIGRATOR_PASSWORD:-accsys_migrator_dev}@127.0.0.1:15432/accsys"

if [[ -z "$("${PSQL[@]}" -Atc "select 1 from pg_roles where rolname = 'accsys_migrator'")" ]]; then
  echo "🔐 自動建立 accsys_* 資料庫角色…"
  "${PSQL[@]}" -f /accsys/roles.sql
  "${PSQL[@]}" -c "alter role accsys_migrator password '${ACCSYS_MIGRATOR_PASSWORD:-accsys_migrator_dev}'" \
               -c "alter role accsys_app password '${ACCSYS_APP_PASSWORD:-accsys_app_dev}'" \
               -c "alter role accsys_backup password '${ACCSYS_BACKUP_PASSWORD:-accsys_backup_dev}'"
fi

HAS_HISTORY="$("${PSQL[@]}" -Atc "select to_regclass('drizzle.__drizzle_migrations') is not null")"
TABLE_COUNT="$("${PSQL[@]}" -Atc "select count(*) from pg_tables where schemaname = 'public'")"
if [[ "$HAS_HISTORY" != "t" && "$TABLE_COUNT" -gt 0 ]]; then
  echo "🧾 自動登記既有本機 DB baseline…"
  MIGRATION_DATABASE_URL="$MIGRATOR_URL" npm run -s db:baseline
fi

echo "🧱 自動檢查並套用資料庫 migrations…"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" npm run -s db:migrate
"${PSQL[@]}" -f /accsys/seed-local-dev.sql

echo "🧩 確認轉換表單定義已就緒…"
for batch in 1 2 4 5 6; do
  npm run -s forms:migrate -- --batch "$batch" >/dev/null 2>&1 || true
done

if [[ "$DO_SEED" -eq 1 ]]; then
  if [[ "$DO_PROD" -eq 1 ]]; then
    echo "❌ --prod 不可與 --seed 併用"
    exit 1
  fi
  echo "🌱 匯入示範假資料…"
  npm run seed:demo
fi

# 6) 服務就緒後自動開啟瀏覽器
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

# 7) 啟動 Next.js
if [[ "$DO_PROD" -eq 1 ]]; then
  echo "🛡️  執行正式模式資安設定檢查（scripts/verify-prod-security-config.ts）…"
  NODE_ENV=production NEXT_PUBLIC_DEV_LOGIN="${NEXT_PUBLIC_DEV_LOGIN:-false}" QA_TEST_LOGIN_ENABLED="${QA_TEST_LOGIN_ENABLED:-false}" \
    npx tsx scripts/verify-prod-security-config.ts --env-file "$ROOT/.env.local" --local-prod
  echo "🏗️  執行正式建置（next build）…"
  NEXT_TELEMETRY_DISABLED=1 npm run -s build
  echo "🚀 啟動正式模式 → http://localhost:${PORT}"
  export NODE_ENV=production
  export NEXT_PUBLIC_DEV_LOGIN="${NEXT_PUBLIC_DEV_LOGIN:-false}"
  export QA_TEST_LOGIN_ENABLED="${QA_TEST_LOGIN_ENABLED:-false}"
  export ALLOW_HTTP_LOCALHOST=true
  export APP_ORIGIN="${APP_ORIGIN:-http://localhost:${PORT}}"
  export PORT
  exec npm run -s start -- -H 127.0.0.1 -p "$PORT"
fi

echo ""
echo "✅ 強制重開準備完成，正在啟動 Next.js → http://localhost:${PORT}"
echo "   登入頁:     http://localhost:${PORT}/login"
echo "   簽核工作台: http://localhost:${PORT}/applications"
echo "   專案助手:   http://localhost:${PORT}/tools/project-assistant"
echo ""

if [[ -z "${NEXT_ALLOW_UPGRADE_PROMPT:-}" ]]; then
  export TERM=dumb
fi

exec npm run dev -- -H 127.0.0.1 -p "$PORT"
