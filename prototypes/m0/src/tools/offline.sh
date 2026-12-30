#!/usr/bin/env bash
# Runs a command in a network namespace whose only addresses are loopback and one LAN-style IP.
# There is no route out, so any dependency on an outside service fails. Linux only, no root needed.
set -euo pipefail
exec unshare --user --map-current-user --net --keep-caps bash -c '
  ip link set lo up
  ip addr add 10.77.0.1/24 dev lo
  exec "$@"
' offline "$@"
