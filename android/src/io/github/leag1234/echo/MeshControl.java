package io.github.leag1234.echo;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import java.util.HashSet;
import java.util.Set;

/** Prototype control by adb: turn the mesh on or off, and ignore chosen node ids for range tests. */
public class MeshControl extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !(context.getPackageName() + ".MESH").equals(intent.getAction())) return;
        SharedPreferences prefs = MeshBridge.prefs(context);
        if (intent.hasExtra("on")) {
            boolean on = intent.getBooleanExtra("on", false);
            if (on) prefs.edit().putBoolean("mesh_on", true).apply();
            else MeshBridge.turnOff(context);
        }
        if (intent.hasExtra("ignore")) {
            String id = intent.getStringExtra("ignore");
            if (id != null && id.matches("[0-9a-f]{8}")) {
                Set<String> ignored = new HashSet<>(ignored(context));
                ignored.add(id);
                prefs.edit().putStringSet("ignore", ignored).apply();
            }
        }
        if (intent.hasExtra("clear_ignore")) prefs.edit().remove("ignore").apply();
    }

    static Set<String> ignored(Context context) {
        return MeshBridge.prefs(context).getStringSet("ignore", new HashSet<>());
    }
}
