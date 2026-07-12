#!/usr/bin/env bash
# Build a distributable zip of the plugin (top-level entry = plugin folder),
# plus a zip of the standalone edge-hits-agent (deployed on your edge host).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PLUG="com.ulanzi.edgehits.ulanziPlugin"
OUT="$ROOT/dist"

cd "$ROOT/$PLUG"
[ -d node_modules/ws ] || { echo "installing ws…"; npm install --omit=dev --no-audit --no-fund; }

mkdir -p "$OUT"
VER="$(node -p "require('./package.json').version")"
ZIP="$OUT/${PLUG}-${VER}.zip"
rm -f "$ZIP"
cd "$ROOT"
zip -r -q "$ZIP" "$PLUG" \
  -x "*/.DS_Store" "*/npm-debug.log" "*/node_modules/.package-lock.json" "*/.agent-url.json"
echo "built: $ZIP"

# Standalone agent bundle (edge-hits-agent.py + README + systemd unit template).
AZIP="$OUT/edge-hits-agent-${VER}.zip"
rm -f "$AZIP"
zip -r -q "$AZIP" agent -x "*/.DS_Store" "*/__pycache__/*" "*.pyc" "*.log"
echo "built: $AZIP"

unzip -l "$ZIP" | tail -n +4 | head -n 30
