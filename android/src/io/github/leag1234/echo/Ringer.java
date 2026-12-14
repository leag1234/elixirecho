package io.github.leag1234.echo;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * An incoming call rings like a phone call: the phone's own ringtone, looping, and its vibration, as the
 * ringer is set (normal, vibrate only, silent). From the wake-up until the call is answered, declined or
 * given up (45 s at most); the page then plays no ringtone of its own (call.js, in the app).
 */
final class Ringer {
    private static Ringtone tone;
    private static Vibrator vib;
    private static final Handler H = new Handler(Looper.getMainLooper());
    private static final Runnable TIMEOUT = Ringer::stop;

    private Ringer() {}

    static synchronized void start(Context c) {
        if (tone != null || vib != null) return; // ringing already
        Context app = c.getApplicationContext();
        AudioManager am = app.getSystemService(AudioManager.class);
        int mode = am == null ? AudioManager.RINGER_MODE_NORMAL : am.getRingerMode();
        if (mode == AudioManager.RINGER_MODE_NORMAL) {
            try {
                tone = RingtoneManager.getRingtone(app, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
                if (tone != null) {
                    tone.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                    tone.setLooping(true);
                    tone.play();
                }
            } catch (Exception e) { tone = null; }
        }
        if (mode != AudioManager.RINGER_MODE_SILENT) {
            vib = app.getSystemService(Vibrator.class);
            if (vib != null && vib.hasVibrator()) vib.vibrate(VibrationEffect.createWaveform(new long[]{0, 800, 800}, 1));
            else vib = null;
        }
        H.removeCallbacks(TIMEOUT);
        H.postDelayed(TIMEOUT, 45000);
    }

    static synchronized void stop() {
        H.removeCallbacks(TIMEOUT);
        try { if (tone != null) tone.stop(); } catch (Exception ignored) {}
        try { if (vib != null) vib.cancel(); } catch (Exception ignored) {}
        tone = null;
        vib = null;
    }
}
