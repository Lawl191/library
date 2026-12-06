#!/usr/bin/env bash
# Internal installer step. install.sh prepares/locks the data directory first.
set -Eeuo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
DOMAIN="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_DOMAIN)"
EMBEDDING_MODE="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_EMBEDDING_MODE)"
COMPOSE=(bash "$DEPLOY_DIR/compose.sh")
SERVICES=(app)
BUILD_SERVICES=(app)
WAIT_TIMEOUT=180

if [[ -z "$DOMAIN" ]]; then
  # An explicitly selected local-only configuration stops an older HTTPS profile.
  "${COMPOSE[@]}" --profile https stop caddy >/dev/null
else
  SERVICES+=(caddy)
fi
# Stop a regular init container left by an older installation, if it exists.
"${COMPOSE[@]}" --profile embedding-download stop embedding-download >/dev/null
if [[ "$EMBEDDING_MODE" == local ]]; then
  SERVICES+=(embeddings)
  BUILD_SERVICES+=(embeddings)
  WAIT_TIMEOUT=900
else
  "${COMPOSE[@]}" --profile embeddings stop embeddings >/dev/null
fi

"${COMPOSE[@]}" build "${BUILD_SERVICES[@]}"
if [[ "$EMBEDDING_MODE" == local ]]; then
  echo '下载并校验固定版本模型；此一次性任务完成后才启动新版长驻服务。'
  # Both services use the image just built above. run returns the job's exit code;
  # --no-deps prevents incidental startup, and --rm keeps it out of future waits.
  if ! "${COMPOSE[@]}" --profile embedding-download run --rm --no-deps -T embedding-download; then
    echo '模型下载或缓存校验失败；尚未执行新版服务启动和就绪验收。' >&2
    exit 1
  fi
  echo '等待模型加载和真实前向计算；/readyz 就绪前不会报告完成。'
fi
# Explicit service selection excludes the one-shot job regardless of profile state.
if ! "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout "$WAIT_TIMEOUT" "${SERVICES[@]}"; then
  echo '服务未全部就绪，部署尚未通过验收。请检查 compose.sh ps 与 logs；不要把未加载模型记为已启用。' >&2
  exit 1
fi
