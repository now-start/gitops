#!/bin/sh
set -eu
umask 077

# Refuse to combine an old server with another release's modules.
(cd /app && sha256sum --strict --quiet -c server.sha256) || exit 1

# Share the ADB identity only. Keep SQLite, configuration and logs on local storage.
export HOME=/shared
mkdir -p "$HOME/.android"
test -w "$HOME/.android"

if [ ! -e /data/config.json ]; then
    echo '{"allowedHosts":["scrcpy.nowstart.org"]}' > /data/config.json
fi

# 0.5.13 creates logs as root when /data already belongs to the app. As the
# app user, replace only an empty directory. Never follow or change a link.
if [ ! -L /data/logs ] && [ -d /data/logs ] && [ ! -w /data/logs ]; then
    if rmdir /data/logs && mkdir /data/logs; then
        echo 'Restored the empty scrcpy log directory'
    else
        echo 'Cannot prepare /data/logs. Continuing without server diagnostics.' >&2
    fi
fi

node /reconnect.mjs &
node /usb.mjs monitor &
node /towerbot.mjs &
exec /app/start.sh
