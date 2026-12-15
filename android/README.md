# Echo for Android

A small Android app around the Echo web app. The web app (`web/app`, without `dev/`) ships inside the
APK and runs in the phone's own WebView (Android System WebView, or the one /e/OS provides): no
browser engine is bundled, the APK is about 1 MB. **Android 14 or later** (older phones keep using
Echo in their browser).

The app adds what a web page cannot have on Android:

| What | How |
|---|---|
| Contacts | `EchoContacts.all()` after Android's "Allow" (READ_CONTACTS): name, phone numbers, email addresses of every contact, read on the phone, given to the page only. `navigator.contacts.select()` opens the phone's own contact picker (no permission needed for one person) |
| Share menu | `navigator.share()` opens Android's share sheet |
| Camera, microphone, location | asked with Android's permission dialogs when the page asks (QR scanner, calls, voice messages, sharing a location) |
| Links | `sms:`, `mailto:`, `tel:` open the matching app; Echo links (`https://elixirecho.org/app/#…`, verified App Links: no "Open with" question; links of the former address `leag1234.github.io/echo-app` too, after a choice) open in the app |
| Files | the system file picker for attachments and contact cards |
| Back button | goes back inside Echo, then leaves |
| Tor | Tor inside the app (tor-android, `android/libs`, about 3 MB): in Tor mode every request of the page goes through it, onion relays through the app's own socket (`OnionSocket`). docs/technical.md §14.11 |
| Calls | an incoming call rings with the phone's own ringtone and opens Echo over the lock screen (full-screen call notification); a foreground service keeps a call going with the screen off ("Hang up" in its notification). docs/technical.md §14.13 |
| Notifications | Android's notifications behind the page's Notification API; when Echo is closed, UnifiedPush (the phone's distributor: ntfy, built into /e/OS) delivers content-free, encrypted wake-ups that show "New message" (docs/technical.md §14.12) |

The page is served from `https://appassets.androidplatform.net/app/` (an address reserved by Android
for this, never reached on the network). Storage, relays and encryption are the web app's own. The
service worker of the website is not used: the code comes from the signed APK.

## Build

```
tools/oc_manifest.py --sign      # if the web app changed
tools/build-android.sh           # debuggable build: android/build/echo-<version>.apk
tools/build-android.sh release   # release build
```

Only the Android SDK's own tools (aapt2, d8, zipalign, apksigner) and a JDK 17+: no Gradle, no
library. Version code = the web app's release sequence number. Signing key: `ECHO_KEYSTORE` and
`ECHO_KEYSTORE_PASS`; without them a development key is created in `~/.config/echo/`, never in the
repository. Updates from a store and from a direct download only follow each other if both are signed
with the same key.

## Updates (no store)

`tools/publish-app.sh` publishes `echo.apk` with `android.json` next to it (version code, version name,
size, SHA-256). The app reads `android.json` at start (at most every 6 hours, also "Check for an update" in
Settings); when a newer version exists, a banner offers "Update": the app downloads the APK, checks its
size and SHA-256, and hands it to Android's PackageInstaller. Android asks once to allow Echo to install
updates, and only installs an APK signed with the same key as the installed one. After that, updates need
no confirmation (an app updating itself, `USER_ACTION_NOT_REQUIRED`, permission
`UPDATE_PACKAGES_WITHOUT_USER_ACTION`), and they install **by themselves**: when Echo leaves the screen
and a newer version is announced, the app installs it in the background (once per version; never while
Echo is on screen). If Android still wants a confirmation, the background attempt gives up quietly and
the banner stays. The app keeps its data.

**After an update.** Android closes Echo to update it, and lets no app open its own screen from the
background (tried on a Pixel 5, Android 16: refused). So the banner says beforehand that Echo closes for a few
seconds, and once the new version is in place (`MY_PACKAGE_REPLACED`, `UpdateReceiver`) a notification "Echo is
up to date · Tap to reopen" brings it back. Only for an update asked for from Echo's screen: one installed
after Echo left the screen stays silent.

**Echo's own signature.** `android.json` also carries an ML-DSA-87 signature of the version, size and
SHA-256 (`tools/update-key.js`, key seed in the Keychain item `echo-update-mldsa`; `tools/build-site.sh`
signs, and stops if it cannot). The page checks it (`web/app/src/update-sig.js`) and approves that SHA-256
(`updateApprove`); `Updater` installs nothing else, in the background or on a tap. **Keep a copy of the
seed** (`security find-generic-password -s echo-update-mldsa -w`) with the APK signing key. Tested on the
Pixel 5: an announcement with a forged signature is ignored (the APK is not even downloaded), a signed one
installs by itself once Echo leaves the screen.

Tested on a Pixel 5 (/e/OS, Android 16), with a debug build reading `android.json` from the computer
(`files/update-home`, `adb reverse`; debug builds only allow plain HTTP to 127.0.0.1): first update
installed in the background without any prompt, even though the first install came from `adb`; second
one too, after Echo had been on screen (nothing installed while visible), then Echo reopened normally. On phones with Google Play Protect, Android also offers to send the app to Google
for a scan: "Install without scanning" is under "More details". Tested in the Android 15 emulator.

## Signing key

Every build is signed with the release key `~/.config/echo/android-release.jks` (RSA 4096, until 2056),
whose password is in the macOS Keychain (item `echo-android-release`). **Keep a copy of both somewhere
safe**: without them no update can ever be installed over the apps already out there (people would have to
uninstall, and lose their conversations). Certificate SHA-256:
`D1:73:E1:AD:66:90:09:4E:A7:20:03:99:E4:92:CA:28:FC:01:BA:EC:6D:C6:8E:95:56:D4:B3:24:08:AC:A2:6A`.

## Status

Android 14 or later. Tested in the Android 15 emulator and on a Pixel 5 (/e/OS 4.3, Android 13), a Pixel 8 (Android 16) and
a Pixel 8 (LineageOS 23.2): an invitation opened from a link, a reply, the answer received, contacts
read. Moving from the browser to the app (docs/technical.md §14.16) tested on the Pixel 5 (/e/OS Browser).
Notifications with UnifiedPush tested on the same Pixel 5 (ntfy built into /e/OS, push.murena.com), on
Android 13 and, after its update to /e/OS 4.4.2, Android 16.
Not yet there: F-Droid metadata (direct download only for now).
