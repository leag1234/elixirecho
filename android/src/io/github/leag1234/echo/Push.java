package io.github.leag1234.echo;

import android.app.BroadcastOptions;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ResolveInfo;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;
import java.util.UUID;

/**
 * UnifiedPush connector (spec AND_3, https://unifiedpush.org/developers/spec/android/), without a
 * library. The distributor on the phone (ntfy, built into /e/OS) gives an endpoint; contacts' Echo
 * sends a content-free, RFC 8291-encrypted wake-up there; the distributor passes it to PushReceiver,
 * which shows "New message". Echo then reads the messages from the relays when it opens.
 */
final class Push {
    static final String REGISTER = "org.unifiedpush.android.distributor.REGISTER";
    static final String UNREGISTER = "org.unifiedpush.android.distributor.UNREGISTER";
    static final String MESSAGE_ACK = "org.unifiedpush.android.distributor.MESSAGE_ACK";
    static final String CHANNEL = "messages";

    private Push() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("push", Context.MODE_PRIVATE); }

    /** Installed distributors: [{pkg, label}]. */
    static JSONArray distributors(Context c) {
        JSONArray out = new JSONArray();
        List<ResolveInfo> list = c.getPackageManager().queryBroadcastReceivers(new Intent(REGISTER), 0);
        for (ResolveInfo r : list) {
            try {
                String pkg = r.activityInfo.packageName;
                if (pkg.equals(c.getPackageName())) continue;
                out.put(new JSONObject().put("pkg", pkg).put("label", String.valueOf(r.loadLabel(c.getPackageManager()))));
            } catch (Exception ignored) {}
        }
        return out;
    }

    static String state(Context c) {
        SharedPreferences p = prefs(c);
        try {
            return new JSONObject().put("pkg", p.getString("pkg", "")).put("endpoint", p.getString("endpoint", ""))
                    .put("failed", p.getString("failed", "")).toString();
        } catch (Exception e) { return "{}"; }
    }

    /**
     * Sends to the distributor, telling it who we are (shared identity, Android 14+).
     * "application" (our package) is from the earlier protocol: distributors still in use, such as the ntfy
     * 1.17 built into /e/OS, ignore a registration without it; current ones ignore the extra.
     */
    private static void send(Context c, Intent i) {
        i.putExtra("application", c.getPackageName());
        BroadcastOptions o = BroadcastOptions.makeBasic();
        o.setShareIdentityEnabled(true);
        c.sendBroadcast(i, null, o.toBundle());
    }

    /** A new registration with a fresh token; the endpoint comes back in PushReceiver (NEW_ENDPOINT). */
    static void register(Context c, String pkg, String vapid) {
        String token = UUID.randomUUID().toString();
        prefs(c).edit().putString("token", token).putString("pkg", pkg).remove("endpoint").remove("failed").apply();
        Intent i = new Intent(REGISTER).setPackage(pkg);
        i.putExtra("token", token);
        i.putExtra("message", "Echo");
        if (vapid != null && !vapid.isEmpty()) i.putExtra("vapid", vapid);
        send(c, i);
    }

    static void unregister(Context c) {
        SharedPreferences p = prefs(c);
        String token = p.getString("token", null), pkg = p.getString("pkg", null);
        p.edit().clear().apply();
        if (token == null || pkg == null) return;
        Intent i = new Intent(UNREGISTER).setPackage(pkg);
        i.putExtra("token", token);
        send(c, i);
    }

    static void ack(Context c, String token, String id) {
        String pkg = prefs(c).getString("pkg", null);
        if (pkg == null || id == null) return;
        Intent i = new Intent(MESSAGE_ACK).setPackage(pkg);
        i.putExtra("token", token);
        i.putExtra("id", id);
        send(c, i);
    }

    static final int WAKE_ID = 1;

    /**
     * A notification that opens Echo (on a conversation when conv is given). One per message: the page,
     * when still running, posts the conversation's own and removes the generic wake-up one; a wake-up
     * arriving after a conversation's notification adds nothing.
     */
    // --- the person's notification choices (Settings), kept here for when the page is not running ---
    static void setChoices(Context c, String level, String lock, String call) {
        java.util.List<String> levels = java.util.Arrays.asList("full", "sender", "discreet", "none");
        java.util.List<String> locks = java.util.Arrays.asList("same", "discreet", "none");
        java.util.List<String> calls = java.util.Arrays.asList("fullscreen", "notify", "silent", "open");
        if (!levels.contains(level) || !locks.contains(lock) || !calls.contains(call)) return;
        prefs(c).edit().putString("level", level).putString("lock", lock).putString("call", call).apply();
        CheckJob.schedule(c);
    }
    static String choice(Context c, String key, String def) { return prefs(c).getString(key, def); }

    /** What the lock screen shows of a notification: the same, "Echo · New message", or nothing. */
    static void lockScreen(Context c, Notification.Builder b) {
        String lock = choice(c, "lock", "same");
        if ("none".equals(lock)) b.setVisibility(Notification.VISIBILITY_SECRET);
        else if ("discreet".equals(lock)) {
            b.setVisibility(Notification.VISIBILITY_PRIVATE);
            b.setPublicVersion(new Notification.Builder(c, b.build().getChannelId()).setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(c.getString(R.string.app_name)).setContentText(c.getString(R.string.new_message)).build());
        } else b.setVisibility(Notification.VISIBILITY_PUBLIC);
    }

    static void notify(Context c, String title, String body, String conv) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) return;
        boolean wake = conv == null || conv.isEmpty();
        if (wake) {
            for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications())
                if (n.getId() != WAKE_ID && n.getId() != UPDATED_ID && System.currentTimeMillis() - n.getPostTime() < 60000) return;
        } else {
            nm.cancel(WAKE_ID);
        }
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (conv != null && !conv.isEmpty()) open.putExtra("conv", conv);
        PendingIntent pi = PendingIntent.getActivity(c, conv == null ? 0 : conv.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(pi);
        lockScreen(c, b);
        nm.notify(wake ? WAKE_ID : conv.hashCode() | 2, b.build());
    }

    /** Removes a conversation's notification (conv given) and the generic wake-up one. */
    static void clear(Context c, String conv) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        nm.cancel(WAKE_ID);
        if (conv != null && !conv.isEmpty()) nm.cancel(conv.hashCode() | 2);
    }

    static final int UPDATED_ID = 5; // conversations' ids always have bit 2 set

    /** After an update started from Echo: "Echo is up to date", a tap opens it. MainActivity removes it. */
    static void updated(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) return;
        if (nm.getNotificationChannel("updates") == null)
            nm.createNotificationChannel(new NotificationChannel("updates", c.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_HIGH));
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        nm.notify(UPDATED_ID, new Notification.Builder(c, "updates")
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(c.getString(R.string.updated_title))
                .setContentText(c.getString(R.string.updated_text))
                .setAutoCancel(true)
                .setTimeoutAfter(3600_000L)
                .setContentIntent(PendingIntent.getActivity(c, UPDATED_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build());
    }
}
