#!/usr/bin/env bash
# One-time setup of the push forwarder route (run once, with sudo):
#   sudo bash setup-push.sh
# Lets gael's user service run without a login session, and publishes it as https://elixirecho.org/push.
set -eu
loginctl enable-linger gael
install -m 644 "$(dirname "$0")/elixirecho-push.conf" /etc/nginx/snippets/elixirecho-push.conf
SITE=/etc/nginx/sites-available/elixirecho.org
grep -q "snippets/elixirecho-push.conf" "$SITE" || sed -i 's|^\(\s*root /var/www/elixirecho;\)|\1\n    include /etc/nginx/snippets/elixirecho-push.conf;|' "$SITE"
nginx -t
systemctl reload nginx
echo "push forwarder published at https://elixirecho.org/push"
