package io.github.leag1234.echo;

import android.content.Context;
import android.content.SharedPreferences;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Intent;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

/** The page's mesh relay: a small store of signed, encrypted events kept by the Android app. */
public class MeshBridge {
    private final Context context;

    MeshBridge(Context context) {
        this.context = context.getApplicationContext();
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("mesh", Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public boolean enabled() { return MeshService.shouldRun(context); }

    @JavascriptInterface
    public void setEnabled(boolean on) {
        if (on) {
            if (!bluetoothOn()) return;
            MainActivity.requestMesh(true);
        } else {
            turnOff(context);
        }
    }

    static void turnOff(Context context) {
        prefs(context).edit().putBoolean("mesh_on", false).apply();
        context.stopService(new Intent(context, MeshService.class));
        MeshStore.get(context).clear();
        MainActivity.meshChanged();
    }

    @JavascriptInterface
    public boolean bluetoothOn() {
        BluetoothAdapter adapter = context.getSystemService(BluetoothManager.class).getAdapter();
        return adapter != null && adapter.isEnabled();
    }

    @JavascriptInterface
    public void openBluetoothSettings() {
        try {
            context.startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            android.util.Log.e("EchoMesh", "Bluetooth settings failed: " + e);
        }
    }

    @JavascriptInterface
    public String put(String json) { return MeshService.shouldRun(context) && MeshStore.get(context).put(json) ? "1" : "0"; }

    @JavascriptInterface
    public String all() { return MeshService.shouldRun(context) ? MeshStore.get(context).all() : "[]"; }

    @JavascriptInterface
    public String status() { return MeshService.status(context, MeshService.shouldRun(context) ? MeshStore.get(context).count() : 0); }
}
