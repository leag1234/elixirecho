"""Write web/app/manifest.json: the SHA-256 of every file the web client may execute.

This is not a build: no file is transformed. The served bytes are the repository bytes,
and anyone can recompute this manifest from a checkout and compare its hash with the one
a client displays (footer "code xxxxxxxx") or carries in an invitation (&c=...).

    python3 tools/oc_manifest.py          # rewrite manifest.json + CSP hash, print the code hash
    python3 tools/oc_manifest.py --check  # exit 1 if manifest.json is stale
    python3 tools/oc_manifest.py --sign   # also sign it (manifest.sig) with the release key

Release signing: Ed25519 key at ~/.config/opencontact/release-ed25519.pem (never in the
repository). Its public key is pinned in sw.js; clients accept a signed manifest with a higher
"seq" without asking, and never go back to a lower one.
"""

import base64
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "web" / "app"
# sw.js cannot verify itself (the browser fetches it directly); everything else is in the manifest,
# including index.html and boot.js, which the service worker serves from its verified copy.
NOT_LISTED = {"sw.js", "manifest.json", "manifest.sig"}
KEY = Path.home() / ".config" / "opencontact" / "release-ed25519.pem"


LEFTOVERS = {".orig", ".rej", ".bak", ".swp"}  # of an editor or of patch: once shipped by mistake (December 28, 2026)


def files():
    left = [p.relative_to(APP).as_posix() for p in APP.rglob("*") if p.is_file() and p.suffix in LEFTOVERS]
    if left:
        sys.exit("leftover files in web/app, move them away first: " + ", ".join(sorted(left)))
    for p in sorted(APP.rglob("*")):
        rel = p.relative_to(APP).as_posix()
        if p.is_file() and rel not in NOT_LISTED and not rel.startswith("dev/") and not p.name.startswith(".") and p.suffix != ".md":
            yield rel, p


def main():
    # index.html first: its CSP carries the hash of the import map, and its own hash goes in the manifest.
    index = (APP / "index.html").read_text()
    importmap = re.search(r'<script type="importmap">(.*?)</script>', index, re.S).group(1)
    csp_hash = base64.b64encode(hashlib.sha256(importmap.encode()).digest()).decode()
    new_index = re.sub(r"'sha256-[^']*'", f"'sha256-{csp_hash}'", index, count=1)

    hashes = {}
    for rel, p in files():
        content = new_index.encode() if rel == "index.html" else p.read_bytes()
        hashes[rel] = base64.b64encode(hashlib.sha256(content).digest()).decode()
    # "seq" only moves when a file changes, so an unchanged tree keeps the same code hash.
    try:
        old = json.loads((APP / "manifest.json").read_text())
    except Exception:
        old = {}
    seq = old.get("seq", 0) if old.get("files") == hashes else int(time.time())
    manifest = {"files": hashes, "seq": seq}
    data = (json.dumps(manifest, indent=0, sort_keys=True) + "\n").encode()

    if "--check" in sys.argv:
        stale = (APP / "manifest.json").read_bytes() != data or new_index != index
        print("stale" if stale else "up to date")
        sys.exit(1 if stale else 0)

    (APP / "manifest.json").write_bytes(data)
    (APP / "index.html").write_text(new_index)
    print(f"{len(manifest['files'])} files, seq {seq}, code hash {hashlib.sha256(data).hexdigest()}")
    if "--sign" in sys.argv:
        sig = subprocess.run(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", str(KEY), "-in", str(APP / "manifest.json")],
                             check=True, capture_output=True).stdout
        (APP / "manifest.sig").write_text(base64.b64encode(sig).decode() + "\n")
        pub = subprocess.run(["openssl", "pkey", "-in", str(KEY), "-pubout", "-outform", "DER"], check=True, capture_output=True).stdout[-32:]
        print(f"signed with release key {base64.b64encode(pub).decode()}")
    elif (APP / "manifest.sig").exists():
        (APP / "manifest.sig").unlink()  # a stale signature would not match anyway: remove it


if __name__ == "__main__":
    main()
