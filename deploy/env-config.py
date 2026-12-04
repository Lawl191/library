#!/usr/bin/env python3
"""Manage installer-owned dotenv fields without sourcing a shell file or printing secrets."""
import argparse
import os
from pathlib import Path
import re
import secrets
import tempfile

PUBLIC_KEYS = {"LAJIAO_DATA_DIR", "LAJIAO_DOMAIN", "LAJIAO_PUBLIC_ORIGIN", "LAJIAO_COOKIE_SECURE"}


def read_env(path):
    if path.is_symlink():
        raise ValueError("拒绝通过符号链接读写环境配置。")
    if not path.exists():
        return [], {}
    lines = path.read_text(encoding="utf-8").splitlines()
    values = {}
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "=" not in stripped:
            raise ValueError("环境文件包含无法识别的行；请使用 KEY=value 格式。")
        key, value = stripped.split("=", 1)
        if not re.fullmatch(r"[A-Z][A-Z0-9_]*", key):
            raise ValueError("环境文件包含无效变量名。")
        if key in values:
            raise ValueError("环境文件包含重复变量名。")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key] = value
    return lines, values


def write_fields(path, changes):
    lines, values = read_env(path)
    result = []
    for line in lines:
        key = line.strip().split("=", 1)[0]
        if key in changes:
            result.append(f"{key}={changes[key]}")
        else:
            result.append(line)
    result.extend(f"{key}={value}" for key, value in changes.items() if key not in values)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".env-update-", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write("\n".join(result) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def configure(path, data_dir=None, domain=None):
    existed = path.exists()
    _, old = read_env(path)
    selected_data = data_dir or old.get("LAJIAO_DATA_DIR") or "/var/lib/lajiao-knowledge"
    if not re.fullmatch(r"/[A-Za-z0-9_./-]+", selected_data):
        raise ValueError("数据目录须为不含空白、变量或特殊字符的绝对路径。")
    selected_path = Path(selected_data)
    if ".." in selected_path.parts or selected_path == Path("/") or selected_path.is_symlink():
        raise ValueError("请使用专门的数据目录，不能使用根目录、父路径或符号链接。")
    selected_domain = (domain if domain is not None else old.get("LAJIAO_DOMAIN", "")).lower()
    if selected_domain and (len(selected_domain) > 253 or not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}", selected_domain)):
        raise ValueError("域名仅填写主机名，不含协议、端口或路径。")
    if existed and data_dir and old.get("LAJIAO_DATA_DIR") not in (None, "", selected_data):
        raise ValueError("已有配置不能通过重复安装迁移数据目录；请使用备份/恢复流程。")
    changes = {
        "LAJIAO_DATA_DIR": selected_data,
        "LAJIAO_DOMAIN": selected_domain,
        "LAJIAO_PUBLIC_ORIGIN": f"https://{selected_domain}" if selected_domain else "http://127.0.0.1:3197",
        "LAJIAO_COOKIE_SECURE": "1" if selected_domain else "0",
    }
    if not old.get("LAJIAO_API_TOKEN"):
        changes["LAJIAO_API_TOKEN"] = secrets.token_hex(32)
    elif len(old["LAJIAO_API_TOKEN"]) < 32 or re.search(r"\s", old["LAJIAO_API_TOKEN"]):
        raise ValueError("已有服务令牌过短或含空白；请先由管理员更换为足够长的随机值。")
    if not existed:
        changes["LAJIAO_SETUP_TOKEN"] = secrets.token_hex(32)
        changes.update({"LAJIAO_AI_BASE_URL": "", "LAJIAO_AI_MODEL": "", "LAJIAO_AI_API_KEY": ""})
    write_fields(path, changes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("configure")
    create.add_argument("file", type=Path)
    create.add_argument("--data-dir")
    create.add_argument("--domain")
    disable = sub.add_parser("disable-setup")
    disable.add_argument("file", type=Path)
    public = sub.add_parser("get-public")
    public.add_argument("file", type=Path)
    public.add_argument("key", choices=sorted(PUBLIC_KEYS))
    args = parser.parse_args()
    if args.command == "configure":
        configure(args.file, args.data_dir, args.domain)
    elif args.command == "disable-setup":
        write_fields(args.file, {"LAJIAO_SETUP_TOKEN": ""})
    else:
        _, values = read_env(args.file)
        print(values.get(args.key, ""))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        raise SystemExit(str(error))
