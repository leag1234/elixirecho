package io.github.leag1234.echo;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.NotificationChannel;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertisingSet;
import android.bluetooth.le.AdvertisingSetCallback;
import android.bluetooth.le.AdvertisingSetParameters;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelUuid;
import android.content.pm.ServiceInfo;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.security.SecureRandom;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/** Store-and-forward over BLE: every Echo phone carries signed, encrypted events it cannot read. */
public class MeshService extends Service {
    private static final String TAG = "EchoMesh";
    private static final UUID SERVICE_UUID = UUID.fromString("6f5d3d20-8b1d-4f6b-9c3f-2b0f5a7d9e41");
    private static final UUID IDS_UUID = UUID.fromString("6f5d3d21-8b1d-4f6b-9c3f-2b0f5a7d9e41");
    private static final UUID INBOX_UUID = UUID.fromString("6f5d3d22-8b1d-4f6b-9c3f-2b0f5a7d9e41");
    private static final int IDS_PREFIXES = 63;
    private static final int MAX_SYNC_EVENTS = 16; // chunks per sync (~8 KB): short syncs, so a new call signal never waits long
    // What each peer (by its current random id) already got from us: not sent again. A peer only lists its 63
    // newest event ids, so without this the same older events crossed again at every sync (seen: 20 KB, 10 s each).
    private final Map<String, java.util.Set<String>> deliveredTo = new HashMap<>();
    private final Map<String, Long> deliveredAt = new HashMap<>();
    private volatile String syncPeer;
    private final List<String> outboxIds = new ArrayList<>();
    private static final long SYNC_NEW_MS = 2_000;
    private static final long SYNC_AGAIN_MS = 20_000;
    private static final long SYNC_TIMEOUT_MS = 15_000;
    private static final long PEER_FRESH_MS = 60_000;
    private static final long NODE_RENEWAL_MS = 15L * 60_000;
    private static final long BG_DELAY_MS = 2_000;
    private static final long BG_AGAIN_MS = 30_000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Map<String, Long> lastAttempt = new HashMap<>();
    private final Map<String, Long> syncedGeneration = new HashMap<>();
    private final Map<String, Frame> frames = new HashMap<>();
    private final AtomicInteger eventsReceived = new AtomicInteger();
    private long lastBgRun;
    private boolean bgWaiting;
    private final Runnable bgRun = () -> {
        bgWaiting = false;
        lastBgRun = System.currentTimeMillis();
        BgPage.run(this, null);
    };
    private MeshStore store;
    private volatile String nodeId;
    private BluetoothAdapter adapter;
    private BluetoothLeAdvertiser advertiser;
    private AdvertisingSetCallback advertiseCallback;
    private BluetoothLeScanner scanner;
    private ScanCallback scanCallback;
    private BluetoothGattServer server;
    private volatile boolean codedPhy;
    private volatile boolean syncing;
    private volatile boolean radioOn;
    private boolean btRegistered;
    private volatile BluetoothGatt gatt;
    private volatile List<byte[]> outbox = new ArrayList<>();
    private volatile int outIndex, sentEvents, sentBytes, receivedBefore;
    private volatile int clientMtu = 23;
    private volatile long syncStart;
    private volatile String peerAddress;
    private volatile boolean syncSucceeded;
    private final Runnable syncTimeout = this::finishSync;
    private final Runnable renewNode = new Runnable() {
        @Override public void run() {
            nodeId = randomNodeId();
            Log.i(TAG, "node id renewed");
            handler.postDelayed(this, NODE_RENEWAL_MS);
        }
    };

    private static volatile boolean running;
    private static volatile MeshService instance;
    private static long lastSync;
    private static final Map<String, Long> peers = new HashMap<>();

