#!/usr/bin/env bash
# Add DynastyReader to the applications menu, or take it out with --remove.
# The program stays in this folder, and so does its library, in .data.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
share=${XDG_DATA_HOME:-$HOME/.local/share}
entry=$share/applications/dynasty-reader.desktop
icon=$share/icons/hicolor/256x256/apps/dynasty-reader.png
if [ "${1:-}" = --remove ]; then
  rm -f "$entry" "$icon"
  echo "removed from the menu"
  exit
fi
install -Dm 644 "$here/dynasty-reader.png" "$icon"
mkdir -p "$(dirname "$entry")"
# Inside quotes, Exec needs \ " ` and $ escaped, every \ doubled once more, and % doubled.
exec_path=$(printf '%s' "$here/DynastyReader" | sed -e 's/[\\"`$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')
cat > "$entry" <<EOF
[Desktop Entry]
Type=Application
Name=DynastyReader
Comment=Read Dynasty Scans and MangaDex, online or offline
Exec="$exec_path"
Icon=dynasty-reader
Terminal=false
Categories=Graphics;Viewer;
StartupWMClass=dynasty-reader
EOF
echo "added to the menu"
