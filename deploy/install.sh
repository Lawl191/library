#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
CONFIG_ARGS=()
SKIP_INITIALIZE=0

usage() {
  cat <<'TEXT'
用法：sudo bash deploy/install.sh [--domain 学习库域名] [--data-dir /专用数据目录] [--with-embedding] [--skip-initialize]

前提：已安装 Docker Engine、Docker Compose v2、Python 3 和 flock。
默认仅监听 127.0.0.1:3197；填写域名将启用 Caddy，域名应指向此服务器，80/443应可用。
账号密码在本机交互输入，不进入源码、命令参数或环境文件。
--skip-initialize 仅构建并启动服务，正式账号仍需随后初始化。
--with-embedding 启用内部 CPU 中文向量模型；首次需要从官方源下载依赖和模型。
为本地 embedding 预留至少 2 GiB 可用内存和数 GiB 磁盘；实际资源应以目标服务器验收为准。
重复执行保留现有账号、数据和服务令牌。不会安装或启动 DSH。
TEXT
}

while (($#)); do
  case "$1" in
    --domain|--data-dir)
      [[ $# -ge 2 ]] || { echo '选项缺少值。' >&2; exit 2; }
      CONFIG_ARGS+=("$1" "$2"); shift 2 ;;
    --skip-initialize) SKIP_INITIALIZE=1; shift ;;
    --with-embedding) CONFIG_ARGS+=("--with-embedding"); shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "未知选项：$1" >&2; usage; exit 2 ;;
  esac
done

if [[ $EUID -ne 0 ]]; then echo '请使用 sudo 执行，以创建受保护配置和专用数据目录。' >&2; exit 1; fi
for DEPENDENCY in docker python3 flock; do
  command -v "$DEPENDENCY" >/dev/null || { echo "缺少 $DEPENDENCY；请先用系统包管理器或官方安装说明安装。" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo '需要 Docker Compose v2。' >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo 'Docker 服务未运行或当前用户无权限。' >&2; exit 1; }
if [[ $SKIP_INITIALIZE -eq 0 && ! -t 0 ]]; then
  echo '账号初始化需要交互终端；请直接在服务器终端运行，或明确使用 --skip-initialize。' >&2
  exit 1
fi

python3 "$DEPLOY_DIR/env-config.py" configure "$ENV_FILE" "${CONFIG_ARGS[@]}"
DATA_PATH="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_DATA_DIR)"
DOMAIN="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_DOMAIN)"
EMBEDDING_MODE="$(python3 "$DEPLOY_DIR/env-config.py" get-public "$ENV_FILE" LAJIAO_EMBEDDING_MODE)"
python3 - "$DATA_PATH" <<'PY'
import os
from pathlib import Path
import sys
p = Path(sys.argv[1])
if p.is_symlink() or (p.exists() and not p.is_dir()):
    raise SystemExit('数据目录不是可用的普通目录。')
if p.exists() and any(p.iterdir()) and not (p / 'library.sqlite').is_file():
    raise SystemExit('目录已有未知内容；请指定一个空的专用目录。')
p.mkdir(parents=True, exist_ok=True)
# Never recursively change unrelated files. Existing application data must already have matching ownership.
if any(p.iterdir()) and p.stat().st_uid != 1000:
    raise SystemExit('已有数据目录的 UID 不是容器 UID 1000；请先核对来源和权限。')
os.chown(p, 1000, 1000)
os.chmod(p, 0o750)
PY

LOCK_PATH="$(dirname -- "$DATA_PATH")/.$(basename -- "$DATA_PATH").maintenance.lock"
exec 9>"$LOCK_PATH"
flock -n 9 || { echo '已有安装、备份或恢复任务正在操作此数据目录。' >&2; exit 1; }

echo '正在构建服务并检查健康状态。配置与令牌保存在 deploy/.env（仅管理员可读）。'
bash "$DEPLOY_DIR/start-services.sh"
if [[ "$EMBEDDING_MODE" == local ]]; then
  bash "$DEPLOY_DIR/compose.sh" exec -T app node deploy/verify-embedding.mjs
fi

if [[ $SKIP_INITIALIZE -eq 1 ]]; then
  echo '服务已启动，尚未完成正式账号初始化。请执行：sudo bash deploy/compose.sh exec app node deploy/initialize.mjs'
  echo '初始化成功后执行：sudo python3 deploy/env-config.py disable-setup deploy/.env'
  echo '随后执行：sudo bash deploy/compose.sh up -d --no-deps --force-recreate --wait app'
  exit 0
fi

bash "$DEPLOY_DIR/compose.sh" exec app node deploy/initialize.mjs
python3 "$DEPLOY_DIR/env-config.py" disable-setup "$ENV_FILE"
bash "$DEPLOY_DIR/compose.sh" up -d --no-deps --force-recreate --wait --wait-timeout 90 app

if [[ -n "$DOMAIN" ]]; then
  python3 - "$DOMAIN" <<'PY'
import json
import sys
import time
import urllib.request
url = 'https://' + sys.argv[1] + '/api/health'
for attempt in range(6):
    try:
        with urllib.request.urlopen(url, timeout=10) as response:
            if response.status == 200 and json.load(response).get('ok') is True:
                print('已从服务器验证 HTTPS 健康接口：' + url)
                break
    except Exception:
        if attempt == 5:
            raise SystemExit('本机服务和账号已就绪，但 HTTPS 检查未通过。请检查 DNS、80/443 和 Caddy 日志；不要把 3197 或 DSH 端口直接开放到公网。')
        time.sleep(3)
PY
else
  echo '正式账号已就绪，本机访问：http://127.0.0.1:3197'
  echo '远程使用请通过 SSH 隧道访问本机端口，或配置域名后重新运行安装脚本以启用 HTTPS。'
fi
echo '安装完成。DSH 适配代码已提供，但尚需在真实 DSH 工程中接线；本脚本没有安装 DSH 插件。'
