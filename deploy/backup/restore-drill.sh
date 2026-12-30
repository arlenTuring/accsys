#!/bin/sh
# Restore drill: proves one backup set restores cleanly, in a throwaway
# PostgreSQL container with no network. Never touches a live database.
#
#   deploy/backup/restore-drill.sh /srv/accsys/backup/20261013T020000Z
#
# Checks: SHA256SUMS, pg_restore without errors, role grants and the
# append-only audit trigger after restore, and that every downloadable
# attachment row has its file with a matching sha256. Attachments come from the
# "attachments" folder next to the set, or from attachments.tar in older sets.
set -eu

set_dir=$(cd "${1:?usage: restore-drill.sh <backup set directory>}" && pwd)
repo=$(cd "$(dirname "$0")/../.." && pwd)
if [ -f "$set_dir/accsys.dump.age" ] && [ -z "${POSTGRES_IMAGE:-}" ]; then
  docker build -q -t accsys-backup:drill "$repo/deploy/backup" > /dev/null
  image="accsys-backup:drill"
else
  image="${POSTGRES_IMAGE:-postgres:16.15-alpine3.24@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea}"
fi
name="accsys-restore-drill-$$"

key_mount=""
if [ -n "${BACKUP_ENCRYPTION_KEY_FILE:-}" ] && [ -f "${BACKUP_ENCRYPTION_KEY_FILE}" ]; then
  key_abs=$(cd "$(dirname "$BACKUP_ENCRYPTION_KEY_FILE")" && pwd)/$(basename "$BACKUP_ENCRYPTION_KEY_FILE")
  key_mount="$key_mount -v $key_abs:/run/secrets/backup_encryption_key:ro"
fi
if [ -n "${BACKUP_AGE_KEY_FILE:-}" ] && [ -f "${BACKUP_AGE_KEY_FILE}" ]; then
  age_abs=$(cd "$(dirname "$BACKUP_AGE_KEY_FILE")" && pwd)/$(basename "$BACKUP_AGE_KEY_FILE")
  key_mount="$key_mount -v $age_abs:/run/secrets/backup_age_key:ro"
fi

store_mount=""
if [ -d "$set_dir/../attachments" ]; then
  store_mount="-v $(cd "$set_dir/../attachments" && pwd):/attachments:ro"
fi

# shellcheck disable=SC2086
docker run -d --name "$name" --network none \
  -e POSTGRES_PASSWORD="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" \
  -e POSTGRES_DB=accsys \
  -v "$set_dir:/backup:ro" \
  -v "$repo/db/roles.sql:/accsys/roles.sql:ro" \
  $key_mount $store_mount \
  "$image" > /dev/null
trap 'docker rm -f -v "$name" > /dev/null 2>&1 || true' EXIT

# The image runs a temporary server during initdb; wait for the real one.
i=0
until docker logs "$name" 2>&1 | grep -q 'init process complete' &&
  docker exec "$name" pg_isready -U postgres -d accsys > /dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    echo "restore drill: database did not start; container log:" >&2
    docker logs --tail 20 "$name" >&2
    exit 1
  fi
  sleep 1
done

docker exec -i "$name" sh -s << 'DRILL'
set -eu
cd /backup
sha256sum -c SHA256SUMS

dump_path="/backup/accsys.dump"
tar_path="/backup/attachments.tar"
if [ -f /backup/accsys.dump.age ]; then
  if [ ! -f /run/secrets/backup_age_key ]; then
    echo "Age-encrypted backup detected; set BACKUP_AGE_KEY_FILE to run restore-drill.sh" >&2
    exit 3
  fi
  age -d -i /run/secrets/backup_age_key -o /tmp/accsys.dump /backup/accsys.dump.age
  [ ! -f /backup/attachments.tar.age ] ||
    age -d -i /run/secrets/backup_age_key -o /tmp/attachments.tar /backup/attachments.tar.age
  dump_path="/tmp/accsys.dump"
  tar_path="/tmp/attachments.tar"
elif [ -f /backup/accsys.dump.enc ]; then
  if [ ! -f /run/secrets/backup_encryption_key ]; then
    echo "Encrypted backup detected; set BACKUP_ENCRYPTION_KEY_FILE to run restore-drill.sh" >&2
    exit 3
  fi
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \
    -pass file:/run/secrets/backup_encryption_key \
    -in /backup/accsys.dump.enc -out /tmp/accsys.dump
  [ ! -f /backup/attachments.tar.enc ] ||
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \
      -pass file:/run/secrets/backup_encryption_key \
      -in /backup/attachments.tar.enc -out /tmp/attachments.tar
  dump_path="/tmp/accsys.dump"
  tar_path="/tmp/attachments.tar"
fi

q() { psql -X -v ON_ERROR_STOP=1 -q -U postgres -d accsys "$@"; }
q -c "create role accsys_owner nologin; create role accsys_migrator login;
      create role accsys_app login; create role accsys_backup login;"
pg_restore --exit-on-error -U postgres -d accsys "$dump_path"
PGOPTIONS='-c client_min_messages=warning' q -f /accsys/roles.sql > /dev/null

psql -X -q -U accsys_app -d accsys -c 'select count(*) from employees' > /dev/null
if psql -X -q -U accsys_app -d accsys -c 'delete from audit_events where false' > /dev/null 2>&1; then
  echo "FAIL: accsys_app may delete audit_events after restore" >&2; exit 1
fi

mkdir -p /tmp/files
if [ -f "$tar_path" ]; then
  tar -xf "$tar_path" -C /tmp/files
else
  (cd /attachments && find . -type f) > /tmp/stored
  while IFS= read -r file; do
    plain="${file%.age}"
    plain="${plain%.enc}"
    mkdir -p "/tmp/files/${plain%/*}"
    case "$file" in
      *.age) age -d -i /run/secrets/backup_age_key -o "/tmp/files/$plain" "/attachments/$file" ;;
      *.enc)
        openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \
          -pass file:/run/secrets/backup_encryption_key -in "/attachments/$file" -out "/tmp/files/$plain"
        ;;
      *) cp "/attachments/$file" "/tmp/files/$plain" ;;
    esac
  done < /tmp/stored
fi
q -At -F ' ' -c "select storage_path, coalesce(sha256, '-') from attachments
                 where scan_status in ('clean', 'unscanned') order by storage_path" > /tmp/expected
total=0; missing=0; mismatch=0
while read -r key sum; do
  total=$((total + 1))
  if [ ! -f "/tmp/files/$key" ]; then echo "MISSING  $key"; missing=$((missing + 1)); continue; fi
  if [ "$sum" != "-" ] && [ "$(sha256sum "/tmp/files/$key" | cut -d' ' -f1)" != "$sum" ]; then
    echo "MISMATCH $key"; mismatch=$((mismatch + 1))
  fi
done < /tmp/expected

q -At -F ': ' -c "
  select 'migrations applied', count(*)::text from drizzle.__drizzle_migrations
  union all select 'employees', count(*)::text from employees
  union all select 'attachments (downloadable)', count(*)::text from attachments where scan_status in ('clean', 'unscanned')
  union all select 'audit events', count(*)::text from audit_events
  union all select 'latest audit event', coalesce(max(occurred_at)::text, '-') from audit_events"
echo "attachment files checked: $total, missing: $missing, checksum mismatch: $mismatch"
[ "$missing" -eq 0 ] && [ "$mismatch" -eq 0 ]
DRILL
echo "restore drill ok: $set_dir"
