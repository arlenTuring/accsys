#!/usr/bin/env bash
# ACCSYS 一鍵全自動同步至 GCP 正式機（零參數一鍵到底：自動 Commit → 自動 Push → 同步程式碼 + 資料庫 + 附件 → GCP 重啟）
#
# 直接執行（不需任何額外指令或參數）：
#   ./sync.sh
#
# 自動完成流程：
#   1. 自動偵測本機 Git 狀態：若有未 commit 的新增／修改／刪除檔案，自動 git add -A 並自動建立 commit
#   2. 自動將最新 commit 推送至 GitHub (origin/main)（若遠端暫時無法連線亦會自動改用 patch 直傳 GCP，不中斷）
#   3. 自動啟動／檢查本機 accsys-db，匯出完整 PostgreSQL 資料庫與本機附件並上傳至 GCP
#   4. 在 GCP VM 自動備份現有資料庫、保留既有 Google SSO 登入綁定、還原最新資料庫與附件、建置映像並滾動重啟服務
#
# 選用參數（平時直接執行 ./sync.sh 即可）：
#   ./sync.sh "自訂訊息"    使用自訂的 commit 訊息執行一鍵同步
#   ./sync.sh --code-only   僅自動 commit/push 並更新 GCP 程式碼與 migrations（不覆蓋 GCP 資料庫資料）
#   ./sync.sh --db-only     僅同步本機資料庫與附件至 GCP（不重新建置 Docker 映像）
#   ./sync.sh --force-build 強制重新建置 Docker 映像（忽略快取）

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
FORCE_BUILD=0
CUSTOM_COMMIT_MSG=""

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
      shift # 預設即自動 commit + push，保留相容旗標
      ;;
    --force-build)
      FORCE_BUILD=1
      shift
      ;;
    -h|--help)
      sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*)
      echo "❌ 未知參數: $1（直接執行 ./sync.sh 即可，或用 --help 查看說明）"
      exit 1
      ;;
    *)
      CUSTOM_COMMIT_MSG="$1"
      shift
      ;;
  esac
done

if [[ ! -f "$SSH_KEY" ]]; then
  echo "❌ 找不到 GCP SSH 金鑰：${SSH_KEY}"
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
echo "🚀 ACCSYS 一鍵全自動同步至 GCP (accsys.turing-drive.org)"
echo "   專案根目錄 : ${ROOT}"
echo "   目標主機   : ${GCP_HOST}"
echo "============================================================"

# ---------------------------------------------------------------------------
# 步驟 1：自動偵測 Git 變更 → 自動 Commit → 自動 Push 至 origin/main
# ---------------------------------------------------------------------------
IMAGE_TAG=""
if [[ "$DO_CODE_SYNC" -eq 1 ]]; then
  echo "📝 [1/5] 自動偵測本機 Git 變更狀態…"
  CHANGED_LINES="$(git -C "$ROOT" status --porcelain)"
  if [[ -n "$CHANGED_LINES" ]]; then
    CHANGED_COUNT="$(printf '%s\n' "$CHANGED_LINES" | wc -l | tr -d ' ')"
    echo "   偵測到 ${CHANGED_COUNT} 個檔案變更，自動執行 git add 與 commit…"
    git -C "$ROOT" add -A
    if ! git -C "$ROOT" diff --cached --quiet; then
      COMMIT_MSG="${CUSTOM_COMMIT_MSG:-chore(sync): auto-sync $(date '+%Y-%m-%d %H:%M:%S') (${CHANGED_COUNT} files)}"
      git -C "$ROOT" \
        -c user.name="$(git config user.name || echo 'Arlen')" \
        -c user.email="$(git config user.email || echo 'arlen@turing-drive.com')" \
        commit -m "$COMMIT_MSG"
    fi
  else
    echo "   本機工作區已是乾淨 commit 狀態，無需額外 commit。"
  fi

  LOCAL_HEAD_SHORT="$(git -C "$ROOT" rev-parse --short HEAD)"
  IMAGE_TAG="$LOCAL_HEAD_SHORT"

  echo "⬆️  [2/5] 自動推送最新 commit (${LOCAL_HEAD_SHORT}) 至遠端 Git (origin/main)…"
  PUSH_OK=0
  if git -C "$ROOT" push origin HEAD:main; then
    PUSH_OK=1
    echo "   已成功推送至 origin/main (${LOCAL_HEAD_SHORT})"
  else
    echo "⚠️  無法直接推送至 origin/main，將自動改以本地 patch 直接傳送至 GCP…"
  fi
