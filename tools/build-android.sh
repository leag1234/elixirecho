#!/usr/bin/env bash
# Builds the Echo Android app (android/) with the Android SDK's own tools: no Gradle, no dependency.
#   tools/build-android.sh            debuggable build (WebView inspectable from a computer)
#   tools/build-android.sh release    release build
# Output: android/build/echo-<version>.apk. The web app (web/app without dev/) goes into the APK as is.
# Needs: an Android SDK (ANDROID_HOME, default ~/Library/Android/sdk) with platforms/android-35 and
# build-tools 35.0.0, and a JDK 17+. Signing key: ECHO_KEYSTORE / ECHO_KEYSTORE_PASS, else the release
# key ~/.config/echo/android-release.jks (password in the macOS Keychain), else a development key
# created in ~/.config/echo/. Never in the repository.
set -eu
cd "$(dirname "$0")/.."
MODE="${1:-debug}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-35/android.jar"
OUT=android/build
for f in "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner" "$JAR"; do [ -e "$f" ] || { echo "missing: $f"; exit 1; }; done

# Version: the release manifest's sequence number (always increasing) and the code hash.
python3 tools/oc_manifest.py --check >/dev/null 2>&1 || { echo "web/app/manifest.json does not match the files: run tools/oc_manifest.py --sign"; exit 1; }
SEQ="$(python3 -c 'import json; print(json.load(open("web/app/manifest.json"))["seq"])')"
SEQ="${ECHO_VERSION_CODE:-$SEQ}" # tests only: another version code for the same code (an update to install)
HASH="$(shasum -a 256 web/app/manifest.json | cut -c1-12)"
NAME="0.1.$SEQ"

rm -rf "$OUT"; mkdir -p "$OUT/assets" "$OUT/gen" "$OUT/classes" "$OUT/dex"
rsync -a --exclude dev web/app/ "$OUT/assets/app/"

"$BT/aapt2" compile --dir android/res -o "$OUT/res.zip"
DEBUG_FLAG=(); [ "$MODE" = "release" ] || DEBUG_FLAG=(--debug-mode)
MANIFEST=android/AndroidManifest.xml; DEBUG_RES=()
if [ "$MODE" != "release" ]; then
  # Debug builds only: plain HTTP to 127.0.0.1, for update tests on a phone (Updater.home, adb reverse).
  mkdir -p "$OUT/res-debug/xml"
  cat > "$OUT/res-debug/xml/net_debug.xml" <<'XML'
<network-security-config>
    <domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain></domain-config>
</network-security-config>
XML
  "$BT/aapt2" compile "$OUT/res-debug/xml/net_debug.xml" -o "$OUT/"
  DEBUG_RES=("$OUT/xml_net_debug.xml.flat")
  # And the offline mode's test switch (MeshControl: adb broadcasts, only adb/shell hold DUMP): never in a release.
  sed -e 's|<application|<application android:networkSecurityConfig="@xml/net_debug"|' \
      -e 's|^\( *\)<service android:name=".CallService"|\1<receiver android:name=".MeshControl" android:exported="true" android:permission="android.permission.DUMP"><intent-filter><action android:name="io.github.leag1234.echo.MESH" /></intent-filter></receiver>&|' \
      android/AndroidManifest.xml > "$OUT/AndroidManifest.xml"
  grep -q '".MeshControl"' "$OUT/AndroidManifest.xml" || { echo "debug manifest: MeshControl not added"; exit 1; }
  MANIFEST="$OUT/AndroidManifest.xml"
fi
RENAME=()
if [ -n "${ECHO_APP_ID:-}" ] || [ -n "${ECHO_APP_LABEL:-}" ]; then
  PACKAGE_MANIFEST="$OUT/AndroidManifest-package.xml"
  cp "$MANIFEST" "$PACKAGE_MANIFEST"
  if [ -n "${ECHO_APP_ID:-}" ]; then
    sed "s|io.github.leag1234.echo.files|${ECHO_APP_ID}.files|; s|io.github.leag1234.echo.MESH|${ECHO_APP_ID}.MESH|" "$MANIFEST" > "$PACKAGE_MANIFEST"
    RENAME=(--rename-manifest-package "$ECHO_APP_ID")
  fi
  if [ -n "${ECHO_APP_LABEL:-}" ]; then
    sed "s|android:label=\"@string/app_name\"|android:label=\"${ECHO_APP_LABEL}\"|" "$PACKAGE_MANIFEST" > "$PACKAGE_MANIFEST.tmp"
    mv "$PACKAGE_MANIFEST.tmp" "$PACKAGE_MANIFEST"
  fi
  MANIFEST="$PACKAGE_MANIFEST"
