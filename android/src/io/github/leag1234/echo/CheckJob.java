package io.github.leag1234.echo;

import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.util.Log;

/**
 * The page, run unseen (BgPage), from the job scheduler: right after a UnifiedPush wake-up (an expedited job,
 * NOW: Android lets an app start one from the background, unlike a foreground service), and every 10 minutes
 * on phones with no UnifiedPush distributor (one-shot jobs chained: periodic jobs cannot be under 15 min).
 */
public class CheckJob extends JobService {
    static final int ID = 4207;
    static final int NOW = 4208;
    private static final String TAG = "EchoBg";

    static void schedule(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js == null) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled() || "none".equals(Push.choice(c, "level", "full"))
                || !Push.prefs(c).getString("endpoint", "").isEmpty()) {
            js.cancel(ID);
            return;
        }
        JobInfo info = new JobInfo.Builder(ID, new ComponentName(c, CheckJob.class))
                .setMinimumLatency(10 * 60 * 1000L)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build();
        int result = js.schedule(info);
        Log.i(TAG, "job schedule result " + result);
    }

    /** Right after a wake-up: fetch now (the generic notification is already shown, as a fallback). */
    static void now(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js == null) return;
        JobInfo info = new JobInfo.Builder(NOW, new ComponentName(c, CheckJob.class))
                .setExpedited(true)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .build();
        try { Log.i(TAG, "fetch now: " + js.schedule(info)); } catch (RuntimeException e) { Log.w(TAG, "fetch now refused", e); }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        BgPage.run(this, () -> {
            jobFinished(params, false);
            if (params.getJobId() == ID) schedule(this);
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        BgPage.stopNow(null);
        return true;
    }
}