else
  echo "⏭️  [1-2/5] 已指定 --db-only，略過 Git commit / push 與程式碼建置。"
fi

echo "🔍 檢查 GCP VM SSH 連線…"
if ! ssh "${SSH_OPTS[@]}" "$GCP_HOST" "echo ok" >/dev/null; then
  echo "❌ 無法透過 SSH 連線至 ${GCP_HOST}，請確認網路、防火牆或 SSH 金鑰權限。"
  exit 1
fi

# 同步本機 ACCSYS_LICENSE 簽發金鑰至正式機（使本機 127.0.0.1:3005 簽發的授權碼可直接套用於 GCP 正式機，且密鑰不進 Git）
if [[ -f "$ROOT/.env.local" ]]; then
  LOCAL_LIC_SECRET="$(grep -E '^ACCSYS_LICENSE_SECRET=' "$ROOT/.env.local" | tail -n1 | cut -d= -f2- | tr -d '"' | tr -d "'" | tr -d '\r\n' || true)"
  if [[ -z "$LOCAL_LIC_SECRET" ]]; then
    LOCAL_LIC_SECRET="$(openssl rand -base64 48 | tr -d '\r\n')"
    printf '\nACCSYS_LICENSE_SECRET=%s\n' "$LOCAL_LIC_SECRET" >> "$ROOT/.env.local"
  fi
  printf '%s' "$LOCAL_LIC_SECRET" | ssh "${SSH_OPTS[@]}" "$GCP_HOST" \
    "sudo install -d -m 0711 /etc/accsys/secrets && sudo install -m 0400 -o 10001 -g 10001 /dev/stdin /etc/accsys/secrets/accsys_license_secret"
fi

# 同步 Gmail Service Account 金鑰（若本機存在）
GMAIL_SA_FILE="$ROOT/deploy/secrets/gmail-service-account.json"
if [[ -f "$GMAIL_SA_FILE" ]]; then
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" \
    "sudo mkdir -p /srv/accsys/attachments/.email-secrets && cat > /tmp/.gmail-sa.json && sudo mv /tmp/.gmail-sa.json /srv/accsys/attachments/.email-secrets/gmail-service-account.json && sudo chown -R 10001:10001 /srv/accsys/attachments/.email-secrets && sudo chmod 700 /srv/accsys/attachments/.email-secrets && sudo chmod 600 /srv/accsys/attachments/.email-secrets/gmail-service-account.json" \
    < "$GMAIL_SA_FILE"
fi

# 若 git push 剛才因網路未能推上 GitHub，自動改走 patch 補齊，確保一鍵不中斷
if [[ "$DO_CODE_SYNC" -eq 1 ]]; then
  if [[ "${PUSH_OK:-0}" -eq 0 ]]; then
    AHEAD_COUNT="$(git -C "$ROOT" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)"
    if [[ "$AHEAD_COUNT" -gt 0 ]]; then
      git -C "$ROOT" format-patch origin/main..HEAD --stdout > "$TMP_DIR/local-patches.mbox"
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.local-patches.mbox" < "$TMP_DIR/local-patches.mbox"
    else
      ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.local-patches.mbox"
    fi
  else
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.local-patches.mbox"
  fi
fi

