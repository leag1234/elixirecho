package io.github.leag1234.echo;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.app.NotificationManager;
import android.database.Cursor;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.ContactsContract;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.HashSet;
import java.util.Set;

/**
 * Echo for Android. The Echo web app ships inside the APK (assets/app) and is served to the system
 * WebView from https://appassets.androidplatform.net/app/ (a secure origin reserved for this use, never
 * reached on the network). The bridge "EchoAndroid" gives the page what a WebView lacks: the Share
 * menu, the phone's contact picker, the contacts after the system's "Allow", and Echo links opening
 * in the app. Everything else (relays, encryption, storage) is the web app itself.
 */
public class MainActivity extends Activity {
    static final String TAG = "Echo";
    static final String HOST = "appassets.androidplatform.net";
    static final String START = "https://" + HOST + "/app/";
    /** Echo's website, and where it was before (links made there still open in the app). */
    static final String WEB_PREFIX = "https://elixirecho.org/app/";
    static final String OLD_WEB_PREFIX = "https://leag1234.github.io/echo-app/app/";

    static boolean isEchoLink(String url) { return url.startsWith(WEB_PREFIX) || url.startsWith(OLD_WEB_PREFIX); }
    static final int REQ_FILE = 1, REQ_PICK = 2, REQ_CAMERA = 3;
    Uri cameraUri; // where the camera app writes the photo being taken

    WebView web;
    FrameLayout root;
    boolean loaded;
    /** On screen: a push wake-up then needs no notification (the page is live). */
    static volatile boolean visible;
    /** The activity exists: its page owns the data, and no background page may run beside it. */
    static volatile boolean alive;
    private static MainActivity current;
    ValueCallback<Uri[]> fileCallback;
    int pickId;
    int nextPermissionRequest = 100;
    final Map<Integer, PermissionDone> permissionWaiters = new HashMap<>();
    private final Set<Integer> allPermissionRequests = new HashSet<>();

