#!/usr/bin/env bash
# VEXO launcher for Linux and macOS. Usage: ./start.sh   (PORT=xxxx ./start.sh to change the port)
set -e
cd "$(dirname "$0")"
PORT="${PORT:-3210}"
URL="http://127.0.0.1:$PORT"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found."
  echo "Install Node.js 22 LTS or newer from https://nodejs.org (or your package manager), then run this again."
  exit 1
fi
if ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"; then
  echo "Node.js $(node -v) is too old: VEXO needs 22.13 or newer. Update it from https://nodejs.org"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies, this takes a minute the first time..."
  npm install-scripts approve esbuild sharp >/dev/null 2>&1 || true
  npm install
fi

echo "Building the interface..."
npm run build >/dev/null

# Open the browser once the server answers.
(
  for _ in $(seq 1 60); do
    if curl -s -o /dev/null "$URL" 2>/dev/null; then break; fi
    sleep 0.5
  done
  if command -v open >/dev/null 2>&1 && [ "$(uname)" = "Darwin" ]; then open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1
  fi
) &

echo
echo "  VEXO is running on $URL"
echo "  Press Ctrl+C (or close this window) to stop it."
echo
PORT="$PORT" exec npm run start
