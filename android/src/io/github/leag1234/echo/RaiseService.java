package io.github.leag1234.echo;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;

/**
 * UnifiedPush (AND_3): the distributor binds to this service for a few seconds before delivering a
 * message, which lets the app leave the "cached" state and receive the broadcast. Nothing to do here.
 */
public class RaiseService extends Service {
    private final IBinder binder = new Binder();

    @Override
    public IBinder onBind(Intent intent) { return binder; }
}
