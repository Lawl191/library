#!/usr/bin/env python3
"""Consistent offline backup/restore for the single-writer Knowledge Service."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request

DEPLOY_DIR = Path(__file__).resolve().parent
FORMAT = "lajiao-knowledge-backup"
MAX_RESTORE_BYTES = 20 * 1024**3
SUPPORTED_SCHEMA_VERSIONS = {1, 2}


def run_checked(command, label, capture=False):
    result = subprocess.run(command, text=True, stdout=subprocess.PIPE if capture else subprocess.DEVNULL, stderr=subprocess.PIPE)
    if result.returncode:
        # Do not echo command output: Compose configuration can contain credentials.
        raise RuntimeError(f"{label}失败（退出码 {result.returncode}），请由管理员检查服务状态。")
    return result.stdout if capture else None


class ComposeService:
    def __init__(self, env_file, compose_file):
        self.command = ["docker", "compose", "--env-file", str(env_file), "-f", str(compose_file)]

    def configured_data_dir(self):
        config = json.loads(run_checked([*self.command, "config", "--format", "json"], "读取 Compose 配置", True))
        for volume in config["services"]["app"].get("volumes", []):
            if volume.get("type") == "bind" and volume.get("target") == "/data":
                return Path(volume["source"]).resolve()
        raise RuntimeError("Compose 未配置 /data 的持久化绑定目录。")

    def is_running(self):
        container_ids = run_checked([*self.command, "ps", "--all", "--quiet", "app"], "读取服务状态", True).splitlines()
        if not container_ids:
            return False
        if any(not re.fullmatch(r"[a-f0-9]{12,64}", value) for value in container_ids):
            raise RuntimeError("Docker 返回了无法识别的容器标识。")
        states = run_checked(["docker", "inspect", "--format", "{{.State.Status}}", *container_ids], "读取容器状态", True)
        return any(state in ("running", "restarting", "paused") for state in states.splitlines())

    def stop(self):
        run_checked([*self.command, "stop", "--timeout", "30", "app"], "停止服务")
        if self.is_running():
            raise RuntimeError("服务尚未停止，取消备份或恢复。")

    def start(self, force_recreate=False):
        command = [*self.command, "up", "-d", "--no-deps", "--wait", "--wait-timeout", "90"]
        if force_recreate:
            command.append("--force-recreate")
        run_checked([*command, "app"], "启动并检查服务")


class SystemdService:
    def __init__(self, name):
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", name):
            raise ValueError("systemd 服务名称无效。")
        self.name = name

    def is_running(self):
        state = run_checked(["systemctl", "show", "--property=ActiveState", "--value", self.name], "读取 systemd 状态", True).strip()
        return state in ("active", "activating", "reloading", "deactivating")

    def stop(self):
        run_checked(["systemctl", "stop", self.name], "停止 systemd 服务")
        if self.is_running():
            raise RuntimeError("服务尚未停止。")

    def start(self, force_recreate=False):
        run_checked(["systemctl", "start", self.name], "启动 systemd 服务")
        for attempt in range(30):
            try:
                with urllib.request.urlopen("http://127.0.0.1:3197/api/health", timeout=1) as response:
                    if response.status == 200 and json.load(response).get("ok") is True and self.is_running():
                        return
            except Exception:
                pass
            time.sleep(0.5)
        raise RuntimeError("systemd 服务启动后的健康检查未通过。")


@contextmanager
def maintenance_lock(data_dir):
    data_dir.parent.mkdir(parents=True, exist_ok=True)
    path = data_dir.parent / f".{data_dir.name}.maintenance.lock"
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("已有安装、备份或恢复任务正在使用此数据目录。")
        yield
    finally:
        os.close(descriptor)


def validate_database(data_dir):
    database = data_dir / "library.sqlite"
    if not database.is_file() or database.is_symlink():
        raise ValueError("数据中缺少普通文件 library.sqlite。")
    uri = "file:" + urllib.parse.quote(str(database.resolve())) + "?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    try:
        if connection.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite 完整性检查未通过。")
        schema_version = connection.execute("PRAGMA user_version").fetchone()[0]
        if schema_version not in SUPPORTED_SCHEMA_VERSIONS:
            raise ValueError("备份数据库版本不受当前服务支持；请先核对代码版本。")
        return schema_version
    finally:
        connection.close()


def checksum(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def reject_special_files(member):
    if not member.isdir() and not member.isfile():
        raise ValueError("数据目录包含符号链接、硬链接或特殊文件，取消归档。")
    return member


def create_backup(data_dir, output_dir, service):
    data_dir = Path(data_dir).resolve()
    output_dir = Path(output_dir).resolve()
    if output_dir == data_dir or data_dir in output_dir.parents:
        raise ValueError("备份目录必须位于数据目录之外。")
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    destination = output_dir / f"lajiao-knowledge-{stamp}.tar.gz"
    temporary = destination.with_suffix(destination.suffix + ".partial")
    running = service.is_running()
    # Stop even an apparently inactive service, cancelling a pending automatic restart.
    service.stop()
    try:
        schema_version = validate_database(data_dir)
        manifest = json.dumps({"format": FORMAT, "formatVersion": 1, "createdAt": stamp, "schemaVersion": schema_version}, ensure_ascii=False).encode("utf-8")
        import io
        with temporary.open("xb") as output:
            os.chmod(temporary, 0o600)
            with tarfile.open(fileobj=output, mode="w:gz") as archive:
                info = tarfile.TarInfo("backup-manifest.json")
                info.size = len(manifest)
                info.mode = 0o600
                archive.addfile(info, io.BytesIO(manifest))
                archive.add(data_dir, arcname="data", recursive=True, filter=reject_special_files)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, destination)
        digest = checksum(destination)
        digest_file = Path(str(destination) + ".sha256")
        digest_file.write_text(f"{digest}  {destination.name}\n", encoding="utf-8")
        os.chmod(digest_file, 0o600)
    finally:
        if temporary.exists():
            temporary.unlink()
        if running:
            try:
                service.start()
            except Exception as error:
                if destination.exists() and Path(str(destination) + ".sha256").exists():
                    raise RuntimeError(f"数据备份已生成于 {destination}，但服务重启失败；请检查服务状态。") from error
                raise
    return destination


def extract_checked(archive_path, staging_dir, max_bytes=MAX_RESTORE_BYTES):
    archive_path = Path(archive_path)
    checksum_file = Path(str(archive_path) + ".sha256")
    if not checksum_file.is_file():
        raise ValueError("缺少同名 .sha256 校验文件。")
    fields = checksum_file.read_text(encoding="utf-8").split()
    expected = fields[0] if fields else ""
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or not hmac.compare_digest(expected, checksum(archive_path)):
        raise ValueError("备份 SHA-256 校验失败。")
    staging_dir = Path(staging_dir)
    seen = set()
    total = 0
    available_bytes = shutil.disk_usage(staging_dir).free
    manifest = None
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            if name.is_absolute() or ".." in name.parts or "\\" in member.name or not name.parts or member.name in seen:
                raise ValueError("归档包含重复记录或不安全路径。")
            seen.add(member.name)
            if name.parts[0] not in ("data", "backup-manifest.json"):
                raise ValueError("归档包含数据目录之外的文件。")
            reject_special_files(member)
            if member.size < 0:
                raise ValueError("归档文件长度无效。")
            total += member.size
            if total > max_bytes or total > available_bytes:
                raise ValueError("恢复数据超过限制或可用磁盘空间。")
            if name.parts[0] == "backup-manifest.json":
                if len(name.parts) != 1 or not member.isfile() or member.size > 16384:
                    raise ValueError("备份清单无效。")
                with archive.extractfile(member) as source:
                    manifest = json.load(source)
                continue
            target = staging_dir.joinpath(*name.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o700)
                continue
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with archive.extractfile(member) as source, target.open("xb") as output:
                os.chmod(target, 0o600)
                shutil.copyfileobj(source, output, length=1024 * 1024)
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT or manifest.get("formatVersion") != 1 or type(manifest.get("schemaVersion")) is not int or manifest.get("schemaVersion") not in SUPPORTED_SCHEMA_VERSIONS:
        raise ValueError("这不是当前服务支持的备份格式。")
    data = staging_dir / "data"
    if validate_database(data) != manifest["schemaVersion"]:
        raise ValueError("备份清单与 SQLite 数据库版本不一致。")
    return data


def set_owner(data_dir, uid, gid):
    for root, directories, files in os.walk(data_dir, followlinks=False):
        os.chown(root, uid, gid)
        os.chmod(root, 0o700)
        for filename in files:
            file_path = Path(root) / filename
            os.chown(file_path, uid, gid)
            os.chmod(file_path, 0o600)


def invalidate_restored_sessions(data_dir):
    connection = sqlite3.connect(data_dir / "library.sqlite")
    try:
        if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").fetchone():
            connection.execute("DELETE FROM sessions")
            connection.commit()
    finally:
        connection.close()


def restore_backup(archive_path, data_dir, service, uid, gid, max_bytes=MAX_RESTORE_BYTES):
    data_dir = Path(data_dir).resolve()
    if data_dir == Path("/") or (data_dir.exists() and any(data_dir.iterdir()) and not (data_dir / "library.sqlite").is_file()):
        raise ValueError("目标不是空目录或已识别的学习库数据目录。")
    data_dir.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{data_dir.name}-restore-", dir=data_dir.parent))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    previous = data_dir.parent / f"{data_dir.name}.before-restore-{stamp}"
    failed = data_dir.parent / f"{data_dir.name}.failed-restore-{stamp}"
    running = False
    moved_old = False
    moved_new = False
    stopped = False
    rollback_failed = False
    try:
        restored = extract_checked(archive_path, staging, max_bytes)
        # A restored backup must not revive browser sessions that were logged out later.
        invalidate_restored_sessions(restored)
        set_owner(restored, uid, gid)
        running = service.is_running()
        service.stop()
        stopped = running
        if data_dir.exists():
            os.replace(data_dir, previous)
            moved_old = True
        os.replace(restored, data_dir)
        moved_new = True
        if running:
            service.start(force_recreate=True)
            stopped = False
        return previous if moved_old else None
    except Exception as original:
        if moved_new:
            try:
                if service.is_running():
                    service.stop()
                os.replace(data_dir, failed)
                moved_new = False
                if moved_old:
                    os.replace(previous, data_dir)
                    moved_old = False
                if running:
                    service.start(force_recreate=True)
                    stopped = False
            except Exception:
                rollback_failed = True
                raise RuntimeError(f"恢复失败且自动回滚未完成；请停服检查 {previous} 与 {failed}，不要删除旧数据。") from original
        elif moved_old:
            os.replace(previous, data_dir)
            moved_old = False
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        if stopped and not moved_new and data_dir.exists() and not rollback_failed:
            service.start(force_recreate=True)


def add_common(parser):
    parser.add_argument("--mode", choices=["compose", "systemd"], default="compose")
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--env-file", type=Path, default=DEPLOY_DIR / ".env")
    parser.add_argument("--compose-file", type=Path, default=DEPLOY_DIR / "compose.yml")
    parser.add_argument("--service", default="lajiao-knowledge")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("backup", help="停止服务后备份完整数据，再恢复原运行状态")
    add_common(backup)
    backup.add_argument("--output-dir", type=Path, default=Path("/var/backups/lajiao-knowledge"))
    restore = commands.add_parser("restore", help="校验归档，停服替换数据；保留旧目录用于回滚")
    add_common(restore)
    restore.add_argument("archive", type=Path)
    restore.add_argument("--confirm-replace", action="store_true")
    restore.add_argument("--max-bytes", type=int, default=MAX_RESTORE_BYTES)
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise ValueError("请使用 sudo 执行备份/恢复，以保护含有个人资料的归档和配置。")
    if args.command == "restore" and not args.confirm_replace:
        raise ValueError("恢复将替换当前数据；审阅路径后显式添加 --confirm-replace。")
    if args.mode == "compose":
        service = ComposeService(args.env_file, args.compose_file)
        data_dir = service.configured_data_dir()
        if args.data_dir and args.data_dir.resolve() != data_dir:
            raise ValueError("--data-dir 与 Compose 实际挂载不一致；不能对错误目录执行维护。")
        uid, gid = 1000, 1000
    else:
        service = SystemdService(args.service)
        data_dir = (args.data_dir or Path("/var/lib/lajiao-knowledge")).resolve()
        account = pwd.getpwnam("lajiao-knowledge")
        uid, gid = account.pw_uid, account.pw_gid
    with maintenance_lock(data_dir):
        if args.command == "backup":
            destination = create_backup(data_dir, args.output_dir, service)
            print(f"一致性备份完成：{destination}")
            print("请把归档和 .sha256 文件一起复制到另一处受保护存储。")
        else:
            previous = restore_backup(args.archive, data_dir, service, uid, gid, args.max_bytes)
            print("备份已恢复；服务保持恢复前的运行/停止状态。")
            if previous:
                print(f"旧数据保留在：{previous}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, sqlite3.Error, tarfile.TarError, KeyError) as error:
        raise SystemExit(str(error))
