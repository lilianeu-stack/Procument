#!/bin/sh
set -eu

# Publishes the frontend through a Cloudflare quick tunnel and writes the
# generated public hostname to the shared volume. Quick tunnels are dropped by
# Cloudflare from time to time ("Unauthorized: Tunnel not found"); cloudflared
# then retries the dead tunnel forever, so this script watches the log and
# starts a brand-new tunnel (with a new hostname) whenever that happens, or
# whenever cloudflared exits. The backend reads the hostname file on every
# request, so new links always use the live address.

LOG=/tmp/cloudflared.log
URL_FILE=/shared/public-url
URL_TMP=/shared/public-url.tmp
pid=''

start_tunnel() {
  : > "$LOG"
  # HTTP/2 over TCP: the default QUIC transport (UDP) times out on networks
  # that block or throttle UDP, which drops every public link.
  # (Quick tunnels allow a single edge connection; it reconnects by itself
  # within seconds when the edge closes it.)
  cloudflared tunnel --protocol http2 --edge-ip-version 4 --url http://frontend:5173 >"$LOG" 2>&1 &



  pid=$!
}

stop_tunnel() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=''
  fi
}

publish_url() {
  i=0
  while [ "$i" -lt 180 ]; do
    url=$(tr ' \r\t' '\n\n\n' < "$LOG" | grep '^https://[A-Za-z0-9-]*\.trycloudflare\.com$' | head -n 1 || true)
    if [ -n "$url" ]; then
      printf '%s\n' "$url" > "$URL_TMP"
      mv "$URL_TMP" "$URL_FILE"
      echo "Public response-form URL: $url"
      return 0
    fi
    kill -0 "$pid" 2>/dev/null || return 1
    i=$((i + 1))
    sleep 1
  done
  return 1
}

trap 'stop_tunnel; exit 0' TERM INT

while :; do
  start_tunnel
  publish_url || echo "cloudflared did not report a public URL; retrying"
  while kill -0 "$pid" 2>/dev/null; do
    if grep -q 'Tunnel not found' "$LOG"; then
      echo "The quick tunnel was dropped by Cloudflare; starting a new one"
      stop_tunnel
      break
    fi
    sleep 10
  done
  if [ -n "$pid" ]; then
    echo "cloudflared exited; starting a new tunnel"
    pid=''
  fi
  sleep 3
done
