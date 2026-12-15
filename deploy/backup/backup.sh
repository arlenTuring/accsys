#!/bin/sh
# One logical backup set:
#   - Encrypted (SEC-14 recommended / mandatory when BACKUP_REQUIRE_ENCRYPTION=true):
#       /backup/<UTC stamp>/{accsys.dump.enc, attachments.tar.enc, ENCRYPTION_META, SHA256SUMS}
#     (or .age when BACKUP_AGE_RECIPIENT is configured)
#   - Unencrypted local dev fallback (only when BACKUP_REQUIRE_ENCRYPTION != true and no key is configured):
#       /backup/<UTC stamp>/{accsys.dump, attachments.tar, SHA256SUMS}
#
# Runs inside the one-off `backup` service of deploy/compose.prod.yml
# (see docs/operations/backup-restore.md). Exits non-zero on any failure and
# leaves no half-written set behind.
set -eu
umask 077

keep_days="${BACKUP_KEEP_DAYS:-14}"
case "$keep_days" in '' | *[!0-9]* | 0*) echo "BACKUP_KEEP_DAYS must be a whole number of at least 1" >&2; exit 2 ;; esac

require_enc="${BACKUP_REQUIRE_ENCRYPTION:-true}"
require_offsite="${BACKUP_REQUIRE_OFFSITE:-false}"
enc_key_file="${BACKUP_ENCRYPTION_KEY_FILE:-/run/secrets/backup_encryption_key}"
age_recipient="${BACKUP_AGE_RECIPIENT:-}"

has_key_file="false"
if [ -f "$enc_key_file" ] && [ -s "$enc_key_file" ]; then
  has_key_file="true"
fi

if [ "$require_enc" = "true" ] && [ "$has_key_file" != "true" ] && [ -z "$age_recipient" ]; then
  echo "SEC-14 ERROR: BACKUP_REQUIRE_ENCRYPTION=true requires BACKUP_AGE_RECIPIENT or non-empty $enc_key_file" >&2
  exit 3
fi

if [ "$require_offsite" = "true" ] && [ -z "${BACKUP_OFFSITE_CMD:-}" ] && [ -z "${BACKUP_OFFSITE_TARGET:-}" ]; then
  echo "SEC-14 ERROR: BACKUP_REQUIRE_OFFSITE=true requires BACKUP_OFFSITE_CMD or BACKUP_OFFSITE_TARGET" >&2
  exit 5
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
work="/backup/.partial-$stamp"
dest="/backup/$stamp"
mkdir "$work"
trap 'rm -rf "$work"' EXIT

PGPASSWORD=$(cat /run/secrets/backup_db_password)
export PGPASSWORD

# Database first, attachments second: every file a dumped row points to was
# written before the dump started (stored files are never rewritten).
pg_dump -h db -U accsys_backup -d accsys --format=custom --file="$work/accsys.dump"
pg_restore --list "$work/accsys.dump" > /dev/null
tar -C /data/attachments -cf "$work/attachments.tar" .

# SEC-14: Encrypt backup artifacts at rest before committing directory or syncing offsite.
if [ -n "$age_recipient" ]; then
  if ! command -v age > /dev/null 2>&1; then
    echo "SEC-14 ERROR: BACKUP_AGE_RECIPIENT is set but 'age' binary is not installed" >&2
    exit 4
  fi
  age -r "$age_recipient" -o "$work/accsys.dump.age" "$work/accsys.dump"
  age -r "$age_recipient" -o "$work/attachments.tar.age" "$work/attachments.tar"
  rm -f "$work/accsys.dump" "$work/attachments.tar"
  printf 'algorithm=age-v1\ncreated_at=%s\n' "$stamp" > "$work/ENCRYPTION_META"
  (cd "$work" && sha256sum accsys.dump.age attachments.tar.age ENCRYPTION_META > SHA256SUMS)
elif [ "$has_key_file" = "true" ]; then
  if ! command -v openssl > /dev/null 2>&1; then
    echo "SEC-14 ERROR: encryption key provided ($enc_key_file) but 'openssl' is not installed" >&2
    exit 4
  fi
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -salt \
    -pass "file:$enc_key_file" \
    -in "$work/accsys.dump" -out "$work/accsys.dump.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -salt \
    -pass "file:$enc_key_file" \
    -in "$work/attachments.tar" -out "$work/attachments.tar.enc"
  rm -f "$work/accsys.dump" "$work/attachments.tar"
  printf 'algorithm=openssl-aes-256-cbc-pbkdf2-sha256-iter600000\ncreated_at=%s\n' "$stamp" > "$work/ENCRYPTION_META"
  (cd "$work" && sha256sum accsys.dump.enc attachments.tar.enc ENCRYPTION_META > SHA256SUMS)
else
  (cd "$work" && sha256sum accsys.dump attachments.tar > SHA256SUMS)
fi

mv "$work" "$dest"
trap - EXIT

# SEC-14: Optional offsite replication hook (GCS / S3 / rclone / rsync).
# Exits non-zero if offsite transfer fails so monitoring immediately alerts ops.
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  BACKUP_SET_DIR="$dest" BACKUP_STAMP="$stamp" sh -c "$BACKUP_OFFSITE_CMD"
elif [ -n "${BACKUP_OFFSITE_TARGET:-}" ]; then
  target="${BACKUP_OFFSITE_TARGET%/}/$stamp"
  case "$target" in
    gs://*)
      gcloud storage cp --recursive "$dest" "$target"
      ;;
    s3://*)
      aws s3 cp --recursive "$dest" "$target"
      ;;
    *)
      if command -v rclone > /dev/null 2>&1; then
        rclone copy "$dest" "$target"
      else
        rsync -a "$dest/" "$target/"
      fi
      ;;
  esac
fi

# Local retention only; the off-host copy has its own bucket lifecycle / immutability policy.
find /backup -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime +"$keep_days" -exec rm -rf {} +
# Sets left behind by a killed run (SIGKILL skips the EXIT trap) hold full data.
find /backup -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -mmin +1440 -exec rm -rf {} +
echo "backup ok: $dest"
