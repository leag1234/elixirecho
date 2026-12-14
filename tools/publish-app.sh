#!/usr/bin/env bash
# Publishes the website (tools/build-site.sh) to the GitHub Pages mirror, Echo's first address: links made
# there keep working, and Android apps installed from there find their update (which moves them to
# elixirecho.org). The site itself is deployed with tools/deploy-site.sh.
#   tools/publish-app.sh [remote]      default: git@github.com:leag1234/echo-app.git
set -eu
cd "$(dirname "$0")/.."
# Security audit first (libraries, known vulnerabilities, code, Android, secrets): nothing goes out if it blocks.
python3 tools/audit.py || { echo "security audit: blocked, nothing published (report in docs/audit/)"; exit 1; }
REMOTE="${1:-git@github.com:leag1234/echo-app.git}"
HASH="$(python3 -c 'import json; print(json.load(open("web/app/manifest.json")).get("hash", "")[:12])' 2>/dev/null || true)"
WORK="$(mktemp -d)"
if ! git clone -q "$REMOTE" "$WORK" 2>/dev/null; then git init -q "$WORK"; git -C "$WORK" remote add origin "$REMOTE"; fi
find "$WORK" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
tools/build-site.sh "$WORK"
# The mirror's root: to the website (the home page itself lives in its own repository).
printf '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=https://elixirecho.org/"><title>Elixir Echo</title><a href="https://elixirecho.org/">elixirecho.org</a>\n' > "$WORK/index.html"
touch "$WORK/.nojekyll" # files starting with "_" (vendored libraries) must be served as they are
cat > "$WORK/README.md" <<'MD'
# Echo (web app)

The web application of Echo, a private, end-to-end encrypted messenger. Its address is now
https://elixirecho.org/app/; this copy keeps older links working. Published automatically from the source
repository; the app
checks every file against its signed release manifest before running it.

A personal project by [Gaël Duval](https://gaelduval.com).
MD
cd "$WORK"
git add -A
git -c user.name="$(git -C "$OLDPWD" config user.name 2>/dev/null || echo Echo)" commit -q -m "Echo web app${HASH:+ (code $HASH)}" || { echo "nothing to publish"; exit 0; }
git branch -M main
git push -q origin main
echo "published to $REMOTE"
