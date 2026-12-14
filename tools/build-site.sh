#!/usr/bin/env bash
# Builds the website tree in <dir>: what a browser loads, nothing else.
#   tools/build-site.sh <dir>
#   app/                     the web app (web/app without dev/)
#   echo.apk, android.json   the Android app and what it checks for updates (version, size, SHA-256,
#                            Echo's ML-DSA-87 signature of these: tools/update-key.js)
#   .well-known/assetlinks.json   Android App Links: Echo links open in the app signed with this key
# The home page (elixirecho.org/, /fr/, /de/, /zh/) lives in its own repository (elixirecho-site): not here.
# Used by tools/deploy-site.sh (elixirecho.org) and tools/publish-app.sh (the GitHub Pages mirror).
set -eu
cd "$(dirname "$0")/.."
OUT="$1"
mkdir -p "$OUT"
cp -R web/app "$OUT/app"
rm -rf "$OUT/app/dev"
BT="${ANDROID_HOME:-$HOME/Library/Android/sdk}/build-tools/35.0.0"
APK="$(ls -t android/build/echo-*.apk 2>/dev/null | head -1 || true)"
if [ -n "$APK" ]; then
  cp "$APK" "$OUT/echo.apk"
  BADGING="$("$BT/aapt2" dump badging "$APK" | head -1)"
  VCODE="$(echo "$BADGING" | sed -E "s/.*versionCode='([0-9]+)'.*/\1/")"
  VNAME="$(echo "$BADGING" | sed -E "s/.*versionName='([^']*)'.*/\1/")"
  printf '{"versionCode":%s,"versionName":"%s","size":%s,"sha256":"%s","url":"echo.apk"}\n' "$VCODE" "$VNAME" "$(wc -c < "$APK" | tr -d ' ')" "$(shasum -a 256 "$APK" | cut -d' ' -f1)" > "$OUT/android.json"
  # Echo's own post-quantum signature (the app installs only a signed announcement): key in the Keychain.
  deno run --allow-run=security --allow-read --allow-write --config bots/deno.json tools/update-key.js sign "$OUT/android.json" >/dev/null \
    || { echo "android.json could not be signed (tools/update-key.js, Keychain item echo-update-mldsa)"; exit 1; }
  CERT="$("$BT/apksigner" verify --print-certs "$APK" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1 | tr 'a-f' 'A-F' | sed 's/../&:/g; s/:$//')"
  mkdir -p "$OUT/.well-known"
  printf '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"io.github.leag1234.echo","sha256_cert_fingerprints":["%s"]}}]\n' "$CERT" > "$OUT/.well-known/assetlinks.json"
  echo "android: $(cat "$OUT/android.json")"
else echo "note: no APK in android/build (tools/build-android.sh release)"; fi
