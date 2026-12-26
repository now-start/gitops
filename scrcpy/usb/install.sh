#!/bin/sh
# Run once on Backup using its local Docker engine. No host daemon configuration.
set -eu
export PATH="/usr/local/bin:/var/packages/ContainerManager/target/usr/bin:$PATH"
name=scrcpy-usb-backup
image='python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7'
if [ "$(docker info --format '{{.Name}}')" != Backup ]; then
  echo 'Use the engine on Backup only.' >&2
  exit 1
fi

# Never replace an unrelated container. An update needs an explicit removal.
label='org.nowstart.scrcpy.usb'
current=$(docker container inspect -f '{{index .Config.Labels "org.nowstart.scrcpy.usb"}}' "$name" 2>/dev/null || :)
probe='import socket,json; s=socket.socket(socket.AF_UNIX); s.settimeout(3); s.connect("/run/usb/bridge.sock"); s.sendall(b"LIST\n"); print("USB interfaces:",len(json.load(s.makefile())))'
case "${1:-install}" in
  remove)
    [ "$current" = v1 ] || { echo 'No managed USB agent.' >&2; exit 1; }
    docker stop "$name"
    docker rm "$name"
    exit ;;
  status)
    [ "$current" = v1 ] || { echo 'No managed USB agent.' >&2; exit 1; }
    docker exec "$name" python -IBc "$probe"
    exit ;;
  install) ;;
  *) echo 'Usage: install.sh [install|status|remove]' >&2; exit 2 ;;
esac

if [ -n "$current" ] && [ "$current" != v1 ]; then
  echo 'The container name is in use. Nothing changed.' >&2
  exit 1
fi
source_file=$(dirname "$0")/agent.py
revision=$(sha256sum "$source_file" | cut -d ' ' -f1)
if [ "$current" = v1 ]; then
  installed=$(docker container inspect -f '{{index .Config.Labels "org.nowstart.scrcpy.revision"}}' "$name")
  [ "$installed" = "$revision" ] || { echo 'Different USB agent installed. Review before removal.' >&2; exit 1; }
  [ "$(docker container inspect -f '{{.State.Running}}' "$name")" = true ] || docker start "$name"
else
  docker run -d --name "$name" --label "$label=v1" --label "org.nowstart.scrcpy.revision=$revision" \
    --network none --read-only --restart unless-stopped --cap-drop ALL \
    --security-opt no-new-privileges --user 0:1000 --pids-limit 96 --memory 96m \
    --device-cgroup-rule 'c 189:* rw' \
    --mount type=bind,source=/dev/bus/usb,target=/dev/bus/usb,readonly \
    --mount type=volume,source=scrcpy_usb_run,target=/run/usb \
    --log-driver json-file --log-opt max-size=2m --log-opt max-file=2 \
    --health-cmd "python -IBc '$probe'" --health-interval 30s --health-timeout 5s \
    "$image" python -IBu -c "$(cat "$source_file")"
fi
for delay in 1 1 2 3; do
  if docker exec "$name" python -IBc "$probe" 2>/dev/null; then exit 0; fi
  sleep "$delay"
done
echo 'USB helper did not answer. Check docker logs scrcpy-usb-backup.' >&2
exit 1
