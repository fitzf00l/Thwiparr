#!/bin/sh
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${DATA_DIR:-/data}"
  chown "$PUID:$PGID" "${DATA_DIR:-/data}" || echo "Warning: could not hand ${DATA_DIR:-/data} to $PUID:$PGID" >&2
  chown "$PUID:$PGID" "${DATA_DIR:-/data}"/*.json "${DATA_DIR:-/data}"/*.json.tmp 2>/dev/null || true
  chown -R "$PUID:$PGID" "${DATA_DIR:-/data}/logs" 2>/dev/null || true
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
