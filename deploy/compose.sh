#!/usr/bin/env bash
set -Eeuo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  echo '尚无部署配置；请先运行 sudo bash deploy/install.sh。' >&2
  exit 1
fi
ARGS=(docker compose --env-file "$ENV_FILE" -f "$DEPLOY_DIR/compose.yml")
DOMAIN="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_DOMAIN)"
if [[ -n "$DOMAIN" ]]; then ARGS+=(--profile https); fi
EMBEDDING_MODE="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_EMBEDDING_MODE)"
if [[ "$EMBEDDING_MODE" == local ]]; then ARGS+=(--profile embeddings); fi
exec "${ARGS[@]}" "$@"
