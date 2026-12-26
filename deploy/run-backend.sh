#!/bin/bash
# Supervisor for the SocialAI backend on cPanel shared hosting.
# Every process on this account has RLIMIT_CPU=120s (hard limit set by the
# host), so the backend is recycled on a timer before it is killed, and
# restarted again whenever it exits for any reason. Started by start-backend.sh.
export PATH="$HOME/local/node/bin:$HOME/.local/bin:$PATH"
DATA="$HOME/socialai-data"
PY="__PYTHON_BIN__"
LOG="$DATA/watchdog.log"
TTL="${SOCIALAI_BACKEND_TTL:-1200}"
exec 9>"$DATA/supervisor.lock"
flock -n 9 || exit 0
set -a
. "$DATA/backend.env"
set +a
cd "$HOME/public_html/socialaiwebkarma/Frontend" || exit 1
echo "$(date -u +%FT%TZ) supervisor started (pid $$)" >> "$LOG"
while true; do
    if curl -fsS -m 3 http://127.0.0.1:8765/api/health >/dev/null 2>&1; then
        sleep 10
        continue
    fi
    echo "$(date -u +%FT%TZ) starting backend (ttl ${TTL}s)" >> "$LOG"
    timeout --signal=TERM --kill-after=5 "$TTL" "$PY" -m backend.server >> "$DATA/backend.log" 2>&1 < /dev/null
    STATUS=$?
    echo "$(date -u +%FT%TZ) backend exited status=$STATUS" >> "$LOG"
    sleep 2
done
