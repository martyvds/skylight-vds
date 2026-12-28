#!/bin/sh
# Entrypoint for the HA add-on and the standalone container.
set -e

# Inside Home Assistant the Supervisor writes the add-on options here and
# injects SUPERVISOR_TOKEN; the server then talks to http://supervisor/core.
if [ -f /data/options.json ]; then
  export OPTIONS_PATH=/data/options.json
fi

if [ -n "${SUPERVISOR_TOKEN:-}" ]; then
  echo "[run] Home Assistant add-on mode"
elif [ -n "${HA_URL:-}" ] && [ -n "${HA_TOKEN:-}" ]; then
  echo "[run] standalone mode"
else
  echo "[run] no HA credentials: demo mode"
fi

exec node /app/apps/server/dist/index.js
