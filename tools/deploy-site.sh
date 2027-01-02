#!/usr/bin/env bash
# Deploys the website to elixirecho.org (the web server: /var/www/elixirecho, no root needed).
#   tools/deploy-site.sh [user@host]      default: the one in ~/.config/echo/deploy-host (kept out of the repository)
# One-time server setup: tools/server/setup-elixirecho.sh.
set -eu
cd "$(dirname "$0")/.."
# Security audit first (libraries, known vulnerabilities, code, Android, secrets): nothing goes out if it blocks.
python3 tools/audit.py || { echo "security audit: blocked, nothing published (report in docs/audit/)"; exit 1; }
HOST="${1:-$(cat "$HOME/.config/echo/deploy-host" 2>/dev/null || true)}"
[ -n "$HOST" ] || { echo "no server: give user@host, or put it in ~/.config/echo/deploy-host"; exit 1; }
python3 tools/oc_manifest.py --check >/dev/null || { echo "web/app/manifest.json does not match the files: run tools/oc_manifest.py --sign"; exit 1; }
WORK="$(mktemp -d)"
tools/build-site.sh "$WORK"
# The home page and its languages come from the site's own repository (elixirecho-site/deploy.sh): kept.
# So are the pictures of blog posts that link here (/blog-images/), uploaded by hand.
rsync -rlt --delete --chmod=D755,F644 \
  --filter='P /index.html' --filter='P /site.css' --filter='P /img/' --filter='P /fr/' --filter='P /de/' --filter='P /zh/' --filter='P /privacy/' --filter='P /blog-images/' \
  "$WORK/" "$HOST:/var/www/elixirecho/"
rm -rf "$WORK"
echo "deployed to https://elixirecho.org/app/"
