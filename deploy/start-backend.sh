#!/bin/bash
# Cron watchdog (runs every minute): make sure a backend supervisor exists.
# The supervisor (run-backend.sh) keeps the API answering; see README.md.
# Install: see deploy/README.md. The Python path is baked in at install time
# because cron runs without the interactive shell environment.
DATA="$HOME/socialai-data"
LOG="$DATA/watchdog.log"
if ! flock -n "$DATA/supervisor.lock" true 2>/dev/null; then
    exit 0
fi
echo "$(date -u +%FT%TZ) watchdog: launching supervisor" >> "$LOG"
setsid /bin/bash "$DATA/run-backend.sh" >> "$LOG" 2>&1 < /dev/null &
