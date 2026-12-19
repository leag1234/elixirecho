#!/bin/sh
# Installs Echo's anonymous counter on the server. Run with sudo. Edits the live site file in place
# (never replaced by the repo copy), checks nginx, and puts everything back if the check fails.
set -e
SITE=/etc/nginx/sites-enabled/elixirecho.org
SRC=$(dirname "$0")
cp -p "$SITE" /etc/nginx/elixirecho.org.before-count
install -m 644 "$SRC/elixirecho-count.conf" /etc/nginx/conf.d/elixirecho-count.conf
install -m 644 "$SRC/elixirecho-count.logrotate" /etc/logrotate.d/elixirecho-count
install -d -m 755 /var/log/elixirecho
sed -i 's|^    access_log off;$|    access_log /var/log/elixirecho/count.log echocount if=$echocount; # anonymous counter: time, file, status|' "$SITE"
grep -q 'elixirecho/count.log' "$SITE" || { echo "access_log line not found, nothing changed"; cp -p /etc/nginx/elixirecho.org.before-count "$SITE"; rm -f /etc/nginx/conf.d/elixirecho-count.conf /etc/logrotate.d/elixirecho-count; exit 1; }
if nginx -t; then
  systemctl reload nginx
  echo "COUNTER ON"
else
  cp -p /etc/nginx/elixirecho.org.before-count "$SITE"
  rm -f /etc/nginx/conf.d/elixirecho-count.conf /etc/logrotate.d/elixirecho-count
  nginx -t && echo "nginx check failed: everything put back as it was"
  exit 1
fi