# ---------------------------------------------------------------------------
# 步驟 3：匯出本機 PostgreSQL 資料庫與附件並上傳至 GCP
# ---------------------------------------------------------------------------
if [[ "$DO_DB_SYNC" -eq 1 ]]; then
  echo "🐘 [3/5] 自動檢查並匯出本機 PostgreSQL 資料庫 (accsys-db) 與附件…"
  if ! command -v docker >/dev/null 2>&1; then
    echo "❌ 找不到本機 docker 指令，無法匯出本機資料庫。"
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "⏳ 本機 Docker Desktop 尚未執行，正在自動啟動…"
    open -a Docker 2>/dev/null || true
    for _ in $(seq 1 60); do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
    if ! docker info >/dev/null 2>&1; then
      echo "❌ 本機 Docker Desktop 無法啟動，中止同步。"
      exit 1
    fi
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
    echo "❌ 本機資料庫 accsys 尚無任何資料表，拒絕覆寫 GCP 資料庫！請先執行 ./start.sh"
    exit 1
  fi

  docker exec accsys-db pg_dump -U accsys -d accsys \
    --format=custom \
    --no-owner \
    --no-privileges \
    --exclude-table-data=public.app_sessions \
    > "$TMP_DIR/local-accsys.dump"

  DUMP_SIZE="$(du -h "$TMP_DIR/local-accsys.dump" | awk '{print $1}')"
  echo "   本機資料庫匯出完成（大小：${DUMP_SIZE}，共 ${LOCAL_TABLES} 張資料表），正在上傳至 GCP…"
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.accsys-sync.dump" < "$TMP_DIR/local-accsys.dump"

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
    echo "📎 打包並上傳本機附件目錄 (${LOCAL_ATTACH_DIR}) 至 GCP…"
    tar -C "$LOCAL_ATTACH_DIR" --exclude='.email-secrets' --exclude='.DS_Store' -czf "$TMP_DIR/local-attachments.tgz" .
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/.accsys-attachments.tgz" < "$TMP_DIR/local-attachments.tgz"
  else
    ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.accsys-attachments.tgz"
  fi
else
  echo "⏭️  [3/5] 已指定 --code-only，略過本機資料庫匯出。"
  ssh "${SSH_OPTS[@]}" "$GCP_HOST" "rm -f /tmp/.accsys-sync.dump /tmp/.accsys-attachments.tgz"
fi

# ---------------------------------------------------------------------------
# 步驟 4：上傳遠端執行腳本並以 root 權限在 GCP VM 一鍵完成更新、還原與啟動
# ---------------------------------------------------------------------------
echo "🛠️  [4/5] 在 GCP VM 執行程式碼部署、資料庫同步與容器滾動重啟…"

cat > "$TMP_DIR/gcp-sync-inner.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail

# -P：/opt/accsys 是捷徑，systemd 排程用的是實際路徑；路徑不同時 Compose 會判定設定有變而重建資料庫容器。
cd -P /opt/accsys
DC="docker compose -f deploy/compose.prod.yml --env-file /etc/accsys/accsys.env"

# 1) 確保 100GB 資料碟 (/srv/accsys) 承載 Docker / Containerd / 備份 / 附件
apt-get clean || true
journalctl --vacuum-size=50M >/dev/null 2>&1 || true
rm -rf /var/lib/docker.old /tmp/npm-* /tmp/v8-* /root/.npm /root/.cache 2>/dev/null || true

NEEDS_DOCKER_RESTART=0
for dir in docker containerd; do
  if ! [ -L "/var/lib/$dir" ]; then
    NEEDS_DOCKER_RESTART=1
  fi
done

if [ "$NEEDS_DOCKER_RESTART" -eq 1 ]; then
  echo "  -> 將 /var/lib/docker 與 /var/lib/containerd 掛載至 /srv/accsys 資料碟..."
  systemctl stop docker.socket docker containerd || true
  for dir in docker containerd; do
    mkdir -p "/srv/accsys/$dir"
    if [ -d "/var/lib/$dir" ] && ! [ -L "/var/lib/$dir" ]; then
      cp -a "/var/lib/$dir/." "/srv/accsys/$dir/" 2>/dev/null || true
      rm -rf "/var/lib/$dir"
    fi
    ln -sfn "/srv/accsys/$dir" "/var/lib/$dir"
  done
  mkdir -p /etc/docker
  echo '{"data-root":"/srv/accsys/docker","log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' > /etc/docker/daemon.json
  systemctl start containerd docker
fi

mkdir -p /etc/systemd/system/docker.service.d /etc/systemd/system/containerd.service.d
printf "[Unit]\nRequiresMountsFor=/srv/accsys\nAfter=local-fs.target\n" > /etc/systemd/system/docker.service.d/mounts.conf
printf "[Unit]\nRequiresMountsFor=/srv/accsys\nAfter=local-fs.target\n" > /etc/systemd/system/containerd.service.d/mounts.conf
systemctl daemon-reload

