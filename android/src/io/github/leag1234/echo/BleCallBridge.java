package io.github.leag1234.echo;

import android.content.Context;
import android.webkit.JavascriptInterface;

/** The web app's entry point for Bluetooth calls. The key and token never enter logcat. */
public class BleCallBridge {
    private static BleCall current;
    private final Context context;

    BleCallBridge(Context context) { this.context = context.getApplicationContext(); }

    @JavascriptInterface
    public boolean start(String keyHex, String tokenHex, boolean listener) {
        byte[] key = hex(keyHex), token = hex(tokenHex);
        if (key.length != 32 || token.length != 8) return false;
        stop();
        BleCall call = new BleCall(context, listener, key, token, type -> MainActivity.bleCallEvent(type));
        if (!call.start()) return false;
        current = call;
        return true;
    }

    @JavascriptInterface
    public void link() {
        BleCall call = current;
        if (call != null) call.link();
    }

    @JavascriptInterface
    public void mute(boolean on) {
        BleCall call = current;
        if (call != null) call.mute(on);
    }

    @JavascriptInterface
    public void stop() {
        BleCall call = current;
        current = null;
        if (call != null) call.stop();
    }

    private static byte[] hex(String value) {
        if (value == null || value.length() % 2 != 0) return new byte[0];
        byte[] out = new byte[value.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int high = Character.digit(value.charAt(i * 2), 16);
            int low = Character.digit(value.charAt(i * 2 + 1), 16);
            if (high < 0 || low < 0) return new byte[0];
            out[i] = (byte) ((high << 4) | low);
        }
        return out;
    }
}
