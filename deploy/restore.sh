#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$DEPLOY_DIR/storage.py" restore "$@"