OFFSITE_DIR="$(grep -E '^ACCSYS_OFFSITE_BACKUP_DIR=' /etc/accsys/accsys.env 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
OFFSITE_DIR="${OFFSITE_DIR:-/srv/accsys/offsite-backup}"
mkdir -p /srv/accsys/tmp /srv/accsys/root-docker /srv/accsys/backup "$OFFSITE_DIR" /srv/accsys/attachments
chown 10001:10001 /srv/accsys/backup "$OFFSITE_DIR" /srv/accsys/attachments
chmod 0700 /srv/accsys/backup "$OFFSITE_DIR" /srv/accsys/attachments
if [ ! -L /root/.docker ]; then
  rm -rf /root/.docker
  ln -s /srv/accsys/root-docker /root/.docker
fi

# 確保 compose.prod.yml 所需的獨立簽章與加密機密檔皆已建立（僅補齊缺漏，絕不覆寫既有金鑰）
SECRETS_DIR="$(grep -E '^ACCSYS_SECRETS_DIR=' /etc/accsys/accsys.env 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
SECRETS_DIR="${SECRETS_DIR:-/etc/accsys/secrets}"
install -d -m 0711 "$SECRETS_DIR"
for sec in session_secret accsys_license_secret email_approval_secret cad_share_secret credential_encryption_key; do
  sec_path="${SECRETS_DIR}/${sec}"
  if [ ! -s "$sec_path" ]; then
    echo "  -> 自動初始化缺少的正式機機密檔: ${sec_path}"
    openssl rand -base64 48 | tr -d '\n' | install -m 0400 -o 10001 -g 10001 /dev/stdin "$sec_path"
  fi
done

APP_STOPPED_FOR_SYNC=0
recover_app_on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$APP_STOPPED_FOR_SYNC" -eq 1 ]; then
    echo "⚠️  同步途中發生錯誤 (exit ${rc})，自動嘗試恢復啟動 app 容器以避免網站 502 中斷..." >&2
    $DC up -d app || true
  fi
}
trap recover_app_on_exit EXIT

