#!/usr/bin/env bash
# Pack the built Linux program with its menu entry and icon.
# Usage: scripts/package-linux.sh [PROGRAM]   (default: blood/out/DynastyReader)
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
program=${1:-$root/blood/out/DynastyReader}
[ -x "$program" ] || { echo "no program at $program. Build it first, as blood/README.md says." >&2; exit 1; }
version=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).version" "$root/package.json")
name=DynastyReader-blood-$version-linux-$(uname -m)
stage=$(mktemp -d)

mkdir -p "$stage/$name" "$root/blood/out"
install -m 755 "$program" "$stage/$name/DynastyReader"
install -m 644 "$root/src-tauri/icons/128x128@2x.png" "$stage/$name/dynasty-reader.png"
install -m 644 "$root/LICENSE" "$stage/$name/LICENSE"
install -m 755 "$root/scripts/linux-menu-entry.sh" "$stage/$name/add-to-menu.sh"
tar -C "$stage" --remove-files --owner=0 --group=0 -czf "$root/blood/out/$name.tar.gz" "$name"
rmdir "$stage"
echo "wrote blood/out/$name.tar.gz"
