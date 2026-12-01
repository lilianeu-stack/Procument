#!/bin/sh
set -eu

LOG=/tmp/cloudflared.log
URL_FILE=/shared/public-url
URL_TMP=/shared/public-url.tmp

: > "$LOG"

cloudflared tunnel --url http://frontend:5173 >"$LOG" 2>&1 &
pid=$!

trap 'kill "$pid" 2>/dev/null || true' TERM INT

url=''
i=0
while [ "$i" -lt 180 ]; do
  url=$(tr ' \r\t' '\n\n\n' < "$LOG" | grep '^https://[A-Za-z0-9-]*\.trycloudflare\.com$' | head -n 1 || true)
  if [ -n "$url" ]; then
    printf '%s\n' "$url" > "$URL_TMP"
    mv "$URL_TMP" "$URL_FILE"
    echo "Public response-form URL: $url"
    break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    break
  fi
  i=$((i + 1))
  sleep 1
done

set +e
wait "$pid"
status=$?
set -e

if [ "$status" -ne 0 ]; then
  echo "cloudflared exited with status $status"
  cat "$LOG"
fi
exit "$status"
