#!/bin/sh
# Echo's anonymous counts from the server (tools/server/elixirecho-count.conf), per day:
#   APK     APK downloads: bytes sent divided by the APK's size (phones often fetch it in pieces)
#   updchk  update checks by the Android app (android.json)
#   web     the web app's code check (manifest.json): each launch, and each return to the foreground
#   site    home page visits, all languages
# These count downloads and openings, never people. Readable without sudo.
# Usage: tools/echo-stats.sh [days] [user@host]   (default 7 days; host from ~/.config/echo/deploy-host)
DAYS=${1:-7}
HOST="${2:-$(cat "$HOME/.config/echo/deploy-host" 2>/dev/null || true)}"
[ -n "$HOST" ] || { echo "no server: give user@host, or put it in ~/.config/echo/deploy-host"; exit 1; }
ssh "$HOST" "cd /var/log/elixirecho 2>/dev/null || { echo 'no counter yet'; exit 1; }
  { ls count.log.*.gz >/dev/null 2>&1 && zcat count.log.*.gz; cat count.log.1 count.log 2>/dev/null; }" |
awk -v days="$DAYS" '
  $4 != 200 && $4 != 206 && $4 != 304 { next }
  { d = substr($1, 1, 10) }
  $3 == "/echo.apk" && $2 == "GET" { apkb[d] += $5; if ($4 == 200 && $5 > size) size = $5 }
  $3 == "/android.json"      { upd[d]++ }
  $3 == "/app/manifest.json" { web[d]++ }
  $3 ~ /index\.html$/        { site[d]++ }
  { seen[d] = 1 }
  END {
    n = 0; for (d in seen) list[++n] = d
    for (i = 1; i <= n; i++) for (j = i + 1; j <= n; j++) if (list[j] < list[i]) { t = list[i]; list[i] = list[j]; list[j] = t }
    if (!size) size = 4000000  # no complete download seen: about the size of the APK
    printf "%-10s  %6s  %8s  %8s  %6s\n", "day (UTC)", "APK", "updchk", "web", "site"
    for (i = (n > days ? n - days + 1 : 1); i <= n; i++) { d = list[i]
      printf "%-10s  %6d  %8d  %8d  %6d\n", d, int(apkb[d] / size + 0.5), upd[d], web[d], site[d] }
  }'
