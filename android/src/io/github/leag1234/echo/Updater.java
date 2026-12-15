package io.github.leag1234.echo;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * Updates of the APK downloaded from the website (no store): android.json, next to echo.apk, says the
 * latest version, its size and SHA-256. The app checks it at start, downloads the APK when the person
 * asks, checks the hash, and hands it to Android's PackageInstaller, which only accepts an APK signed with
 * the same key as the installed one. An app may update itself without a confirmation
 * (USER_ACTION_NOT_REQUIRED), once the person has allowed Echo to install apps: then updates are also
 * installed by themselves when Echo goes to the background (autoInstall). Where Android still wants a
 * confirmation, the background attempt gives up and the banner in the page stays.
 *
 * Echo's own signature on top of Android's: android.json carries an ML-DSA-87 (post-quantum) signature of
 * the version, size and SHA-256 of the APK. The page checks it (web/app/src/update-sig.js, inside this
 * APK) and approves that SHA-256 (approve()); nothing is installed whose SHA-256 was not approved, so a
 * forged update needs both Android's signature (RSA or elliptic curves) and Echo's broken.
 */
final class Updater {
    /** Where the website publishes the APK and android.json. */
    static final String HOME = "https://elixirecho.org/";
    static final long MAX_APK = 50L * 1024 * 1024;

    private Updater() {}

