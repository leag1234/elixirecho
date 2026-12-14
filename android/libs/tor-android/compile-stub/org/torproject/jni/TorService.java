package org.torproject.jni;

/**
 * Compile-time declaration of tor-android's TorService (its classes.jar is built for a newer Java than
 * the one this build compiles with). Never packaged: the app contains the real classes.jar. Constants
 * are copied with the exact values of the real class (javac copies them into the code that uses them);
 * tools/audit.py checks they still match.
 */
public class TorService extends android.app.Service {
    public static final String ACTION_STATUS = "org.torproject.android.intent.action.STATUS";
    public static final String EXTRA_STATUS = "org.torproject.android.intent.extra.STATUS";
    public static final String STATUS_ON = "ON";
    public class LocalBinder extends android.os.Binder { public TorService getService() { return null; } }
    public int getSocksPort() { return 0; }
    public int getHttpTunnelPort() { return 0; }
    @Override public android.os.IBinder onBind(android.content.Intent intent) { return null; }
}
