package io.github.leag1234.echo;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.localbroadcastmanager.content.LocalBroadcastManager;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;

import org.torproject.jni.TorService;

/**
 * Tor mode in the app: Tor runs inside Echo (tor-android, the Tor Project's tor built for Android by the
 * Guardian Project, android/libs), and every request of Echo's page goes through it (the WebView's proxy
 * is set to Tor's local HTTP tunnel before the page loads, so nothing leaves outside Tor). Relays are
 * the onion ones; files go to the file servers through Tor too. The app's own update check uses the same
 * tunnel. Calls stay off (a direct connection would reveal the IP address).
 */
final class EchoTor {
    interface Done { void run(boolean ok); }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static ServiceConnection conn;
    private static TorService service;
    private static volatile String status = "OFF";
    private static volatile boolean proxied;
    private static Done waiting;

    private EchoTor() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("tor", Context.MODE_PRIVATE); }
    /** Tor mode chosen in Echo's settings (kept here so that the app knows before the page loads). */
    static boolean wanted(Context c) { return prefs(c).getBoolean("on", false); }
    static void setWanted(Context c, boolean on) { prefs(c).edit().putBoolean("on", on).apply(); }
    /** The page's traffic goes through Tor now. */
    static boolean proxied() { return proxied; }
    /** Tor's SOCKS port, 0 while Tor is not ready. */
    static int socksPort() { TorService s = service; return proxied && s != null ? s.getSocksPort() : 0; }
    /** Tor's local HTTP tunnel (CONNECT), 0 while Tor is not ready. */
    static int httpPort() { TorService s = service; return proxied && s != null ? s.getHttpTunnelPort() : 0; }

    /**
     * Starts Tor (if needed), waits until it has a circuit (the first time, on a mobile network, it can
     * take a couple of minutes to fetch the network's directory), then sends the WebView through it and
     * calls done. No timeout: done comes when Tor is ready, however long it takes.
     */
    static void start(Context c, Done done) {
        Context app = c.getApplicationContext();
        if (proxied) { done.run(true); return; }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) { Log.w("Echo", "tor: this WebView cannot use a proxy"); done.run(false); return; }
        waiting = done;
        LocalBroadcastManager.listener = (intent) -> {
            String s = intent.getStringExtra(TorService.EXTRA_STATUS);
            if (s == null) return;
            status = s;
            Log.i("Echo", "tor: " + s);
            if (TorService.STATUS_ON.equals(s)) MAIN.post(EchoTor::ready);
        };
        if (conn == null) {
            conn = new ServiceConnection() {
                @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                    service = ((TorService.LocalBinder) binder).getService();
                    MAIN.post(EchoTor::ready);
                }
                @Override public void onServiceDisconnected(ComponentName name) { service = null; proxied = false; }
            };
            app.bindService(new Intent(app, TorService.class), conn, Context.BIND_AUTO_CREATE);
        }
        else MAIN.post(EchoTor::ready); // bound already: maybe ready already
    }

    private static void ready() {
        TorService s = service;
        Done d = waiting;
        if (s == null || d == null || proxied || !TorService.STATUS_ON.equals(status)) return;
        int port = s.getSocksPort();
        if (port <= 0) { MAIN.postDelayed(EchoTor::ready, 500); return; }
        // Every request of the page through Tor's SOCKS port, names resolved by Tor. The WebView refuses
        // onion addresses even through a proxy: the page's connections to onion relays go through
        // OnionSocket instead (also through Tor).
        ProxyConfig config = new ProxyConfig.Builder().addProxyRule("socks5://127.0.0.1:" + port).build();
        ProxyController.getInstance().setProxyOverride(config, MAIN::post, () -> {
            proxied = true;
            waiting = null;
            Log.i("Echo", "tor: the page goes through Tor (port " + port + ")");
            d.run(true);
        });
    }

    /** Back to the direct Internet: the proxy cleared first, then Tor stopped. */
    static void stop(Context c, Runnable done) {
        Context app = c.getApplicationContext();
        proxied = false;
        Runnable rest = () -> {
            if (conn != null) { try { app.unbindService(conn); } catch (Exception ignored) {} conn = null; }
            service = null;
            status = "OFF";
            done.run();
        };
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) ProxyController.getInstance().clearProxyOverride(MAIN::post, rest);
        else rest.run();
    }
}
