package io.github.leag1234.echo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.IBinder;

/**
 * Calls on Android, around the page's own call screen:
 *  - ring(): an incoming call while Echo is not on screen (the phone locked, the page not running): a
 *    call notification that rings and opens Echo in full screen, over the lock screen;
 *  - this service, while a call is going on: keeps Echo running when the screen goes off or another app
 *    comes to the front (a "microphone" and, for video, "camera" foreground service), with a notification
 *    "Call in progress" and "Hang up".
 */
public class CallService extends Service {
    // The incoming call's notification is silent: the ringtone is Ringer's (the phone's own, looping).
    static final String CH_RING = "incoming_call", CH_ONGOING = "ongoing_call";
    static final int RING_ID = 0x7e0c, ONGOING_ID = 0x7e0d;
    static final String HANGUP = "io.github.leag1234.echo.HANGUP";

    static NotificationManager nm(Context c) { return c.getSystemService(NotificationManager.class); }

    static void channels(Context c) {
        NotificationManager nm = nm(c);
        if (nm == null) return;
        if (nm.getNotificationChannel("calls") != null) nm.deleteNotificationChannel("calls"); // an earlier test version's, with its own sound
        if (nm.getNotificationChannel(CH_RING) == null) {
            NotificationChannel ch = new NotificationChannel(CH_RING, c.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH);
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_ONGOING) == null) {
            NotificationChannel ch = new NotificationChannel(CH_ONGOING, c.getString(R.string.channel_ongoing_call), NotificationManager.IMPORTANCE_LOW);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
    }

    /**
     * An incoming call (from a wake-up), as the person chose in Settings: "fullscreen" rings and opens Echo
     * over the lock screen; "notify" rings with a notification only; "silent" a notification without
     * ringing; "open" nothing (only while Echo is open). 45 s at most.
     */
    static void ring(Context c, String mode) {
        NotificationManager nm = nm(c);
        if (nm == null || !nm.areNotificationsEnabled() || "open".equals(mode)) return;
        channels(c);
        boolean silent = "silent".equals(mode), full = "fullscreen".equals(mode);
        Intent open = new Intent(c, MainActivity.class).putExtra("call", true)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, RING_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent openPlain = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = full ? pi : PendingIntent.getActivity(c, RING_ID + 1, openPlain, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(c, silent ? CH_ONGOING : CH_RING)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(c.getString(R.string.app_name))
                .setContentText(c.getString(R.string.incoming_call))
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(tap)
                .setOngoing(!silent)
                .setAutoCancel(true)
                .setTimeoutAfter(45000);
        Push.lockScreen(c, b);
        if (full) b.setFullScreenIntent(pi, true).setVisibility(Notification.VISIBILITY_PUBLIC);
        nm.notify(RING_ID, b.build());
        if (!silent) Ringer.start(c);
    }

    static void cancelRing(Context c) {
        Ringer.stop();
        NotificationManager nm = nm(c);
        if (nm != null) nm.cancel(RING_ID);
    }

    static void start(Context c, boolean video) {
        Intent i = new Intent(c, CallService.class).putExtra("video", video);
        try { c.startForegroundService(i); } catch (Exception ignored) {}
    }

    static void stop(Context c) { c.stopService(new Intent(c, CallService.class)); }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && HANGUP.equals(intent.getAction())) {
            MainActivity.callEvent("hangup");
            stopSelf();
            return START_NOT_STICKY;
        }
        channels(this);
        boolean video = intent != null && intent.getBooleanExtra("video", false);
        PendingIntent open = PendingIntent.getActivity(this, ONGOING_ID, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent hangup = PendingIntent.getService(this, ONGOING_ID, new Intent(this, CallService.class).setAction(HANGUP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(this, CH_ONGOING)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(getString(R.string.ongoing_call))
                .setCategory(Notification.CATEGORY_CALL)
                .setOngoing(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, getString(R.string.hang_up), hangup).build())
                .build();
        int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | (video ? ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA : 0);
        try {
            startForeground(ONGOING_ID, n, type);
        } catch (Exception e) {
            // Not allowed now (Echo not in front, or the camera permission missing): microphone only, or nothing.
            try { startForeground(ONGOING_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); } catch (Exception e2) { stopSelf(); }
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
