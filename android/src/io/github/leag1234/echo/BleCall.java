package io.github.leag1234.echo;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertisingSet;
import android.bluetooth.le.AdvertisingSetCallback;
import android.bluetooth.le.AdvertisingSetParameters;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.ParcelUuid;
import android.util.Log;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** One encrypted audio call over an insecure LE L2CAP channel. */
public class BleCall {
    static final String TAG = "EchoBleCall";
    private static final java.util.UUID CALL_UUID = java.util.UUID.fromString("6f5d3d30-8b1d-4f6b-9c3f-2b0f5a7d9e41");
    private static final int SAMPLE_RATE = 16000, FRAME_BYTES = 640;
    private static final int AUDIO = 1, PING = 2, PONG = 3, HANGUP = 4, ACK = 5;
    // Flow control: the receiver acknowledges every few packets (and every ping); the sender keeps at most
    // WINDOW packets unacknowledged and drops audio beyond that. A slow link then loses a bit of speech
    // instead of piling up seconds of delay (seen on the Coded PHY: 18 s round trips without this).
    private static final int WINDOW = 8, ACK_EVERY = 3, FRAMES_PER_PACKET = 3;
    private final AtomicLong lastAcked = new AtomicLong(-1);
    private volatile int sendDropped, audioSinceAck;
    private static final int MAX_CIPHER = 2048;

    interface Event { void event(String type); }

    private final Context context;
    private final boolean listener;
    private final byte[] key, token;
    private final Event event;
    private final BluetoothAdapter adapter;
    private final AtomicBoolean active = new AtomicBoolean();
    private final AtomicBoolean connected = new AtomicBoolean();
    private final AtomicBoolean reconnecting = new AtomicBoolean();
    private final AtomicLong sentCounter = new AtomicLong();
    private final AtomicLong receivedCounter = new AtomicLong(-1);
    private final BlockingQueue<byte[]> jitter = new ArrayBlockingQueue<>(64);
    private final Object ioLock = new Object();

    private volatile BluetoothServerSocket server;
    private volatile BluetoothSocket socket;
    private volatile BluetoothGatt gatt;
    private volatile BluetoothLeAdvertiser advertiser;
    private volatile AdvertisingSetCallback advertiseCallback;
    private volatile BluetoothLeScanner scanner;
    private volatile ScanCallback scanCallback;
    private volatile int psm;
    private volatile boolean coded;
    private volatile long reconnectUntil;
    private volatile boolean everConnected;
    private volatile boolean muted;

    private AudioRecord record;
    private volatile AudioTrack track;
    private MediaCodec encoder, decoder;
    private AcousticEchoCanceler echoCanceler;
    private NoiseSuppressor noiseSuppressor;
    private AudioManager audio;
    private Thread encodeThread, playThread, receiveThread, pingThread;
    private volatile int sentPackets, receivedPackets, lostPackets, latePackets;
    private volatile int jitterMs = 120;
    private volatile long lastStats;
    private volatile int playRate = SAMPLE_RATE; // the decoder's output rate (bytes per ms = playRate / 500)
    private int trackRate = SAMPLE_RATE;
    private final java.util.concurrent.atomic.AtomicInteger connectAttempts = new java.util.concurrent.atomic.AtomicInteger();

