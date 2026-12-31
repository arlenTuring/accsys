#!/bin/sh
# Keeps the Docker images of the last two healthy versions and at most 6 GB of
# build cache. sync.sh runs it on the host after the new version is healthy.
#
#   sh deploy/prune-images.sh <commit now live>
set -eu
live="${1:?usage: prune-images.sh <commit now live>}"
# Only versions that became healthy are listed, so a failed build never
# pushes out the version to go back to.
list="${ACCSYS_HEALTHY_VERSIONS:-/srv/accsys/healthy-versions}"
touch "$list"
{ echo "$live"; grep -vxF "$live" "$list" || true; } | head -n 2 > "$list.new"
mv "$list.new" "$list"

docker images --format '{{.Repository}}:{{.Tag}}' |
  grep -E '^accsys-(app|migrate|backup):' |
  while IFS= read -r image; do
    grep -qxF "${image#*:}" "$list" || docker image rm "$image" > /dev/null || true
  done
docker builder prune -f --max-used-space 6GB > /dev/null
echo "images kept: $(tr '\n' ' ' < "$list")"
