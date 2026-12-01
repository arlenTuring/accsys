#!/usr/bin/env bash
# ACCSYS 一鍵同步腳本（本機程式碼 + PostgreSQL 資料庫 + 附件 → GCP 正式機 accsys.turing-drive.org）
#
# 用法：
#   ./sync.sh               完整同步：同步本機程式碼（含未 commit 修改）+ 本機資料庫與附件 → 重建並重啟 GCP 服務
#   ./sync.sh --code-only   僅同步程式碼、套用 DB migrations 與表單定義（保留 GCP 現有資料庫資料不覆蓋）
#   ./sync.sh --db-only     僅同步本機 PostgreSQL 資料庫與附件至 GCP（不重新建置 Docker 映像，快速更新資料）
#   ./sync.sh --push        同步前先將本機已 commit 的 main 分支推送至遠端 Git (origin/main)
#   ./sync.sh --force-build 強制重新執行 Docker 映像建置（忽略既有映像快取）
#   ./sync.sh -h | --help   顯示用法說明
#
# 可覆寫環境變數：
#   GCP_HOST         預設 arlen@35.229.252.237
#   GCP_SSH_KEY      預設 $HOME/.ssh/google_compute_engine
#   GCP_ADMIN_ACTOR  預設 arlen@turing-drive.com

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
export COPYFILE_DISABLE=1

GCP_HOST="${GCP_HOST:-arlen@35.229.252.237}"
SSH_KEY="${GCP_SSH_KEY:-$HOME/.ssh/google_compute_engine}"
ADMIN_ACTOR="${GCP_ADMIN_ACTOR:-arlen@turing-drive.com}"

DO_CODE_SYNC=1
DO_DB_SYNC=1
DO_GIT_PUSH=0
FORCE_BUILD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --code-only)
      DO_CODE_SYNC=1
      DO_DB_SYNC=0
      shift
      ;;
    --db-only)
      DO_CODE_SYNC=0
      DO_DB_SYNC=1
      shift
      ;;
    --push)
      DO_GIT_PUSH=1
      shift
      ;;
    --force-build)
      FORCE_BUILD=1
      shift
      ;;
    -h|--help)
      sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "❌ 未知參數: $1（請用 ./sync.sh --help 查看用法）"
      exit 1
      ;;
  esac
done

if [[ ! -f "$SSH_KEY" ]]; then
  echo "❌ 找不到 GCP SSH 金鑰：$SSH_KEY"
  echo "   請先執行 gcloud compute ssh 初始化金鑰，或以 GCP_SSH_KEY=/path/to/key ./sync.sh 指定。"
  exit 1
fi

SSH_OPTS=(
  -o BatchMode=yes
  -o ConnectTimeout=20
  -o ServerAliveInterval=30
  -o ServerAliveCountMax=10
  -o StrictHostKeyChecking=accept-new
  -i "$SSH_KEY"
)

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/accsys-gcp-sync.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "============================================================"
echo "🚀 ACCSYS GCP 同步作業啟動"
echo "   專案根目錄 : $ROOT"
echo "   目標主機   : $GCP_HOST (accsys.turing-drive.org)"
echo "   同步程式碼 : $([[ "$DO_CODE_SYNC" -eq 1 ]] && echo '是' || echo '否 (--db-only)')"
echo "   同步資料庫 : $([[ "$DO_DB_SYNC" -eq 1 ]] && echo '是（含自動遠端備份與保留 Google SSO 綁定）' || echo '否 (--code-only，僅套用 migrations)')"
echo "============================================================"

echo "🔍 檢查 GCP VM SSH 連線狀態…"
if ! ssh "${SSH_OPTS[@]}" "$GCP_HOST" "echo ok" >/dev/null; then
  echo "❌ 無法透過 SSH 連線至 ${GCP_HOST}，請確認網路、防火牆或 SSH 金鑰權限。"
  exit 1
fi

