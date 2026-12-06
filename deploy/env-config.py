#!/usr/bin/env python3
"""Manage installer-owned dotenv fields without sourcing a shell file or printing secrets."""
import argparse
import os
from pathlib import Path
import re
import secrets
import tempfile

PUBLIC_KEYS = {"LAJIAO_DATA_DIR", "LAJIAO_DOMAIN", "LAJIAO_PUBLIC_ORIGIN", "LAJIAO_COOKIE_SECURE", "LAJIAO_EMBEDDING_MODE"}
LOCAL_MODEL = "BAAI/bge-small-zh-v1.5"
LOCAL_REVISION = "7999e1d3359715c523056ef9478215996d62a620"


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


def configure(path, data_dir=None, domain=None, with_embedding=False):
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
    mode = old.get("LAJIAO_EMBEDDING_MODE") or ("external" if old.get("LAJIAO_EMBEDDING_BASE_URL") else "off")
    if mode not in ("off", "local", "external"):
        raise ValueError("LAJIAO_EMBEDDING_MODE 须为 off、local 或 external。")
    changes["LAJIAO_EMBEDDING_MODE"] = "local" if with_embedding else mode
    if with_embedding or mode == "local":
        # A separate local token prevents accidentally reusing a paid provider's key.
        local_key = old.get("LAJIAO_LOCAL_EMBEDDING_API_KEY") or secrets.token_hex(32)
        if not re.fullmatch(r"[A-Za-z0-9._~-]{32,256}", local_key):
            raise ValueError("本地 embedding 令牌须为 32–256 位随机 ASCII 字符。")
        changes.update({
            "LAJIAO_LOCAL_EMBEDDING_API_KEY": local_key,
            "LAJIAO_EMBEDDING_API_KEY": local_key,
            "LAJIAO_EMBEDDING_BASE_URL": "http://embeddings:8080/v1",
        })
        defaults = {
            "LAJIAO_EMBEDDING_MODEL": LOCAL_MODEL,
            "LAJIAO_EMBEDDING_REVISION": LOCAL_REVISION,
            "LAJIAO_EMBEDDING_DIMENSIONS": "512",
            "LAJIAO_EMBEDDING_QUERY_PREFIX": "为这个句子生成表示以用于检索相关文章：",
            "LAJIAO_EMBEDDING_POOLING": "cls",
        }
        for key, value in defaults.items():
            changes[key] = old.get(key, value) if mode == "local" else value
        if not re.fullmatch(r"[0-9a-f]{40}", changes["LAJIAO_EMBEDDING_REVISION"]):
            raise ValueError("本地 embedding revision 必须是固定的 40 位模型提交标识。")
        if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*", changes["LAJIAO_EMBEDDING_MODEL"]):
            raise ValueError("本地 embedding model 必须是 organization/model 标识。")
        if not changes["LAJIAO_EMBEDDING_DIMENSIONS"].isdigit() or not 1 <= int(changes["LAJIAO_EMBEDDING_DIMENSIONS"]) <= 8192:
            raise ValueError("embedding 维度必须介于 1 与 8192 之间。")
        if changes["LAJIAO_EMBEDDING_POOLING"] not in ("cls", "mean"):
            raise ValueError("本地 embedding pooling 必须为 cls 或 mean。")
    else:
        for key in ("LAJIAO_EMBEDDING_BASE_URL", "LAJIAO_EMBEDDING_MODEL", "LAJIAO_EMBEDDING_API_KEY", "LAJIAO_EMBEDDING_REVISION", "LAJIAO_EMBEDDING_DIMENSIONS", "LAJIAO_EMBEDDING_QUERY_PREFIX", "LAJIAO_LOCAL_EMBEDDING_API_KEY"):
            if key not in old:
                changes[key] = ""
        if mode == "off" and old.get("LAJIAO_EMBEDDING_BASE_URL"):
            raise ValueError("embedding mode=off 但仍有服务地址；请清空地址，或明确设置 local/external。")
        if mode == "external" and (not old.get("LAJIAO_EMBEDDING_BASE_URL") or not old.get("LAJIAO_EMBEDDING_MODEL") or not old.get("LAJIAO_EMBEDDING_API_KEY")):
            raise ValueError("external embedding 须同时配置服务地址、模型与 API key。")
    write_fields(path, changes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("configure")
    create.add_argument("file", type=Path)
    create.add_argument("--data-dir")
    create.add_argument("--domain")
    create.add_argument("--with-embedding", action="store_true")
    disable = sub.add_parser("disable-setup")
    disable.add_argument("file", type=Path)
    public = sub.add_parser("get-public")
    public.add_argument("file", type=Path)
    public.add_argument("key", choices=sorted(PUBLIC_KEYS))
    args = parser.parse_args()
    if args.command == "configure":
        configure(args.file, args.data_dir, args.domain, args.with_embedding)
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