    /**
     * Where android.json and the APK are read. Debuggable builds only (tests on a phone): a URL written
     * with `adb shell run-as` into files/update-home, e.g. http://127.0.0.1:8976/ through `adb reverse`.
     */
    static String home(Context c) {
        if ((c.getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            try {
                String h = new String(java.nio.file.Files.readAllBytes(new File(c.getFilesDir(), "update-home").toPath()), "UTF-8").trim();
                if (h.matches("https?://[A-Za-z0-9.:-]+/([A-Za-z0-9._-]+/)*")) return h;
            } catch (Exception ignored) {}
        }
        return HOME;
    }

    /** The SHA-256 of an APK whose announcement the page found signed by Echo's update key. */
    static void approve(Context c, String sha256) {
        if (sha256 != null && sha256.matches("[0-9a-f]{64}")) prefs(c).edit().putString("approved", sha256).apply();
    }
    static boolean approved(Context c, String sha256) {
        return sha256 != null && sha256.equals(prefs(c).getString("approved", null));
    }

    static SharedPreferences prefs(Context c) { appContext = c.getApplicationContext(); return c.getSharedPreferences("update", Context.MODE_PRIVATE); }
    private static Context appContext;

    static long currentCode(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).getLongVersionCode(); }
        catch (PackageManager.NameNotFoundException e) { return 0; }
    }

    static String currentName(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; }
        catch (PackageManager.NameNotFoundException e) { return ""; }
    }

    /** {current, currentName, latest: {versionCode, versionName, size} | null}. */
    static String info(Context c) {
        try {
            JSONObject out = new JSONObject().put("current", currentCode(c)).put("currentName", currentName(c));
            String latest = prefs(c).getString("latest", null);
            if (latest != null) {
                JSONObject l = new JSONObject(latest);
                if (l.optLong("versionCode") > currentCode(c)) out.put("latest", l);
            }
            return out.toString();
        } catch (Exception e) { return "{}"; }
    }

    static byte[] get(String url, long max) throws Exception {
        // Tor mode: only through Tor's tunnel (the host name goes to Tor, never to a local resolver).
        HttpURLConnection h;
        if (appContext != null && EchoTor.wanted(appContext)) {
            int port = EchoTor.httpPort();
            if (port <= 0) throw new Exception("Tor not ready");
            h = (HttpURLConnection) new URL(url).openConnection(new java.net.Proxy(java.net.Proxy.Type.HTTP, new java.net.InetSocketAddress("127.0.0.1", port)));
        } else h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(10000);
        h.setReadTimeout(30000);
        h.setUseCaches(false);
        if (h.getResponseCode() != 200) throw new Exception("HTTP " + h.getResponseCode());
        try (InputStream in = h.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > max) throw new Exception("too large");
            }
            return out.toByteArray();
        } finally { h.disconnect(); }
    }

    /** Reads android.json (network: call off the main thread). Returns true when a newer version exists. */
    static boolean check(Context c) {
        try {
            JSONObject j = new JSONObject(new String(get(home(c) + "android.json?" + System.currentTimeMillis(), 16384), "UTF-8"));
            String url = j.optString("url", "echo.apk");
            if (j.optLong("versionCode") <= 0 || !j.optString("sha256").matches("[0-9a-f]{64}") || !url.matches("[A-Za-z0-9._-]+\\.apk")) return false;
            prefs(c).edit().putString("latest", j.toString()).putLong("checked", System.currentTimeMillis()).apply();
            return j.optLong("versionCode") > currentCode(c);
        } catch (Exception e) {
            return false;
        }
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    /** A tap on the banner: Android may still ask for a confirmation (before Android 12, or if it wants). */
    static String install(Context c) { return install(c, false); }

    /**
     * In the background (Echo no longer on screen), at most once per version: a newer version already
     * announced, installing allowed. Network: call off the main thread.
     */
    static void autoInstall(Context c) {
        if (!c.getPackageManager().canRequestPackageInstalls()) return;
        if (System.currentTimeMillis() - prefs(c).getLong("checked", 0) > 6 * 3600 * 1000L) check(c);
        try {
            long latest = new JSONObject(prefs(c).getString("latest", "{}")).optLong("versionCode");
            if (latest <= currentCode(c) || prefs(c).getLong("autoTried", 0) == latest) return;
            if (!approved(c, new JSONObject(prefs(c).getString("latest", "{}")).optString("sha256"))) return; // not checked by the page yet
            prefs(c).edit().putLong("autoTried", latest).apply();
            install(c, true);
        } catch (Exception ignored) {}
    }

    /**
     * Downloads the APK, checks its SHA-256, and starts the installation. Network: call off the main
     * thread. Returns "ok", "permission" (installing must be allowed first), or an error message.
     */
    static String install(Context c, boolean auto) {
        try {
            if (!c.getPackageManager().canRequestPackageInstalls()) return "permission";
            // The announcement read at the last check may be hours old, and a newer APK published since:
            // read it again, so the size and hash checked are those of the APK served now.
            check(c);
            JSONObject l = new JSONObject(prefs(c).getString("latest", "{}"));
            if (l.optLong("versionCode") <= currentCode(c)) return "up to date";
            long size = l.optLong("size");
            if (size <= 0 || size > MAX_APK) return "bad size";
            byte[] apk = get(home(c) + l.optString("url", "echo.apk") + "?v=" + l.optLong("versionCode"), MAX_APK);
            if (apk.length != size) return "size differs";
            if (!hex(MessageDigest.getInstance("SHA-256").digest(apk)).equals(l.optString("sha256"))) return "hash differs";
            if (!approved(c, l.optString("sha256"))) return "not signed";
            File f = new File(c.getCacheDir(), "update.apk");
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(apk); }
            PackageInstaller pi = c.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(c.getPackageName());
            // Echo updating itself: no confirmation needed (Android decides, and still checks the
            // signature). Otherwise UpdateReceiver gets PENDING_USER_ACTION.
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = pi.createSession(params);
            try (PackageInstaller.Session s = pi.openSession(id)) {
                try (OutputStream out = s.openWrite("echo.apk", 0, f.length()); InputStream in = new FileInputStream(f)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    s.fsync(out);
                }
                // Android closes Echo to update it: asked for from Echo's screen, a notification offers to
                // reopen it afterwards (UpdateReceiver). An update made once Echo left the screen stays silent.
                if (!auto && MainActivity.visible) prefs(c).edit().putLong("reopen", System.currentTimeMillis()).commit();
                Intent done = new Intent(c, UpdateReceiver.class).putExtra("auto", auto);
                PendingIntent p = PendingIntent.getBroadcast(c, id, done, PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
                s.commit(p.getIntentSender());
            }
            f.delete();
            return "ok";
        } catch (Exception e) {
            return String.valueOf(e.getMessage());
        }
    }
}
