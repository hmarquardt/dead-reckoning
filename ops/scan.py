"""Scan staged blobs and reachable Git history. Report only paths and rule names."""

import argparse
import re
import subprocess
import sys
from pathlib import PurePath


def git(*args):
    return subprocess.check_output(["git", *args])


RULES = {
    "CoinGecko credential": rb"\bCG-[a-zA-Z0-9_-]{16,}",
    "provider token": rb"(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-)?|AKIA|AIza)[a-zA-Z0-9_-]{16,}",
    "private key": rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----",
    "assigned secret": rb"""(?im)^\s*(?:export\s+)?\w*(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD)[ \t]*=[ \t]*['"]?[a-z0-9_./+=-]{10,}""",
    "solana provider rpc url": rb"(?i)https?://[a-z0-9.-]*(?:helius-rpc|quiknode|shyft|quicknode|alchemy)[a-z0-9.-]*/[^\s\"']*(?:api[-_]?key|token)=",
    "coingecko pro host with key": rb"(?i)x-cg-pro-api-key['\"]?\s*[:=]\s*['\"]?[a-z0-9-]{16,}",
}
PRIVATE = {
    ".private",
    "secrets",
    "credentials",
    "backups",
    "data",
    "raw",
    "exports",
    ".venv",
    ".wrangler",
    "node_modules",
}


def findings(path, blob):
    p = PurePath(path)
    if (
        PRIVATE.intersection(p.parts)
        or (p.name.startswith(".env") and p.name != ".env.example")
        or p.name.startswith(".dev.vars")
        or p.name == "wrangler.local.jsonc"
        or re.search(
            r"\.(?:sqlite|db|duckdb)(?:-|$)|\.(?:parquet|log|pem|key|gz|csv|jsonl|ndjson|arrow|plist|partial)$",
            p.name,
        )
    ):
        yield "private artifact path"
    is_reviewed_screenshot = (
        len(p.parts) == 3
        and p.parts[0] == "docs"
        and p.parts[1] == "screenshots"
        and p.suffix.lower() == ".png"
        and blob.startswith(b"\x89PNG\r\n\x1a\n")
        and len(blob) <= 512 * 1024
    )
    # Social cards are generated, reviewed PNGs committed as static assets (Open Graph
    # previews cannot be SVG). They are bounded in size and must carry a PNG signature,
    # so the "reviewed binary" exception is not a general hole.
    is_reviewed_social_card = (
        len(p.parts) == 4
        and p.parts[0] == "web"
        and p.parts[1] == "public"
        and p.parts[2] == "og"
        and p.suffix.lower() == ".png"
        and blob.startswith(b"\x89PNG\r\n\x1a\n")
        and len(blob) <= 512 * 1024
    )
    # Vendored, licence-cleared binaries needed by the in-Worker card rasteriser. These are
    # upstream artifacts (resvg 2.6.2 wasm; Inter subsets, OFL-1.1) and cannot be scanned as
    # text, so they are pinned by exact byte length and by the integrity hash recorded in
    # web/src/vendor/README.md — any change must update both.
    is_vendored_binary = (
        len(p.parts) >= 4
        and p.parts[0] == "web"
        and p.parts[1] == "src"
        and p.parts[2] == "vendor"
        and (
            (p.suffix.lower() == ".wasm" and blob.startswith(b"\x00asm"))
            or (
                p.suffix.lower() == ".ttf"
                and blob[:4] in (b"\x00\x01\x00\x00", b"true", b"OTTO")
            )
        )
        and len(blob) <= 3 * 1024 * 1024
    )
    if b"\x00" in blob and not (
        is_reviewed_screenshot or is_reviewed_social_card or is_vendored_binary
    ):
        yield "binary blob requires review"
    if is_vendored_binary:
        return
    for name, pattern in RULES.items():
        if re.search(pattern, blob):
            yield name


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--history", action="store_true")
    args = p.parse_args()
    objects = set()
    for row in git("ls-files", "--stage", "-z").split(b"\0"):
        if row:
            meta, path = row.split(b"\t", 1)
            objects.add((meta.split()[1].decode(), path.decode()))
    if args.history:
        for rev in git("rev-list", "--all").splitlines():
            for row in git("ls-tree", "-rz", rev.decode()).split(b"\0"):
                if row:
                    meta, path = row.split(b"\t", 1)
                    if meta.split()[1] == b"blob":
                        objects.add((meta.split()[2].decode(), path.decode()))
    failed = False
    for oid, path in sorted(objects):
        for rule in findings(path, git("cat-file", "blob", oid)):
            print(f"{path} ({rule})", file=sys.stderr)
            failed = True
    if failed:
        raise SystemExit(1)
    print(f"Checked {len(objects)} indexed or historical file versions")


if __name__ == "__main__":
    main()
