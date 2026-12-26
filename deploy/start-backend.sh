#!/bin/bash
# Keep the SocialAI backend running on cPanel shared hosting (no systemd).
# Invoked every minute by cron; exits immediately if the API already answers.
#
# Install: see deploy/README.md. The Python path is baked in at install time
# because cron runs without the interactive shell environment.
export PATH="$HOME/local/node/bin:$HOME/.local/bin:$PATH"
DATA="$HOME/socialai-data"
PY="__PYTHON_BIN__"

if curl -fsS -m 3 http://127.0.0.1:8765/api/health >/dev/null 2>&1; then
    exit 0
fi

set -a
. "$DATA/backend.env"
set +a

cd "$HOME/public_html/socialaiwebkarma/Frontend" || exit 1
setsid "$PY" -m backend.server >> "$DATA/backend.log" 2>&1 < /dev/null &
echo $! > "$DATA/backend.pid"
