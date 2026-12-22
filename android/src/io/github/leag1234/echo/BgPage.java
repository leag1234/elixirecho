package io.github.leag1234.echo;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;

import org.json.JSONObject;

/** The web app's "#bg" page, off screen: fetch what the relays kept, then post real notifications. */
public class BgPage {
    static final String TAG = "EchoBg";
    static volatile boolean running;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static WebView page;
    private static Runnable done;
    private static Runnable timeout;
    private static boolean finished;

    private BgPage() {}

    static synchronized void run(Context c, Runnable whenDone) {
        if (running) {
            if (whenDone != null) whenDone.run();
            return;
        }
        running = true;
        finished = false;
        done = whenDone;
        if (EchoTor.wanted(c) || MainActivity.alive) {
            Log.i(TAG, "start");
            Log.i(TAG, "done: skipped");
            finish();
            return;
        }
        Log.i(TAG, "start");
        main.post(() -> {
            if (!running || finished) return;
            page = new WebView(c.getApplicationContext());
            WebSettings s = page.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            s.setSupportMultipleWindows(false);
            s.setGeolocationEnabled(false);
            page.addJavascriptInterface(new Bridge(c.getApplicationContext()), "EchoAndroid");
            page.addJavascriptInterface(new MeshBridge(c.getApplicationContext()), "EchoMesh");
            page.setWebViewClient(new EchoWebViewClient(c.getApplicationContext(), null));
            page.loadUrl(MainActivity.START + "#bg");
            timeout = () -> {
                Log.i(TAG, "timeout");
                finish();
            };
            main.postDelayed(timeout, 45_000L);
        });
    }

    /** Let the page save, but never longer than 3 s; then destroy it and continue. */
    static void stopNow(Runnable after) {
        Runnable next = () -> {
            finish();
            if (after != null) after.run();
        };
        if (!running) {
            next.run();
            return;
        }
        main.post(() -> {
            WebView p = page;
            if (p == null) {
                next.run();
                return;
            }
            main.removeCallbacks(timeout);
            p.evaluateJavascript("window.echoBgStop ? echoBgStop().then(() => 1) : 1", v -> next.run());
            main.postDelayed(next, 3_000L);
        });
    }

    private static synchronized void finish() {
        // A WebView may only be touched on the main thread; bgDone() comes on the JavaBridge thread.
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post(BgPage::finish); return; }
        if (finished) return;
        finished = true;
        if (timeout != null) main.removeCallbacks(timeout);
        if (page != null) {
            page.destroy();
            page = null;
        }
        running = false;
        Log.i(TAG, "done");
        Runnable r = done;
        done = null;
        if (r != null) main.post(r);
    }

    static class Bridge {
        private final Context context;

        Bridge(Context context) { this.context = context; }

        @JavascriptInterface
        public String version() { return BuildConfigVersion.NAME; }

        @JavascriptInterface
        public void share(String text) {}

        @JavascriptInterface
        public boolean fileStart(String name) { return false; }

        @JavascriptInterface
        public boolean fileChunk(String b64) { return false; }

        @JavascriptInterface
        public void fileOpen(String mime) {}

        @JavascriptInterface
        public void frontCamera(boolean on) {}

        @JavascriptInterface
        public void openInBrowser(String url) {}

        @JavascriptInterface
        public void pickContact(int id) { done(id, null); }

        @JavascriptInterface
        public boolean notificationsAllowed() {
            if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            return nm != null && nm.areNotificationsEnabled();
        }

        @JavascriptInterface
        public void requestNotifications(int id) { done(id, "false"); }

        @JavascriptInterface
        public void notify(String title, String body, String conv) { Push.notify(context, title, body, conv); }

        @JavascriptInterface
        public void notifyPrefs(String level, String lock, String call) { Push.setChoices(context, level, lock, call); }

        @JavascriptInterface
        public void notificationSettings() {}

        @JavascriptInterface
        public String pushDistributors() { return Push.distributors(context).toString(); }

        @JavascriptInterface
        public String pushState() { return Push.state(context); }

        @JavascriptInterface
        public void pushRegister(String pkg, String vapid) {}

        @JavascriptInterface
        public void pushUnregister() {}

        @JavascriptInterface
        public void pushKeys(String d, String auth, String pub) {}

        @JavascriptInterface
        public void callState(String state, boolean video) {}

        @JavascriptInterface
        public void updateApprove(String sha256) {}

        @JavascriptInterface
        public String updateInfo() { return "{}"; }

        @JavascriptInterface
        public void updateCheck(int id) { done(id, JSONObject.quote("{}")); }

        @JavascriptInterface
        public void updateInstall(int id) { done(id, JSONObject.quote("error")); }

        @JavascriptInterface
        public String torState() { return "off"; }

        @JavascriptInterface
        public void torMode(boolean on) {}

        @JavascriptInterface
        public boolean wsOpen(int id, String url) { return false; }

        @JavascriptInterface
        public void wsSend(int id, String text) {}

        @JavascriptInterface
        public void wsClose(int id) {}

        @JavascriptInterface
        public boolean contactsAllowed() { return false; }

        @JavascriptInterface
        public void allContacts(int id) { done(id, null); }

        @JavascriptInterface
        public void bgDone() { finish(); }

        private void done(int id, String json) {
            String js = "window.EchoAndroidDone && window.EchoAndroidDone(" + id + "," + (json == null ? "null" : JSONObject.quote(json)) + ")";
            main.post(() -> {
                WebView p = page;
                if (p != null) p.evaluateJavascript(js, null);
            });
        }
    }
}