# ---------------------------------------------------------------------------
# 步驟 A：本機準備與上傳 Gmail 服務帳戶金鑰（若存在）
# ---------------------------------------------------------------------------
GMAIL_SA_FILE="$ROOT/deploy/secrets/gmail-service-account.json"
if [[ -f "$GMAIL_SA_FILE" ]]; then
  echo "🔑 [0/4] 同步 Gmail Service Account 金鑰至 GCP 永續磁碟 (/srv/accsys/attachments/.email-secrets/)…"
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" \
    "sudo mkdir -p /srv/accsys/attachments/.email-secrets && cat > /tmp/.gmail-sa.json && sudo mv /tmp/.gmail-sa.json /srv/accsys/attachments/.email-secrets/gmail-service-account.json && sudo chown -R 10001:10001 /srv/accsys/attachments/.email-secrets && sudo chmod 700 /srv/accsys/attachments/.email-secrets && sudo chmod 600 /srv/accsys/attachments/.email-secrets/gmail-service-account.json" \
    < "$GMAIL_SA_FILE"
fi

# ---------------------------------------------------------------------------
# 步驟 B：打包並上傳本機程式碼（支援已 push、領先 origin 的本地 commit、以及未 commit 的工作目錄修改）
# ---------------------------------------------------------------------------
IMAGE_TAG=""
if [[ "$DO_CODE_SYNC" -eq 1 ]]; then
  if [[ "$DO_GIT_PUSH" -eq 1 ]]; then
    echo "⬆️  推送本機 main 分支至 origin/main…"
    git -C "$ROOT" push origin main
  fi

  echo "📦 [1/4] 準備本機程式碼差異與版本指紋…"
  LOCAL_HEAD_SHORT="$(git -C "$ROOT" rev-parse --short HEAD)"

  AHEAD_COUNT="$(git -C "$ROOT" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)"
  if [[ "$AHEAD_COUNT" -gt 0 ]]; then
    echo "   偵測到 $AHEAD_COUNT 筆尚未 push 的本機 commit，打包 patch…"
    git -C "$ROOT" format-patch origin/main..HEAD --stdout > "$TMP_DIR/local-patches.mbox"
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.local-patches.mbox" < "$TMP_DIR/local-patches.mbox"
  else
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.local-patches.mbox"
  fi

  # 收集相對於 HEAD 的未 commit 修改檔（含 staged、unstaged 與 untracked 非忽略檔）
  {
    git -C "$ROOT" diff -z --name-only --diff-filter=ACMR HEAD
    git -C "$ROOT" ls-files -z --others --exclude-standard
  } | python3 -c '
import os, sys
raw = sys.stdin.buffer.read().split(b"\0")
seen = set()
out = []
for item in raw:
    if not item:
        continue
    p = item.decode("utf-8", errors="surrogateescape")
    if p not in seen and os.path.lexists(p):
        seen.add(p)
        out.append(item)
sys.stdout.buffer.write(b"\0".join(out) + (b"\0" if out else b""))
' > "$TMP_DIR/upload-files.zlist"

  git -C "$ROOT" diff -z --name-only --diff-filter=D HEAD > "$TMP_DIR/deleted-files.zlist"

  if [[ -s "$TMP_DIR/upload-files.zlist" || -s "$TMP_DIR/deleted-files.zlist" ]]; then
    echo "   偵測到本機工作區有未 commit 的檔案變更，打包同步至 GCP /opt/accsys…"
    if [[ -s "$TMP_DIR/upload-files.zlist" ]]; then
      tar -C "$ROOT" --null -T "$TMP_DIR/upload-files.zlist" -czf "$TMP_DIR/worktree-overlay.tgz"
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.worktree-overlay.tgz" < "$TMP_DIR/worktree-overlay.tgz"
    else
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.worktree-overlay.tgz"
    fi

    if [[ -s "$TMP_DIR/deleted-files.zlist" ]]; then
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.deleted-files.zlist" < "$TMP_DIR/deleted-files.zlist"
    else
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.deleted-files.zlist"
    fi

    WT_HASH="$(
      {
        [[ -f "$TMP_DIR/worktree-overlay.tgz" ]] && shasum -a 256 "$TMP_DIR/worktree-overlay.tgz"
        [[ -s "$TMP_DIR/deleted-files.zlist" ]] && shasum -a 256 "$TMP_DIR/deleted-files.zlist"
      } | shasum -a 256 | cut -c1-8
    )"
    IMAGE_TAG="${LOCAL_HEAD_SHORT}-wt-${WT_HASH}"
  else
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.worktree-overlay.tgz /tmp/.deleted-files.zlist"
    IMAGE_TAG="${LOCAL_HEAD_SHORT}"
  fi
  echo "   目標部署映像標籤：accsys-app:${IMAGE_TAG}"
fi

