package io.github.leag1234.echo;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** What the UnifiedPush distributor sends back (spec AND_3). Only for the token of our registration. */
public class PushReceiver extends BroadcastReceiver {
    static final String P = "org.unifiedpush.android.connector.";

    @Override
    public void onReceive(Context c, Intent intent) {
        String action = intent.getAction(), token = intent.getStringExtra("token");
        SharedPreferences p = Push.prefs(c);
        if (action == null || token == null || !token.equals(p.getString("token", null))) return;
        String id = intent.getStringExtra("id");
        switch (action) {
            case P + "NEW_ENDPOINT": {
                String endpoint = intent.getStringExtra("endpoint");
                if (endpoint == null || endpoint.length() > 1000) return;
                p.edit().putString("endpoint", endpoint).remove("failed").apply();
                Push.ack(c, token, id);
                CheckJob.schedule(c);
                MainActivity.pushEvent("endpoint", endpoint);
                break;
            }
            case P + "REGISTRATION_FAILED": {
                if (!p.getString("endpoint", "").isEmpty()) return; // already registered with this token
                String reason = intent.getStringExtra("reason");
                p.edit().remove("token").putString("failed", reason == null ? "INTERNAL_ERROR" : reason).apply();
                MainActivity.pushEvent("failed", reason == null ? "" : reason);
                break;
            }
            case P + "UNREGISTERED":
                p.edit().clear().apply();
                CheckJob.schedule(c);
                MainActivity.pushEvent("unregistered", "");
                break;
            case P + "MESSAGE":
                Push.ack(c, token, id);
                // A wake-up: Echo on screen already has it from the relays. Otherwise it only says whether
                // it is a call (encrypted to this device's keys): a call rings and opens Echo, even locked.
                if (MainActivity.visible) break;
                // "bytes" in the current spec; "bytesMessage" from older distributors (the ntfy built into /e/OS).
                byte[] body = intent.getByteArrayExtra("bytes");
                if (body == null) body = intent.getByteArrayExtra("bytesMessage");
                boolean call = WakeCrypto.isCall(c, body);
                if (call) CallService.ring(c, Push.choice(c, "call", "fullscreen"));
                else if (!"none".equals(Push.choice(c, "level", "full"))) {
                    Push.notify(c, c.getString(R.string.app_name), c.getString(R.string.new_message), null);
                    CheckJob.now(c); // then the real notifications, from the page run unseen
                }
                break;
            default:
                break;
        }
    }
}
