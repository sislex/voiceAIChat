"""Run on the build machine before invoking the installed release launcher."""
import base64
import gzip
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time

root = Path.home() / ".sislexa"
target = root / "bin/sislexa-release-train-launcher"
logs = root / "logs/release-train"
expected = sys.argv[1]


def matches():
    if target.is_symlink() or target.parent.is_symlink() or root.is_symlink():
        raise ValueError("unsafe launcher path")
    return target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == expected


def check_idle():
    if not logs.exists():
        return
    for pid in logs.iterdir():
        if pid.suffix != ".pid" or pid.with_suffix(".exit").exists():
            continue
        try:
            os.kill(int(pid.read_text().strip()), 0)
        except ProcessLookupError:
            continue
        sys.exit(76)


def install():
    data = gzip.decompress(base64.b64decode(sys.argv[2], validate=True))
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("invalid payload")
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=target.name + ".tmp-", delete=False) as out:
        temp = Path(out.name)
        try:
            out.write(data)
            out.close()
            subprocess.run(["zsh", "-n", str(temp)], check=True)
            temp.chmod(0o755)
            prefix = target.name + ".bak-"
            backups = sorted(p for p in target.parent.iterdir()
                             if re.fullmatch(re.escape(prefix) + r"[0-9]{19}", p.name)
                             and not p.is_symlink() and p.is_file())
            backup = target.with_name(prefix + str(time.time_ns()))
            os.link(target, backup)
            try:
                for old in backups[:-2]:
                    old.unlink()
                os.replace(temp, target)
            except Exception:
                backup.unlink()
                raise
        finally:
            temp.unlink(missing_ok=True)


def sync():
    if matches() and stat.S_IMODE(target.stat().st_mode) == 0o755:
        return
    # Before the first job the launcher has no log directory or PID files.
    lock = logs / ".launch" if logs.exists() else target.parent / (target.name + ".lock")
    try:
        lock.mkdir()
    except FileExistsError:
        sys.exit(75)
    try:
        check_idle()
        if matches():
            if target.stat().st_nlink != 1:
                raise ValueError("shared launcher")
            target.chmod(0o755)
        else:
            install()
    finally:
        lock.rmdir()


try:
    if len(sys.argv) == 2:
        print("match" if matches() else "mismatch")
    else:
        sync()
except Exception:
    sys.exit(73)