# 2) 拉取最新 Git 程式碼並建置 Docker 映像
if [ "${DO_CODE_SYNC}" = "1" ]; then
  echo "  -> 拉取最新 Git main 程式碼至 /opt/accsys..."
  rm -f deploy/nginx/templates/accsys.conf.template.bak
  git clean -fd >/dev/null 2>&1 || true
  GIT_SSH_COMMAND='ssh -i /root/.ssh/accsys_deploy -o StrictHostKeyChecking=accept-new' \
    git fetch origin main
  git checkout -f main
  git reset --hard origin/main

  if [ -s /tmp/.local-patches.mbox ]; then
    echo "  -> 套用本地補丁 commits..."
    git -c user.name="Arlen" -c user.email="arlen@turing-drive.com" am /tmp/.local-patches.mbox
    rm -f /tmp/.local-patches.mbox
  fi

  DC="docker compose -f deploy/compose.prod.yml --env-file /etc/accsys/accsys.env"
  TAG="$(git rev-parse --short HEAD)"
  echo "  -> 目前 GCP 程式碼版本: ${TAG}"

  if [ "${FORCE_BUILD:-0}" != "1" ] && docker image inspect "accsys-app:$TAG" >/dev/null 2>&1 && docker image inspect "accsys-migrate:$TAG" >/dev/null 2>&1 && docker image inspect "accsys-backup:$TAG" >/dev/null 2>&1; then
    echo "  -> Docker 映像 accsys-app:${TAG}、accsys-migrate:${TAG} 與 accsys-backup:${TAG} 已就緒，跳過重複建置。"
  else
    echo "  -> 建置正式環境 Docker 映像 (accsys-app:${TAG}, accsys-migrate:${TAG}, accsys-backup:${TAG})..."
    if ! TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target runner -t "accsys-app:$TAG" .; then
      echo "  -> BuildKit 快取層異常，自動清理並重試建置..."
      systemctl stop docker.socket docker containerd || true
      rm -rf /srv/accsys/docker /srv/accsys/containerd
      mkdir -p /srv/accsys/docker /srv/accsys/containerd
      ln -sfn /srv/accsys/docker /var/lib/docker
      ln -sfn /srv/accsys/containerd /var/lib/containerd
      systemctl start containerd docker
      TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target runner -t "accsys-app:$TAG" .
    fi
    TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull --target migrator -t "accsys-migrate:$TAG" .
    TMPDIR=/srv/accsys/tmp DOCKER_CONFIG=/srv/accsys/root-docker docker build --pull -t "accsys-backup:$TAG" deploy/backup
  fi

  echo "$TAG" > /srv/accsys/deployed-commit
  sed -i.bak \
    -e "s|^ACCSYS_APP_IMAGE=.*|ACCSYS_APP_IMAGE=accsys-app:$TAG|" \
    -e "s|^ACCSYS_MIGRATE_IMAGE=.*|ACCSYS_MIGRATE_IMAGE=accsys-migrate:$TAG|" \
    /etc/accsys/accsys.env
  if grep -q '^ACCSYS_BACKUP_IMAGE=' /etc/accsys/accsys.env; then
    sed -i.bak -e "s|^ACCSYS_BACKUP_IMAGE=.*|ACCSYS_BACKUP_IMAGE=accsys-backup:$TAG|" /etc/accsys/accsys.env
  else
    echo "ACCSYS_BACKUP_IMAGE=accsys-backup:$TAG" >> /etc/accsys/accsys.env
  fi

  # SEC-13: 當正式站 APP_ORIGIN 已啟用 https:// 時，自動將舊版遺留的 ENABLE_HSTS=false 升級為 ENABLE_HSTS=true
  if grep -q '^APP_ORIGIN=https://' /etc/accsys/accsys.env 2>/dev/null; then
    grep -q '^ENABLE_HSTS=' /etc/accsys/accsys.env || echo 'ENABLE_HSTS=true' >> /etc/accsys/accsys.env
    sed -i.bak -e 's|^ENABLE_HSTS=.*|ENABLE_HSTS=true|' /etc/accsys/accsys.env
  fi

  # R-05: 確保正式環境啟用備份加密 (age 公鑰) 與異地備份目錄
  grep -q '^BACKUP_REQUIRE_ENCRYPTION=' /etc/accsys/accsys.env || echo 'BACKUP_REQUIRE_ENCRYPTION=true' >> /etc/accsys/accsys.env
  sed -i.bak -e 's|^BACKUP_REQUIRE_ENCRYPTION=.*|BACKUP_REQUIRE_ENCRYPTION=true|' /etc/accsys/accsys.env
  grep -q '^BACKUP_REQUIRE_OFFSITE=' /etc/accsys/accsys.env || echo 'BACKUP_REQUIRE_OFFSITE=true' >> /etc/accsys/accsys.env
  grep -q '^BACKUP_OFFSITE_TARGET=' /etc/accsys/accsys.env || echo 'BACKUP_OFFSITE_TARGET=/offsite-backup' >> /etc/accsys/accsys.env
  if ! grep -q '^BACKUP_AGE_RECIPIENT=age1' /etc/accsys/accsys.env; then
    echo "  -> 初始化正式環境備份加密 age 金鑰對（公鑰寫入 accsys.env，私鑰保存於 /root/accsys-backup-age-key.txt 0400 請離線備份）..."
    docker run --rm "accsys-backup:$TAG" age-keygen > /root/accsys-backup-age-key.txt
    chmod 0400 /root/accsys-backup-age-key.txt
    AGE_PUB="$(grep -E '^# public key: age1' /root/accsys-backup-age-key.txt | sed 's/^# public key: //')"
    sed -i.bak -e '/^BACKUP_AGE_RECIPIENT=/d' /etc/accsys/accsys.env
    echo "BACKUP_AGE_RECIPIENT=${AGE_PUB}" >> /etc/accsys/accsys.env
  fi
fi

