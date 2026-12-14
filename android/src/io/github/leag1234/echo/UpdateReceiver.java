package io.github.leag1234.echo;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/**
 * PackageInstaller's answer: show Android's confirmation (not for a background attempt: it just gives
 * up, and the page's banner offers the update the next time), or tell the page it failed.
 */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        boolean auto = intent.getBooleanExtra("auto", false);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            if (auto) {
                int id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
                try { if (id >= 0) c.getPackageManager().getPackageInstaller().abandonSession(id); } catch (Exception ignored) {}
                return;
            }
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(confirm);
        } else if (status != PackageInstaller.STATUS_SUCCESS && !auto) {
            String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            MainActivity.updateEvent("failed", msg == null ? String.valueOf(status) : msg);
        }
    }
}
