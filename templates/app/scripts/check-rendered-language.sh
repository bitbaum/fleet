#!/usr/bin/env bash
set -euo pipefail

server_log="$(mktemp)"
pnpm start --hostname 127.0.0.1 > "$server_log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; rm -f "$server_log"' EXIT

for attempt in $(seq 1 30); do
  if curl --fail --silent http://127.0.0.1:3000/api/health >/dev/null; then
    node scripts/check-rendered-language.mjs
    exit
  fi
  sleep 1
done
cat "$server_log"
exit 1