    private static class Frame {
        int total;
        String sender;
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        boolean ignored;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notification channel = new Notification.Builder(this, "mesh")
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(getString(R.string.mesh_on))
                .setOngoing(true)
                .build();
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel("mesh", getString(R.string.channel_mesh), NotificationManager.IMPORTANCE_LOW));
        // startForegroundService() requires startForeground() within seconds, even when we stop at once.
        // A connected-device service needs the Bluetooth permissions: if one was revoked meanwhile, stop quietly.
        try { startForeground(9001, channel, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE); }
        catch (RuntimeException e) { Log.e(TAG, "cannot start: " + e); stopSelf(); return; }
        if (!shouldRun(this)) { stopSelf(); return; }
        running = true;
        instance = this;
        store = MeshStore.get(this);
        nodeId = randomNodeId();
        Log.i(TAG, "node id " + nodeId);
        adapter = getSystemService(BluetoothManager.class).getAdapter();
        // Bluetooth can go off and on while the mode is on (airplane mode turns it off on many phones):
        // the radio part follows it, the service and its store stay.
        registerReceiver(btState, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), Context.RECEIVER_NOT_EXPORTED);
        btRegistered = true;
        if (adapter != null && adapter.isEnabled()) startRadio();
        handler.postDelayed(renewNode, NODE_RENEWAL_MS);
    }

    private final BroadcastReceiver btState = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            int state = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR);
            if (state == BluetoothAdapter.STATE_ON) handler.post(() -> { if (running && !radioOn) startRadio(); });
            else if (state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) handler.post(MeshService.this::stopRadio);
        }
    };

    private void startRadio() {
        Log.i(TAG, "radio on");
        radioOn = true;
        codedPhy = adapter.isLeCodedPhySupported();
        startAdvertising();
        startServer();
        startScan();
    }

    private void stopRadio() {
        if (!radioOn) return;
        Log.i(TAG, "radio off");
        radioOn = false;
        handler.removeCallbacks(syncTimeout);
        try { if (scanner != null && scanCallback != null) scanner.stopScan(scanCallback); } catch (Exception ignored) { }
        try { if (advertiser != null && advertiseCallback != null) advertiser.stopAdvertisingSet(advertiseCallback); } catch (Exception ignored) { }
        try { if (server != null) server.close(); } catch (Exception ignored) { }
        try { if (gatt != null) { gatt.disconnect(); gatt.close(); } } catch (Exception ignored) { }
        scanner = null; scanCallback = null; advertiser = null; advertiseCallback = null; server = null; gatt = null;
        syncing = false;
        synchronized (this) { frames.clear(); }
    }

    /** The one condition every start path must use: the switch and the runtime permissions. Bluetooth
     *  itself may be off for a while (airplane mode): the service waits for it (btState). */
    static boolean shouldRun(Context context) {
        return MeshBridge.prefs(context).getBoolean("mesh_on", false) && hasBluetoothPermissions(context);
    }

    static boolean hasBluetoothPermissions(Context context) {
        return context.checkSelfPermission(android.Manifest.permission.BLUETOOTH_SCAN) == android.content.pm.PackageManager.PERMISSION_GRANTED
                && context.checkSelfPermission(android.Manifest.permission.BLUETOOTH_ADVERTISE) == android.content.pm.PackageManager.PERMISSION_GRANTED
                && context.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    private static String randomNodeId() {
        byte[] raw = new byte[4];
        new SecureRandom().nextBytes(raw);
        StringBuilder hex = new StringBuilder();
        for (byte b : raw) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    private void startAdvertising() {
        advertiser = adapter.getBluetoothLeAdvertiser();
        if (advertiser == null) { Log.e(TAG, "no Bluetooth LE advertiser"); return; }
        AdvertisingSetParameters.Builder params = new AdvertisingSetParameters.Builder()
                .setConnectable(true)
                .setTxPowerLevel(AdvertisingSetParameters.TX_POWER_MEDIUM);
        if (codedPhy) params.setPrimaryPhy(BluetoothDevice.PHY_LE_CODED).setSecondaryPhy(BluetoothDevice.PHY_LE_CODED).setLegacyMode(false);
        else params.setPrimaryPhy(BluetoothDevice.PHY_LE_1M).setSecondaryPhy(BluetoothDevice.PHY_LE_1M).setLegacyMode(true);
        AdvertiseData data = new AdvertiseData.Builder()
                .addServiceUuid(new ParcelUuid(SERVICE_UUID))
                .setIncludeDeviceName(false)
                .build();
        advertiseCallback = new AdvertisingSetCallback() {
            @Override public void onAdvertisingSetStarted(AdvertisingSet set, int txPower, int status) {
                Log.i(TAG, "advertising started (" + (codedPhy ? "LE Coded" : "legacy 1M") + "), status " + status);
            }
            @Override public void onAdvertisingSetStopped(AdvertisingSet set) { Log.i(TAG, "advertising stopped"); }
        };
        advertiser.startAdvertisingSet(params.build(), data, null, null, null, advertiseCallback);
    }

    private void startServer() {
        BluetoothGattCharacteristic ids = new BluetoothGattCharacteristic(IDS_UUID,
                BluetoothGattCharacteristic.PROPERTY_READ, BluetoothGattCharacteristic.PERMISSION_READ);
        BluetoothGattCharacteristic inbox = new BluetoothGattCharacteristic(INBOX_UUID,
                BluetoothGattCharacteristic.PROPERTY_WRITE, BluetoothGattCharacteristic.PERMISSION_WRITE);
        BluetoothGattService service = new BluetoothGattService(SERVICE_UUID, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        service.addCharacteristic(ids);
        service.addCharacteristic(inbox);
        server = getSystemService(BluetoothManager.class).openGattServer(this, new ServerCallback());
        if (server == null) { Log.e(TAG, "GATT server open failed"); return; }
        server.addService(service);
    }

    private byte[] idsPayload() {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(hex(nodeId), 0, 4);
        List<String> ids = store.idsSince();
        for (int i = 0; i < Math.min(IDS_PREFIXES, ids.size()); i++) {
            String prefix = ids.get(i).substring(0, 16);
            out.write(hex(prefix), 0, 8);
        }
        return out.toByteArray();
    }

    private static byte[] hex(String hex) {
        byte[] bytes = new byte[hex.length() / 2];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) ((Character.digit(hex.charAt(i * 2), 16) << 4) + Character.digit(hex.charAt(i * 2 + 1), 16));
        return bytes;
    }

    private class ServerCallback extends BluetoothGattServerCallback {
        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            // A peer gone mid-event: its half frame must not be continued by its next connection.
            if (newState == BluetoothGatt.STATE_DISCONNECTED) synchronized (MeshService.this) { frames.remove(device.getAddress()); }
        }

        @Override
        public void onCharacteristicReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattCharacteristic characteristic) {
            if (!characteristic.getUuid().equals(IDS_UUID)) {
                server.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, 0, null);
                return;
            }
            byte[] all = idsPayload();
            byte[] part = new byte[Math.max(0, all.length - offset)];
            System.arraycopy(all, offset, part, 0, part.length);
            server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, part);
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic characteristic,
                                                  boolean preparedWrite, boolean responseNeeded, int offset, byte[] value) {
            int status = BluetoothGatt.GATT_SUCCESS;
            if (!characteristic.getUuid().equals(INBOX_UUID)) status = BluetoothGatt.GATT_FAILURE;
            else status = inboxWrite(device.getAddress(), offset, value);
            if (responseNeeded) server.sendResponse(device, requestId, status, offset, null);
        }
    }

    // Each write is a plain write request (offset 0): an event comes as several writes in a row from the
    // same peer. No frame in progress: this write starts one (its 8-byte header); else it continues it.
    private synchronized int inboxWrite(String address, int offset, byte[] value) {
        if (!shouldRun(this)) return BluetoothGatt.GATT_FAILURE;
        if (value == null || value.length == 0) return BluetoothGatt.GATT_SUCCESS;
        if (!frames.containsKey(address)) Log.i(TAG, "inbox: frame starts from " + address + " (" + value.length + " bytes)");
        Frame frame = frames.get(address);
        if (frame == null) {
            if (value.length < 8) return BluetoothGatt.GATT_INVALID_ATTRIBUTE_LENGTH;
            frame = new Frame();
            int total = ((value[0] & 255) << 24) | ((value[1] & 255) << 16) | ((value[2] & 255) << 8) | (value[3] & 255);
            StringBuilder sender = new StringBuilder();
            for (int i = 4; i < 8; i++) sender.append(String.format("%02x", value[i]));
            frame.total = total;
            frame.sender = sender.toString();
            frame.ignored = MeshControl.ignored(this).contains(frame.sender);
            if (total < 1 || total > 64 * 1024) return BluetoothGatt.GATT_INVALID_ATTRIBUTE_LENGTH;
            frames.put(address, frame);
        }
        frame.data.write(value, 0, value.length);
        if (frame.data.size() >= frame.total + 8) {
            frames.remove(address);
            if (frame.data.size() != frame.total + 8) { Log.e(TAG, "frame length mismatch from " + address); return BluetoothGatt.GATT_INVALID_ATTRIBUTE_LENGTH; }
            if (frame.ignored) return BluetoothGatt.GATT_SUCCESS; // range tests: as if this peer were too far
            String json = new String(frame.data.toByteArray(), 8, frame.total, StandardCharsets.UTF_8);
            if (store.put(json)) {
                eventsReceived.incrementAndGet();
                Log.i(TAG, "put " + frame.sender + " event");
                MainActivity.meshEvent(json);
                scheduleBg();
            }
        }
        return BluetoothGatt.GATT_SUCCESS;
    }

    private void startScan() {
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { Log.e(TAG, "no Bluetooth LE scanner"); return; }
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE_UUID)).build();
        ScanSettings.Builder settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .setLegacy(false);
        if (codedPhy) settings.setPhy(ScanSettings.PHY_LE_ALL_SUPPORTED);
        scanCallback = new ScanCallback() {
            @Override public void onScanResult(int callbackType, ScanResult result) {
                BluetoothDevice device = result.getDevice();
                String address = device.getAddress();
                Log.i(TAG, "peer seen (" + result.getRssi() + " dBm, phy " + result.getPrimaryPhy() + ", " + address + ")");
                notePeer(address);
                maybeSync(device, address);
            }
            @Override public void onScanFailed(int errorCode) { Log.e(TAG, "scan failed " + errorCode); }
        };
        scanner.startScan(List.of(filter), settings.build(), scanCallback);
    }

    private synchronized void maybeSync(BluetoothDevice device, String address) {
        if (syncing) return;
        long now = System.currentTimeMillis();
        long last = lastAttempt.getOrDefault(address, 0L);
        boolean periodic = now - last >= SYNC_AGAIN_MS;
        boolean fresh = store.generation() > syncedGeneration.getOrDefault(address, -1L)
                && now - last >= SYNC_NEW_MS;
        if (!periodic && !fresh) return;
        lastAttempt.put(address, now);
        syncing = true;
        peerAddress = address;
        syncStart = now;
        syncSucceeded = false;
        sentEvents = sentBytes = outIndex = 0;
        receivedBefore = eventsReceived.get();
        outbox = new ArrayList<>();
        Log.i(TAG, "sync reason: " + (fresh ? "new" : "periodic"));
        Log.i(TAG, "sync start " + address);
        handler.postDelayed(syncTimeout, SYNC_TIMEOUT_MS);
        executor.execute(() -> {
            BluetoothGatt connected = device.connectGatt(this, false, new ClientCallback(),
                    BluetoothDevice.TRANSPORT_LE, codedPhy ? BluetoothDevice.PHY_LE_CODED_MASK | BluetoothDevice.PHY_LE_1M_MASK : BluetoothDevice.PHY_LE_1M_MASK);
            if (connected == null) finishSync();
            else gatt = connected;
        });
    }

    private class ClientCallback extends BluetoothGattCallback {
        @Override public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (newState == BluetoothGatt.STATE_CONNECTED) {
                // Short connection interval for the transfer: each 512-byte write waits for its response, and
                // a call's signals weigh ~5 KB (post-quantum signatures): several times faster than the default.
                g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH);
                if (!g.discoverServices()) { Log.e(TAG, "service discovery not started"); finishSync(); }
                return;
            }
            if (newState == BluetoothGatt.STATE_DISCONNECTED) {
                Log.e(TAG, "peer disconnected " + peerAddress + " status " + status);
                finishSync();
            }
        }

        @Override public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) { Log.e(TAG, "service discovery failed " + status); finishSync(); return; }
            g.requestMtu(517);
        }

        @Override public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) { Log.e(TAG, "MTU failed " + status); finishSync(); return; }
            clientMtu = mtu;
            BluetoothGattService service = g.getService(SERVICE_UUID);
            BluetoothGattCharacteristic ids = service == null ? null : service.getCharacteristic(IDS_UUID);
            if (ids == null || !g.readCharacteristic(ids)) { Log.e(TAG, "IDS read failed"); finishSync(); }
        }

        @Override public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS || value == null) { Log.e(TAG, "IDS read error " + status); finishSync(); return; }
            if (!buildOutbox(value)) { finishSync(); return; }
            if (outbox.isEmpty()) { syncSucceeded = true; finishSync(); return; }
            writeNext();
        }

        @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic characteristic, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) { Log.e(TAG, "INBOX write failed " + status + " at chunk " + outIndex); finishSync(); return; }
            outIndex++;
            if (outIndex == 1 || outIndex == outbox.size()) Log.i(TAG, "chunk " + outIndex + "/" + outbox.size() + " written");
            writeNext();
        }
    }

    private boolean buildOutbox(byte[] ids) {
        if (ids.length < 4) { Log.e(TAG, "bad IDS payload"); return false; }
        StringBuilder peer = new StringBuilder();
        for (int i = 0; i < 4; i++) peer.append(String.format("%02x", ids[i]));
        if (MeshControl.ignored(this).contains(peer.toString())) { Log.i(TAG, "peer ignored " + peer); return false; }
        syncPeer = peer.toString();
        outboxIds.clear();
        java.util.Set<String> delivered;
        synchronized (deliveredTo) { delivered = new HashSet<>(deliveredTo.getOrDefault(syncPeer, new HashSet<>())); }
        HashSet<String> prefixes = new HashSet<>();
        for (int i = 4; i + 8 <= ids.length; i += 8) {
            StringBuilder prefix = new StringBuilder();
            for (int j = 0; j < 8; j++) prefix.append(String.format("%02x", ids[i + j]));
            prefixes.add(prefix.toString());
        }
        for (String json : store.eventsForSync()) {
            if (outbox.size() >= MAX_SYNC_EVENTS) break;
            try {
                org.json.JSONObject evt = new org.json.JSONObject(json);
                String id = evt.getString("id");
                if (prefixes.contains(id.substring(0, 16)) || delivered.contains(id)) continue;
                outboxIds.add(id);
                byte[] event = json.getBytes(StandardCharsets.UTF_8);
                ByteArrayOutputStream frame = new ByteArrayOutputStream();
                frame.write((event.length >>> 24) & 255);
                frame.write((event.length >>> 16) & 255);
                frame.write((event.length >>> 8) & 255);
                frame.write(event.length & 255);
                frame.write(hex(nodeId), 0, 4);
                frame.write(event, 0, event.length);
                byte[] all = frame.toByteArray();
                int chunkSize = Math.max(20, Math.min(512, clientMtu - 3)); // an attribute value is 512 bytes at most (ATT)
                for (int at = 0; at < all.length; at += chunkSize) {
                    int len = Math.min(chunkSize, all.length - at);
                    outbox.add(java.util.Arrays.copyOfRange(all, at, at + len));
                }
                sentEvents++;
                sentBytes += event.length;
            } catch (Exception e) { Log.e(TAG, "outbox event failed: " + e); }
        }
        return true;
    }

    private void writeNext() {
        if (outIndex >= outbox.size()) { syncSucceeded = true; finishSync(); return; }
        BluetoothGatt g = gatt;
        BluetoothGattService service = g == null ? null : g.getService(SERVICE_UUID);
        BluetoothGattCharacteristic inbox = service == null ? null : service.getCharacteristic(INBOX_UUID);
        if (inbox == null) { Log.e(TAG, "INBOX missing"); finishSync(); return; }
        // Android 13+: the status says why a write is refused; "busy" (the previous request is not done
        // yet, or the peer's own sync is using the link) is tried again a little later.
        int rc = g.writeCharacteristic(inbox, outbox.get(outIndex), BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        if (rc == android.bluetooth.BluetoothStatusCodes.SUCCESS) { busyTries = 0; return; }
        if (busyTries++ < 40) { handler.postDelayed(this::writeNext, 50); return; }
        Log.e(TAG, "INBOX write rejected, status " + rc + " at chunk " + outIndex + "/" + outbox.size());
        finishSync();
    }
    private volatile int busyTries;

    private synchronized void finishSync() {
        if (!syncing) return;
        syncing = false;
        handler.removeCallbacks(syncTimeout);
        BluetoothGatt g = gatt;
        gatt = null;
        try { if (g != null) { g.disconnect(); g.close(); } } catch (Exception e) { Log.e(TAG, "GATT close failed: " + e); }
        if (syncSucceeded) {
            lastSync = System.currentTimeMillis();
            String p = syncPeer;
            if (p != null && !outboxIds.isEmpty()) synchronized (deliveredTo) {
                deliveredTo.computeIfAbsent(p, k -> new HashSet<>()).addAll(outboxIds);
                deliveredAt.put(p, lastSync);
                // Ids renew every 15 minutes: forget peers not synced for an hour.
                deliveredAt.entrySet().removeIf(e -> { boolean old = lastSync - e.getValue() > 3_600_000L; if (old) deliveredTo.remove(e.getKey()); return old; });
            }
        }
        // Failed or not (peer gone, ignored, refused): what this peer lacks is tried again with the next new
        // event or the periodic sync, never every 2 s in a loop.
        syncedGeneration.put(peerAddress, store.generation());
        Log.i(TAG, "sync end " + peerAddress + " (" + (System.currentTimeMillis() - syncStart) + " ms, "
                + sentEvents + " events sent, " + sentBytes + " bytes, "
                + (eventsReceived.get() - receivedBefore) + " events received)");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!shouldRun(this)) { stopSelf(); return START_NOT_STICKY; }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (instance == this) instance = null;
        handler.removeCallbacks(bgRun);
        handler.removeCallbacks(syncTimeout);
        handler.removeCallbacks(renewNode);
        if (btRegistered) { try { unregisterReceiver(btState); } catch (Exception ignored) { } btRegistered = false; }
        stopRadio();
        executor.shutdown();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    /** A Bluetooth call gets the LE radio to itself; mesh events wait in the store meanwhile. */
    static void pauseForCall() {
        MeshService s = instance;
        if (s != null && s.radioOn) s.handler.post(s::stopRadio);
    }

    static void resumeAfterCall() {
        MeshService s = instance;
        if (s != null && running && !s.radioOn && s.adapter != null && s.adapter.isEnabled()) s.handler.post(s::startRadio);
    }

    private static synchronized void notePeer(String address) {
        long now = System.currentTimeMillis();
        peers.put(address, now);
        peers.values().removeIf(seen -> now - seen > PEER_FRESH_MS);
    }

    static synchronized String status(Context context, int carried) {
        long now = System.currentTimeMillis();
        peers.values().removeIf(seen -> now - seen > PEER_FRESH_MS);
        SharedPreferences prefs = MeshBridge.prefs(context);
        try {
            JSONObject json = new JSONObject();
            json.put("on", shouldRun(context));
            json.put("running", running);
            json.put("peers", peers.size());
            json.put("carried", carried);
            json.put("lastSync", lastSync);
            return json.toString();
        } catch (Exception e) {
            return "{\"on\":false,\"running\":false,\"peers\":0,\"carried\":0,\"lastSync\":0}";
        }
    }

    private synchronized void scheduleBg() {
        if (bgWaiting) return;
        long now = System.currentTimeMillis();
        long delay = Math.max(BG_DELAY_MS, BG_AGAIN_MS - (now - lastBgRun));
        bgWaiting = true;
        handler.postDelayed(bgRun, delay);
    }
}
