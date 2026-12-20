#!/bin/bash
set -eu
: "${PHONE:?Set PHONE to the Android ADB endpoint}"
Xvfb :0 -screen 0 "${RES:-1080x2424x24}" -nolisten tcp -noreset &
sleep 2
x11vnc -display :0 -listen 127.0.0.1 -no6 -forever -shared -nopw -rfbport 5900 -noxdamage &
websockify 127.0.0.1:6080 127.0.0.1:5900 &
nginx -g 'daemon off;' &
adb start-server
(
    while true; do
        if adb connect "$PHONE" && adb -s "$PHONE" get-state | grep -qx device; then
            /opt/scrcpy/scrcpy -s "$PHONE" --window-borderless --fullscreen --stay-awake \
                --no-audio --max-fps=30 --video-bit-rate=8M --render-driver=software || true
        fi
        sleep 5
    done
) &
wait -n
exit 1
