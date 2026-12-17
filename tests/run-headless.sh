#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs the extension in a throwaway headless GNOME Shell and drives it with the
# test extension in tests/driver. Your own session and settings are not touched:
# the shell gets its own D-Bus session, settings database, data and runtime dirs.
#
# Screenshots land in tests/out/ (override with OUT=...).
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$REPO/metadata.json")
DRIVER_UUID=quick-launcher-test@the16thpythonist.github.io
OUT=${OUT:-$REPO/tests/out}
TIMEOUT=${TIMEOUT:-120}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/data/gnome-shell/extensions" "$TMP/data/applications" "$TMP/config" "$TMP/runtime" "$TMP/desktop" "$OUT"
chmod 700 "$TMP/runtime"
# Empty desktop folder: the Desktop Icons extension would otherwise show your
# real ~/Desktop in the screenshots.
echo "XDG_DESKTOP_DIR=\"$TMP/desktop\"" > "$TMP/config/user-dirs.dirs"

glib-compile-schemas "$REPO/schemas"
ln -s "$REPO" "$TMP/data/gnome-shell/extensions/$UUID"
ln -s "$REPO/tests/driver" "$TMP/data/gnome-shell/extensions/$DRIVER_UUID"

# An app for the launcher to find and start: a plain GTK test window.
[ -n "${DOCS:-}" ] || cat > "$TMP/data/applications/ql.test.Zebra.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Zebra Testapp
Keywords=quokka;
Exec=env GDK_BACKEND=wayland TESTWIN_APP_ID=ql.test.Zebra gjs -m $REPO/tests/testwin.js "Launched Zebra"
Icon=applications-science
DESKTOP

MODE=user
[ -f /usr/share/gnome-shell/modes/ubuntu.json ] && MODE=ubuntu

cat > "$TMP/session.sh" <<SESSION
gsettings set org.gnome.shell enabled-extensions "['$UUID', '$DRIVER_UUID']"
# Desktop Icons keeps crashing in a headless shell; its windows coming and going
# trip GNOME's workspace animation. The launcher does not need it.
gsettings set org.gnome.shell disabled-extensions "['ding@rastersoft.com']"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'
gsettings set org.gnome.desktop.wm.preferences workspace-names "['Main', 'Second']"
exec gnome-shell --headless --virtual-monitor 1920x1080 --virtual-monitor 1280x720 --mode=$MODE --no-x11
SESSION

# The environment must be set *before* dbus-run-session: services it starts on
# demand (dconf among them) inherit it. Set inside the session instead, dconf
# would write the test settings into your real settings database.
env -u WAYLAND_DISPLAY -u DISPLAY \
    XDG_DATA_HOME="$TMP/data" XDG_CONFIG_HOME="$TMP/config" XDG_RUNTIME_DIR="$TMP/runtime" \
    QL_TEST_UUID="$UUID" QL_TEST_OUT="$OUT" QL_TEST_REPO="$REPO" QL_DOCS="${DOCS:-}" GSK_RENDERER=cairo \
    timeout "$TIMEOUT" dbus-run-session -- bash "$TMP/session.sh" > "$TMP/shell.log" 2>&1 || true

cp "$TMP/shell.log" "$OUT/shell.log"

if [ ! -f "$TMP/config/dconf/user" ]; then
    echo "ERROR: the test shell did not use its own settings database" >&2
    exit 2
fi

grep -o 'QLTEST .*' "$TMP/shell.log" | sed 's/^QLTEST //' || true

status=0
if grep -q 'needs an allocation' "$TMP/shell.log"; then
    echo "FAIL layout: Clutter reported actors without an allocation"
    status=1
fi
grep -q 'QLTEST FAIL' "$TMP/shell.log" && status=1
grep -q 'QLTEST DONE' "$TMP/shell.log" || { echo "FAIL: the driver did not finish (see $OUT/shell.log)"; status=1; }
grep -E 'JS ERROR' "$TMP/shell.log" | grep -v '^DING:' && status=1

[ $status -eq 0 ] && echo "All checks passed. Screenshots: $OUT" || echo "Some checks failed. Log: $OUT/shell.log"
exit $status
