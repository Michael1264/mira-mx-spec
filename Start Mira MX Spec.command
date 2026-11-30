#!/bin/sh
# Start Mira MX Spec on macOS or Linux and open it in the default browser.
# The server stops by itself 15 seconds after the last Mira MX Spec page is closed.
#
# macOS: double-click this file (first time: right-click > Open, then Open).
# Linux: run it from a terminal (./"Start Mira MX Spec.command"), or make a
#        desktop launcher that runs it.
# Needs Node.js 18 or later (https://nodejs.org).

# 8652, or 8654 if another program has 8652 (Mira MX uses 8642 and
# 8644, so both programs can run at once). To use other ports, change them
# here and in the Stop file.
PORTS="8652 8654"

# The Mira MX Spec folder: this script's folder, or the one above it
DIR="$(cd "$(dirname "$0")" && pwd)"
[ -f "$DIR/server.js" ] || DIR="$(dirname "$DIR")"
cd "$DIR" || exit 1
if [ ! -f server.js ]; then
  echo "server.js was not found next to this script or in the folder above it."; exit 1
fi

open_browser() {
  if [ "$(uname)" = Darwin ]; then open "$URL"                # macOS
  else xdg-open "$URL" >/dev/null 2>&1 &                       # Linux
  fi
}
is_mira() { curl --silent --fail --max-time 2 "${URL}proxy-status" 2>/dev/null | grep -q '"proxy":true'; }
pages_open() { curl --silent --fail --max-time 2 "${URL}proxy-status" 2>/dev/null | grep -q '"pages":[1-9]'; }

command -v node >/dev/null 2>&1 || { echo "Node.js is not installed: get it from https://nodejs.org"; exit 1; }

for PORT in $PORTS; do
  URL="http://127.0.0.1:$PORT/"

  # Already running? If a page is open, say so and finish; if not, open one.
  if is_mira; then
    if pages_open; then
      echo "Mira MX Spec is already running and open in your browser"
      echo "at $URL"
      sleep 3
    else
      open_browser
    fi
    exit 0
  fi

  # Another program on the port? Try the next one.
  curl --silent --output /dev/null --max-time 2 "$URL" && continue

  echo "Starting Mira MX Spec..."
  nohup node server.js "$PORT" --exit-when-closed > /tmp/mira-mx-spec.log 2>&1 &

  for i in $(seq 1 60); do
    sleep 1
    if is_mira; then open_browser; exit 0; fi
  done
  echo "The server did not respond within 60 seconds. See /tmp/mira-mx-spec.log"
  exit 1
done

echo "Other programs are using every port Mira MX Spec can use ($PORTS):"
for PORT in $PORTS; do
  (lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || ss -ltnp 2>/dev/null | grep ":$PORT ")
done
echo "Close one of them, or change PORTS near the top of this script and in the Stop file."
exit 1
