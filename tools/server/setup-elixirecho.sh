#!/usr/bin/env bash
# One-time setup of elixirecho.org on the web server (run once, with sudo, after the DNS points to it):
#   sudo bash setup-elixirecho.sh
# Creates /var/www/elixirecho (owned by gael: later updates need no root), installs the nginx site,
# and gets the HTTPS certificate with certbot (renewed automatically, like the other sites).
set -eu
install -d -o gael -g gael /var/www/elixirecho
install -m 644 "$(dirname "$0")/elixirecho.org.nginx" /etc/nginx/sites-available/elixirecho.org
ln -sf /etc/nginx/sites-available/elixirecho.org /etc/nginx/sites-enabled/elixirecho.org
nginx -t
systemctl reload nginx
certbot --nginx -d elixirecho.org -d www.elixirecho.org --redirect
echo "elixirecho.org ready"