    BleCall(Context context, boolean listener, byte[] key, byte[] token, Event event) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        this.key = key.clone();
        this.token = token.clone();
        this.event = event;
        this.adapter = this.context.getSystemService(BluetoothManager.class).getAdapter();
    }

    @SuppressLint("MissingPermission")
    boolean start() {
        if (active.getAndSet(true) || adapter == null || !adapter.isEnabled()) return false;
        coded = adapter.isLeCodedPhySupported();
        audio = context.getSystemService(AudioManager.class);
        if (listener) {
            try {
                server = adapter.listenUsingInsecureL2capChannel();
                psm = server.getPsm();
                Log.i(TAG, "listening, PSM " + psm + ", coded " + coded);
                accept();
                // Advertise from the first ring: the callee connects as soon as it answers, without waiting
                // for its answer to cross the mesh (tens of seconds on a busy mesh). The voice link up is
                // the answer, for the caller.
                advertise();
            } catch (Exception e) {
                Log.e(TAG, "listen failed: " + e);
                stop();
                return false;
            }
        } else {
            // Answered: the radio goes to the call (the mesh's own scans and syncs slowed the connection to ~10 s).
            MeshService.pauseForCall();
            Log.i(TAG, "connecting, coded " + coded);
            scan();
        }
        return true;
    }

    /** The callee answered: the listener starts advertising its token and PSM. */
    @SuppressLint("MissingPermission")
    void link() {
        if (!active.get() || !listener || advertiser != null) return; // already advertising since start()
        advertise();
    }

    private void accept() {
        Thread t = new Thread(() -> {
            while (active.get() && server != null) {
                try {
                    BluetoothSocket s = server.accept();
                    if (s != null) connected(s);
                } catch (IOException e) {
                    if (active.get()) Log.e(TAG, "accept failed: " + e);
                    break;
                }
            }
        }, "ble-call-accept");
        t.start();
    }

    @SuppressLint("MissingPermission")
    private void advertise() {
        try {
            advertiser = adapter.getBluetoothLeAdvertiser();
            if (advertiser == null) throw new IOException("no advertiser");
            byte[] data = new byte[10];
            System.arraycopy(token, 0, data, 0, 8);
            data[8] = (byte) (psm >> 8); data[9] = (byte) psm;
            AdvertisingSetParameters.Builder p = new AdvertisingSetParameters.Builder()
                    .setConnectable(true).setTxPowerLevel(AdvertisingSetParameters.TX_POWER_HIGH)
                    .setInterval(AdvertisingSetParameters.INTERVAL_LOW); // the other phone connects to this very address
            if (coded) p.setPrimaryPhy(BluetoothDevice.PHY_LE_CODED).setSecondaryPhy(BluetoothDevice.PHY_LE_CODED).setLegacyMode(false);
            else p.setPrimaryPhy(BluetoothDevice.PHY_LE_1M).setSecondaryPhy(BluetoothDevice.PHY_LE_1M).setLegacyMode(true);
            advertiseCallback = new AdvertisingSetCallback() {
                @Override public void onAdvertisingSetStarted(AdvertisingSet set, int txPower, int status) {
                    Log.i(TAG, "advertise started (" + (coded ? "coded" : "1M") + "), status " + status);
                }
            };
            advertiser.startAdvertisingSet(p.build(), new AdvertiseData.Builder()
                    .addServiceData(new ParcelUuid(CALL_UUID), data).setIncludeDeviceName(false).build(),
                    null, null, null, advertiseCallback);
        } catch (Exception e) {
            Log.e(TAG, "advertise failed: " + e);
            fail();
        }
    }

    @SuppressLint("MissingPermission")
    private void scan() {
        try {
            scanner = adapter.getBluetoothLeScanner();
            if (scanner == null) throw new IOException("no scanner");
            ScanSettings.Builder settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).setLegacy(false);
            if (coded) settings.setPhy(ScanSettings.PHY_LE_ALL_SUPPORTED);
            scanCallback = new ScanCallback() {
                @Override public void onScanResult(int callbackType, ScanResult result) {
                    ScanRecord record = result.getScanRecord();
                    byte[] data = record == null ? null : record.getServiceData(new ParcelUuid(CALL_UUID));
                    if (data == null || data.length != 10 || !startsWith(data, token)) return;
                    stopScan();
                    int foundPsm = ((data[8] & 255) << 8) | (data[9] & 255);
                    Log.i(TAG, "call advertisement found, RSSI " + result.getRssi() + ", PSM " + foundPsm);
                    connect(result.getDevice(), foundPsm);
                }
                @Override public void onScanFailed(int errorCode) {
                    Log.e(TAG, "scan failed " + errorCode);
                    fail();
                }
            };
            // The call advertisement carries only service data (token + PSM), no service UUID list: filter on
            // the data itself, the 8-byte token, the PSM left free.
            byte[] want = new byte[10], mask = new byte[10];
            System.arraycopy(token, 0, want, 0, 8);
            for (int i = 0; i < 8; i++) mask[i] = (byte) 0xff;
            scanner.startScan(List.of(new ScanFilter.Builder().setServiceData(new ParcelUuid(CALL_UUID), want, mask).build()),
                    settings.build(), scanCallback);
            Log.i(TAG, "scanning for the call advertisement");
        } catch (Exception e) {
            Log.e(TAG, "scan failed: " + e);
            fail();
        }
    }

    private static boolean startsWith(byte[] data, byte[] prefix) {
        for (int i = 0; i < prefix.length; i++) if (data[i] != prefix[i]) return false;
        return true;
    }

    @SuppressLint("MissingPermission")
    private void connect(BluetoothDevice device, int targetPsm) {
        Thread t = new Thread(() -> {
            try {
                // Straight to the voice channel (a GATT connection first cost ~14 s); the PHY is asked for once it is up.
                BluetoothSocket s = device.createInsecureL2capChannel(targetPsm);
                s.connect();
                connected(s);
            } catch (Exception e) {
                // A first L2CAP connection often fails on Android (the link is still settling): scan and try
                // again; the page ends the call if nothing works within its timeout.
                int attempt = connectAttempts.incrementAndGet();
                Log.e(TAG, "L2CAP connect failed (attempt " + attempt + "): " + e);
                closeGatt();
                if (!active.get() || connected.get()) return;
                if (attempt >= 8) { fail(); return; }
                try { Thread.sleep(600L * attempt); } catch (InterruptedException ie) { return; }
                if (active.get() && !connected.get()) scan();
            }
        }, "ble-call-connect");
        t.start();
    }

    private class GattCallback extends BluetoothGattCallback {
        // The PHY can only be asked for on a connected link: here, not right after connectGatt().
        @SuppressLint("MissingPermission")
        @Override public void onConnectionStateChange(BluetoothGatt g, int status, int state) {
            if (state != BluetoothProfile.STATE_CONNECTED) return;
            g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH); // short connection interval: more packets per second
            int mask = coded ? BluetoothDevice.PHY_LE_CODED_MASK : BluetoothDevice.PHY_LE_1M_MASK;
            g.setPreferredPhy(mask, mask, coded ? BluetoothDevice.PHY_OPTION_S8 : BluetoothDevice.PHY_OPTION_NO_PREFERRED);
            g.readPhy();
        }
        @Override public void onPhyRead(BluetoothGatt g, int tx, int rx, int status) { logPhy("read", tx, rx, status); }
        @Override public void onPhyUpdate(BluetoothGatt g, int tx, int rx, int status) { logPhy("update", tx, rx, status); }
    }

    private static void logPhy(String what, int tx, int rx, int status) {
        Log.i(TAG, "phy " + what + " tx " + phyName(tx) + " rx " + phyName(rx) + ", status " + status);
    }

    private static String phyName(int phy) {
        return phy == BluetoothDevice.PHY_LE_CODED ? "coded" : phy == BluetoothDevice.PHY_LE_2M ? "2M" : phy == BluetoothDevice.PHY_LE_1M ? "1M" : String.valueOf(phy);
    }

    @SuppressLint("MissingPermission")
    private void connected(BluetoothSocket s) {
        if (!active.get()) { closeSocket(s); return; }
        stopAdvertising();
        closeSocket(socket);
        socket = s;
        everConnected = true;
        reconnecting.set(false);
        connected.set(true);
        Log.i(TAG, "L2CAP connected");
        try {
            BluetoothDevice device = s.getRemoteDevice();
            gatt = device.connectGatt(context, false, new GattCallback(), BluetoothDevice.TRANSPORT_LE,
                    coded ? BluetoothDevice.PHY_LE_CODED_MASK | BluetoothDevice.PHY_LE_1M_MASK : BluetoothDevice.PHY_LE_1M_MASK);
            // Long range: Coded PHY, S8 coding (125 kbit/s on air, plenty for ~16 kbit/s of Opus), asked for in
            // GattCallback.onConnectionStateChange once this GATT client shares the call's link.
        } catch (Exception ignored) { }
        startAudio();
        receiveThread = new Thread(this::receiveLoop, "ble-call-receive");
        pingThread = new Thread(this::pingLoop, "ble-call-ping");
        receiveThread.start();
        pingThread.start();
        // The ring, the answer and the call's start travel over the mesh: pause it only once the voice link is up.
        MeshService.pauseForCall();
        event.event("connected");
    }

    private void startAudio() {
        try {
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            audio.setSpeakerphoneOn(false);
            record = new AudioRecord(android.media.MediaRecorder.AudioSource.VOICE_COMMUNICATION, SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(FRAME_BYTES * 8, AudioRecord.getMinBufferSize(SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)));
            int session = record.getAudioSessionId();
            if (AcousticEchoCanceler.isAvailable()) echoCanceler = AcousticEchoCanceler.create(session);
            if (NoiseSuppressor.isAvailable()) noiseSuppressor = NoiseSuppressor.create(session);
            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS);
            MediaFormat format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, SAMPLE_RATE, 1);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 12000); // speech; keeps the Coded PHY link light
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            encoder.start();
            track = newTrack(SAMPLE_RATE);
            trackRate = SAMPLE_RATE;
            record.startRecording();
            encodeThread = new Thread(this::encodeLoop, "ble-call-encode");
            playThread = new Thread(this::playLoop, "ble-call-play");
            encodeThread.start(); playThread.start();
        } catch (Exception e) {
            Log.e(TAG, "audio start failed: " + e);
            fail();
        }
    }

    private void encodeLoop() {
        byte[] pcm = new byte[FRAME_BYTES];
        List<byte[]> frames = new ArrayList<>();
        while (active.get() && connected.get() && record != null) {
            int n = record.read(pcm, 0, pcm.length);
            if (n <= 0 || muted) continue;
            int index = encoder.dequeueInputBuffer(10_000);
            if (index < 0) continue;
            ByteBuffer in = encoder.getInputBuffer(index);
            in.clear(); in.put(pcm, 0, n);
            encoder.queueInputBuffer(index, 0, n, System.nanoTime() / 1000, 0);
            drainEncoder(frames);
        }
    }

    void mute(boolean on) { muted = on; }

    private void drainEncoder(List<byte[]> frames) {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        while (active.get()) {
            int out = encoder.dequeueOutputBuffer(info, 10);
            if (out < 0) break;
            if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) configureDecoder(encoder.getOutputBuffer(out), info);
            else if (info.size > 0) {
                ByteBuffer buffer = encoder.getOutputBuffer(out);
                byte[] frame = new byte[info.size];
                buffer.position(info.offset); buffer.get(frame);
                frames.add(frame);
            }
            encoder.releaseOutputBuffer(out, false);
            if (frames.size() >= FRAMES_PER_PACKET) {
                int total = 0;
                for (byte[] f : frames) total += f.length;
                byte[] payload = new byte[1 + frames.size() * 2 + total];
                payload[0] = (byte) frames.size();
                int at = 1;
                for (byte[] f : frames) {
                    payload[at++] = (byte) (f.length >> 8); payload[at++] = (byte) f.length;
                    System.arraycopy(f, 0, payload, at, f.length); at += f.length;
                }
                if (sentCounter.get() - 1 - lastAcked.get() > WINDOW) sendDropped++; // the link is behind: drop, don't queue
                else write(AUDIO, payload);
                frames.clear();
            }
        }
    }

    private void configureDecoder(ByteBuffer config, MediaCodec.BufferInfo info) {
        try {
            byte[] bytes = new byte[info.size];
            config.position(info.offset); config.get(bytes);
            MediaFormat format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, SAMPLE_RATE, 1);
            format.setByteBuffer("csd-0", ByteBuffer.wrap(bytes));
            if (decoder == null) {
                decoder = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS);
                decoder.configure(format, null, null, 0);
                decoder.start();
            }
        } catch (Exception e) { Log.e(TAG, "decoder configure failed: " + e); }
    }

    private void receiveLoop() {
        InputStream in;
        try { in = socket.getInputStream(); } catch (Exception e) { linkLost(); return; }
        byte[] header = new byte[2];
        while (active.get() && connected.get()) {
            try {
                if (!readFully(in, header)) { linkLost(); return; }
                int len = ((header[0] & 255) << 8) | (header[1] & 255);
                if (len < 25 || len > MAX_CIPHER) { Log.e(TAG, "bad packet length " + len); linkLost(); return; }
                byte[] cipher = new byte[len];
                if (!readFully(in, cipher)) { linkLost(); return; }
                byte[] plain = decrypt(cipher);
                if (plain == null) { latePackets++; continue; }
                receivedPackets++;
                if (plain.length == 0) continue;
                int type = plain[0] & 255;
                if (type == AUDIO) {
                    decodeAudio(plain);
                    if (++audioSinceAck >= ACK_EVERY) { audioSinceAck = 0; write(ACK, longToBytes(receivedCounter.get())); }
                }
                else if (type == ACK && plain.length >= 9) { long a = bytesToLong(copy(plain, 1)); if (a > lastAcked.get()) lastAcked.set(a); }
                else if (type == PING) { write(PONG, copy(plain, 1)); write(ACK, longToBytes(receivedCounter.get())); }
                else if (type == PONG) Log.i(TAG, "pong RTT " + (System.currentTimeMillis() - bytesToLong(copy(plain, 1))) + " ms");
                else if (type == HANGUP) { event.event("hangup"); stop(); return; }
            } catch (Exception e) {
                if (active.get()) Log.e(TAG, "receive failed: " + e);
                linkLost();
                return;
            }
        }
    }

    private static boolean readFully(InputStream in, byte[] out) throws IOException {
        int at = 0;
        while (at < out.length) {
            int n = in.read(out, at, out.length - at);
            if (n < 0) return false;
            at += n;
        }
        return true;
    }

    private void decodeAudio(byte[] plain) {
        if (plain.length < 2) return;
        int count = plain[1] & 255;
        int at = 2;
        for (int i = 0; i < count && at + 2 <= plain.length; i++) {
            int len = ((plain[at++] & 255) << 8) | (plain[at++] & 255);
            if (len <= 0 || at + len > plain.length) return;
            byte[] frame = new byte[len];
            System.arraycopy(plain, at, frame, 0, len); at += len;
            try {
                if (decoder == null) { lostPackets++; continue; }
                int index = decoder.dequeueInputBuffer(50);
                if (index < 0) { lostPackets++; continue; }
                ByteBuffer buffer = decoder.getInputBuffer(index);
                buffer.clear(); buffer.put(frame);
                decoder.queueInputBuffer(index, 0, len, System.nanoTime() / 1000, 0);
                drainDecoder();
            } catch (Exception e) { lostPackets++; }
        }
    }

    private void drainDecoder() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        while (true) {
            int out = decoder.dequeueOutputBuffer(info, 10);
            if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                // Android's Opus decoder outputs 48 kHz whatever it was configured with: play at its rate.
                int rate = decoder.getOutputFormat().getInteger(MediaFormat.KEY_SAMPLE_RATE, SAMPLE_RATE);
                if (rate != playRate) { Log.i(TAG, "decoder outputs " + rate + " Hz"); playRate = rate; }
                continue;
            }
            if (out < 0) return;
            if (info.size > 0) {
                ByteBuffer buffer = decoder.getOutputBuffer(out);
                byte[] pcm = new byte[info.size];
                buffer.position(info.offset); buffer.get(pcm);
                while (!jitter.offer(pcm)) {
                    jitter.poll();
                    latePackets++;
                }
            }
            decoder.releaseOutputBuffer(out, false);
        }
    }

    // Playback: fill the jitter buffer once (jitterMs), then play at the audio track's own pace (a blocking
    // write of 20 ms paces the loop). An empty buffer means an underrun: buffer again. Too much queued
    // (the sender's clock a little fast, a burst after a stall) drops a frame to keep the delay short.
    private void playLoop() {
        boolean buffering = true;
        int underruns = 0;
        while (active.get() && connected.get()) {
            try {
                if (buffering) {
                    if (jitterBytes() < jitterMs * bytesPerMs()) { Thread.sleep(10); continue; }
                    buffering = false;
                }
                byte[] chunk = jitter.poll(60, java.util.concurrent.TimeUnit.MILLISECONDS);
                if (chunk == null) { buffering = true; underruns++; continue; }
                if (playRate != trackRate) { track = newTrack(playRate); trackRate = playRate; }
                track.write(chunk, 0, chunk.length);
                if (jitterBytes() > (jitterMs + 120) * bytesPerMs() && jitter.poll() != null) latePackets++;
                long now = System.currentTimeMillis();
                if (now - lastStats >= 5000) {
                    lastStats = now;
                    if (underruns > 1 && jitterMs < 300) jitterMs += 20;
                    else if (underruns == 0 && jitterMs > 60) jitterMs -= 20;
                    Log.i(TAG, "stats sent " + sentPackets + ", not sent (link behind) " + sendDropped
                            + ", in flight " + (sentCounter.get() - 1 - lastAcked.get()) + ", received " + receivedPackets + ", lost " + lostPackets
                            + ", dropped " + latePackets + ", underruns " + underruns + ", queued " + (jitterBytes() / bytesPerMs())
                            + " ms, target " + jitterMs + " ms");
                    underruns = 0;
                }
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) { Log.e(TAG, "playback failed: " + e); }
        }
    }

    private int bytesPerMs() { return Math.max(1, playRate / 500); }

    private AudioTrack newTrack(int rate) {
        AudioTrack old = track;
        int min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioTrack t = new AudioTrack.Builder().setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(Math.max(min, rate / 500 * 20 * 8)).build();
        t.play();
        if (old != null) { try { old.stop(); old.release(); } catch (Exception ignored) { } }
        return t;
    }

    private int jitterBytes() {
        int n = 0;
        for (byte[] b : jitter) n += b.length;
        return n;
    }

    private void pingLoop() {
        while (active.get() && connected.get()) {
            try { Thread.sleep(2000); } catch (InterruptedException e) { return; }
            if (!active.get() || !connected.get()) return;
            write(PING, longToBytes(System.currentTimeMillis()));
        }
    }

    private void write(int type, byte[] payload) {
        try {
            byte[] plain = new byte[1 + payload.length];
            plain[0] = (byte) type;
            System.arraycopy(payload, 0, plain, 1, payload.length);
            byte[] cipher = encrypt(plain);
            OutputStream out = socket.getOutputStream();
            synchronized (ioLock) {
                out.write(new byte[]{(byte) (cipher.length >> 8), (byte) cipher.length});
                out.write(cipher);
                out.flush();
            }
            if (type == AUDIO) sentPackets++;
        } catch (Exception e) {
            if (active.get()) linkLost();
        }
    }

    // Each packet: its 64-bit counter in clear, then AES-256-GCM (nonce = direction + counter). The receiver only
    // accepts a counter above the last one it accepted: no replay, and a packet lost around a reconnection
    // does not shift the counters of the ones after it.
    private byte[] encrypt(byte[] plain) throws Exception {
        long counter = sentCounter.getAndIncrement();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), nonce(listener ? 1 : 2, counter));
        byte[] sealed = cipher.doFinal(plain);
        byte[] out = new byte[8 + sealed.length];
        for (int i = 0; i < 8; i++) out[i] = (byte) (counter >>> (8 * (7 - i)));
        System.arraycopy(sealed, 0, out, 8, sealed.length);
        return out;
    }

    private byte[] decrypt(byte[] data) {
        if (data == null || data.length < 8 + 16) return null;
        long counter = 0;
        for (int i = 0; i < 8; i++) counter = (counter << 8) | (data[i] & 0xff);
        if (counter <= receivedCounter.get()) return null; // replayed or old
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), nonce(listener ? 2 : 1, counter));
            byte[] plain = cipher.doFinal(data, 8, data.length - 8);
            receivedCounter.set(counter);
            return plain;
        } catch (Exception e) {
            return null;
        }
    }

    private static GCMParameterSpec nonce(int direction, long counter) {
        byte[] nonce = new byte[12];
        nonce[0] = (byte) direction;
        for (int i = 0; i < 8; i++) nonce[1 + i] = (byte) (counter >>> (8 * (7 - i)));
        return new GCMParameterSpec(128, nonce);
    }

    private static byte[] longToBytes(long value) {
        byte[] out = new byte[8];
        for (int i = 0; i < 8; i++) out[i] = (byte) (value >>> (8 * (7 - i)));
        return out;
    }

    private static long bytesToLong(byte[] value) {
        long out = 0;
        for (byte b : value) out = (out << 8) | (b & 255);
        return out;
    }

    private static byte[] copy(byte[] data, int from) {
        byte[] out = new byte[Math.max(0, data.length - from)];
        System.arraycopy(data, from, out, 0, out.length);
        return out;
    }

    private void fail() {
        if (!active.get()) return;
        if (everConnected) { linkLost(); return; }
        stop();
        event.event("failed");
    }

    private void linkLost() {
        if (!active.get()) return;
        connected.set(false);
        stopAudio();
        stopAdvertising();
        stopScan();
        closeSocket(socket); socket = null;
        closeGatt();
        if (!reconnecting.compareAndSet(false, true)) return;
        reconnectUntil = System.currentTimeMillis() + 10_000;
        event.event("reconnecting");
        Log.i(TAG, "link lost, reconnecting");
        try {
            if (listener) {
                try { if (server != null) server.close(); } catch (Exception ignored) { }
                server = adapter.listenUsingInsecureL2capChannel();
                psm = server.getPsm();
                accept();
                advertise();
            } else scan();
        } catch (Exception e) { Log.e(TAG, "reconnect setup failed: " + e); }
        Thread t = new Thread(() -> {
            while (active.get() && reconnecting.get()) {
                if (System.currentTimeMillis() >= reconnectUntil) {
                    Log.e(TAG, "reconnect timeout");
                    stop();
                    event.event("lost");
                    return;
                }
                try { Thread.sleep(200); } catch (InterruptedException e) { return; }
            }
        }, "ble-call-reconnect");
        t.start();
    }

    void stop() {
        if (!active.getAndSet(false)) return;
        if (connected.get()) write(HANGUP, new byte[0]);
        connected.set(false);
        stopAudio();
        stopAdvertising();
        stopScan();
        closeSocket(socket); socket = null;
        closeGatt();
        try { if (server != null) server.close(); } catch (Exception ignored) { } server = null;
        if (audio != null) { audio.setMode(AudioManager.MODE_NORMAL); audio.setSpeakerphoneOn(false); }
        MeshService.resumeAfterCall();
    }

    private void stopAudio() {
        try { if (record != null) record.stop(); } catch (Exception ignored) { }
        try { if (track != null) track.pause(); } catch (Exception ignored) { }
        try { if (echoCanceler != null) echoCanceler.release(); } catch (Exception ignored) { }
        try { if (noiseSuppressor != null) noiseSuppressor.release(); } catch (Exception ignored) { }
        try { if (encoder != null) encoder.stop(); } catch (Exception ignored) { }
        try { if (decoder != null) decoder.stop(); } catch (Exception ignored) { }
        try { if (record != null) record.release(); } catch (Exception ignored) { }
        try { if (track != null) track.release(); } catch (Exception ignored) { }
        try { if (encoder != null) encoder.release(); } catch (Exception ignored) { }
        try { if (decoder != null) decoder.release(); } catch (Exception ignored) { }
        record = null; track = null; encoder = null; decoder = null; echoCanceler = null; noiseSuppressor = null;
        jitter.clear();
    }

    @SuppressLint("MissingPermission")
    private void stopAdvertising() {
        try { if (advertiser != null && advertiseCallback != null) advertiser.stopAdvertisingSet(advertiseCallback); } catch (Exception ignored) { }
        advertiser = null; advertiseCallback = null;
    }

    @SuppressLint("MissingPermission")
    private void stopScan() {
        try { if (scanner != null && scanCallback != null) scanner.stopScan(scanCallback); } catch (Exception ignored) { }
        scanner = null; scanCallback = null;
    }

    @SuppressLint("MissingPermission")
    private void closeGatt() {
        try { if (gatt != null) { gatt.disconnect(); gatt.close(); } } catch (Exception ignored) { }
        gatt = null;
    }

    @SuppressLint("MissingPermission")
    private static void closeSocket(BluetoothSocket s) {
        try { if (s != null) s.close(); } catch (Exception ignored) { }
    }
}