# ---------------------------------------------------------------------------
# 步驟 C：匯出本機 PostgreSQL 資料庫與附件並上傳至 GCP（當 DO_DB_SYNC=1）
# ---------------------------------------------------------------------------
if [[ "$DO_DB_SYNC" -eq 1 ]]; then
  echo "🐘 [2/4] 匯出本機 PostgreSQL 資料庫 (accsys-db) 與附件…"
  if ! command -v docker >/dev/null 2>&1; then
    echo "❌ 找不到本機 docker 指令，無法匯出本機資料庫。若只需部署程式碼請改用 ./sync.sh --code-only"
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "⏳ 本機 Docker 尚未啟動，正在啟動 Docker Desktop…"
    open -a Docker 2>/dev/null || true
    for _ in $(seq 1 45); do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
  fi

  docker compose -f "$ROOT/docker-compose.yml" up -d db >/dev/null
  for _ in $(seq 1 30); do
    [[ "$(docker inspect -f '{{.State.Health.Status}}' accsys-db 2>/dev/null || echo starting)" == "healthy" ]] && break
    sleep 1
  done
  if [[ "$(docker inspect -f '{{.State.Health.Status}}' accsys-db 2>/dev/null || echo unknown)" != "healthy" ]]; then
    echo "❌ 本機資料庫容器 accsys-db 未就緒，中止同步以保護遠端資料庫。"
    exit 1
  fi

  LOCAL_TABLES="$(docker exec accsys-db psql -U accsys -d accsys -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
  if [[ "${LOCAL_TABLES:-0}" -eq 0 ]]; then
    echo "❌ 本機資料庫 accsys 尚無任何資料表（可能尚未初始化），拒絕覆寫 GCP 資料庫！請先執行 ./start.sh"
    exit 1
  fi

  docker exec accsys-db pg_dump -U accsys -d accsys \
    --format=custom \
    --no-owner \
    --no-privileges \
    --exclude-table-data=public.app_sessions \
    > "$TMP_DIR/local-accsys.dump"

  DUMP_SIZE="$(du -h "$TMP_DIR/local-accsys.dump" | awk '{print $1}')"
  echo "   本機資料庫快照完成（大小：${DUMP_SIZE}，共 ${LOCAL_TABLES} 張 public 資料表），正在上傳至 GCP…"
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.accsys-sync.dump" < "$TMP_DIR/local-accsys.dump"

  # 解析本機附件目錄（預設 ./data/attachments，或讀取 .env.local 的 STORAGE_LOCAL_PATH）
  RAW_ATTACH_PATH=""
  if [[ -f "$ROOT/.env.local" ]]; then
    RAW_ATTACH_PATH="$(grep -E '^STORAGE_LOCAL_PATH=' "$ROOT/.env.local" | tail -n1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
  fi
  RAW_ATTACH_PATH="${RAW_ATTACH_PATH:-./data/attachments}"
  if [[ "$RAW_ATTACH_PATH" = /* ]]; then
    LOCAL_ATTACH_DIR="$RAW_ATTACH_PATH"
  else
    LOCAL_ATTACH_DIR="$ROOT/${RAW_ATTACH_PATH#./}"
  fi

  if [[ -d "$LOCAL_ATTACH_DIR" ]] && [[ -n "$(find "$LOCAL_ATTACH_DIR" -mindepth 1 -maxdepth 2 -not -name '.email-secrets' -print -quit 2>/dev/null)" ]]; then
    echo "📎 打包並上傳本機附件目錄 ($LOCAL_ATTACH_DIR) 至 GCP…"
    tar -C "$LOCAL_ATTACH_DIR" --exclude='.email-secrets' --exclude='.DS_Store' -czf "$TMP_DIR/local-attachments.tgz" .
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.accsys-attachments.tgz" < "$TMP_DIR/local-attachments.tgz"
  else
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.accsys-attachments.tgz"
  fi
else
  echo "⏭️  [2/4] 已指定 --code-only，略過本機資料庫匯出。"
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.accsys-sync.dump /tmp/.accsys-attachments.tgz"
fi

# ---------------------------------------------------------------------------
# 步驟 D：遠端 GCP VM 執行程式碼同步、映像建置、資料庫還原／遷移與服務滾動重啟
# ---------------------------------------------------------------------------
echo "🛠️  [3/4] 在 GCP VM 執行部署與資料庫同步作業…"

ssh "${SSH_OPTS[@]}" "$GCP_HOST" \
  "cat > /tmp/gcp-sync-inner.sh && chmod +x /tmp/gcp-sync-inner.sh && ADMIN_ACTOR='$ADMIN_ACTOR' DO_CODE_SYNC='$DO_CODE_SYNC' DO_DB_SYNC='$DO_DB_SYNC' FORCE_BUILD='$FORCE_BUILD' IMAGE_TAG='$IMAGE_TAG' bash /tmp/gcp-sync-inner.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail

cd /opt/accsys
DC="sudo docker compose -f deploy/compose.prod.yml --env-file /etc/accsys/accsys.env"

# 1) 確保 100GB 資料碟 (/srv/accsys) 承載 Docker 與 Containerd，避免系統碟滿載
sudo apt-get clean || true
sudo journalctl --vacuum-size=50M >/dev/null 2>&1 || true
sudo rm -rf /var/lib/docker.old /tmp/npm-* /tmp/v8-* /root/.npm /root/.cache 2>/dev/null || true

NEEDS_DOCKER_RESTART=0
for dir in docker containerd; do
  if ! [ -L "/var/lib/$dir" ]; then
    NEEDS_DOCKER_RESTART=1
  fi
done

if [ "$NEEDS_DOCKER_RESTART" -eq 1 ]; then
  echo "  -> 將 /var/lib/docker 與 /var/lib/containerd 掛載至 /srv/accsys 資料碟..."
  sudo systemctl stop docker.socket docker containerd || true
  for dir in docker containerd; do
    sudo mkdir -p "/srv/accsys/$dir"
    if [ -d "/var/lib/$dir" ] && ! [ -L "/var/lib/$dir" ]; then
      sudo cp -a "/var/lib/$dir/." "/srv/accsys/$dir/" 2>/dev/null || true
      sudo rm -rf "/var/lib/$dir"
    fi
    sudo ln -sfn "/srv/accsys/$dir" "/var/lib/$dir"
  done
  sudo mkdir -p /etc/docker
  echo '{"data-root":"/srv/accsys/docker","log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json >/dev/null
  sudo systemctl start containerd docker
fi

sudo mkdir -p /etc/systemd/system/docker.service.d /etc/systemd/system/containerd.service.d
printf "[Unit]\nRequiresMountsFor=/srv/accsys\nAfter=local-fs.target\n" | sudo tee /etc/systemd/system/docker.service.d/mounts.conf >/dev/null
printf "[Unit]\nRequiresMountsFor=/srv/accsys\nAfter=local-fs.target\n" | sudo tee /etc/systemd/system/containerd.service.d/mounts.conf >/dev/null
sudo systemctl daemon-reload

sudo mkdir -p /srv/accsys/tmp /srv/accsys/root-docker /srv/accsys/backup /srv/accsys/attachments
sudo chown 10001:10001 /srv/accsys/backup /srv/accsys/attachments
if [ ! -L /root/.docker ]; then
  sudo rm -rf /root/.docker
  sudo ln -s /srv/accsys/root-docker /root/.docker
fi

# 2) 同步程式碼與建置生產環境 Docker 映像
if [ "${DO_CODE_SYNC}" = "1" ]; then
  echo "  -> 同步 /opt/accsys 程式碼至最新狀態..."
  sudo rm -f deploy/nginx/templates/accsys.conf.template.bak
  sudo git clean -fd >/dev/null 2>&1 || true
  sudo GIT_SSH_COMMAND='ssh -i /root/.ssh/accsys_deploy -o StrictHostKeyChecking=accept-new' \
    git fetch origin main
  sudo git checkout -f main
  sudo git reset --hard origin/main

  if [ -s /tmp/.local-patches.mbox ]; then
    echo "  -> 套用本機領先 origin/main 的 commits..."
    sudo git -c user.name="Arlen" -c user.email="arlen@turing-drive.com" am /tmp/.local-patches.mbox
    rm -f /tmp/.local-patches.mbox
  fi

  if [ -s /tmp/.deleted-files.zlist ]; then
    sudo xargs -0 rm -f < /tmp/.deleted-files.zlist
    rm -f /tmp/.deleted-files.zlist
  fi

  if [ -f /tmp/.worktree-overlay.tgz ]; then
    echo "  -> 套用本機工作區未 commit 的最新修改檔案..."
    sudo tar -xzf /tmp/.worktree-overlay.tgz -C /opt/accsys
    rm -f /tmp/.worktree-overlay.tgz
  fi

  # 重新載入更新後的 compose 設定路徑變數
  DC="sudo docker compose -f deploy/compose.prod.yml --env-file /etc/accsys/accsys.env"
  TAG="${IMAGE_TAG:-$(sudo git rev-parse --short HEAD)}"

  sudo docker builder prune -af >/dev/null 2>&1 || true

  if [ "${FORCE_BUILD:-0}" != "1" ] && sudo docker image inspect "accsys-app:$TAG" >/dev/null 2>&1 && sudo docker image inspect "accsys-migrate:$TAG" >/dev/null 2>&1; then
    echo "  -> 映像 accsys-app:$TAG 與 accsys-migrate:$TAG 已存在，直接沿用。"
  else
    echo "  -> 建置正式環境 Docker 映像 (accsys-app:$TAG, accsys-migrate:$TAG)..."
    if ! sudo TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target runner -t "accsys-app:$TAG" .; then
      echo "  -> BuildKit 快取層異常，自動重建 /srv/accsys/docker 快取後重試..."
      sudo systemctl stop docker.socket docker containerd || true
      sudo rm -rf /srv/accsys/docker /srv/accsys/containerd
      sudo mkdir -p /srv/accsys/docker /srv/accsys/containerd
      sudo ln -sfn /srv/accsys/docker /var/lib/docker
      sudo ln -sfn /srv/accsys/containerd /var/lib/containerd
      sudo systemctl start containerd docker
      sudo TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target runner -t "accsys-app:$TAG" .
    fi
    sudo TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target migrator -t "accsys-migrate:$TAG" .
  fi

  echo "$TAG" | sudo tee /srv/accsys/deployed-commit >/dev/null
  sudo sed -i.bak \
    -e "s|^ACCSYS_APP_IMAGE=.*|ACCSYS_APP_IMAGE=accsys-app:$TAG|" \
    -e "s|^ACCSYS_MIGRATE_IMAGE=.*|ACCSYS_MIGRATE_IMAGE=accsys-migrate:$TAG|" \
    /etc/accsys/accsys.env
fi

# 3) 確保 PostgreSQL 容器正常運作
echo "  -> 確認 GCP PostgreSQL 容器健康狀態..."
if ! $DC exec -T db psql --version >/dev/null 2>&1; then
  $DC rm -sf db || true
  PG_IMG="postgres:16.15-alpine3.24@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea"
  NGINX_IMG="nginxinc/nginx-unprivileged:stable-alpine@sha256:56b8272e43a0525f67aed68d1e0794a712d10e3e45a563e118e9a77c817e6f86"
  CLAM_IMG="$(sudo grep '^ACCSYS_CLAMAV_IMAGE=' /etc/accsys/accsys.env | cut -d= -f2-)"
  sudo docker pull "$PG_IMG"
  sudo docker pull "$NGINX_IMG"
  [ -n "$CLAM_IMG" ] && sudo docker pull "$CLAM_IMG"
fi
$DC up -d db
for _ in $(seq 1 30); do
  health="$(sudo docker inspect -f '{{.State.Health.Status}}' $($DC ps -q db) 2>/dev/null || echo starting)"
  [ "$health" = "healthy" ] && break
  sleep 2
done

# 確保資料庫基礎角色存在
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql >/dev/null

# 4) 若啟用資料庫同步：先備份 GCP 現況、保留 Google SSO 綁定、還原本機資料庫與附件
if [ "${DO_DB_SYNC}" = "1" ] && [ -f /tmp/.accsys-sync.dump ]; then
  STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  BACKUP_FILE="/srv/accsys/backup/pre-sync-${STAMP}.dump"
  echo "  -> 同步前自動備份 GCP 現有資料庫至 ${BACKUP_FILE}..."
  $DC exec -T db pg_dump -U postgres -d accsys --format=custom | sudo tee "$BACKUP_FILE" >/dev/null
  sudo chown 10001:10001 "$BACKUP_FILE"
  sudo chmod 0600 "$BACKUP_FILE"
  # 僅保留最近 10 份同步前自動快照，避免佔滿空間
  ls -1dt /srv/accsys/backup/pre-sync-*.dump 2>/dev/null | tail -n +11 | xargs -r sudo rm -f

  # 匯出 GCP 上既有的 Google OAuth 帳號綁定 (employee_identities)，還原後依 email 自動補回避免需要重綁
  rm -f /tmp/.gcp-identities.csv
  if [ "$($DC exec -T db psql -X -U postgres -d accsys -Atc "SELECT to_regclass('public.employee_identities') IS NOT NULL")" = "t" ]; then
    $DC exec -T db psql -X -U postgres -d accsys -c \
      "COPY (SELECT provider, issuer, subject, email FROM public.employee_identities WHERE email IS NOT NULL AND revoked_at IS NULL) TO STDOUT WITH CSV" \
      > /tmp/.gcp-identities.csv || true
  fi

  echo "  -> 暫停 Web App 容器以釋放資料庫連線並載入本機資料庫..."
  $DC stop app >/dev/null 2>&1 || true

  $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 <<'RESET_SQL'
SELECT pg_terminate_backend(pid)
  FROM pg_stat_activity
 WHERE datname = 'accsys' AND pid <> pg_backend_pid();
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
CREATE SCHEMA public AUTHORIZATION accsys_owner;
GRANT ALL ON SCHEMA public TO postgres;
GRANT ALL ON SCHEMA public TO accsys_owner;
RESET_SQL

  $DC exec -T db pg_restore --no-owner --no-privileges --exit-on-error -U postgres -d accsys < /tmp/.accsys-sync.dump
  rm -f /tmp/.accsys-sync.dump

  echo "  -> 套用正式環境角色權限與保護規則 (db/roles.sql)..."
  $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql >/dev/null

  # 補回 GCP 原有的 Google SSO 綁定紀錄（若員工 email 存在且尚未綁定）
  if [ -s /tmp/.gcp-identities.csv ]; then
    echo "  -> 合併保留 GCP 既有 Google SSO 登入綁定..."
    {
      echo "CREATE TEMP TABLE _saved_gcp_identities (provider text, issuer text, subject text, email text);"
      echo "COPY _saved_gcp_identities (provider, issuer, subject, email) FROM STDIN WITH CSV;"
      cat /tmp/.gcp-identities.csv
      echo "\\."
      cat <<'ID_MERGE'
INSERT INTO public.employee_identities (employee_id, provider, issuer, subject, email)
SELECT e.id, s.provider, s.issuer, s.subject, s.email
  FROM _saved_gcp_identities s
  JOIN public.employees e ON lower(e.google_email) = lower(s.email)
ON CONFLICT DO NOTHING;
ID_MERGE
    } | $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 >/dev/null
    rm -f /tmp/.gcp-identities.csv
  fi

  # 同步本機附件檔案（保留 .email-secrets 不被刪除）
  if [ -f /tmp/.accsys-attachments.tgz ]; then
    echo "  -> 同步附件檔案至 /srv/accsys/attachments..."
    sudo tar -xzf /tmp/.accsys-attachments.tgz -C /srv/accsys/attachments
    sudo chown -R 10001:10001 /srv/accsys/attachments
    rm -f /tmp/.accsys-attachments.tgz
  fi
fi

# 5) 執行資料庫 migrations 與權限校準
echo "  -> 套用最新資料庫 migrations..."
if ! $DC run --rm migrate; then
  echo "❌ Migration 執行失敗，以下為最近 PostgreSQL 日誌："
  $DC logs db --tail 40
  exit 1
fi
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql >/dev/null

# 6) 確保系統寄信設定表與 Gmail Service Account 金鑰就緒
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 <<'EMAIL_SQL'
CREATE TABLE IF NOT EXISTS public.system_email_settings (
  code text PRIMARY KEY DEFAULT 'default' NOT NULL,
  config jsonb DEFAULT '{}'::jsonb NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
ALTER TABLE public.system_email_settings OWNER TO accsys_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.system_email_settings TO accsys_app;
EMAIL_SQL

if sudo test -f /srv/accsys/attachments/.email-secrets/gmail-service-account.json; then
  sudo python3 - <<'PY' | $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 >/dev/null
import json
sa = open("/srv/accsys/attachments/.email-secrets/gmail-service-account.json", "r", encoding="utf-8").read()
default_cfg = {
  "enabled": True,
  "provider": "google_service_account",
  "delegatedUser": "turing-drive_mis@turing-drive.com",
  "displayFromEmail": "no-reply@turing-drive.com",
  "displayFromName": "TURING DRIVE ACCSYS 系統通知",
  "testModeOnly": True,
  "allowedTestRecipients": ["arlen@turing-drive.com"],
  "nonAllowedRecipientAction": "block",
  "serviceAccountJson": sa,
  "recentLogs": []
}
payload = json.dumps(default_cfg)
sa_json_str = json.dumps(sa)
print(f"""
INSERT INTO public.system_email_settings (code, config, updated_at)
VALUES ('default', $cfg${payload}$cfg$::jsonb, now())
ON CONFLICT (code) DO UPDATE
SET config = CASE
      WHEN coalesce(public.system_email_settings.config->>'serviceAccountJson', '') = ''
      THEN jsonb_set(public.system_email_settings.config, '{{serviceAccountJson}}', $sa${sa_json_str}$sa$::jsonb, true)
      ELSE public.system_email_settings.config
    END,
    updated_at = now();
""")
PY
fi

# 7) 同步轉換表單定義（自動選取有效的管理員帳號）
if [ "${DO_CODE_SYNC}" = "1" ]; then
  EFFECTIVE_ADMIN="$($DC exec -T db psql -X -U postgres -d accsys -Atc "
    SELECT coalesce(
      (SELECT google_email FROM public.employees WHERE role = 'admin' AND access_enabled = true AND lower(google_email) = lower('${ADMIN_ACTOR}') LIMIT 1),
      (SELECT google_email FROM public.employees WHERE role = 'admin' AND access_enabled = true AND google_email IS NOT NULL ORDER BY created_at LIMIT 1)
    );
  " | tr -d '[:space:]')"

  if [ -n "$EFFECTIVE_ADMIN" ]; then
    echo "  -> 同步並發布轉換表單定義 (batches 1..7, actor: $EFFECTIVE_ADMIN)..."
    for batch in 1 2 3 4 5 6 7; do
      $DC run --rm admin-cli scripts/migrate-forms.ts --batch "$batch" --publish --allow-remote --actor "$EFFECTIVE_ADMIN"
    done
  else
    echo "  -> ⚠️ 資料庫目前尚無啟用中的 admin 帳號，略過表單自動發布。"
  fi
fi

# 8) 滾動啟動更新後的容器並驗證健康度
echo "  -> 啟動／更新 GCP 服務容器 (proxy, app, db, clamav)..."
$DC up -d --remove-orphans

echo "  -> 等待 Web App 容器健康檢查..."
for i in $(seq 1 30); do
  health="$(sudo docker inspect -f '{{.State.Health.Status}}' $($DC ps -q app) 2>/dev/null || echo starting)"
  echo "     app health ($i): $health"
  [ "$health" = "healthy" ] && break
  sleep 3
done

echo "  -> 確認預設公司規章資料已就緒..."
$DC run --rm admin-cli -e '
import { loadSecretFiles } from "./src/lib/secret-files.ts";
import { ensureRegulationsReady, listRegulations } from "./src/lib/regulations/service.ts";
loadSecretFiles();
(async () => {
  await ensureRegulationsReady();
  const rows = await listRegulations({ manage: true });
  console.log("     公司規章筆數:", rows.length);
  process.exit(0);
})();
'

$DC ps
curl -sk --http1.1 --connect-timeout 5 -o /dev/null -w "  -> HTTPS /login 連線檢查: HTTP %{http_code}\n" https://127.0.0.1/login -H "Host: accsys.turing-drive.org"

echo "  -> 驗證 Vertex AI (gemini-4-carbon) 連線..."
$DC exec -T app node -e '
(async () => {
  const tokRes = await fetch("http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: { "Metadata-Flavor": "Google" }
  });
  const { access_token } = await tokRes.json();
  const project = process.env.AI_CHAT_PROJECT_ID || "integral-cell-498905-s0";
  const model = process.env.AI_CHAT_MODEL || "gemini-4-carbon";
  const url = `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${model}:generateContent`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${access_token}`,
      "Content-Type": "application/json",
      "x-goog-user-project": project
    },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "請只回覆OK兩個字" }] }] })
  });
  console.log("     Vertex AI HTTP Status:", r.status);
  if (!r.ok) {
    console.error("     Vertex AI Error:", (await r.text()).slice(0, 300));
    process.exit(1);
  }
})();
'
REMOTE

echo ""
echo "✅ [4/4] GCP 同步全部完成！正式站網址：https://accsys.turing-drive.org/login"
