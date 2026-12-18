#!/bin/bash
# Turn a square PNG (1024×1024 is best) or an SVG into a macOS .icns icon.
#   packaging/make-icns.sh <icon.png|icon.svg> <out.icns>
set -euo pipefail
SRC="${1:?usage: make-icns.sh <icon.png|icon.svg> <out.icns>}"
OUT="${2:?output .icns}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [[ "$SRC" == *.svg ]]; then
  qlmanage -t -s 1024 -o "$WORK" "$SRC" >/dev/null 2>&1
  SRC="$WORK/$(basename "$SRC").png"
fi
SET="$WORK/icon.iconset"
mkdir -p "$SET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$SRC" --out "$SET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$SRC" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$OUT"
echo "✓ $OUT"