# 3) 確保 PostgreSQL 容器健康運作
echo "  -> 確認 GCP PostgreSQL 容器健康狀態..."
if ! $DC exec -T db psql --version >/dev/null 2>&1; then
  $DC rm -sf db || true
  PG_IMG="postgres:16.15-alpine3.24@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea"
  NGINX_IMG="nginxinc/nginx-unprivileged:stable-alpine@sha256:56b8272e43a0525f67aed68d1e0794a712d10e3e45a563e118e9a77c817e6f86"
  CLAM_IMG="$(grep '^ACCSYS_CLAMAV_IMAGE=' /etc/accsys/accsys.env | cut -d= -f2- || true)"
  docker pull "$PG_IMG"
  docker pull "$NGINX_IMG"
  [ -n "$CLAM_IMG" ] && docker pull "$CLAM_IMG"
fi
$DC up -d db
for _ in $(seq 1 30); do
  health="$(docker inspect -f '{{.State.Health.Status}}' $($DC ps -q db) 2>/dev/null || echo starting)"
  [ "$health" = "healthy" ] && break
  sleep 2
done

# 確保 public schema 與基礎資料庫角色存在
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA IF NOT EXISTS public;' -f /accsys/roles.sql >/dev/null

# 4) 同步本機資料庫與附件（先備份遠端現況、保留 Google SSO 綁定、再還原本機快照）
if [ "${DO_DB_SYNC}" = "1" ] && [ -f /tmp/.accsys-sync.dump ]; then
  STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  BACKUP_FILE="/srv/accsys/backup/pre-sync-${STAMP}.dump"
  echo "  -> 同步前自動備份 GCP 現有資料庫至 ${BACKUP_FILE}..."
  $DC exec -T db pg_dump -U postgres -d accsys --format=custom > "$BACKUP_FILE"
  chown 10001:10001 "$BACKUP_FILE"
  chmod 0600 "$BACKUP_FILE"
  # 僅保留最近 10 份同步前自動快照（root 權限執行，避免 0700 目錄權限錯誤）
  find /srv/accsys/backup -maxdepth 1 -type f -name 'pre-sync-*.dump' | sort -r | tail -n +11 | xargs -r rm -f || true

  # 匯出 GCP 上既有的有效 Google OAuth 綁定 (employee_identities)；若前次還原中斷則保留既有暫存檔不清除
  if [ "$($DC exec -T db psql -X -U postgres -d accsys -Atc "SELECT to_regclass('public.employee_identities') IS NOT NULL")" = "t" ]; then
    $DC exec -T db psql -X -U postgres -d accsys -c \
      "COPY (SELECT provider, issuer, subject, email FROM public.employee_identities WHERE email IS NOT NULL AND revoked_at IS NULL) TO STDOUT WITH CSV" \
      > /tmp/.gcp-identities.csv || true
  fi

  echo "  -> 暫停 Web App 容器並將本機資料庫完整寫入 GCP PostgreSQL..."
  APP_STOPPED_FOR_SYNC=1
  $DC stop app >/dev/null 2>&1 || true

  $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 <<'RESET_SQL'
SELECT pg_terminate_backend(pid)
  FROM pg_stat_activity
 WHERE datname = 'accsys' AND pid <> pg_backend_pid();
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO postgres;
GRANT ALL ON SCHEMA public TO PUBLIC;
RESET_SQL

  $DC exec -T db pg_restore --no-owner --no-privileges --exit-on-error -U postgres -d accsys < /tmp/.accsys-sync.dump
  rm -f /tmp/.accsys-sync.dump

  echo "  -> 套用正式環境角色權限與保護規則 (db/roles.sql)..."
  $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql >/dev/null

  # 補回 GCP 原有的 Google SSO 登入綁定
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
    echo "  -> 同步本機附件檔案至 /srv/accsys/attachments..."
    tar -xzf /tmp/.accsys-attachments.tgz -C /srv/accsys/attachments
    chown -R 10001:10001 /srv/accsys/attachments
    rm -f /tmp/.accsys-attachments.tgz
  fi
fi

# 5) 套用最新資料庫 migrations 與角色權限
echo "  -> 套用最新資料庫 migrations..."
if ! $DC run --rm migrate; then
  echo "❌ Migration 執行失敗，以下為最近 PostgreSQL 日誌："
  $DC logs db --tail 40
  exit 1
fi
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql >/dev/null

