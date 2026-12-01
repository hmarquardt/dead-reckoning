"""Install or stop the local, user-scoped launchd collector."""

import argparse
import os
import plistlib
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LABEL = "com.elasticbanana.dead-reckoning"
DOMAIN = f"gui/{os.getuid()}"
TARGET = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["install", "stop"])
    args = p.parse_args()
    os.umask(0o077)
    if args.action == "stop":
        subprocess.run(["launchctl", "bootout", f"{DOMAIN}/{LABEL}"], check=False)
        TARGET.unlink(missing_ok=True)
        return
    private = ROOT / ".private"
    private.mkdir(mode=0o700, exist_ok=True)
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    spec = {
        "Label": LABEL,
        "ProgramArguments": [
            str(ROOT / ".venv/bin/python"),
            "-m",
            "observatory",
            "tick",
        ],
        "WorkingDirectory": str(ROOT),
        "RunAtLoad": True,
        "StartInterval": 60,
        "StandardOutPath": str(private / "service.log"),
        "StandardErrorPath": str(private / "errors.log"),
    }
    if TARGET.exists() and plistlib.loads(TARGET.read_bytes()) != spec:
        raise SystemExit("Existing launch agent has different settings")
    TARGET.write_bytes(plistlib.dumps(spec))
    if subprocess.run(
        ["launchctl", "print", f"{DOMAIN}/{LABEL}"], capture_output=True, check=False
    ).returncode:
        subprocess.run(["launchctl", "bootstrap", DOMAIN, str(TARGET)], check=True)


if __name__ == "__main__":
    main()
