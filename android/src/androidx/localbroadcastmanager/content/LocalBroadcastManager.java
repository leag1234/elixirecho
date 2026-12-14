package androidx.localbroadcastmanager.content;

import android.content.Context;
import android.content.Intent;

/**
 * The one AndroidX class Tor's TorService uses (tor-android, android/libs): it announces its status
 * through it. Echo does not ship AndroidX's library for that; this stand-in hands each status to
 * EchoTor (the only listener), in this process only.
 */
public final class LocalBroadcastManager {
    public interface Listener { void onReceive(Intent intent); }
    public static volatile Listener listener;
    private static final LocalBroadcastManager INSTANCE = new LocalBroadcastManager();

    private LocalBroadcastManager() {}

    public static LocalBroadcastManager getInstance(Context context) { return INSTANCE; }

    public boolean sendBroadcast(Intent intent) {
        Listener l = listener;
        if (l != null) l.onReceive(intent);
        return l != null;
    }
}
