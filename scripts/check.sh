#!/bin/sh
# Run as the Agent's service user. No changes to packages, D-Bus or policies.
set -eu
. "$(dirname "$0")/worker-path.sh"
exec "$worker" doctor