    interface PermissionDone { void done(boolean granted); }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getSystemService(android.app.NotificationManager.class).cancel(Push.UPDATED_ID); // "Echo is up to date": done
        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        applySystemBars();

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // ringtones, calls
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setGeolocationEnabled(true);
        web.addJavascriptInterface(new Bridge(), "EchoAndroid");
        web.addJavascriptInterface(new MeshBridge(this), "EchoMesh");
        web.addJavascriptInterface(new BleCallBridge(this), "EchoBleCall");
        web.setWebViewClient(new EchoWebViewClient(this, this));
        web.setWebChromeClient(new Chrome());
        if (saved != null) web.restoreState(saved);
        current = this;
        String first = START + fragmentOf(getIntent());
        alive = true;
        CheckJob.schedule(this);
        watchNetwork();
        if (MeshService.shouldRun(this)) startForegroundService(new Intent(this, MeshService.class));
        if (BgPage.running) BgPage.stopNow(() -> loadFirst(first));
        else loadFirst(first);
        openConvFrom(getIntent());
        callFrom(getIntent());
    }

    void loadFirst(String first) {
        if (EchoTor.wanted(this) && !EchoTor.proxied()) {
            // Tor mode: the page waits for Tor (up to 15 s behind "Connecting to the Tor network…"), then
            // shows anyway, connected to nothing (its relays are onion ones); once Tor is ready, every
            // request goes through it and the page reloads.
            cover(R.string.tor_title, R.string.tor_connecting);
            root.postDelayed(() -> { if (!EchoTor.proxied()) { uncover(); if (web.getUrl() == null) web.loadUrl(first); } }, 15000);
            EchoTor.start(this, (ok) -> {
                uncover();
                if (web.getUrl() == null) web.loadUrl(first);
                else web.reload();
                checkUpdate();
            });
        } else {
            if (web.getUrl() == null) web.loadUrl(first);
            checkUpdate();
        }
    }

    /** A newer APK on the website? (at most every 6 hours; in Tor mode, through Tor only) */
    void checkUpdate() {
        if (EchoTor.wanted(this) && !EchoTor.proxied()) return;
        if (System.currentTimeMillis() - Updater.prefs(this).getLong("checked", 0) > 6 * 3600 * 1000L) {
            new Thread(() -> { if (Updater.check(this)) updateEvent("available", Updater.info(this)); }).start();
        }
    }

    @Override
    protected void onResume() {
        super.onResume(); visible = true; current = this;
        Push.clear(this, null); // the generic "New message": Echo is on screen, its list says what is new
        if (MeshService.shouldRun(this)) startForegroundService(new Intent(this, MeshService.class));
        if (loaded) web.evaluateJavascript("window.echoResumed && window.echoResumed()", null); // e.g. read the contacts again
    }

    @Override
    protected void onPause() { super.onPause(); visible = false; }

    /** Echo leaves the screen: a good moment to install an announced update by itself (Updater). */
    @Override
    protected void onStop() {
        super.onStop();
        android.content.Context app = getApplicationContext();
        new Thread(() -> Updater.autoInstall(app)).start();
    }

    @Override
    protected void onDestroy() {
        alive = false;
        if (netCallback != null) { try { getSystemService(android.net.ConnectivityManager.class).unregisterNetworkCallback(netCallback); } catch (Exception ignored) { } netCallback = null; }
        if (current == this) current = null;
        super.onDestroy();
    }

    /** From PushReceiver: endpoint received, registration failed or ended. */
    static void pushEvent(String type, String value) {
        MainActivity a = current;
        if (a == null) return;
        String js = "window.EchoPushEvent && window.EchoPushEvent(" + JSONObject.quote(type) + "," + JSONObject.quote(value) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    // --- calls (CallService) --------------------------------------------------------------------------
    // Opened by an incoming call's notification: shown over the lock screen and turning the screen on,
    // until the page says the call is over (callState "idle"), or after 40 s if no call shows up (the
    // caller gave up meanwhile). Only then: Echo is never left open over the lock screen otherwise.
    private boolean overLock;
    private String callState;
    private boolean callVideo, callSpeaker;
    private android.os.PowerManager.WakeLock proximity;
    private final Runnable overLockTimeout = () -> { if (callState == null || callState.equals("idle")) leaveLockScreen(); };

    // Until the page's own call screen is up: a plain native one ("Incoming call"), so that nothing of
    // Echo (conversations) is ever seen over the lock screen while the page loads and gets the call.
    private View callCover;

    void coverForCall() { cover(R.string.incoming_call, R.string.call_connecting); }

    /** The plain native screen over the page: a title and what is happening. */
    void cover(int titleRes, int subRes) {
        if (callCover != null) return;
        float dp = getResources().getDisplayMetrics().density;
        android.widget.LinearLayout v = new android.widget.LinearLayout(this);
        v.setOrientation(android.widget.LinearLayout.VERTICAL);
        v.setGravity(android.view.Gravity.CENTER);
        v.setBackgroundColor(0xFF000000);
        v.setClickable(true); // nothing reaches the page underneath
        android.widget.ImageView icon = new android.widget.ImageView(this);
        icon.setImageResource(R.mipmap.ic_launcher);
        int size = (int) (112 * dp);
        android.widget.LinearLayout.LayoutParams ip = new android.widget.LinearLayout.LayoutParams(size, size);
        ip.gravity = android.view.Gravity.CENTER_HORIZONTAL;
        v.addView(icon, ip);
        android.widget.TextView title = new android.widget.TextView(this);
        title.setText(titleRes);
        title.setTextColor(0xFFFFFFFF);
        title.setTextSize(26);
        title.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        title.setGravity(android.view.Gravity.CENTER);
        android.widget.LinearLayout.LayoutParams tp = new android.widget.LinearLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        tp.topMargin = (int) (32 * dp);
        v.addView(title, tp);
        android.widget.TextView sub = new android.widget.TextView(this);
        sub.setText(subRes);
        sub.setTextColor(0xB3FFFFFF);
        sub.setTextSize(16);
        sub.setGravity(android.view.Gravity.CENTER);
        android.widget.LinearLayout.LayoutParams sp = new android.widget.LinearLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        sp.topMargin = (int) (10 * dp);
        v.addView(sub, sp);
        // Over everything, the system bars' area included (the page's view sits inside them).
        ((android.view.ViewGroup) getWindow().getDecorView()).addView(v, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        WindowInsetsController wc = getWindow().getInsetsController();
        if (wc != null) wc.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        // A slow pulse of the icon while the call is on its way.
        android.animation.ObjectAnimator pulse = android.animation.ObjectAnimator.ofPropertyValuesHolder(icon,
                android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.08f),
                android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.08f));
        pulse.setDuration(900);
        pulse.setRepeatCount(android.animation.ValueAnimator.INFINITE);
        pulse.setRepeatMode(android.animation.ValueAnimator.REVERSE);
        pulse.start();
        v.setTag(pulse);
        callCover = v;
    }

    void uncover() {
        if (callCover == null) return;
        if (callCover.getTag() instanceof android.animation.Animator) ((android.animation.Animator) callCover.getTag()).cancel();
        ((android.view.ViewGroup) getWindow().getDecorView()).removeView(callCover);
        callCover = null;
        applySystemBars(); // the bars' colours of the page again
    }

    void callFrom(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("call", false)) return;
        intent.removeExtra("call");
        overLock = true;
        coverForCall();
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        root.removeCallbacks(overLockTimeout);
        root.postDelayed(overLockTimeout, 40000);
    }

    void leaveLockScreen() {
        uncover();
        if (!overLock) return;
        overLock = false;
        setShowWhenLocked(false);
        setTurnScreenOn(false);
    }

    /** The page's call: "ringing" (its own ringing screen is up), "active", or "idle". */
    void onCallState(String state, boolean video) {
        String was = callState;
        callState = state;
        callVideo = video;
        if (!"idle".equals(state)) uncover(); // the page's call screen is up
        if ("ringing".equals(state)) Ringer.start(this); // already ringing if a wake-up started it
        else CallService.cancelRing(this); // "silent": shown, never rung
        if ("active".equals(state) && !"active".equals(was)) CallService.start(this, video);
        if ("idle".equals(state)) {
            CallService.stop(this);
            leaveLockScreen();
            if (callSpeaker) setSpeaker(false);
        }
        updateProximity();
    }

    // The network as the system sees it, told to the page at once (window.echoNetChanged): without this the
    // page only learns it is offline when its relay sockets time out, a minute later, and offline mode is
    // slow to take over. Also keeps navigator.onLine right (setNetworkAvailable).
    private android.net.ConnectivityManager.NetworkCallback netCallback;
    private Boolean netUp;
    private void watchNetwork() {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        netCallback = new android.net.ConnectivityManager.NetworkCallback() {
            @Override public void onCapabilitiesChanged(android.net.Network n, android.net.NetworkCapabilities caps) {
                tellNetwork(caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET));
            }
            @Override public void onLost(android.net.Network n) { tellNetwork(false); }
        };
        try {
            cm.registerDefaultNetworkCallback(netCallback);
            if (cm.getActiveNetwork() == null) tellNetwork(false);
        } catch (RuntimeException e) { Log.w("Echo", "network callback: " + e); netCallback = null; }
    }
    private void tellNetwork(boolean up) {
        runOnUiThread(() -> {
            if (netUp != null && netUp == up) return;
            netUp = up;
            web.setNetworkAvailable(up);
            if (loaded) web.evaluateJavascript("window.echoNetChanged && window.echoNetChanged(" + up + ")", null);
        });
    }

    /** Voice call at the ear: the proximity sensor turns the screen off, so the cheek touches nothing. */
    private void updateProximity() {
        boolean want = "active".equals(callState) && !callVideo && !callSpeaker;
        try {
            if (want && proximity == null) {
                android.os.PowerManager pm = getSystemService(android.os.PowerManager.class);
                if (pm.isWakeLockLevelSupported(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                    proximity = pm.newWakeLock(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "echo:call-proximity");
                    proximity.acquire(4 * 60 * 60 * 1000L);
                }
            } else if (!want && proximity != null) {
                proximity.release(android.os.PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
                proximity = null;
            }
        } catch (RuntimeException e) { Log.w("Echo", "proximity: " + e); }
    }

    /** Loudspeaker on or off for the call (Android 12+: the communication device; older: speakerphone). */
    void setSpeaker(boolean on) {
        callSpeaker = on;
        android.media.AudioManager am = getSystemService(android.media.AudioManager.class);
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                if (on) {
                    for (android.media.AudioDeviceInfo d : am.getAvailableCommunicationDevices())
                        if (d.getType() == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { am.setCommunicationDevice(d); break; }
                } else am.clearCommunicationDevice();
            } else am.setSpeakerphoneOn(on);
        } catch (RuntimeException e) { Log.w("Echo", "speaker: " + e); }
        updateProximity();
    }

    // Onion relay connections of the page (Tor mode), by the page's id.
    final java.util.Map<Integer, OnionSocket> onionSockets = new java.util.concurrent.ConcurrentHashMap<>();
    void wsEvent(int id, String type, String data) {
        String js = "window.EchoWsEvent && window.EchoWsEvent(" + id + "," + JSONObject.quote(type) + "," + JSONObject.quote(data) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }
    void closeOnionSockets() { for (OnionSocket s : onionSockets.values()) new Thread(s::close).start(); onionSockets.clear(); }

    /** From the call notification's "Hang up". */
    static void callEvent(String type) {
        MainActivity a = current;
        if (a == null) return;
        String js = "window.EchoCallEvent && window.EchoCallEvent(" + JSONObject.quote(type) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    /** A Bluetooth call's link state, handed to the live page. */
    static void bleCallEvent(String type) {
        MainActivity a = current;
        if (a == null || !alive) return;
        String js = "window.EchoBleCallEvent && window.EchoBleCallEvent(" + JSONObject.quote(type) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    /** Updates: a newer version found, or the installation failed. */
    static void updateEvent(String type, String value) {
        MainActivity a = current;
        if (a == null) return;
        String js = "window.EchoUpdateEvent && window.EchoUpdateEvent(" + JSONObject.quote(type) + "," + JSONObject.quote(value) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    /** An event received over the mesh, handed to the live page (the store already has it). */
    static void meshEvent(String json) {
        MainActivity a = current;
        if (a == null || !alive) return;
        String js = "window.echoMeshEvent && window.echoMeshEvent(" + JSONObject.quote(json) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    /** The mesh switch: ask for the runtime permissions while the activity is in the foreground. */
    static void requestMesh(boolean on) {
        MainActivity a = current;
        if (a == null) return;
        if (!on) {
            MeshBridge.turnOff(a);
            return;
        }
        List<String> perms = new ArrayList<>(List.of(
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_ADVERTISE,
                Manifest.permission.BLUETOOTH_CONNECT));
        if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS);
        a.runOnUiThread(() -> a.withAllPermissions(perms.toArray(new String[0]), granted -> {
            MeshBridge.prefs(a).edit().putBoolean("mesh_on", granted).apply();
            if (granted && MeshService.shouldRun(a)) a.startForegroundService(new Intent(a, MeshService.class));
            meshChanged();
        }));
    }

    static void meshChanged() {
        MainActivity a = current;
        if (a == null) return;
        String js = "window.echoMeshChanged && window.echoMeshChanged()";
        a.runOnUiThread(() -> a.web.evaluateJavascript(js, null));
    }

    /** A notification tapped: open its conversation (once the page is there). */
    void openConvFrom(Intent intent) {
        String conv = intent == null ? null : intent.getStringExtra("conv");
        if (conv == null || !conv.matches("[0-9a-f]{1,32}")) return;
        intent.removeExtra("conv");
        String js = "window.echoOpenConv && window.echoOpenConv(" + JSONObject.quote(conv) + ")";
        web.postDelayed(() -> web.evaluateJavascript(js, null), loaded ? 0 : 1500);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        callFrom(intent);
        String frag = fragmentOf(intent);
        if (!frag.isEmpty()) openFragment(frag);
        openConvFrom(intent);
    }

    /**
     * "#i=…" or "#l=…" of an Echo link this activity was opened with; "#handoff" when the browser's
     * "I installed the app" button opened it (…/app/?handoff=1); "#handoff=none" when the browser had
     * nothing to hand over (…/app/?handoff=none, its answer to the app's first-launch check); else "".
     */
    static String fragmentOf(Intent intent) {
        Uri u = intent == null ? null : intent.getData();
        if (u == null || !isEchoLink(u.toString())) return ""; // other apps can send anything: Echo links only
        // The browser's answer to the app's check of a transfer (main.js): the one-time code, or "no".
        if (u.isHierarchical() && u.getQueryParameter("transfer-ok") != null) {
            String code = u.getQueryParameter("transfer-ok");
            return code.matches("[A-Za-z0-9_-]{1,64}") ? "#transfer-ok=" + code : "";
        }
        // The browser's "continue in the app", the app being installed already: its state comes along
        // (taken only once that browser confirms it made it, main.js).
        if (u.isHierarchical() && u.getQueryParameter("transfer") != null) return "#transfer=" + Uri.encode(u.getQueryParameter("transfer"));
        // A channel link opened in a browser first: its "Open the app" carries the channel (an intent:// address
        // has no room for a #fragment). Only the channel link's own characters.
        if (u.isHierarchical() && u.getQueryParameter("c") != null) {
            String c = u.getQueryParameter("c");
            return c.matches("[A-Za-z0-9_-]{53,120}") ? "#c=" + c : "";
        }
        if (u.isHierarchical() && u.getQueryParameter("handoff") != null) {
            if ("none".equals(u.getQueryParameter("handoff"))) return "#handoff=none";
            return "old".equals(u.getQueryParameter("from")) ? "#handoff=old" : "#handoff";
        }
        if (u.getEncodedFragment() == null) return "";
        return "#" + u.getEncodedFragment();
    }

    /**
     * The ID-value pair 0x45434830 of the APK Signing Block (the block before the ZIP central directory,
     * which the v2/v3 signatures do not cover), as text; "" if there is none.
     */
    static String readTransferMark(String path) {
        try (java.io.RandomAccessFile f = new java.io.RandomAccessFile(path, "r")) {
            long len = f.length();
            int tail = (int) Math.min(len, 22 + 65535);
            byte[] end = new byte[tail];
            f.seek(len - tail);
            f.readFully(end);
            java.nio.ByteBuffer eb = java.nio.ByteBuffer.wrap(end).order(java.nio.ByteOrder.LITTLE_ENDIAN);
            int eocd = -1;
            for (int i = tail - 22; i >= 0; i--) if (eb.getInt(i) == 0x06054b50) { eocd = i; break; }
            if (eocd < 0) return "";
            long cd = eb.getInt(eocd + 16) & 0xffffffffL;
            if (cd < 32) return "";
            byte[] foot = new byte[24];
            f.seek(cd - 24);
            f.readFully(foot);
            java.nio.ByteBuffer fb = java.nio.ByteBuffer.wrap(foot).order(java.nio.ByteOrder.LITTLE_ENDIAN);
            if (!"APK Sig Block 42".equals(new String(foot, 8, 16, java.nio.charset.StandardCharsets.US_ASCII))) return "";
            long size = fb.getLong(0);
            if (size < 32 || size > 32L * 1024 * 1024 || size > cd) return "";
            byte[] block = new byte[(int) (size - 24)];
            f.seek(cd - size);
            f.readFully(block);
            java.nio.ByteBuffer bb = java.nio.ByteBuffer.wrap(block).order(java.nio.ByteOrder.LITTLE_ENDIAN);
            int p = 0;
            while (p + 12 <= block.length) {
                long n = bb.getLong(p);
                if (n < 4 || p + 8 + n > block.length) return "";
                if (bb.getInt(p + 8) == 0x45434830) return new String(block, p + 12, (int) (n - 4), java.nio.charset.StandardCharsets.UTF_8);
                p += 8 + (int) n;
            }
        } catch (Exception e) { Log.w("Echo", "transfer mark", e); }
        return "";
    }

    void openFragment(String frag) {
        if (loaded) web.evaluateJavascript("location.hash=" + JSONObject.quote(frag), null);
        else web.loadUrl(START + frag);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.echoBack && window.echoBack()) ? 1 : 0", (v) -> {
            if (!"1".equals(v)) finish();
        });
    }

    // --- system bars: the page draws between them, in the colours of the light or dark scheme ---------
    void applySystemBars() {
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        root.setBackgroundColor(dark ? 0xFF121311 : 0xFFF7F6F1);
        Window w = getWindow();
        w.setDecorFitsSystemWindows(false);
        WindowInsetsController c = w.getInsetsController();
        if (c != null) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            c.setSystemBarsAppearance(dark ? 0 : light, light);
        }
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        applySystemBars();
        root.requestApplyInsets();
    }

    // --- serving the web app from the APK ------------------------------------------------------------
    static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("html", "text/html"); TYPES.put("js", "text/javascript"); TYPES.put("mjs", "text/javascript");
        TYPES.put("css", "text/css"); TYPES.put("json", "application/json"); TYPES.put("webmanifest", "application/manifest+json");
        TYPES.put("svg", "image/svg+xml"); TYPES.put("png", "image/png"); TYPES.put("ico", "image/x-icon");
        TYPES.put("woff2", "font/woff2"); TYPES.put("wasm", "application/wasm"); TYPES.put("txt", "text/plain");
        TYPES.put("sig", "text/plain"); TYPES.put("md", "text/plain");
    }

    static WebResourceResponse serve(Context c, Uri u) {
        if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return null;
        String path = u.getPath() == null ? "/" : u.getPath();
        if (path.endsWith("/")) path += "index.html";
        String asset = path.substring(1);
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        if (!asset.startsWith("app/") || asset.contains("..")) return notFound(headers);
        try {
            InputStream in = c.getAssets().open(asset);
            String ext = asset.substring(asset.lastIndexOf('.') + 1);
            String type = TYPES.containsKey(ext) ? TYPES.get(ext) : "application/octet-stream";
            boolean text = type.startsWith("text/") || type.contains("json") || type.contains("javascript") || type.contains("svg");
            return new WebResourceResponse(type, text ? "utf-8" : null, 200, "OK", headers, in);
        } catch (IOException e) {
            return notFound(headers);
        }
    }

    static WebResourceResponse notFound(Map<String, String> headers) {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
    }

    /** What Echo may open outside: web sites, an SMS, an email, a call, a map, the store. */
    static final java.util.Set<String> OUTSIDE = new java.util.HashSet<>(java.util.Arrays.asList("https", "http", "sms", "smsto", "mailto", "tel", "geo", "market"));

    /** sms:, mailto:, tel:, intent:, other web sites: the app that handles them (never a given component). */
    void openOutside(String url) {
        try {
            Intent i = url.startsWith("intent:") ? Intent.parseUri(url, Intent.URI_INTENT_SCHEME) : new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            Uri d = i.getData();
            if (d == null || d.getScheme() == null || !OUTSIDE.contains(d.getScheme().toLowerCase(java.util.Locale.ROOT))) return;
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            i.setComponent(null);
            i.setSelector(null); // an intent: URL may name another activity through its selector
            i.setFlags(0); // and no permission grants
            startActivity(i);
        } catch (ActivityNotFoundException | java.net.URISyntaxException e) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
        }
    }

    // --- camera, microphone, location, files for the page ----------------------------------------------
    class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (!HOST.equals(request.getOrigin().getHost())) { request.deny(); return; }
            List<String> needed = new ArrayList<>();
            for (String r : request.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) needed.add(Manifest.permission.CAMERA);
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) needed.add(Manifest.permission.RECORD_AUDIO);
            }
            runOnUiThread(() -> withPermissions(needed.toArray(new String[0]), (ok) -> {
                if (ok) request.grant(request.getResources()); else request.deny();
            }));
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (!HOST.equals(Uri.parse(origin).getHost())) { callback.invoke(origin, false, false); return; }
            withPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION},
                    (ok) -> callback.invoke(origin, ok, false));
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            // "Camera" in the attach menu (an <input capture> for images): the camera app, straight away.
            boolean image = false;
            for (String a : params.getAcceptTypes()) if (a != null && a.startsWith("image/")) image = true;
            if (params.isCaptureEnabled() && image) { runOnUiThread(MainActivity.this::takePhoto); return true; }
            Intent i = params.createIntent();
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(i, REQ_FILE);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
            return true;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.d(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
            return true;
        }
    }

    /** The camera app, writing its photo into Echo's cache (CameraFiles). Needs CAMERA, which Echo declares for calls. */
    java.io.File openingFile; // a received file being written for fileOpen
    volatile boolean frontCamera; // the next photo is a selfie (set by the page just before)
    void takePhoto() {
        withPermissions(new String[]{Manifest.permission.CAMERA}, (ok) -> {
            if (!ok) { if (fileCallback != null) fileCallback.onReceiveValue(null); fileCallback = null; return; }
            java.io.File dir = CameraFiles.dir(this);
            java.io.File[] old = dir.listFiles();
            if (old != null) for (java.io.File f : old) if (System.currentTimeMillis() - f.lastModified() > 3600_000L) //noinspection ResultOfMethodCallIgnored
                f.delete();
            cameraUri = CameraFiles.uriFor(new java.io.File(dir, "photo-" + System.currentTimeMillis() + ".jpg"));
            Intent i = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
            if (frontCamera) { // a selfie (profile photo): the front camera, for the camera apps that take the hint
                i.putExtra("android.intent.extras.CAMERA_FACING", 1);
                i.putExtra("android.intent.extras.LENS_FACING_FRONT", 1);
                i.putExtra("android.intent.extra.USE_FRONT_CAMERA", true);
                frontCamera = false;
            }
            i.setClipData(ClipData.newRawUri("", cameraUri));
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try { startActivityForResult(i, REQ_CAMERA); }
            catch (ActivityNotFoundException e) {
                Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = null;
            }
        });
    }

    void withPermissions(String[] perms, PermissionDone done) {
        List<String> missing = new ArrayList<>();
        for (String p : perms) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        if (missing.isEmpty()) { done.done(true); return; }
        int code = nextPermissionRequest++;
        permissionWaiters.put(code, done);
        requestPermissions(missing.toArray(new String[0]), code);
    }

    void withAllPermissions(String[] perms, PermissionDone done) {
        List<String> missing = new ArrayList<>();
        for (String p : perms) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        if (missing.isEmpty()) { done.done(true); return; }
        int code = nextPermissionRequest++;
        permissionWaiters.put(code, done);
        allPermissionRequests.add(code);
        requestPermissions(missing.toArray(new String[0]), code);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        PermissionDone done = permissionWaiters.remove(code);
        if (done == null) return;
        if (allPermissionRequests.remove(code)) {
            boolean all = results.length == perms.length;
            for (int r : results) if (r != PackageManager.PERMISSION_GRANTED) all = false;
            done.done(all);
            return;
        }
        boolean any = false;
        for (int r : results) if (r == PackageManager.PERMISSION_GRANTED) any = true;
        done.done(any); // location: coarse is enough
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == REQ_CAMERA && fileCallback != null) {
            fileCallback.onReceiveValue(result == RESULT_OK && cameraUri != null ? new Uri[]{cameraUri} : null);
            fileCallback = null;
            return;
        }
        if (request == REQ_FILE && fileCallback != null) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    uris = new Uri[clip.getItemCount()];
                    for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
        } else if (request == REQ_PICK) {
            int id = pickId;
            Uri contact = result == RESULT_OK && data != null ? data.getData() : null;
            if (contact == null) { done(id, null); return; }
            new Thread(() -> done(id, readPicked(contact))).start();
        }
    }

    // --- the bridge seen by the page as window.EchoAndroid -------------------------------------------
    class Bridge {
        @JavascriptInterface
        public String version() { return BuildConfigVersion.NAME; }

        @JavascriptInterface
        public void share(String text) {
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, text);
                try { startActivity(Intent.createChooser(send, null)); }
                catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this, R.string.no_app, Toast.LENGTH_SHORT).show(); }
            });
        }

        /**
         * A file received in a conversation, opened with the app the person picks (a PDF reader…): the page
         * sends its decrypted bytes in base64 pieces (fileStart, fileChunk…), then fileOpen shows it. The
         * copy stays in Echo's cache (an hour at most), readable only by the app given its URI.
         */
        @JavascriptInterface
        public boolean fileStart(String name) {
            java.io.File dir = CameraFiles.openDir(MainActivity.this);
            java.io.File[] old = dir.listFiles();
            if (old != null) for (java.io.File f : old) if (System.currentTimeMillis() - f.lastModified() > 3600_000L) CameraFiles.delete(f);
            // Each file in a folder of its own, named at random: an app given an earlier file cannot read
            // a later one of the same name, and two files opened at once never mix.
            byte[] r = new byte[8];
            new java.security.SecureRandom().nextBytes(r);
            StringBuilder hex = new StringBuilder();
            for (byte b : r) hex.append(String.format("%02x", b));
            dir = new java.io.File(dir, hex.toString());
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            String safe = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^\\.+", "").trim();
            if (safe.isEmpty()) safe = "file";
            if (safe.length() > 120) safe = safe.substring(safe.length() - 120);
            openingFile = new java.io.File(dir, safe);
            try (java.io.FileOutputStream out = new java.io.FileOutputStream(openingFile)) { return true; }
            catch (java.io.IOException e) { openingFile = null; return false; }
        }

        @JavascriptInterface
        public boolean fileChunk(String b64) {
            if (openingFile == null) return false;
            try (java.io.FileOutputStream out = new java.io.FileOutputStream(openingFile, true)) {
                out.write(android.util.Base64.decode(b64, android.util.Base64.DEFAULT));
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void fileOpen(String mime) {
            java.io.File f = openingFile;
            openingFile = null;
            if (f == null) return;
            runOnUiThread(() -> {
                Uri uri = CameraFiles.openUriFor(f);
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(uri, mime == null || mime.isEmpty() ? getContentResolver().getType(uri) : mime);
                view.setClipData(ClipData.newRawUri("", uri));
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try { startActivity(Intent.createChooser(view, null)); }
                catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this, R.string.no_app, Toast.LENGTH_SHORT).show(); }
            });
        }

        /** The next photo taken from the page is a selfie: the camera app opens on the front camera. */
        @JavascriptInterface
        public void frontCamera(boolean on) { frontCamera = on; }

        /** An Echo web address in the phone's browser (not in this app, which also handles Echo links). */
        @JavascriptInterface
        public void openInBrowser(String url) {
            if (!isEchoLink(url)) return;
            runOnUiThread(() -> {
                Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                view.addCategory(Intent.CATEGORY_BROWSABLE);
                ResolveInfo def = getPackageManager().resolveActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.org/")), PackageManager.MATCH_DEFAULT_ONLY);
                String pkg = def == null || def.activityInfo == null ? null : def.activityInfo.packageName;
                try {
                    if (pkg != null && !pkg.equals("android") && !pkg.equals(getPackageName())) {
                        view.setPackage(pkg);
                        startActivity(view);
                    } else { // no default browser: let the person choose one, not this app
                        Intent choose = Intent.createChooser(view, null);
                        choose.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[]{new ComponentName(MainActivity.this, MainActivity.class)});
                        startActivity(choose);
                    }
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, R.string.no_app, Toast.LENGTH_SHORT).show();
                }
            });
        }

        /** One person from the phone's contact picker: {name, tels, emails}, or null. */
        @JavascriptInterface
        public void pickContact(int id) {
            runOnUiThread(() -> {
                pickId = id;
                try { startActivityForResult(new Intent(Intent.ACTION_PICK, ContactsContract.Contacts.CONTENT_URI), REQ_PICK); }
                catch (ActivityNotFoundException e) { done(id, null); }
            });
        }

        // --- notifications ---------------------------------------------------------------------------
        @JavascriptInterface
        public boolean notificationsAllowed() {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
            NotificationManager nm = getSystemService(NotificationManager.class);
            return nm != null && nm.areNotificationsEnabled();
        }

        /** Android's "Allow notifications": true or false. */
        @JavascriptInterface
        public void requestNotifications(int id) {
            runOnUiThread(() -> withPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, (ok) -> done(id, String.valueOf(ok && notificationsAllowed()))));
        }

        /** A notification from the page (a message arrived while Echo was not on screen). */
        @JavascriptInterface
        public void notify(String title, String body, String conv) {
            if (!visible) Push.notify(MainActivity.this, title, body, conv);
        }

        /** A conversation was read on screen: its notification goes. */
        @JavascriptInterface
        public void clearNotification(String conv) { Push.clear(MainActivity.this, conv); }

        // --- updates of the APK (Updater) --------------------------------------------------------------
        @JavascriptInterface
        public String updateInfo() { return Updater.info(MainActivity.this); }

        /** What the browser wrote into this APK when it downloaded it (web/app/src/transfer.js), or "". */
        @JavascriptInterface
        public String transferMark() { return readTransferMark(getApplicationInfo().sourceDir); }

        /** A WebSocket to an onion relay, through Tor (OnionSocket): Tor mode only, ws://<56>.onion only. */
        @JavascriptInterface
        public void wsOpen(int id, String url) {
            int port = EchoTor.socksPort();
            if (port <= 0 || onionSockets.size() >= 16) { wsEvent(id, "close", "Tor not ready"); return; }
            try {
                OnionSocket s = new OnionSocket(url, new OnionSocket.Events() {
                    @Override public void open() { wsEvent(id, "open", ""); }
                    @Override public void text(String data) { wsEvent(id, "text", data); }
                    @Override public void closed(String why) { onionSockets.remove(id); wsEvent(id, "close", why); }
                });
                onionSockets.put(id, s);
                s.connect(port);
            } catch (Exception e) { wsEvent(id, "close", "refused"); }
        }
        @JavascriptInterface
        public void wsSend(int id, String text) { OnionSocket s = onionSockets.get(id); if (s != null) new Thread(() -> s.sendText(text)).start(); }
        @JavascriptInterface
        public void wsClose(int id) { OnionSocket s = onionSockets.remove(id); if (s != null) new Thread(s::close).start(); }

        /** Tor mode: "proxied" while every request of the page goes through Tor, else "off". */
        @JavascriptInterface
        public String torState() { return EchoTor.proxied() ? "proxied" : "off"; }

        /** Turns Tor mode on or off (chosen in the page's settings): Tor started or stopped, then the page reloaded. */
        @JavascriptInterface
        public void torMode(boolean on) {
            EchoTor.setWanted(MainActivity.this, on);
            runOnUiThread(() -> {
                if (on) {
                    cover(R.string.tor_title, R.string.tor_connecting);
                    root.postDelayed(() -> { if (!EchoTor.proxied()) uncover(); }, 15000);
                    EchoTor.start(MainActivity.this, (ok) -> { uncover(); web.reload(); });
                } else EchoTor.stop(MainActivity.this, () -> { closeOnionSockets(); web.reload(); });
            });
        }

        /** Notification choices from Settings, applied while the page is not running (Push, CallService). */
        @JavascriptInterface
        public void notifyPrefs(String level, String lock, String call) {
            Push.setChoices(MainActivity.this, level, lock, call);
        }

        /** Android's own notification settings for Echo (sounds, vibration, per channel). */
        @JavascriptInterface
        public void notificationSettings() {
            runOnUiThread(() -> {
                try { startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName())); }
                catch (ActivityNotFoundException ignored) {}
            });
        }

        /** The keys wake-ups are encrypted to (so that a call can ring while Echo is not running). */
        @JavascriptInterface
        public void pushKeys(String d, String auth, String pub) {
            if (d != null && auth != null && pub != null && d.matches("[A-Za-z0-9_-]{40,50}") && auth.matches("[A-Za-z0-9_-]{20,24}") && pub.matches("[A-Za-z0-9_-]{85,90}"))
                WakeCrypto.setKeys(MainActivity.this, d, auth, pub);
        }

        /** The page's call state: "ringing", "silent" (incoming, not to ring), "active" or "idle" (see onCallState). */
        @JavascriptInterface
        public void callState(String state, boolean video) {
            if (!"ringing".equals(state) && !"silent".equals(state) && !"active".equals(state) && !"idle".equals(state)) return;
            runOnUiThread(() -> onCallState(state, video));
        }

        /** The call screen's loudspeaker button. */
        @JavascriptInterface
        public void callSpeaker(boolean on) { runOnUiThread(() -> setSpeaker(on)); }

        /** The page found this APK's announcement signed by Echo's update key (Updater.approve). */
        @JavascriptInterface
        public void updateApprove(String sha256) { Updater.approve(MainActivity.this, sha256); }

        /** Checks now: the answer is updateInfo() as JSON. */
        @JavascriptInterface
        public void updateCheck(int id) { new Thread(() -> { Updater.check(MainActivity.this); done(id, JSONObject.quote(Updater.info(MainActivity.this))); }).start(); }

        /** "ok" (Android asks for confirmation), "permission" (settings opened to allow it), or an error. */
        @JavascriptInterface
        public void updateInstall(int id) {
            new Thread(() -> {
                String r = Updater.install(MainActivity.this);
                if ("permission".equals(r)) {
                    runOnUiThread(() -> {
                        try { startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))); }
                        catch (ActivityNotFoundException ignored) {}
                    });
                }
                done(id, JSONObject.quote(r));
            }).start();
        }

        // --- UnifiedPush ------------------------------------------------------------------------------
        @JavascriptInterface
        public String pushDistributors() { return Push.distributors(MainActivity.this).toString(); }

        @JavascriptInterface
        public String pushState() { return Push.state(MainActivity.this); }

        @JavascriptInterface
        public void pushRegister(String pkg, String vapid) { Push.register(MainActivity.this, pkg, vapid); }

        @JavascriptInterface
        public void pushUnregister() { Push.unregister(MainActivity.this); }

        /** Whether reading the contacts is already allowed (then no question is asked). */
        @JavascriptInterface
        public boolean contactsAllowed() { return checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED; }

        /** Every contact after the system's "Allow": [{name, tels, emails}], or null if refused. */
        @JavascriptInterface
        public void allContacts(int id) {
            runOnUiThread(() -> withPermissions(new String[]{Manifest.permission.READ_CONTACTS}, (ok) -> {
                if (!ok) { done(id, null); return; }
                new Thread(() -> done(id, readContacts(null))).start();
            }));
        }
    }

    void done(int id, String json) {
        String js = "window.EchoAndroidDone && window.EchoAndroidDone(" + id + "," + (json == null ? "null" : JSONObject.quote(json)) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    /** The picked contact. With READ_CONTACTS: name, numbers, addresses; without: what the pick allows. */
    String readPicked(Uri contact) {
        String contactId = null, name = "";
        try (Cursor c = getContentResolver().query(contact, new String[]{ContactsContract.Contacts._ID, ContactsContract.Contacts.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) { contactId = c.getString(0); name = c.getString(1); }
        } catch (RuntimeException e) { Log.w(TAG, "pick", e); }
        if (contactId == null) return null;
        try {
            String all = readContacts(contactId);
            JSONArray a = new JSONArray(all);
            if (a.length() > 0) return a.getJSONObject(0).toString();
        } catch (Exception e) { /* no READ_CONTACTS: the name only */ }
        try { return new JSONObject().put("name", name).put("tels", new JSONArray()).put("emails", new JSONArray()).toString(); }
        catch (Exception e) { return null; }
    }

    /** Contacts with a name, phone numbers and email addresses (all of them, or one contact id). */
    String readContacts(String onlyId) {
        Map<String, JSONObject> people = new LinkedHashMap<>();
        String sel = ContactsContract.Data.MIMETYPE + " IN (?, ?)" + (onlyId != null ? " AND " + ContactsContract.Data.CONTACT_ID + " = ?" : "");
        String[] args = onlyId != null
                ? new String[]{ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE, ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE, onlyId}
                : new String[]{ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE, ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE};
        String[] cols = {ContactsContract.Data.CONTACT_ID, ContactsContract.Data.DISPLAY_NAME, ContactsContract.Data.MIMETYPE, ContactsContract.Data.DATA1, ContactsContract.Data.DATA2};
        try (Cursor c = getContentResolver().query(ContactsContract.Data.CONTENT_URI, cols, sel, args, ContactsContract.Data.DISPLAY_NAME + " COLLATE LOCALIZED ASC")) {
            while (c != null && c.moveToNext()) {
                String id = c.getString(0), name = c.getString(1), type = c.getString(2), value = c.getString(3);
                if (value == null || value.trim().isEmpty()) continue;
                JSONObject p = people.get(id);
                if (p == null) {
                    p = new JSONObject().put("name", name == null ? "" : name).put("tels", new JSONArray()).put("emails", new JSONArray());
                    people.put(id, p);
                }
                boolean phone = ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE.equals(type);
                JSONArray list = p.getJSONArray(phone ? "tels" : "emails");
                String v = value.trim();
                boolean seen = false;
                for (int i = 0; i < list.length(); i++) if (v.equals(list.getString(i))) seen = true;
                if (seen) continue;
                // Mobile numbers first: the first number is the one an SMS goes to.
                int kind = c.isNull(4) ? 0 : c.getInt(4);
                boolean mobile = phone && (kind == ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE || kind == ContactsContract.CommonDataKinds.Phone.TYPE_WORK_MOBILE);
                if (mobile) {
                    JSONArray re = new JSONArray().put(v);
                    for (int i = 0; i < list.length(); i++) re.put(list.get(i));
                    p.put("tels", re);
                } else list.put(v);
            }
        } catch (Exception e) {
            Log.w(TAG, "contacts", e);
            if (onlyId != null) throw new RuntimeException(e);
            return null;
        }
        JSONArray out = new JSONArray();
        for (JSONObject p : people.values()) out.put(p);
        return out.toString();
    }
}
