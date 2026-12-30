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
retry_delay=30

clear_url() {
  rm -f "$URL_TMP"
  : > "$URL_FILE"
}

dns_resolves() {
  nslookup "$1" 2>/dev/null | awk '/^Name:/ { answer=1; next } answer && /^Address/ { found=1 } END { exit !found }'
}

start_tunnel() {
  clear_url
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
    url=$(grep -oE 'https://[A-Za-z0-9-]+\.trycloudflare\.com' "$LOG" | head -n 1 || true)
    if [ -n "$url" ]; then
      i=0
      while [ "$i" -lt 180 ]; do
        if dns_resolves "${url#https://}"; then
          printf '%s\n' "$url" > "$URL_TMP"
          mv "$URL_TMP" "$URL_FILE"
          echo "Public response-form URL: $url"
          return 0
        fi
        kill -0 "$pid" 2>/dev/null || return 1
        i=$((i + 1))
        sleep 1
      done
      echo "Tunnel hostname did not resolve; withholding the public URL"
      return 1
    fi
    kill -0 "$pid" 2>/dev/null || return 1
    i=$((i + 1))
    sleep 1
  done
  return 1
}

trap 'clear_url; stop_tunnel; exit 0' TERM INT

while :; do
  start_tunnel
  if ! publish_url; then
    if grep -q 'status 429' "$LOG"; then
      echo "Cloudflare rate-limited quick-tunnel provisioning; retrying in ${retry_delay}s"
    else
      echo "cloudflared did not publish a resolvable public URL; retrying in ${retry_delay}s"
    fi
    stop_tunnel
    sleep "$retry_delay"
    if [ "$retry_delay" -lt 300 ]; then
      retry_delay=$((retry_delay * 2))
      if [ "$retry_delay" -gt 300 ]; then retry_delay=300; fi
    fi
    continue
  fi
  retry_delay=30
  dns_failures=0
  while kill -0 "$pid" 2>/dev/null; do
    if grep -q 'Tunnel not found' "$LOG"; then
      echo "The quick tunnel was dropped by Cloudflare; starting a new one"
      clear_url
      stop_tunnel
      break
    fi
    if dns_resolves "${url#https://}"; then
      dns_failures=0
    else
      dns_failures=$((dns_failures + 1))
      if [ "$dns_failures" -ge 3 ]; then
        echo "Tunnel hostname stopped resolving; withdrawing the public URL"
        clear_url
        stop_tunnel
        break
      fi
    fi
    sleep 10
  done
  if [ -n "$pid" ]; then
    echo "cloudflared exited; starting a new tunnel"
    pid=''
  fi
  echo "Retrying tunnel provisioning in ${retry_delay}s"
  sleep "$retry_delay"
  if [ "$retry_delay" -lt 300 ]; then
    retry_delay=$((retry_delay * 2))
    if [ "$retry_delay" -gt 300 ]; then retry_delay=300; fi
  fi
done
