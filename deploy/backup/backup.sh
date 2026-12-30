#!/bin/sh
# Two parts, small enough to keep every day:
#   /backup/<UTC stamp>/{accsys.dump<ext>, ENCRYPTION_META, SHA256SUMS}   one per run, kept BACKUP_KEEP_DAYS
#   /backup/attachments/<path><ext>   one copy of each attachment; a run only adds the new ones.
#     A file deleted in ACCSYS stays here for BACKUP_KEEP_DAYS, like the dumps that refer to it.
# <ext> is .age (BACKUP_AGE_RECIPIENT), .enc (key file), or empty: unencrypted, only for local
# development with BACKUP_REQUIRE_ENCRYPTION not true (SEC-14).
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

if [ -n "$age_recipient" ]; then
  if ! command -v age > /dev/null 2>&1; then
    echo "SEC-14 ERROR: BACKUP_AGE_RECIPIENT is set but 'age' binary is not installed" >&2
    exit 4
  fi
  ext=.age
  algorithm=age-v1
elif [ "$has_key_file" = "true" ]; then
  if ! command -v openssl > /dev/null 2>&1; then
    echo "SEC-14 ERROR: encryption key provided ($enc_key_file) but 'openssl' is not installed" >&2
    exit 4
  fi
  ext=.enc
  algorithm=openssl-aes-256-cbc-pbkdf2-sha256-iter600000
else
  ext=
  algorithm=none
fi

# protect <source> <destination>
protect() {
  case "$ext" in
    .age) age -r "$age_recipient" -o "$2" "$1" ;;
    .enc)
      openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -salt \
        -pass "file:$enc_key_file" -in "$1" -out "$2"
      ;;
    *) cp "$1" "$2" ;;
  esac
}

# Backups must never fill a disk the system itself runs on.
need_room() {
  if [ "$(df -Pk "$1" | awk 'NR == 2 { print $4 }')" -lt 2097152 ]; then
    echo "backup stopped: less than 2 GB free for $1" >&2
    exit 6
  fi
}
need_room /backup

# Database first, attachments second: every file a dumped row points to was
# written before the dump started (stored files are never rewritten).
pg_dump -h db -U accsys_backup -d accsys --format=custom --file="$work/plain"
pg_restore --list "$work/plain" > /dev/null
protect "$work/plain" "$work/accsys.dump$ext"
rm -f "$work/plain"
printf 'algorithm=%s\ncreated_at=%s\n' "$algorithm" "$stamp" > "$work/ENCRYPTION_META"
(cd "$work" && sha256sum "accsys.dump$ext" ENCRYPTION_META > SHA256SUMS)

store=/backup/attachments
list="$work/files"
mkdir -p "$store"
(cd /data/attachments && find . -type f) > "$list"
if [ ! -s "$list" ] && [ -n "$(find "$store" -type f | head -n 1)" ]; then
  echo "backup stopped: the attachments folder is empty but earlier copies exist" >&2
  exit 7
fi
added=0
while IFS= read -r file; do
  source="/data/attachments/$file"
  copy="$store/$file$ext"
  # Newer than its copy: the file was still being written during the last run.
  if [ -f "$copy" ] && [ ! "$source" -nt "$copy" ]; then
    touch "$copy" # still in use; retention below goes by this time
    continue
  fi
  mkdir -p "${copy%/*}"
  if protect "$source" "$copy.partial"; then
    mv "$copy.partial" "$copy"
    added=$((added + 1))
  else
    rm -f "$copy.partial"
    [ ! -e "$source" ] || exit 8 # removed by the app in the meantime is fine
  fi
done < "$list"
rm -f "$list"

mv "$work" "$dest"
trap - EXIT

prune() {
  find "$1" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime +"$keep_days" -exec rm -rf {} +
  find "$1/attachments" -type f -mtime +"$keep_days" -exec rm -f {} +
}

# SEC-14: second copy (GCS / S3 / rclone / rsync / another disk).
# Exits non-zero if the transfer fails so monitoring immediately alerts ops.
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  BACKUP_SET_DIR="$dest" BACKUP_STAMP="$stamp" BACKUP_ATTACHMENTS_DIR="$store" sh -c "$BACKUP_OFFSITE_CMD"
elif [ -n "${BACKUP_OFFSITE_TARGET:-}" ]; then
  target="${BACKUP_OFFSITE_TARGET%/}"
  case "$target" in
    gs://*)
      gcloud storage rsync --recursive "$dest" "$target/$stamp"
      gcloud storage rsync --recursive "$store" "$target/attachments"
      ;;
    s3://*)
      aws s3 sync "$dest" "$target/$stamp"
      aws s3 sync "$store" "$target/attachments"
      ;;
    *)
      if [ -d "$target" ]; then need_room "$target"; fi
      if command -v rclone > /dev/null 2>&1; then
        rclone copy "$dest" "$target/$stamp"
        rclone copy "$store" "$target/attachments"
      else
        rsync -a "$dest" "$store" "$target/"
      fi
      # A folder on this host has no retention of its own; a remote one does.
      if [ -d "$target" ]; then prune "$target"; fi
      ;;
  esac
fi

prune /backup
# Sets left behind by a killed run (SIGKILL skips the EXIT trap) hold full data.
find /backup -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -mmin +1440 -exec rm -rf {} +
echo "backup ok: $dest, attachments added: $added"
