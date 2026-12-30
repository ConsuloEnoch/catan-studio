"""Opt-in remote rooms. Adapted from the included Studio GPL multiplayer launcher."""

from __future__ import annotations

import hashlib
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

_RELEASE = "2026.12.2"
_SHA256 = "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"
_TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b")


def public_origin(value: str) -> str:
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError as exc:
        raise RuntimeError("Invalid public URL") from exc
    if (
        not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", value)
        or not parsed.hostname
        or port == 0
    ):
        raise RuntimeError("Provide an HTTPS origin, e.g. https://play.example.org")
    return f"https://{parsed.hostname}" + (f":{port}" if port and port != 443 else "")


def tunnel_binary(directory: Path) -> str:
    binary = shutil.which("cloudflared")
    if binary:
        return binary
    if os.name != "nt":
        raise RuntimeError("Install cloudflared or use --public-url with a reverse proxy")
    shared = (
        Path(__file__).resolve().parents[2]
        / "catan-studio"
        / "data"
        / "tools"
        / f"cloudflared-{_RELEASE}.exe"
    )
    if shared.is_file():
        with shared.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() == _SHA256:
                return str(shared)
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"cloudflared-{_RELEASE}.exe"
    if target.is_file():
        with target.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() == _SHA256:
                return str(target)
    url = f"https://github.com/cloudflare/cloudflared/releases/download/{_RELEASE}/cloudflared-windows-amd64.exe"
    print(f"Downloading official cloudflared {_RELEASE} for Windows x64 ...")
    temp = target.with_suffix(f".{secrets.token_hex(6)}.part")
    try:
        with urlopen(url, timeout=45) as source, temp.open("xb") as out:
            shutil.copyfileobj(source, out)
        with temp.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != _SHA256:
                raise RuntimeError("cloudflared checksum mismatch. Download rejected.")
        temp.replace(target)
    except OSError as exc:
        raise RuntimeError(
            "Download failed. Install cloudflared on PATH or use --public-url."
        ) from exc
    finally:
        temp.unlink(missing_ok=True)
    return str(target)


def quick_tunnel(binary: str, local_url: str):
    return _temporary([binary, "tunnel", "--url", local_url], _TUNNEL_URL, "Cloudflare")


# Matched against https://localhost.run/docs/security, 2026-12-30.
# Only a server public key. Do not trust an unverified key on first use.
HOST_KEY = (
    "localhost.run ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILVqOuSMnyeGDVO1lG6EaG5In/dXABCchhmHKkuRU2s9"
)
LHR_ORIGIN = re.compile(r"[a-z0-9-]{9,63}\.(?:app\.)?(?:lhr\.life|localhost\.run)")


def relay_address(line: str) -> str | None:
    try:
        address = json.loads(line)["data"]["address"]
    except (ValueError, KeyError, TypeError):
        return None
    if isinstance(address, str) and LHR_ORIGIN.fullmatch(address):
        return "https://" + address
    return None


@contextmanager
def relay(local_url: str) -> Iterator[str]:
    """Forward exactly the loopback room listener using the free nokey service."""
    ssh = shutil.which("ssh")
    if not ssh:
        raise RuntimeError("未找到 OpenSSH 客户端，请启用 Windows OpenSSH 客户端或改用局域网。")
    url = urlsplit(local_url)
    if url.hostname != "127.0.0.1" or not url.port:
        raise ValueError("expected a loopback listener")
    with tempfile.TemporaryDirectory(prefix="sea-relay-") as temp:
        path = Path(temp)
        (path / "known_hosts").write_text(HOST_KEY + "\n", encoding="ascii")
        (path / "config").write_text("", encoding="ascii")
        args = [
            ssh,
            "-F",
            "config",
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "HostKeyAlgorithms=ssh-ed25519",
            "-o",
            "UserKnownHostsFile=known_hosts",
            "-o",
            "GlobalKnownHostsFile=known_hosts",
            "-o",
            "UpdateHostKeys=no",
            "-o",
            "ForwardAgent=no",
            "-o",
            "IdentityAgent=none",
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "IdentityFile=none",
            "-o",
            "PubkeyAuthentication=no",
            "-o",
            "PasswordAuthentication=no",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "ConnectTimeout=20",
            "-o",
            "ServerAliveInterval=25",
            "-o",
            "ServerAliveCountMax=3",
            "-R",
            f"80:127.0.0.1:{url.port}",
            "nokey@localhost.run",
            "--",
            "--output",
            "json",
        ]
        with _temporary(args, LHR_ORIGIN, "localhost.run", path) as address:
            yield address


@contextmanager
def _temporary(
    args: list[str], pattern: re.Pattern[str], name: str, directory: Path | None = None
) -> Iterator[str]:
    ready: queue.Queue[str] = queue.Queue()
    diagnostic: deque[str] = deque(maxlen=6)
    child = subprocess.Popen(
        args,
        cwd=directory,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        encoding="utf-8",
        errors="replace",
    )

    def follow() -> None:
        assert child.stdout is not None
        for line in child.stdout:
            if pattern is LHR_ORIGIN:
                address = relay_address(line)
                if address:
                    ready.put(address)
                if line.strip() and not line.lstrip().startswith("{"):
                    diagnostic.append(line.strip()[:160])
                continue
            if line.strip():
                diagnostic.append(line.strip()[:340])
            match = pattern.search(line)
            if match:
                ready.put(match.group())
            if " ERR " in line:
                print(line.rstrip())
        ready.put("")
        print("Public tunnel closed.")

    threading.Thread(target=follow, daemon=True).start()
    try:
        try:
            origin = ready.get(timeout=50)
        except queue.Empty as exc:
            raise RuntimeError(f"{name} 申请临时入口超时。" + " ".join(diagnostic)[-470:]) from exc
        if not origin:
            reason = " ".join(diagnostic)
            if name == "Cloudflare" and "status 429" in reason:
                raise RuntimeError(
                    "Cloudflare 暂时限制创建免费隧道 (HTTP 429)。"
                    "可用 start_relay.cmd 开启备用入口，或用 --public-url 配置 HTTPS 反向代理。"
                )
            raise RuntimeError(f"{name} 隧道未建立。" + reason)
        yield origin
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if child.stdout:
            child.stdout.close()