fi
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$JAR" --manifest "$MANIFEST" -A "$OUT/assets" \
  --min-sdk-version 34 --target-sdk-version 35 --version-code "$SEQ" --version-name "$NAME" \
  --java "$OUT/gen" "${DEBUG_FLAG[@]}" ${RENAME[@]+"${RENAME[@]}"} "$OUT/res.zip" ${DEBUG_RES[@]+"${DEBUG_RES[@]}"}

cat > "$OUT/gen/io/github/leag1234/echo/BuildConfigVersion.java" <<EOF
package io.github.leag1234.echo;
final class BuildConfigVersion { static final String NAME = "$NAME ($HASH)"; }
EOF
# Libraries inside the app (android/libs, checked against android/libs/LIBS.json by tools/audit.py):
# Tor for Android (tor-android) and the WebView's proxy setting (androidx.webkit).
# tor-android's classes are built for a newer Java: compiled against a declaration-only stand-in
# (android/libs/tor-android/compile-stub, never packaged), converted by build-tools 36.1's d8.
mkdir -p "$OUT/stubs"
javac -nowarn -source 17 -target 17 -classpath "$JAR" -d "$OUT/stubs" android/libs/tor-android/compile-stub/org/torproject/jni/TorService.java
LIBJARS="$OUT/stubs:android/libs/androidx-webkit/classes.jar"
javac -nowarn -source 17 -target 17 -encoding UTF-8 -classpath "$JAR:$LIBJARS" -d "$OUT/classes" \
  $(find android/src "$OUT/gen" -name '*.java') 2>&1 | grep -v "bootstrap classpath\|^warning\|^1 warning" || true
[ -f "$OUT/classes/io/github/leag1234/echo/MainActivity.class" ] || { echo "javac failed"; exit 1; }
D8="$SDK/build-tools/36.1.0/d8"; [ -x "$D8" ] || { echo "missing: $D8 (build-tools 36.1.0, for tor-android)"; exit 1; }
"$D8" $([ "$MODE" = "release" ] && echo --release || echo --debug) --min-api 34 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class' -not -path "*/org/torproject/*") android/libs/tor-android/classes.jar android/libs/androidx-webkit/classes.jar 2>&1 | grep -v "^Warning\|Type .* was not found\|missing class\|^\s*$" || true
(cd "$OUT/dex" && zip -q -j ../unsigned.apk classes*.dex)
# Tor's native library (64-bit ARM phones; every phone on Android 14 or later is one).
mkdir -p "$OUT/native/lib/arm64-v8a" && cp android/libs/tor-android/jni/arm64-v8a/libtor.so "$OUT/native/lib/arm64-v8a/"
(cd "$OUT/native" && zip -q -r ../unsigned.apk lib)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

# Release key: ~/.config/echo/android-release.jks, its password in the macOS Keychain (echo-android-release).
# Every build is signed with it when it is there (Android installs an update only if the key is the same).
RELEASE_KS="$HOME/.config/echo/android-release.jks"
if [ -z "${ECHO_KEYSTORE:-}" ] && [ -f "$RELEASE_KS" ] && command -v security >/dev/null; then
  ECHO_KEYSTORE="$RELEASE_KS"
  ECHO_KEYSTORE_PASS="$(security find-generic-password -s echo-android-release -w)"
fi
if [ -z "${ECHO_KEYSTORE:-}" ]; then
  KEYDIR="$HOME/.config/echo"; mkdir -p "$KEYDIR"; chmod 700 "$KEYDIR"
  ECHO_KEYSTORE="$KEYDIR/android-dev.jks"
  if [ ! -f "$ECHO_KEYSTORE" ]; then
    head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$KEYDIR/android-dev.pass"; chmod 600 "$KEYDIR/android-dev.pass"
    keytool -genkeypair -keystore "$ECHO_KEYSTORE" -storepass "$(cat "$KEYDIR/android-dev.pass")" -alias echo-dev \
      -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Echo development" >/dev/null 2>&1
    echo "created development signing key $ECHO_KEYSTORE"
  fi
  ECHO_KEYSTORE_PASS="$(cat "$KEYDIR/android-dev.pass")"
fi
APK="$OUT/echo-$NAME.apk"
"$BT/apksigner" sign --ks "$ECHO_KEYSTORE" --ks-pass "pass:$ECHO_KEYSTORE_PASS" --out "$APK" "$OUT/aligned.apk"
rm -f "$OUT/unsigned.apk" "$OUT/aligned.apk" "$APK.idsig"
echo "built $APK ($(du -h "$APK" | cut -f1 | tr -d ' '), $MODE)"
