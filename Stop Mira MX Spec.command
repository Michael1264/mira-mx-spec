#!/bin/sh
# Stop Mira MX Spec on macOS or Linux (the server also stops by itself
# 15 seconds after the last Mira MX Spec page is closed).
# macOS: double-click this file. Linux: run it from a terminal or a launcher.

PORTS="8652 8654"   # the same as in "Start Mira MX Spec.command"

stopped=no
for PORT in $PORTS; do
  URL="http://127.0.0.1:$PORT/"
  curl --silent --fail --max-time 2 "${URL}proxy-status" 2>/dev/null | grep -q '"proxy":true' || continue
  # The program listening on the port (it is Mira MX Spec's server: checked above)
  PIDS=$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null)
  [ -z "$PIDS" ] && PIDS=$(ss -ltnp 2>/dev/null | grep ":$PORT " | sed -n 's/.*pid=\([0-9]*\).*/\1/p')
  [ -n "$PIDS" ] && kill $PIDS 2>/dev/null
  sleep 1
  if curl --silent --fail --max-time 2 "${URL}proxy-status" 2>/dev/null | grep -q '"proxy":true'; then
    echo "Mira MX Spec could not be stopped (process $PIDS)."; exit 1
  fi
  stopped=yes
done
if [ $stopped = yes ]; then echo "Mira MX Spec has been stopped."; else echo "Mira MX Spec is not running."; fi