# 6) 確保系統寄信設定與 Gmail Service Account 金鑰就緒
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 <<'EMAIL_SQL'
CREATE TABLE IF NOT EXISTS public.system_email_settings (
  code text PRIMARY KEY DEFAULT 'default' NOT NULL,
  config jsonb DEFAULT '{}'::jsonb NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
ALTER TABLE public.system_email_settings OWNER TO accsys_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.system_email_settings TO accsys_app;
EMAIL_SQL

if test -f /srv/accsys/attachments/.email-secrets/gmail-service-account.json; then
  python3 - <<'PY' | $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 >/dev/null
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

# 7) 同步並發布轉換表單定義
if [ "${DO_CODE_SYNC}" = "1" ]; then
  EFFECTIVE_ADMIN="$($DC exec -T db psql -X -U postgres -d accsys -Atc "
    SELECT coalesce(
      (SELECT google_email FROM public.employees WHERE role = 'admin' AND access_enabled = true AND lower(google_email) = lower('${ADMIN_ACTOR}') LIMIT 1),
      (SELECT google_email FROM public.employees WHERE role = 'admin' AND access_enabled = true AND google_email IS NOT NULL ORDER BY created_at LIMIT 1)
    );
  " | tr -d '[:space:]')"

  if [ -n "$EFFECTIVE_ADMIN" ]; then
    echo "  -> 同步並發布轉換表單定義 (batches 1..7, actor: ${EFFECTIVE_ADMIN})..."
    for batch in 1 2 3 4 5 6 7; do
      $DC run --rm admin-cli scripts/migrate-forms.ts --batch "$batch" --publish --allow-remote --actor "$EFFECTIVE_ADMIN"
    done
  fi
fi

# 7b) R-06 & R-05: 確保資料庫內所有 OAuth / Gmail / WebPush 金鑰皆以獨立 CREDENTIAL_ENCRYPTION_KEY 加密（自動無損升級舊密文），且備份目錄不留存未加密 .dump
$DC run --rm -e CREDENTIAL_ENCRYPTION_KEY_PREVIOUS="$(cat "${SECRETS_DIR}/session_secret")" \
  admin-cli scripts/rotate-credential-encryption.ts --reencrypt-db >/dev/null 2>&1 || true
rm -f /srv/accsys/attachments/.email-secrets/gmail-service-account.json 2>/dev/null || true

AGE_RECIPIENT="$(grep -E '^BACKUP_AGE_RECIPIENT=age1' /etc/accsys/accsys.env | tail -n1 | cut -d= -f2- || true)"
BACKUP_IMG="$(grep -E '^ACCSYS_BACKUP_IMAGE=' /etc/accsys/accsys.env | tail -n1 | cut -d= -f2- || true)"
if [ -n "$AGE_RECIPIENT" ] && [ -n "$BACKUP_IMG" ] && docker image inspect "$BACKUP_IMG" >/dev/null 2>&1; then
  for plain_dump in /srv/accsys/backup/*.dump; do
    [ -f "$plain_dump" ] || continue
    docker run --rm -v /srv/accsys/backup:/backup "$BACKUP_IMG" \
      age -r "$AGE_RECIPIENT" -o "/backup/$(basename "$plain_dump").age" "/backup/$(basename "$plain_dump")"
    chown 10001:10001 "${plain_dump}.age"
    chmod 0600 "${plain_dump}.age"
    rm -f "$plain_dump"
  done
fi

# 7c) R-02 & R-03: 若正式機仍殘留舊版 QA_TEST_LOGIN_ALLOWED_IPS=*，自動收斂為既有授權測試來源 IP 清單與 14 天到期日，避免部署中斷且符合 R-02
if grep -qE '^QA_TEST_LOGIN_ENABLED=(true|1|yes)$' /etc/accsys/accsys.env 2>/dev/null; then
  CUR_QA_IPS="$(grep -E '^QA_TEST_LOGIN_ALLOWED_IPS=' /etc/accsys/accsys.env | tail -n1 | cut -d= -f2- | tr -d '[:space:]' || true)"
  if [ "$CUR_QA_IPS" = "*" ] || [ -z "$CUR_QA_IPS" ]; then
    RAW_SSH_CLIENT="${SSH_CLIENT:-}"
    DEPLOYER_IP="${RAW_SSH_CLIENT%% *}"
    HIST_IPS="$($DC exec -T db psql -X -U postgres -d accsys -Atc "
      SELECT string_agg(DISTINCT ip, ',')
      FROM (
        SELECT trim(details->>'ip') AS ip
        FROM public.audit_events
        WHERE action = 'auth.qa_test_login'
          AND details->>'ip' ~ '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
      ) s
      WHERE ip IS NOT NULL AND ip <> '';
    " 2>/dev/null | tr -d '[:space:]' || true)"
    MERGED_IPS="$(printf '%s,%s' "$DEPLOYER_IP" "$HIST_IPS" | tr ',' '\n' | grep -E '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' | sort -u | paste -sd ',' - || true)"
    if [ -n "$MERGED_IPS" ]; then
      echo "  -> R-02: 將 QA_TEST_LOGIN_ALLOWED_IPS 由 * 收斂為明確授權測試 IP 白名單 (${MERGED_IPS})..."
      sed -i.bak -e '/^QA_TEST_LOGIN_ALLOWED_IPS=/d' /etc/accsys/accsys.env
      echo "QA_TEST_LOGIN_ALLOWED_IPS=${MERGED_IPS}" >> /etc/accsys/accsys.env
    else
      echo "  -> R-02: 查無有效明確 IP，自動關閉 QA_TEST_LOGIN_ENABLED=false..."
      sed -i.bak -e 's|^QA_TEST_LOGIN_ENABLED=.*|QA_TEST_LOGIN_ENABLED=false|' /etc/accsys/accsys.env
    fi
  fi
  if ! grep -qE '^QA_TEST_LOGIN_EXPIRES_AT=20' /etc/accsys/accsys.env; then
    EXP_ISO="$(date -u -d '+14 days' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"
    sed -i.bak -e '/^QA_TEST_LOGIN_EXPIRES_AT=/d' /etc/accsys/accsys.env
    echo "QA_TEST_LOGIN_EXPIRES_AT=${EXP_ISO}" >> /etc/accsys/accsys.env
  fi
fi

# 7d) R-03: 正式環境資安設定強制把關（失敗立即中止部署）
echo "  -> 執行正式環境資安設定檢查 (scripts/verify-prod-security-config.ts)..."
$DC run --rm admin-cli scripts/verify-prod-security-config.ts

# 7e) R-05: 若異地備份目錄尚無加密備份組，立即執行一次正式加密備份與異地同步
if [ -z "$(find "$OFFSITE_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -print -quit 2>/dev/null)" ]; then
  echo "  -> 執行正式環境首次 age 加密備份與異地同步..."
  $DC run --rm backup
fi

# 8) 啟動容器並驗證服務健康度與 Vertex AI
echo "  -> 啟動／更新 GCP 服務容器 (proxy, app, db, clamav)..."
$DC up -d --remove-orphans
APP_STOPPED_FOR_SYNC=0

echo "  -> 等待 Web App 容器通過健康檢查..."
for i in $(seq 1 30); do
  health="$(docker inspect -f '{{.State.Health.Status}}' $($DC ps -q app) 2>/dev/null || echo starting)"
  echo "     app health (${i}): ${health}"
  [ "$health" = "healthy" ] && break
  sleep 3
done
$DC restart proxy >/dev/null 2>&1 || true
sleep 1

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

ssh "${SSH_OPTS[@]}" "$GCP_HOST" "cat > /tmp/gcp-sync-inner.sh && chmod 0700 /tmp/gcp-sync-inner.sh" < "$TMP_DIR/gcp-sync-inner.sh"
ssh "${SSH_OPTS[@]}" "$GCP_HOST" \
  "sudo env SSH_CLIENT=\"\${SSH_CLIENT:-}\" ADMIN_ACTOR='$ADMIN_ACTOR' DO_CODE_SYNC='$DO_CODE_SYNC' DO_DB_SYNC='$DO_DB_SYNC' FORCE_BUILD='$FORCE_BUILD' IMAGE_TAG='$IMAGE_TAG' bash /tmp/gcp-sync-inner.sh </dev/null && rm -f /tmp/gcp-sync-inner.sh"

echo ""
echo "✅ [5/5] 一鍵同步全部完成！正式站網址：https://accsys.turing-drive.org/login"
